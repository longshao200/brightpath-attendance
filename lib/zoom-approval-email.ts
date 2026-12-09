import { zoomMeetingJoinUrl } from '@/lib/zoom-schedule-projection.mjs';
import type { ApplicationDatabase } from '@/lib/database';
import { deliverZoomNotification, usableNotificationEmail } from '@/lib/zoom-notification-delivery';

const PENDING_LINK_NOTE='The class is saved in BrightPath. The Zoom meeting link will appear in BrightPath once it is ready.';

/** Every ACTIVE Teacher of the booking's Class (main Teacher, Class Teachers and the booked Teacher) who has an
 * ACTIVE Teacher account, one account per Teacher. Substitutes are occurrence-specific and are not included.
 * Owner decision 2026-12-09: Zoom approval and rejection notices go to the whole Class, not only the requester. */
async function classTeacherRecipients(db: ApplicationDatabase, classId: unknown, bookedTeacherId: unknown) {
  const rows=await db.prepare(`SELECT t.id AS teacher_id,t.english_name,t.email,MIN(a.id) AS account_id
      FROM teachers t JOIN accounts a ON a.teacher_id=t.id AND a.role='TEACHER' AND a.status='ACTIVE'
      WHERE t.status='ACTIVE' AND (t.id=? OR t.id=(SELECT c.teacher_id FROM classes c WHERE c.id=?)
        OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=? AND ct.teacher_id=t.id))
      GROUP BY t.id,t.english_name,t.email ORDER BY t.id`).bind(String(bookedTeacherId),String(classId),String(classId)).all<Record<string,unknown>>();
  return rows.results.flatMap(row=>{const recipient=usableNotificationEmail(row.email);return recipient?[{...row,recipient}]:[];});
}

const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
const bookingDate=(value:unknown)=>value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);

/** Reads only durable, confirmed publication; never creates/rebooks a meeting.
 * A lesson whose Attendance has since closed (COMPLETED) is still a valid
 * approved booking; CANCELLED/REPLACED lessons remain ineligible. */
export async function notifyApprovedZoomBooking(db: ApplicationDatabase, runtime: Record<string,unknown>, bookingId:string, confirmedJoinUrl:unknown=null) {
  try {
    const row=await db.prepare(`SELECT z.id,z.class_id,z.teacher_id,z.lesson_date,z.start_time,z.end_time,z.lesson_type,z.provider_status,z.provider_meeting_id,c.name AS class_name,bt.english_name AS booked_teacher_name
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id
      JOIN lesson_instances li ON li.id=z.approved_lesson_id AND li.class_id=z.class_id AND li.teacher_id=z.teacher_id AND li.status IN ('ACTIVE','COMPLETED')
      LEFT JOIN teachers bt ON bt.id=z.teacher_id
      WHERE z.id=? AND z.status='BOOKED' AND z.reviewed_by_account_id IS NOT NULL
        AND ((z.provider_status='BOOKED' AND z.provider_meeting_id IS NOT NULL) OR (z.lesson_type='EXTRA' AND z.provider_meeting_kind='RECURRING'))
      LIMIT 1`).bind(bookingId).first<Record<string,unknown>>();
    if(!row)return;
    const date=bookingDate(row.lesson_date);
    const joinUrl=zoomMeetingJoinUrl(confirmedJoinUrl);
    // Zoom is an external provider and never gates approval. Until a verified meeting exists the email only
    // confirms the approval; a later, separate notice (own ledger key) announces the ready meeting.
    const ready=row.provider_status==='BOOKED'&&Boolean(row.provider_meeting_id);
    const details=`Class: ${row.class_name}\nTeacher: ${row.booked_teacher_name??''}\nType: ${row.lesson_type}\nDate: ${date}\nTime (Malaysia): ${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)}`;
    for(const teacher of await classTeacherRecipients(db,row.class_id,row.teacher_id)){
      // Only a Teacher whose earlier approval said the link was still to come is followed by a ready notice.
      const ready_notice=ready&&Boolean(await db.prepare("SELECT 1 FROM zoom_notification_deliveries WHERE request_id=? AND account_id=? AND event_type='approved' AND delivery_key NOT LIKE '%/ready' AND delivery_key NOT LIKE '%/rejected' AND message_payload LIKE ?").bind(bookingId,String(teacher.account_id),`%${PENDING_LINK_NOTE}%`).first());
      const text=!ready
        ?`Hello ${teacher.english_name},\n\nThe ${row.lesson_type==='EXTRA'?'Extra class':'Zoom'} request for your class is approved.\n${details}\nStatus: Approved\n\n${PENDING_LINK_NOTE}`
        :ready_notice
          ?`Hello ${teacher.english_name},\n\nThe Zoom meeting for your approved class is now ready.\n${details}\n\nSign in to BrightPath to open your confirmed Zoom meeting.${joinUrl?`\nConfirmed Zoom link: ${joinUrl}`:''}`
          :`Hello ${teacher.english_name},\n\nThe Zoom request for your class is approved.\n${details}\nStatus: Approved\n\nSign in to BrightPath to open your confirmed Zoom meeting.${joinUrl?`\nConfirmed Zoom link: ${joinUrl}`:''}`;
      const subject=ready_notice?'BrightPath — Zoom meeting ready':'BrightPath — Zoom request approved';
      // Each Teacher has an independent ledger key, so one failed or ambiguous send never blocks the others.
      await deliverZoomNotification(db,runtime,'approved',bookingId,String(teacher.account_id),teacher.recipient,{subject,text,html:`<h1>${ready_notice?'Zoom meeting ready':'Zoom request approved'}</h1><p>${escapeHtml(text).replace(/\n/g,'<br>')}</p>`},ready_notice?'ready':'');
    }
  } catch { console.error('brightpath_zoom_approval_notification',{requestId:bookingId,outcome:'UNCONFIRMED'}); }
}

