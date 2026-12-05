import { getDb, type AppUser } from '@/lib/server-auth';
import { authorizedQrLesson, issueLessonQr, qrLessonEligible, qrWindow, qrIdentityLessonSql, qrPolicyTeacherSql } from '@/lib/lesson-qr';
import { malaysiaLessonWindow } from '@/lib/lesson-time';

export async function startDownloadQr(user:AppUser,occurrenceId:string) {
  let row=await authorizedQrLesson(user,occurrenceId);
  const reject=()=>{throw new Response(JSON.stringify({error:'This lesson changed or is unavailable for Start QR. Refresh the lesson list.'}),{status:409,headers:{'content-type':'application/json'}});};
  if(!qrLessonEligible(row)||!qrWindow(row).downloadable||row.qr_deactivated)return reject();
  row=await issueLessonQr(user,occurrenceId);
  const now=new Date().toISOString();const nowMs=new Date(now).getTime();
  const scheduled=malaysiaLessonWindow(String(row.lesson_date),String(row.start_time),String(row.end_time));
  const early=nowMs<scheduled.start.getTime();
  // Early activation changes only the opening time; retain the scheduled cutoff
  // (and any already persisted bound on an existing activation).
  const cutoff=new Date(qrWindow(row).cutoff).toISOString();
  const db=getDb();const sessionId=crypto.randomUUID();
  // Match existing operational Class-team rights, plus this exact Substitute.
  const permission=`(?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR li.substitute_teacher_id=?)`;
  await db.batch([
    db.prepare('SELECT id FROM classes WHERE id=? /* qr-lock */').bind(row.class_id),
    db.prepare('SELECT id FROM lesson_instances WHERE id IN (?,?) ORDER BY id /* attendance-lock */').bind(row.qr_identity_id,row.id),
    db.prepare('UPDATE lesson_qr_credentials SET lock_version=lock_version+1 WHERE lesson_instance_id=?').bind(row.qr_identity_id),
    db.prepare(`INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,expires_at)
      SELECT ?,li.id,li.class_id,${qrPolicyTeacherSql},?,?,'OPEN',? FROM lesson_instances li JOIN classes c ON c.id=li.class_id
      JOIN lesson_qr_credentials q ON COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=li.id
      WHERE li.id=? AND li.status='ACTIVE' AND c.status='ACTIVE' AND li.qr_revision=? AND li.lesson_date=? AND li.start_time=? AND li.end_time=?
      AND NOT EXISTS(SELECT 1 FROM audit_logs qd WHERE qd.id='qr-deactivated:'||q.lesson_instance_id||':'||CAST(li.qr_revision AS TEXT))
      AND q.revoked=0 AND q.revision=li.qr_revision AND q.token_hash=? AND (${qrIdentityLessonSql})=q.lesson_instance_id AND ${permission}
      AND ? > strftime('%Y-%m-%dT%H:%M:%fZ','now') /* qr-clock */
      ON CONFLICT(lesson_instance_id) DO NOTHING`)
      .bind(sessionId,row.token_hash,row.access_code,cutoff,row.id,row.qr_revision,row.lesson_date,row.start_time,row.end_time,row.token_hash,
        user.role,user.teacherId,user.teacherId,user.teacherId,cutoff),
    db.prepare(`UPDATE lesson_qr_credentials SET manual_activated_at=?,manual_cutoff_at=? WHERE lesson_instance_id=?
      AND manual_activated_at IS NULL AND ?=1 AND EXISTS(SELECT 1 FROM attendance_sessions WHERE id=? AND status='OPEN')`)
      .bind(now,cutoff,row.qr_identity_id,early?1:0,sessionId),
    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
      SELECT ?,?,'QR_MANUALLY_ACTIVATED','ATTENDANCE_SESSION',?,? WHERE EXISTS(SELECT 1 FROM attendance_sessions WHERE id=?)`)
      .bind(crypto.randomUUID(),user.id,sessionId,JSON.stringify({occurrenceId:row.id,qrIdentityId:row.qr_identity_id,operatorTeacherId:user.teacherId??null,activatedAt:now,cutoff,early}),sessionId),
  ]);
  const current=await authorizedQrLesson(user,occurrenceId);
  if(!qrLessonEligible(current)||current.revoked||current.credential_revision!==current.qr_revision||current.qr_deactivated||current.session_status!=='OPEN'||!qrWindow(current).active)return reject();
  return {id:current.id,status:'OPEN',sessionId:current.session_id,url:`/qr?token=${encodeURIComponent(String(current.access_code))}`};
}
