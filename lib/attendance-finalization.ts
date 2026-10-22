import type { ApplicationDatabase } from "@/lib/database";

type Target = { sessionId?: string; lessonId?: string };
export function attendanceSessionLocks(db: ApplicationDatabase, target: Target) {
  const match = "(s.id=? OR s.lesson_instance_id=?)";
  const values = [target.sessionId ?? "", target.lessonId ?? ""];
  return [
    db.prepare(`SELECT id FROM classes WHERE id IN (SELECT s.class_id FROM attendance_sessions s WHERE ${match}) /* qr-lock */`).bind(...values),
    db.prepare(`SELECT id FROM lesson_instances WHERE id IN (SELECT s.lesson_instance_id FROM attendance_sessions s WHERE ${match}) ORDER BY id /* attendance-lock */`).bind(...values),
    db.prepare(`UPDATE attendance_sessions SET status=status WHERE id IN (SELECT s.id FROM attendance_sessions s WHERE ${match}) AND status='OPEN'`).bind(...values),
  ];
}

// Manual, last-mark and scheduled expiry share the exact same atomic transition.
// Callers authorize manual actions; automatic work may only close ACTIVE lessons.
export function finalizeAttendanceStatements(db: ApplicationDatabase, options: Target & { automatic?: boolean; cutoff?: string; note?: string | null; preserveSavedNote?: boolean; authority?: {role:string;teacherId?:string|null}; schedule?: Record<string,unknown> }) {
  const marked = `EXISTS(SELECT 1 FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=s.class_id AND e.status='ACTIVE' AND st.status='ACTIVE')
    AND NOT EXISTS(SELECT 1 FROM enrolments e JOIN students st ON st.id=e.student_id
      LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id AND ar.student_id=st.id
      WHERE e.class_id=s.class_id AND e.status='ACTIVE' AND st.status='ACTIVE' AND (ar.status IS NULL OR ar.status NOT IN ('PRESENT','ABSENT')))`;
  const clock = "strftime('%Y-%m-%dT%H:%M:%fZ','now') /* qr-clock */";
  const guard = `SELECT s.id FROM attendance_sessions s JOIN classes c ON c.id=s.class_id JOIN lesson_instances li ON li.id=s.lesson_instance_id
    WHERE (s.id=? OR s.lesson_instance_id=?) AND s.status='OPEN' AND c.status='ACTIVE' AND li.status='ACTIVE'
    AND (?=0 OR (li.lesson_date=? AND li.start_time=? AND li.end_time=?))
    AND (?='SYSTEM' OR ?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
    AND (?=0 OR ?<=${clock} OR EXISTS(SELECT 1 FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=li.id AND (q.qr_expires_at<=${clock} OR q.manual_cutoff_at<=${clock})) OR (${marked}))`;
  const values = [options.sessionId ?? "", options.lessonId ?? "", options.schedule ? 1 : 0, options.schedule?.lesson_date ?? null, options.schedule?.start_time ?? null, options.schedule?.end_time ?? null, options.authority?.role ?? "SYSTEM", options.authority?.role ?? "SYSTEM", options.authority?.teacherId ?? null, options.authority?.teacherId ?? null, options.automatic ? 1 : 0, options.cutoff ?? null];
  return [
    ...attendanceSessionLocks(db, options),
    db.prepare(`INSERT INTO attendance_records (id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)
      SELECT lower(hex(randomblob(16))),s.id,st.id,s.class_id,st.english_full_name,'ABSENT','FINALIZED'
      FROM attendance_sessions s JOIN enrolments e ON e.class_id=s.class_id AND e.status='ACTIVE' JOIN students st ON st.id=e.student_id AND st.status='ACTIVE'
      WHERE s.id IN (${guard}) ON CONFLICT(attendance_session_id,student_id) DO NOTHING`).bind(...values),
    db.prepare(`UPDATE attendance_records SET status='ABSENT',method=COALESCE(method,'FINALIZED'),updated_at=CURRENT_TIMESTAMP
      WHERE status='PENDING' AND attendance_session_id IN (${guard})`).bind(...values),
    db.prepare(`UPDATE lesson_instances SET status='COMPLETED',updated_at=CURRENT_TIMESTAMP
      WHERE id IN (SELECT s.lesson_instance_id FROM attendance_sessions s WHERE s.id IN (${guard}))`).bind(...values),
    db.prepare(`UPDATE attendance_sessions SET lesson_note=CASE WHEN ?=1 THEN lesson_note WHEN ?=1 AND LENGTH(TRIM(COALESCE(lesson_note,'')))>0 THEN lesson_note ELSE ? END,
      status='CLOSED',closed_at=CURRENT_TIMESTAMP WHERE id IN (${guard.replace("li.status='ACTIVE'", "li.status IN ('ACTIVE','COMPLETED')")})`)
      .bind(options.note === undefined ? 1 : 0, options.preserveSavedNote ? 1 : 0, options.note ?? null, ...values),
  ];
}