/** Tells every Teacher of the Class that the Main Admin declined a pending request. Reads only durable state and
 * never touches Zoom. The ledger table only admits 'pending' and 'approved' as event_type, so this notice uses
 * its own delivery key ('/rejected') under the 'approved' event; one send per Teacher, never replayed. */
export async function notifyRejectedZoomBooking(db: ApplicationDatabase, runtime: Record<string,unknown>, bookingId:string) {
  try {
    const row=await db.prepare(`SELECT z.id,z.class_id,z.teacher_id,z.lesson_date,z.start_time,z.end_time,z.lesson_type,c.name AS class_name,bt.english_name AS booked_teacher_name
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id
      LEFT JOIN teachers bt ON bt.id=z.teacher_id
      WHERE z.id=? AND z.status='REJECTED' AND z.reviewed_by_account_id IS NOT NULL
      LIMIT 1`).bind(bookingId).first<Record<string,unknown>>();
    if(!row)return;
    const kind=row.lesson_type==='EXTRA'?'Extra class':row.lesson_type==='REPLACEMENT'?'Replacement class':'Zoom';
    const details=`Class: ${row.class_name}\nTeacher: ${row.booked_teacher_name??''}\nType: ${row.lesson_type}\nDate: ${bookingDate(row.lesson_date)}\nTime (Malaysia): ${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)}`;
    for(const teacher of await classTeacherRecipients(db,row.class_id,row.teacher_id)){
      const text=`Hello ${teacher.english_name},\n\nThe ${kind} request for your class was not approved.\n${details}\nStatus: Not approved\n\nNo lesson was created. Contact the Main Admin if you need a different time, or submit a new request in BrightPath.`;
      await deliverZoomNotification(db,runtime,'approved',bookingId,String(teacher.account_id),teacher.recipient,{subject:'BrightPath — Zoom request not approved',text,html:`<h1>Zoom request not approved</h1><p>${escapeHtml(text).replace(/\n/g,'<br>')}</p>`},'rejected');
    }
  } catch { console.error('brightpath_zoom_rejection_notification',{requestId:bookingId,outcome:'UNCONFIRMED'}); }
}
