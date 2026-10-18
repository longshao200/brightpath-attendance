import { getDb, randomToken, sha256, type AppUser } from "@/lib/server-auth";
import { qrWindow } from "@/lib/lesson-qr-window";
export { qrWindow } from "@/lib/lesson-qr-window";

export const QR_DURATIONS = [5, 10, 15, 20, 30] as const;
// The selected/scheduled teacher owns the policy, never the teacher who happens
// to download/open it. An exact legacy Substitute takes precedence.
export const qrPolicyTeacherSql = `COALESCE(
 (SELECT id FROM teachers WHERE id=li.substitute_teacher_id AND status='ACTIVE'),
 (SELECT id FROM teachers WHERE id=li.teacher_id AND status='ACTIVE'),
 (SELECT id FROM teachers WHERE id=c.teacher_id AND status='ACTIVE'),
 (SELECT ct.teacher_id FROM class_teachers ct JOIN teachers pt ON pt.id=ct.teacher_id AND pt.status='ACTIVE' WHERE ct.class_id=c.id ORDER BY ct.created_at,ct.teacher_id LIMIT 1))`;
export const qrLessonSql = `SELECT li.*,c.name AS class_name,c.subject,c.status AS class_status,
 ${qrPolicyTeacherSql} AS policy_teacher_id,
 t.english_name AS teacher_name,COALESCE(t.qr_expiry_minutes,15) AS configured_minutes,
 s.id AS session_id,s.status AS session_status,s.qr_access_code AS session_access_code,
 q.token_hash,q.access_code,q.revision AS credential_revision,q.revoked,q.first_check_in_at,q.duration_minutes,q.qr_expires_at
 FROM lesson_instances li JOIN classes c ON c.id=li.class_id
 LEFT JOIN teachers t ON t.id=${qrPolicyTeacherSql}
 LEFT JOIN attendance_sessions s ON s.lesson_instance_id=li.id
 LEFT JOIN lesson_qr_credentials q ON q.lesson_instance_id=li.id`;

export async function authorizedQrLesson(user: AppUser, occurrenceId: string) {
  const row = await getDb().prepare(`${qrLessonSql} WHERE li.id=? AND c.status='ACTIVE'
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR li.substitute_teacher_id=?)`)
    .bind(occurrenceId,user.role,user.teacherId,user.teacherId,user.teacherId).first<Record<string,unknown>>();
  if (!row) throw new Response(JSON.stringify({error:"Lesson not found or access denied."}),{status:403,headers:{"content-type":"application/json"}});
  return row;
}

export function qrLessonEligible(row: Record<string, unknown>) {
  return row.status === "ACTIVE" && row.class_status === "ACTIVE" && !["CLOSED","VOID"].includes(String(row.session_status));
}

export async function issueLessonQr(user: AppUser, occurrenceId: string) {
  const row = await authorizedQrLesson(user, occurrenceId);
  if (!qrLessonEligible(row) || !qrWindow(row).downloadable) throw new Error("This lesson is unavailable for QR download.");
  await (await prepareLessonQrIssuance(user,row)).run();
  const issued = await authorizedQrLesson(user, occurrenceId);
  if (!qrLessonEligible(issued) || !qrWindow(issued).downloadable || issued.revoked || issued.credential_revision !== issued.qr_revision || !issued.access_code) throw new Error("This lesson changed. Refresh and select it again.");
  return issued;
}

export async function prepareLessonQrIssuance(user:AppUser,row:Record<string,unknown>) {
  const token = !row.access_code && row.session_access_code ? String(row.session_access_code) : randomToken();
  // Concurrent downloads keep the winning credential. Rotation never clears a
  // countdown or extends a previous deadline. No Attendance writes occur here.
  return getDb().prepare(`INSERT INTO lesson_qr_credentials(lesson_instance_id,token_hash,access_code,revision)
    SELECT li.id,?,?,li.qr_revision FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    WHERE li.id=? AND li.qr_revision=? AND li.status='ACTIVE' AND c.status='ACTIVE'
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR li.substitute_teacher_id=?)
    ON CONFLICT(lesson_instance_id) DO UPDATE SET token_hash=excluded.token_hash,access_code=excluded.access_code,revision=excluded.revision,revoked=0
    WHERE lesson_qr_credentials.revoked=1 OR lesson_qr_credentials.revision<>excluded.revision`)
    .bind(await sha256(token),token,String(row.id),row.qr_revision,user.role,user.teacherId,user.teacherId,user.teacherId);
}

export async function findQrLesson(token: string) {
  if (!token || token.length > 256) return null;
  return getDb().prepare(`${qrLessonSql} WHERE q.token_hash=?`)
    .bind(await sha256(token)).first<Record<string,unknown>>();
}
