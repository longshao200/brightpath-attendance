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

const conflict = (message: string) => new Response(JSON.stringify({error:message}), {status:409,headers:{'content-type':'application/json'}});
const permission = `(?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR li.substitute_teacher_id=?)`;
const deactivationId = (identity: unknown, revision: unknown) => `qr-deactivated:${String(identity)}:${String(revision)}`;

/**
 * Deactivate QR: pause check-in for the exact credential revision. The token, original expiry, lesson identity,
 * revision, the OPEN round and every Attendance record are untouched; Reset QR is the only way to replace the QR.
 * The pause row is keyed by the current revision, so a Reset or any material change supersedes it.
 */
export async function deactivateLessonQr(user: AppUser, occurrenceId: string, sessionId?: string) {
  const row = await authorizedQrLesson(user, occurrenceId);
  const db = getDb();
  const reject = () => { throw conflict('This QR changed, closed or expired. Refresh before trying again.'); };
  if (sessionId && row.session_id !== sessionId) return reject();
  if (!qrLessonEligible(row) || !row.access_code || row.revoked || row.qr_active_lesson_id !== row.id || row.credential_revision !== row.qr_revision || !qrWindow(row).downloadable) return reject();
  if (row.qr_deactivated) return {ok:true,deactivated:true,unchanged:true,occurrenceId};
  const id = deactivationId(row.qr_identity_id, row.qr_revision);
  const clock = "strftime('%Y-%m-%dT%H:%M:%fZ','now') /* qr-clock */";
  await db.batch([
    // Serializes with check-in and Reset on the credential row.
    db.prepare('UPDATE lesson_qr_credentials SET lock_version=lock_version+1 WHERE lesson_instance_id=?').bind(row.qr_identity_id),
    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
      SELECT ?,?,'QR_DEACTIVATED','LESSON_INSTANCE',li.id,? FROM lesson_instances li JOIN classes c ON c.id=li.class_id
      JOIN lesson_qr_credentials q ON q.lesson_instance_id=? AND COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=li.id
      WHERE li.id=? AND li.status='ACTIVE' AND c.status='ACTIVE' AND li.qr_revision=? AND q.revision=li.qr_revision AND q.revoked=0 AND q.token_hash=?
      AND li.lesson_date=? AND li.start_time=? AND li.end_time=? AND ${permission}
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id AND s.status IN ('CLOSED','VOID'))
      AND (?='' OR EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.id=? AND s.lesson_instance_id=li.id AND s.status='OPEN'))
      AND ?>${clock}
      ON CONFLICT(id) DO NOTHING`)
      .bind(id,user.id,JSON.stringify({occurrenceId,qrIdentityId:row.qr_identity_id,revision:row.qr_revision,sessionId:row.session_id??null,operatorTeacherId:user.teacherId??null}),
        row.qr_identity_id,occurrenceId,row.qr_revision,row.token_hash,row.lesson_date,row.start_time,row.end_time,user.role,user.teacherId,user.teacherId,user.teacherId,
        sessionId??'',sessionId??'',new Date(qrWindow(row).cutoff).toISOString()),
  ]);
  if (!await db.prepare('SELECT id FROM audit_logs WHERE id=?').bind(id).first()) return reject();
  return {ok:true,deactivated:true,occurrenceId};
}

/** Activate QR: remove the pause so the same credential accepts check-in and Download QR again. Expiry is not extended. */
export async function activateLessonQr(user: AppUser, occurrenceId: string) {
  const row = await authorizedQrLesson(user, occurrenceId);
  const db = getDb();
  const reject = () => { throw conflict('This QR changed, closed or expired. Refresh before trying again.'); };
  if (!qrLessonEligible(row) || !row.access_code || row.revoked || row.qr_active_lesson_id !== row.id || row.credential_revision !== row.qr_revision) return reject();
  if (!row.qr_deactivated) return {ok:true,activated:true,unchanged:true,occurrenceId};
  const id = deactivationId(row.qr_identity_id, row.qr_revision), receipt = crypto.randomUUID();
  await db.batch([
    db.prepare('UPDATE lesson_qr_credentials SET lock_version=lock_version+1 WHERE lesson_instance_id=?').bind(row.qr_identity_id),
    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
      SELECT ?,?,'QR_ACTIVATED','LESSON_INSTANCE',li.id,? FROM lesson_instances li JOIN classes c ON c.id=li.class_id
      WHERE li.id=? AND li.status='ACTIVE' AND c.status='ACTIVE' AND li.qr_revision=? AND ${permission}
      AND EXISTS(SELECT 1 FROM audit_logs d WHERE d.id=?)
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id AND s.status IN ('CLOSED','VOID'))`)
      .bind(receipt,user.id,JSON.stringify({occurrenceId,qrIdentityId:row.qr_identity_id,revision:row.qr_revision,operatorTeacherId:user.teacherId??null}),
        occurrenceId,row.qr_revision,user.role,user.teacherId,user.teacherId,user.teacherId,id),
    db.prepare("DELETE FROM audit_logs WHERE id=? AND EXISTS(SELECT 1 FROM audit_logs WHERE id=?)").bind(id,receipt),
  ]);
  if (await db.prepare('SELECT id FROM audit_logs WHERE id=?').bind(id).first()) return reject();
  return {ok:true,activated:true,occurrenceId};
}
