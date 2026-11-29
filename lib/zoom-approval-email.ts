import { zoomMeetingJoinUrl } from '@/lib/zoom-schedule-projection.mjs';
import type { ApplicationDatabase } from '@/lib/database';
import { deliverZoomNotification, usableNotificationEmail } from '@/lib/zoom-notification-delivery';

/** Reads only durable, confirmed publication; never creates/rebooks a meeting.
 * A lesson whose Attendance has since closed (COMPLETED) is still a valid
 * approved booking; CANCELLED/REPLACED lessons remain ineligible. */
export async function notifyApprovedZoomBooking(db: ApplicationDatabase, runtime: Record<string,unknown>, bookingId:string, confirmedJoinUrl:unknown=null) {
  try {
    const row=await db.prepare(`SELECT z.id,z.lesson_date,z.start_time,z.end_time,z.lesson_type,c.name AS class_name,t.english_name,t.email,a.id AS account_id
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id
      JOIN lesson_instances li ON li.id=z.approved_lesson_id AND li.class_id=z.class_id AND li.teacher_id=z.teacher_id AND li.status IN ('ACTIVE','COMPLETED')
      JOIN audit_logs source ON source.entity_id=z.id AND source.action='ZOOM_BOOKING_SOURCE' AND source.entity_type='ZOOM_BOOKING'
      JOIN accounts a ON a.id=source.account_id AND a.teacher_id=z.teacher_id AND a.role='TEACHER' AND a.status='ACTIVE'
      JOIN teachers t ON t.id=z.teacher_id AND t.status='ACTIVE'
      WHERE z.id=? AND z.status='BOOKED' AND z.provider_status='BOOKED' AND z.provider_meeting_id IS NOT NULL AND z.reviewed_by_account_id IS NOT NULL
      ORDER BY source.created_at LIMIT 1`).bind(bookingId).first<Record<string,unknown>>();
    const recipient=usableNotificationEmail(row?.email);
    if(!row||!recipient)return;
    const date=row.lesson_date instanceof Date?row.lesson_date.toISOString().slice(0,10):String(row.lesson_date).slice(0,10);
    const joinUrl=zoomMeetingJoinUrl(confirmedJoinUrl);
    const text=`Hello ${row.english_name},\n\nYour Zoom request is approved.\nClass: ${row.class_name}\nType: ${row.lesson_type}\nDate: ${date}\nTime (Malaysia): ${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)}\nStatus: Approved\n\nSign in to BrightPath to open your confirmed Zoom meeting.${joinUrl?`\nConfirmed Zoom link: ${joinUrl}`:''}`;
    const escape=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
    await deliverZoomNotification(db,runtime,'approved',bookingId,String(row.account_id),recipient,{subject:'BrightPath — Zoom request approved',text,html:`<h1>Zoom request approved</h1><p>${escape(text).replace(/\n/g,'<br>')}</p>`});
  } catch { console.error('brightpath_zoom_approval_notification',{requestId:bookingId,outcome:'UNCONFIRMED'}); }
}
