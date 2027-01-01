import { getDb, requireUser } from "@/lib/server-auth";
import { env } from "cloudflare:workers";
import { id } from "@/lib/app-api/request-values";

export async function loadActiveClassRoster(
  db: ReturnType<typeof getDb>,
  user: Awaited<ReturnType<typeof requireUser>>,
  classId?: string,
) {
  return db
    .prepare(
      `SELECT e.class_id, e.student_id, e.status AS enrolment_status, e.enrolled_at, e.ended_at,
      st.status AS student_status, st.english_full_name, st.preferred_name, st.level
      FROM enrolments e
      JOIN students st ON st.id=e.student_id
      JOIN classes c ON c.id=e.class_id
      WHERE e.status='ACTIVE' AND st.status='ACTIVE'
      AND (? IS NULL OR e.class_id=?)
      AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
      ORDER BY st.english_full_name`,
    )
    .bind(classId ?? null, classId ?? null, user.role, user.teacherId, user.teacherId)
    .all<Record<string, unknown>>();
}

export function loadAuthorizedOccurrenceRoster(db: ReturnType<typeof getDb>, classId: string) {
  return db.prepare(`SELECT e.class_id,e.student_id,e.status AS enrolment_status,e.enrolled_at,e.ended_at,
    st.status AS student_status,st.english_full_name,st.preferred_name,st.level
    FROM enrolments e JOIN students st ON st.id=e.student_id
    WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE'
    ORDER BY st.english_full_name`).bind(classId).all<Record<string, unknown>>();
}

const sessionRosterSql = `SELECT s.id AS session_id, s.class_id, s.lesson_note,
  (SELECT q.manual_activated_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS manual_activated_at,
  (SELECT q.manual_cutoff_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS manual_cutoff_at,
  (SELECT q.qr_expires_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_expires_at,
  (SELECT CASE WHEN EXISTS(SELECT 1 FROM audit_logs qd JOIN lesson_instances qli ON qli.id=s.lesson_instance_id WHERE qd.id='qr-deactivated:'||q.lesson_instance_id||':'||CAST(qli.qr_revision AS TEXT)) THEN 1 ELSE 0 END FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_deactivated,
  st.id AS student_id, st.english_full_name,
  CASE WHEN ar.status='LEAVE' THEN 'ABSENT' WHEN ar.status='LATE' THEN 'PRESENT' ELSE ar.status END AS attendance_status, ar.status AS raw_status, ar.method, ar.check_in_time,
  EXISTS(SELECT 1 FROM audit_logs correction WHERE correction.entity_id=ar.id
    AND correction.entity_type='ATTENDANCE_RECORD' AND correction.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected
  FROM attendance_sessions s
  JOIN classes c ON c.id=s.class_id AND c.status='ACTIVE'
  LEFT JOIN enrolments e ON e.class_id=s.class_id AND e.status='ACTIVE'
  LEFT JOIN students st ON st.id=e.student_id AND st.status='ACTIVE'
  LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id AND ar.student_id=st.id
  WHERE s.id=? AND s.status='OPEN'
  AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers operator_team WHERE operator_team.class_id=c.id AND operator_team.teacher_id=?) OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
  ORDER BY st.english_full_name`;

export function sessionRosterStatement(db: ReturnType<typeof getDb>, user: Awaited<ReturnType<typeof requireUser>>, sessionId: string) {
  return db.prepare(sessionRosterSql).bind(sessionId, user.role, user.teacherId, user.teacherId, user.teacherId);
}

export function projectSessionRoster(rows: Record<string, unknown>[]) {
  return rows.filter((row) => row.student_id).map((row) => ({
    id: row.student_id,
    english_full_name: row.english_full_name,
    status: row.attendance_status ?? "PENDING",
    method: row.method ?? null,
    check_in_time: row.check_in_time ?? null,
    manually_corrected: row.manually_corrected ?? 0,
  }));
}

