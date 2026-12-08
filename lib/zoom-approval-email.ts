import { zoomMeetingJoinUrl } from '@/lib/zoom-schedule-projection.mjs';
import type { ApplicationDatabase } from '@/lib/database';
import { deliverZoomNotification, usableNotificationEmail } from '@/lib/zoom-notification-delivery';

const PENDING_LINK_NOTE='The class is saved in BrightPath. The Zoom meeting link will appear in BrightPath once it is ready.';

/** Reads only durable, confirmed publication; never creates/rebooks a meeting.
 * A lesson whose Attendance has since closed (COMPLETED) is still a valid
 * approved booking; CANCELLED/REPLACED lessons remain ineligible. */
export async function notifyApprovedZoomBooking(db: ApplicationDatabase, runtime: Record<string,unknown>, bookingId:string, confirmedJoinUrl:unknown=null) {
  try {
    const row=await db.prepare(`SELECT z.id,z.lesson_date,z.start_time,z.end_time,z.lesson_type,z.provider_status,z.provider_meeting_id,c.name AS class_name,t.english_name,t.email,a.id AS account_id
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id
      JOIN lesson_instances li ON li.id=z.approved_lesson_id AND li.class_id=z.class_id AND li.teacher_id=z.teacher_id AND li.status IN ('ACTIVE','COMPLETED')
      JOIN audit_logs source ON source.entity_id=z.id AND source.action='ZOOM_BOOKING_SOURCE' AND source.entity_type='ZOOM_BOOKING'
      JOIN accounts a ON a.id=source.account_id AND a.teacher_id=z.teacher_id AND a.role='TEACHER' AND a.status='ACTIVE'
      JOIN teachers t ON t.id=z.teacher_id AND t.status='ACTIVE'
      WHERE z.id=? AND z.status='BOOKED' AND z.reviewed_by_account_id IS NOT NULL
        AND ((z.provider_status='BOOKED' AND z.provider_meeting_id IS NOT NULL) OR (z.lesson_type='EXTRA' AND z.provider_meeting_kind='RECURRING'))
      ORDER BY source.created_at LIMIT 1`).bind(bookingId).first<Record<string,unknown>>();
    const recipient=usableNotificationEmail(row?.email);
    if(!row||!recipient)return;
    const date=row.lesson_date instanceof Date?row.lesson_date.toISOString().slice(0,10):String(row.lesson_date).slice(0,10);
    const joinUrl=zoomMeetingJoinUrl(confirmedJoinUrl);
    // Zoom is an external provider and never gates approval. Until a verified meeting exists the email only
    // confirms the approval; a later, separate notice (own ledger key) announces the ready meeting.
    const ready=row.provider_status==='BOOKED'&&Boolean(row.provider_meeting_id);
    // Only an earlier approval that told the Teacher the link was still to come is followed by a ready notice.
    const approvedBefore=ready&&Boolean(await db.prepare("SELECT 1 FROM zoom_notification_deliveries WHERE request_id=? AND event_type='approved' AND delivery_key NOT LIKE '%/ready' AND message_payload LIKE ?").bind(bookingId,`%${PENDING_LINK_NOTE}%`).first());
    const ready_notice=approvedBefore;
    const details=`Class: ${row.class_name}\nType: ${row.lesson_type}\nDate: ${date}\nTime (Malaysia): ${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)}`;
    const text=!ready
      ?`Hello ${row.english_name},\n\nYour ${row.lesson_type==='EXTRA'?'Extra class':'Zoom'} request is approved.\n${details}\nStatus: Approved\n\n${PENDING_LINK_NOTE}`
      :ready_notice
        ?`Hello ${row.english_name},\n\nThe Zoom meeting for your approved class is now ready.\n${details}\n\nSign in to BrightPath to open your confirmed Zoom meeting.${joinUrl?`\nConfirmed Zoom link: ${joinUrl}`:''}`
        :`Hello ${row.english_name},\n\nYour Zoom request is approved.\n${details}\nStatus: Approved\n\nSign in to BrightPath to open your confirmed Zoom meeting.${joinUrl?`\nConfirmed Zoom link: ${joinUrl}`:''}`;
    const escape=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
    const subject=ready_notice?'BrightPath — Zoom meeting ready':'BrightPath — Zoom request approved';
    await deliverZoomNotification(db,runtime,'approved',bookingId,String(row.account_id),recipient,{subject,text,html:`<h1>${ready_notice?'Zoom meeting ready':'Zoom request approved'}</h1><p>${escape(text).replace(/\n/g,'<br>')}</p>`},ready_notice?'ready':'');
  } catch { console.error('brightpath_zoom_approval_notification',{requestId:bookingId,outcome:'UNCONFIRMED'}); }
}

/** Tells the requesting Teacher that the Main Admin declined a pending request. Reads only durable state and
 * never touches Zoom. The ledger table only admits 'pending' and 'approved' as event_type, so this notice uses
 * its own delivery key ('/rejected') under the 'approved' event; one send per request, never replayed. */
export async function notifyRejectedZoomBooking(db: ApplicationDatabase, runtime: Record<string,unknown>, bookingId:string) {
  try {
    const row=await db.prepare(`SELECT z.id,z.lesson_date,z.start_time,z.end_time,z.lesson_type,c.name AS class_name,t.english_name,t.email,a.id AS account_id
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id
      JOIN audit_logs source ON source.entity_id=z.id AND source.action='ZOOM_BOOKING_SOURCE' AND source.entity_type='ZOOM_BOOKING'
      JOIN accounts a ON a.id=source.account_id AND a.teacher_id=z.teacher_id AND a.role='TEACHER' AND a.status='ACTIVE'
      JOIN teachers t ON t.id=z.teacher_id AND t.status='ACTIVE'
      WHERE z.id=? AND z.status='REJECTED' AND z.reviewed_by_account_id IS NOT NULL
      ORDER BY source.created_at LIMIT 1`).bind(bookingId).first<Record<string,unknown>>();
    const recipient=usableNotificationEmail(row?.email);
    if(!row||!recipient)return;
    const date=row.lesson_date instanceof Date?row.lesson_date.toISOString().slice(0,10):String(row.lesson_date).slice(0,10);
    const kind=row.lesson_type==='EXTRA'?'Extra class':row.lesson_type==='REPLACEMENT'?'Replacement class':'Zoom';
    const text=`Hello ${row.english_name},\n\nYour ${kind} request was not approved.\nClass: ${row.class_name}\nType: ${row.lesson_type}\nDate: ${date}\nTime (Malaysia): ${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)}\nStatus: Not approved\n\nNo lesson was created. Contact the Main Admin if you need a different time, or submit a new request in BrightPath.`;
    const escape=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
    await deliverZoomNotification(db,runtime,'approved',bookingId,String(row.account_id),recipient,{subject:'BrightPath — Zoom request not approved',text,html:`<h1>Zoom request not approved</h1><p>${escape(text).replace(/\n/g,'<br>')}</p>`},'rejected');
  } catch { console.error('brightpath_zoom_rejection_notification',{requestId:bookingId,outcome:'UNCONFIRMED'}); }
}
