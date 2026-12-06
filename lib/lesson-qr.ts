import { getDb, randomToken, sha256, type AppUser } from "@/lib/server-auth";
import { qrWindow } from "@/lib/lesson-qr-window";
export { qrWindow } from "@/lib/lesson-qr-window";

export const QR_DURATIONS = [0, 5, 10, 15, 20, 30] as const;
// The selected/scheduled teacher owns the policy, never the teacher who happens
// to download/open it. An exact legacy Substitute takes precedence.
export const qrPolicyTeacherSql = `COALESCE(
 (SELECT id FROM teachers WHERE id=li.substitute_teacher_id AND status='ACTIVE'),
 (SELECT id FROM teachers WHERE id=li.teacher_id AND status='ACTIVE'),
 (SELECT id FROM teachers WHERE id=c.teacher_id AND status='ACTIVE'),
 (SELECT ct.teacher_id FROM class_teachers ct JOIN teachers pt ON pt.id=ct.teacher_id AND pt.status='ACTIVE' WHERE ct.class_id=c.id ORDER BY ct.created_at,ct.teacher_id LIMIT 1))`;
// QR lifecycle (see docs/qa/qr-workflow/README.md): Deactivate pauses check-in for the exact credential revision
// without touching the token, expiry, revision or Attendance. The pause is the audit_logs row
// 'qr-deactivated:<identity>:<qr_revision>', so a Reset or any material change (revision bump) supersedes it.
// Identity follows the exact Regular source; schedule, policy and Attendance
// always follow li (the effective occurrence). Ambiguous/broken links fail closed.
export const qrIdentityLessonSql = `CASE WHEN li.type='REPLACEMENT' THEN
 (SELECT original.id FROM lesson_instances original WHERE original.id=li.replaces_lesson_id
  AND original.type='REGULAR' AND original.class_id=li.class_id AND original.status='REPLACED'
  AND COALESCE(original.class_slot_id,'')=COALESCE(li.class_slot_id,'')
  AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=original.id)
  AND (SELECT COUNT(*) FROM lesson_instances competing WHERE competing.replaces_lesson_id=original.id AND competing.status!='CANCELLED')=1)
 ELSE CASE WHEN NOT EXISTS(SELECT 1 FROM lesson_instances replacement WHERE replacement.replaces_lesson_id=li.id AND replacement.status!='CANCELLED') THEN li.id END END`;
export const qrLessonSql = `SELECT li.*,c.name AS class_name,c.subject,c.status AS class_status,
 ${qrIdentityLessonSql} AS qr_identity_id,
 ${qrPolicyTeacherSql} AS policy_teacher_id,
 t.english_name AS teacher_name,COALESCE(t.qr_expiry_minutes,0) AS configured_minutes,
 s.id AS session_id,s.status AS session_status,s.all_marked_at,s.qr_access_code AS session_access_code,
 COALESCE(q.active_lesson_instance_id,q.lesson_instance_id) AS qr_active_lesson_id,
 q.manual_activated_at,q.manual_cutoff_at,q.token_hash,q.access_code,q.revision AS credential_revision,q.revoked,q.first_check_in_at,q.duration_minutes,q.qr_expires_at,
 CASE WHEN EXISTS(SELECT 1 FROM audit_logs qd WHERE qd.id='qr-deactivated:'||q.lesson_instance_id||':'||CAST(li.qr_revision AS TEXT)) THEN 1 ELSE 0 END AS qr_deactivated
 FROM lesson_instances li JOIN classes c ON c.id=li.class_id
 LEFT JOIN teachers t ON t.id=${qrPolicyTeacherSql}
 LEFT JOIN attendance_sessions s ON s.lesson_instance_id=li.id
 LEFT JOIN lesson_qr_credentials q ON q.lesson_instance_id=(${qrIdentityLessonSql})`;

export async function authorizedQrLesson(user: AppUser, occurrenceId: string) {
  const row = await getDb().prepare(`${qrLessonSql} WHERE li.id=? AND c.status='ACTIVE'
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR li.substitute_teacher_id=?)`)
    .bind(occurrenceId,user.role,user.teacherId,user.teacherId,user.teacherId).first<Record<string,unknown>>();
  if (!row) throw new Response(JSON.stringify({error:"Lesson not found or access denied."}),{status:403,headers:{"content-type":"application/json"}});
  return row;
}

export function qrLessonEligible(row: Record<string, unknown>) {
  return !!row.qr_identity_id && row.status === "ACTIVE" && row.class_status === "ACTIVE" && !["CLOSED","VOID"].includes(String(row.session_status));
}

