import { env } from 'cloudflare:workers';
import { getDb, type AppUser } from '@/lib/server-auth';
import { authorizedQrLesson, qrLessonEligible, qrWindow } from '@/lib/lesson-qr';
import { attendanceSessionLocks } from '@/lib/attendance-finalization';

/** Retire only the expected OPEN round; a later round always has a new session ID. */
export async function resetLessonQr(user: AppUser, occurrenceId: string, sessionId: string) {
  const row = await authorizedQrLesson(user, occurrenceId);
  const db = getDb();
  const reject = () => { throw new Response(JSON.stringify({error:'Attendance changed, finalized or expired. Refresh before trying again.'}), {status:409,headers:{'content-type':'application/json'}}); };
  if (!sessionId) return reject();
  if (row.session_id !== sessionId) {
    const previous = await db.prepare("SELECT id FROM audit_logs WHERE action='QR_ROUND_RESET' AND entity_id=?").bind(sessionId).first();
    if (previous) return {ok:true,reset:true,occurrenceId,sessionId};
    return reject();
  }
  if (!qrLessonEligible(row) || row.session_status !== 'OPEN' || !qrWindow(row).active) return reject();
  const receipt = crypto.randomUUID();
  const cutoff = new Date(qrWindow(row).expiry).toISOString();
  const json = env.BRIGHTPATH_DATABASE === 'postgres' ? 'json_build_object' : 'json_object';
  const clock = "strftime('%Y-%m-%dT%H:%M:%fZ','now') /* qr-clock */";
  const accepted = `EXISTS(SELECT 1 FROM audit_logs WHERE id='${receipt}')`;
  await db.batch([
    ...attendanceSessionLocks(db,{sessionId}),
    db.prepare('UPDATE lesson_qr_credentials SET lock_version=lock_version+1 WHERE lesson_instance_id=?').bind(row.qr_identity_id),
    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
      SELECT ?,?,'QR_ROUND_RESET','ATTENDANCE_SESSION',s.id,CAST(${json}('occurrenceId',li.id,'lessonNote',s.lesson_note,'openedAt',s.opened_at,'allMarkedAt',s.all_marked_at) AS TEXT)
      FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
      WHERE s.id=? AND li.id=? AND s.status='OPEN' AND li.status='ACTIVE' AND c.status='ACTIVE'
      AND li.qr_revision=? AND li.lesson_date=? AND li.start_time=? AND li.end_time=?
      AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR li.substitute_teacher_id=?)
      AND NOT EXISTS(SELECT 1 FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=li.id AND (q.qr_expires_at<=${clock} OR q.manual_cutoff_at<=${clock}))
      AND ?>${clock} AND (s.all_marked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',s.all_marked_at,'+5 minutes')>${clock})`)
      .bind(receipt,user.id,sessionId,occurrenceId,row.qr_revision,row.lesson_date,row.start_time,row.end_time,user.role,user.teacherId,user.teacherId,user.teacherId,cutoff),
    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
      SELECT lower(hex(randomblob(16))),?,'QR_ROUND_RESET_MARK','ATTENDANCE_RECORD',ar.id,
      CAST(${json}('sessionId',ar.attendance_session_id,'studentId',ar.student_id,'name',ar.student_name_snapshot,'status',ar.status,'method',ar.method,'checkInTime',ar.check_in_time,'createdAt',ar.created_at,'updatedAt',ar.updated_at) AS TEXT)
      FROM attendance_records ar WHERE ar.attendance_session_id=? AND ${accepted}`).bind(user.id,sessionId),
    db.prepare(`UPDATE lesson_qr_credentials SET revoked=1,first_check_in_at=NULL,duration_minutes=NULL,qr_expires_at=NULL,
      manual_activated_at=COALESCE(manual_activated_at,${clock}),manual_cutoff_at=CASE WHEN qr_expires_at IS NOT NULL AND qr_expires_at<? THEN qr_expires_at ELSE ? END
      WHERE lesson_instance_id=? AND ${accepted}`).bind(cutoff,cutoff,row.qr_identity_id),
    db.prepare(`UPDATE lesson_instances SET qr_revision=qr_revision+1 WHERE id=? AND ${accepted}`).bind(occurrenceId),
    db.prepare(`DELETE FROM attendance_records WHERE attendance_session_id=? AND ${accepted}`).bind(sessionId),
    db.prepare(`DELETE FROM attendance_sessions WHERE id=? AND status='OPEN' AND ${accepted}`).bind(sessionId),
  ]);
  if (!await db.prepare('SELECT id FROM audit_logs WHERE id=?').bind(receipt).first()) return reject();
  return {ok:true,reset:true,occurrenceId,sessionId};
}
