import { getDb, requireUser } from "@/lib/server-auth";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";
import { id } from "@/lib/app-api/request-values";

export function deriveClassWeekday(startDate: string) {
  return weekdayFromCalendarDate(startDate);
}

export function operationAudit(db: ReturnType<typeof getDb>, user: Awaited<ReturnType<typeof requireUser>>, action: string, entityId: string, metadata: Record<string, unknown>) {
  return db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES(?,?,?,'LESSON_INSTANCE',?,?)")
    .bind(id(),user.id,action,entityId,JSON.stringify({...metadata,operatorTeacherId:user.teacherId ?? null}));
}

export async function ensureClassAccess(user: Awaited<ReturnType<typeof requireUser>>, classId: string) {
  const row = await getDb().prepare(`SELECT * FROM classes c WHERE c.id = ? AND c.status = 'ACTIVE'
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)) LIMIT 1`)
    .bind(classId, user.role, user.teacherId, user.teacherId, user.teacherId).first<Record<string, unknown>>();
  if (!row) throw new Response(JSON.stringify({ error: "Class not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  return row;
}

export async function ensureLessonAttendanceAccess(user: Awaited<ReturnType<typeof requireUser>>, lessonInstanceId: string) {
  const row = await getDb().prepare(`SELECT li.*, c.teacher_id AS class_teacher_id, c.name AS class_name, c.subject AS class_subject
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    WHERE li.id=? AND c.status='ACTIVE' LIMIT 1`).bind(lessonInstanceId).first<Record<string, unknown>>();
  if (!row) {
    throw new Response(JSON.stringify({ error: "Lesson not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  await ensureClassAccess(user, String(row.class_id));
  return row;
}

/** The access checks of a lesson action, run together. A Teacher also needs every named lesson. */
export async function lessonActionAuthorized(user: Awaited<ReturnType<typeof requireUser>>, classId: string, lessonIds: unknown[]) {
  const lessons = user.role === "TEACHER" ? lessonIds.filter(Boolean).map(String) : [];
  try {
    await Promise.all([ensureClassAccess(user, classId), ...lessons.map(lessonId => ensureLessonAttendanceAccess(user, lessonId))]);
    return true;
  } catch { return false; }
}

export async function ensureClassLifecycleAccess(user: Awaited<ReturnType<typeof requireUser>>, classId: string) {
  const row = await getDb().prepare(`SELECT * FROM classes c WHERE c.id=? AND c.status IN ('ACTIVE','REMOVED','ARCHIVED')
    AND NOT EXISTS (SELECT 1 FROM recovery_snapshots r WHERE r.entity_type='CLASS' AND r.entity_id=c.id
      AND r.snapshot_version=3 AND r.restore_status IN ('AVAILABLE','RESTORING') AND c.status='ARCHIVED')
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)) LIMIT 1`)
    .bind(classId,user.role,user.teacherId,user.teacherId).first<Record<string, unknown>>();
  if (!row) {
    throw new Response(JSON.stringify({ error: "Class not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  return row;
}

export async function ensureStudentAccess(user: Awaited<ReturnType<typeof requireUser>>, studentId: string) {
  const row = await getDb()
    .prepare(
      `SELECT s.id, s.status FROM students s
    WHERE s.id=? LIMIT 1`,
    )
    .bind(studentId)
    .first<Record<string, unknown>>();
  if (!row) throw new Response(JSON.stringify({ error: "Student not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  return row;
}

export function studentMembershipStatement(db: ReturnType<typeof getDb>, studentId: string) {
  return db.prepare(`SELECT st.id, GROUP_CONCAT(DISTINCT c.name) AS classes,
    (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=st.id AND ae.status='ACTIVE') AS active_enrolment_count
    FROM students st LEFT JOIN enrolments e ON e.student_id=st.id AND e.status='ACTIVE'
    LEFT JOIN classes c ON c.id=e.class_id AND c.status='ACTIVE' WHERE st.id=? GROUP BY st.id`).bind(studentId);
}