export async function issueLessonQr(user: AppUser, occurrenceId: string) {
  const row = await authorizedQrLesson(user, occurrenceId);
  if (!qrLessonEligible(row) || !qrWindow(row).downloadable) throw new Error("This lesson is unavailable for QR download.");
  if (row.qr_deactivated) throw new Error("This QR is deactivated. Activate QR first.");
  await (await prepareLessonQrIssuance(user,row)).run();
  const issued = await authorizedQrLesson(user, occurrenceId);
  if (!qrLessonEligible(issued) || !qrWindow(issued).downloadable || issued.revoked || issued.qr_active_lesson_id !== issued.id || issued.credential_revision !== issued.qr_revision || !issued.access_code) throw new Error("This lesson changed. Refresh and select it again.");
  return issued;
}

export async function prepareLessonQrIssuance(user:AppUser,row:Record<string,unknown>) {
  // Moving the identity to a linked Replacement preserves the original printed
  // token. Revision changes on the same target retain the existing rotation rule.
  const token = row.access_code && row.qr_active_lesson_id !== row.id && !row.revoked
    ? String(row.access_code) : !row.access_code && row.session_access_code ? String(row.session_access_code) : randomToken();
  return getDb().prepare(`INSERT INTO lesson_qr_credentials(lesson_instance_id,active_lesson_instance_id,token_hash,access_code,revision)
    SELECT (${qrIdentityLessonSql}),li.id,?,?,li.qr_revision FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    WHERE li.id=? AND li.qr_revision=? AND li.status='ACTIVE' AND c.status='ACTIVE' AND (${qrIdentityLessonSql})=?
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR li.substitute_teacher_id=?)
    ON CONFLICT(lesson_instance_id) DO UPDATE SET
      token_hash=CASE WHEN COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id)<>excluded.active_lesson_instance_id AND lesson_qr_credentials.revoked=0 THEN lesson_qr_credentials.token_hash ELSE excluded.token_hash END,
      access_code=CASE WHEN COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id)<>excluded.active_lesson_instance_id AND lesson_qr_credentials.revoked=0 THEN lesson_qr_credentials.access_code ELSE excluded.access_code END,
      manual_activated_at=CASE WHEN COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id)=excluded.active_lesson_instance_id THEN lesson_qr_credentials.manual_activated_at END,
      manual_cutoff_at=CASE WHEN COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id)=excluded.active_lesson_instance_id THEN lesson_qr_credentials.manual_cutoff_at END,
      active_lesson_instance_id=excluded.active_lesson_instance_id,revision=excluded.revision,revoked=0
    WHERE (COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id)=excluded.active_lesson_instance_id
      AND (lesson_qr_credentials.revoked=1 OR lesson_qr_credentials.revision<>excluded.revision))
    OR (COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id)<>excluded.active_lesson_instance_id
      AND lesson_qr_credentials.first_check_in_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id)))`)
    .bind(await sha256(token),token,String(row.id),row.qr_revision,row.qr_identity_id,user.role,user.teacherId,user.teacherId,user.teacherId);
}

export async function findQrLesson(token: string) {
  if (!token || token.length > 256) return null;
  const hash=await sha256(token);
  const load=()=>getDb().prepare(`${qrLessonSql} WHERE q.token_hash=? AND li.id=(
    SELECT CASE WHEN original.status='REPLACED' THEN
      (SELECT replacement.id FROM lesson_instances replacement WHERE replacement.replaces_lesson_id=original.id AND replacement.status!='CANCELLED'
       AND (SELECT COUNT(*) FROM lesson_instances competing WHERE competing.replaces_lesson_id=original.id AND competing.status!='CANCELLED')=1)
    ELSE original.id END FROM lesson_instances original WHERE original.id=q.lesson_instance_id)`)
    .bind(hash).first<Record<string,unknown>>();
  let row=await load();
  if(row && row.qr_active_lesson_id!==row.id && !row.revoked && qrLessonEligible(row)) {
    // A printed Regular QR follows its exact Replacement automatically. Routing
    // alone does not open Attendance or start/reset the countdown. Once any
    // Attendance exists for the previous target it can never be reassigned.
    await qrTargetAlignmentStatement(getDb(),row,hash).run();
    row=await load();
  }
  return row;
}

export function qrTargetAlignmentStatement(db: ReturnType<typeof getDb>, row: Record<string,unknown>, hash: string) {
  return db.prepare(`UPDATE lesson_qr_credentials SET manual_activated_at=NULL,manual_cutoff_at=NULL,active_lesson_instance_id=?,revision=?
      WHERE lesson_instance_id=? AND token_hash=? AND revoked=0 AND first_check_in_at IS NULL
      AND COALESCE(active_lesson_instance_id,lesson_instance_id)=?
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id))
      AND EXISTS(SELECT 1 FROM lesson_instances li WHERE li.id=? AND li.qr_revision=? AND li.status='ACTIVE' AND (${qrIdentityLessonSql})=lesson_qr_credentials.lesson_instance_id)`)
      .bind(row.id,row.qr_revision,row.qr_identity_id,hash,row.qr_active_lesson_id,row.id,row.qr_revision);
}
