import type { ApplicationDatabase } from "@/lib/database";
type User = { role: string; teacherId: string | null };

/** Authoritative summaries for sessions the receiver already knows; read-only. */
export async function sharedSessionProjection(db: ApplicationDatabase, user: User, ids: unknown, postgres: boolean) {
  if (!["MAIN_ADMIN", "TEACHER"].includes(user.role)) return { status: 403, body: { error: "Attendance access denied." } };
  if (!Array.isArray(ids) || !ids.length || ids.length > 64 || ids.some(id => typeof id !== "string" || !id.trim() || id.length > 200)) return { status: 400, body: { error: "Select 1 to 64 valid session IDs." } };
  const selected = [...new Set(ids.map(id => id.trim()))];
  const selection = postgres ? "SELECT jsonb_array_elements_text(CAST(? AS jsonb))" : "SELECT value FROM json_each(?)";
  const access = `NOT EXISTS(SELECT 1 FROM recovery_snapshots r WHERE r.entity_type='CLASS' AND r.entity_id=c.id AND r.snapshot_version=3 AND r.restore_status IN ('AVAILABLE','RESTORING') AND c.status='ARCHIVED') AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))`;
  const values = [JSON.stringify(selected), user.role, user.teacherId, user.teacherId];
  const sessions = await db.prepare(`SELECT s.id,s.class_id,s.lesson_instance_id,s.teacher_id,s.status,s.lesson_note,s.closed_at,COALESCE((SELECT q.access_code FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id AND q.revoked=0),s.qr_access_code) AS qr_access_code,
    (SELECT q.qr_expires_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_expires_at,
    li.id AS occurrence_id,li.status AS lesson_status,li.class_slot_id,li.type,li.lesson_date,li.start_time,li.end_time,c.name AS class_name,t.english_name AS teacher_name,
    (SELECT COUNT(*) FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=s.class_id AND e.status='ACTIVE' AND st.status='ACTIVE') AS roster_count,
    COUNT(ar.id) AS total_count,SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present_count,
    SUM(CASE WHEN ar.status IN ('ABSENT','LEAVE') THEN 1 ELSE 0 END) AS absent_count,SUM(CASE WHEN ar.status='LEAVE' THEN 1 ELSE 0 END) AS leave_count,SUM(CASE WHEN ar.status='LATE' THEN 1 ELSE 0 END) AS late_count
    FROM attendance_sessions s JOIN classes c ON c.id=s.class_id JOIN lesson_instances li ON li.id=s.lesson_instance_id
    LEFT JOIN teachers t ON t.id=s.teacher_id LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id
    WHERE s.id IN (${selection}) AND (c.status='ACTIVE' OR s.status='CLOSED') AND ${access}
    GROUP BY s.id,li.id,c.id,t.id`).bind(...values).all();
  const closedIds = sessions.results.filter(row => row.status === "CLOSED").map(row => String(row.id));
  let records: Record<string, unknown>[] = [];
  let attendanceRate: number | null | undefined;
  if (closedIds.length) {
    const results = await db.batch([
      db.prepare(`SELECT ar.id,ar.attendance_session_id AS session_id,ar.student_id,ar.student_name_snapshot AS student_name,
        CASE WHEN ar.status='LEAVE' THEN 'ABSENT' WHEN ar.status='LATE' THEN 'PRESENT' ELSE ar.status END AS status,ar.status AS raw_status,ar.method,ar.check_in_time,ar.updated_at,s.class_id,s.teacher_id,s.lesson_note,
        li.id AS occurrence_id,li.lesson_date,li.start_time,li.end_time,li.type,li.status AS lesson_status,c.name AS class_name,t.english_name AS teacher_name,
        EXISTS(SELECT 1 FROM audit_logs a WHERE a.entity_id=ar.id AND a.entity_type='ATTENDANCE_RECORD' AND a.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected
        FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN classes c ON c.id=s.class_id
        JOIN lesson_instances li ON li.id=s.lesson_instance_id LEFT JOIN teachers t ON t.id=s.teacher_id
        WHERE s.id IN (${selection}) AND s.status='CLOSED' AND ${access} ORDER BY ar.student_name_snapshot`).bind(JSON.stringify(closedIds), user.role, user.teacherId, user.teacherId),
      db.prepare(`SELECT COUNT(*) AS total,SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id WHERE s.status='CLOSED' AND ar.status IN ('PRESENT','LATE','ABSENT','LEAVE') AND li.status NOT IN ('CANCELLED','REPLACED') AND li.lesson_date<=?${user.role === "TEACHER" ? " AND (c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))" : ""}`).bind(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),...(user.role === "TEACHER" ? [user.teacherId,user.teacherId] : [])),
    ]);
    records = results[0].results;
    const summary = results[1].results[0];
    attendanceRate = Number(summary.total) ? Math.round(Number(summary.present) / Number(summary.total) * 100) : null;
  }
  return { status: 200, body: { ok: true, sessions: sessions.results.map(row => ({ ...row, ...(row.status === "CLOSED" ? { qr_access_code: null, qr_available: 0 } : {}) })), records, missingSessionIds: selected.filter(id => !sessions.results.some(row => String(row.id) === id)), ...(attendanceRate !== undefined ? { attendanceRate } : {}) } };
}