export function attendanceCorrectionAudit(db: ReturnType<typeof getDb>, user: Awaited<ReturnType<typeof requireUser>>, sessionId: string, studentId: string, status: string, recordConfirmation = false) {
  // Keep QR method/time immutable for provenance and the existing QR counters.
  // The audit row records the later correction in the same transaction as the status write.
  // Live marks also record the first Teacher confirmation of an unchanged QR status; History sends every row, so it does not.
  const confirmation = recordConfirmation ? ` OR NOT EXISTS(SELECT 1 FROM audit_logs prior WHERE prior.entity_id=ar.id
      AND prior.entity_type='ATTENDANCE_RECORD' AND prior.action='ATTENDANCE_MANUAL_CORRECTION')` : "";
  return db.prepare(`INSERT INTO audit_logs (id,account_id,action,entity_type,entity_id,metadata)
    SELECT ?,?,'ATTENDANCE_MANUAL_CORRECTION','ATTENDANCE_RECORD',ar.id,?
    FROM attendance_records ar JOIN attendance_sessions ats ON ats.id=ar.attendance_session_id
    JOIN classes c ON c.id=ats.class_id
    WHERE ats.id=? AND ar.student_id=? AND ar.method='QR' AND (ar.status!=?${confirmation})
      AND (ats.status='CLOSED' OR (ats.status='OPEN' AND c.status='ACTIVE'
        AND EXISTS(SELECT 1 FROM enrolments e JOIN students st ON st.id=e.student_id
          WHERE e.class_id=ats.class_id AND e.student_id=ar.student_id AND e.status='ACTIVE' AND st.status='ACTIVE')))
      AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
        OR EXISTS(SELECT 1 FROM class_teachers ct2 WHERE ct2.class_id=c.id AND ct2.teacher_id=?))`)
    .bind(id(), user.id, JSON.stringify({ sessionId, studentId, status }), sessionId, studentId, status, user.role, user.teacherId, user.teacherId, user.teacherId);
}

export function closedAttendanceProjection(db: ReturnType<typeof getDb>, sessionId: string) {
  return [
    db.prepare(`SELECT s.id, s.class_id, s.lesson_instance_id, s.teacher_id, s.status, s.lesson_note, s.closed_at,
      li.id AS occurrence_id, li.status AS lesson_status, li.class_slot_id, li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name, t.english_name AS teacher_name,
      SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present_count,
      SUM(CASE WHEN ar.status IN ('ABSENT','LEAVE') THEN 1 ELSE 0 END) AS absent_count,
      SUM(CASE WHEN ar.status='LEAVE' THEN 1 ELSE 0 END) AS leave_count,
      SUM(CASE WHEN ar.status='LATE' THEN 1 ELSE 0 END) AS late_count,
      COUNT(ar.id) AS total_count
      FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id
      JOIN classes c ON c.id=s.class_id LEFT JOIN teachers t ON t.id=s.teacher_id
      LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id
      WHERE s.id=? GROUP BY s.id,li.id,c.id,t.id`).bind(sessionId),
    db.prepare(`SELECT ar.id,ar.attendance_session_id AS session_id,ar.student_id,ar.student_name_snapshot AS student_name,
      CASE WHEN ar.status='LEAVE' THEN 'ABSENT' WHEN ar.status='LATE' THEN 'PRESENT' ELSE ar.status END AS status,ar.status AS raw_status,ar.method,ar.check_in_time,ar.updated_at,s.class_id,s.teacher_id,s.lesson_note,
      li.id AS occurrence_id,li.lesson_date,li.start_time,li.end_time,li.type,li.status AS lesson_status,c.name AS class_name,t.english_name AS teacher_name,
      EXISTS(SELECT 1 FROM audit_logs correction WHERE correction.entity_id=ar.id
        AND correction.entity_type='ATTENDANCE_RECORD' AND correction.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected
      FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id
      JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
      LEFT JOIN teachers t ON t.id=s.teacher_id
      WHERE ar.attendance_session_id=? ORDER BY ar.student_name_snapshot`).bind(sessionId),
  ];
}

export async function classDeletionMemberships(snapshot: Record<string, unknown>) {
  const students = [...new Set(((snapshot.enrolments ?? []) as Record<string,unknown>[]).map(row => String(row.student_id)))];
  if (!students.length) return [];
  const selector = typeof env !== "undefined" && env.BRIGHTPATH_DATABASE === "postgres" ? "SELECT jsonb_array_elements_text(CAST(? AS jsonb))" : "SELECT value FROM json_each(?)";
  const rows = await getDb().prepare(`SELECT s.id,GROUP_CONCAT(DISTINCT c.name) AS classes,
    (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=s.id AND ae.status='ACTIVE') AS active_enrolment_count,
    (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=s.id) AS total_enrolment_count
    FROM students s LEFT JOIN enrolments e ON e.student_id=s.id AND e.status='ACTIVE'
    LEFT JOIN classes c ON c.id=e.class_id AND c.status='ACTIVE'
    WHERE s.id IN (${selector}) GROUP BY s.id`).bind(JSON.stringify(students)).all<Record<string,unknown>>();
  return rows.results;
}