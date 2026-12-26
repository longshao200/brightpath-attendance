import type { ApplicationDatabase, DatabasePreparedStatement } from "./database";

// Main Admin Remove / Restore of a finalized Attendance.
// Remove keeps the whole session and its records in removed_attendance and
// takes them out of attendance_sessions/attendance_records, so the lesson is
// "Attendance Not Recorded" again and can be recorded again. Restore puts the
// saved rows back, unless the lesson has been recorded again since.

type Row = Record<string, unknown>;
export type RemovalOutcome = { id: string; ok: boolean; lessonId?: string; error?: string };

export const MAX_BULK_ATTENDANCE = 100;
const COLUMN = /^[a-z_][a-z0-9_]*$/;

// Fingerprint of a session read before removal. The delete only runs if the
// session is still exactly what was saved (no correction in between).
const FINGERPRINT = `SELECT s.status, COALESCE(s.lesson_note,'') AS note,
  (SELECT COUNT(*) FROM attendance_records r WHERE r.attendance_session_id=s.id) AS record_count,
  COALESCE((SELECT CAST(MAX(r.updated_at) AS TEXT) FROM attendance_records r WHERE r.attendance_session_id=s.id),'') AS last_change
  FROM attendance_sessions s WHERE s.id=?`;
const UNCHANGED = `EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.id=? AND s.status='CLOSED' AND COALESCE(s.lesson_note,'')=?
  AND (SELECT COUNT(*) FROM attendance_records r WHERE r.attendance_session_id=s.id)=?
  AND COALESCE((SELECT CAST(MAX(r.updated_at) AS TEXT) FROM attendance_records r WHERE r.attendance_session_id=s.id),'')=?)`;

export function cleanIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const ids = [...new Set(value.map(item => String(item ?? "").trim()).filter(Boolean))];
  return ids.length && ids.length <= MAX_BULK_ATTENDANCE && ids.every(id => id.length <= 128) ? ids : null;
}

const counts = (records: Row[]) => ({
  present: records.filter(r => r.status === "PRESENT" || r.status === "LATE").length,
  absent: records.filter(r => r.status === "ABSENT" || r.status === "LEAVE").length,
});

async function removeOne(db: ApplicationDatabase, sessionId: string, actorId: string, now: string): Promise<RemovalOutcome> {
  const session = await db.prepare("SELECT * FROM attendance_sessions WHERE id=?").bind(sessionId).first<Row>();
  if (!session || session.status !== "CLOSED") return { id: sessionId, ok: false, error: "Only finalized Attendance can be removed." };
  const records = (await db.prepare("SELECT * FROM attendance_records WHERE attendance_session_id=? ORDER BY id").bind(sessionId).all<Row>()).results;
  const print = await db.prepare(FINGERPRINT).bind(sessionId).first<Row>();
  if (!print) return { id: sessionId, ok: false, error: "Only finalized Attendance can be removed." };
  const guard = [sessionId, String(print.note), Number(print.record_count), String(print.last_change)];
  const { present, absent } = counts(records);
  const lesson = await db.prepare("SELECT status FROM lesson_instances WHERE id=?").bind(session.lesson_instance_id).first<Row>();
  const snapshot = JSON.stringify({ version: 1, lessonStatus: lesson?.status ?? null, session, records });
  const results = await db.batch([
    db.prepare(`INSERT INTO removed_attendance (session_id,lesson_instance_id,class_id,status,present_count,absent_count,snapshot_json,removed_by,removed_at,restored_by,restored_at)
      SELECT ?,?,?,'REMOVED',?,?,?,?,?,NULL,NULL WHERE ${UNCHANGED}
      ON CONFLICT(session_id) DO UPDATE SET status='REMOVED', lesson_instance_id=excluded.lesson_instance_id, class_id=excluded.class_id,
        present_count=excluded.present_count, absent_count=excluded.absent_count, snapshot_json=excluded.snapshot_json,
        removed_by=excluded.removed_by, removed_at=excluded.removed_at, restored_by=NULL, restored_at=NULL`)
      .bind(sessionId, session.lesson_instance_id, session.class_id, present, absent, snapshot, actorId, now, ...guard),
    db.prepare(`DELETE FROM attendance_records WHERE attendance_session_id=? AND ${UNCHANGED}`).bind(sessionId, ...guard),
    db.prepare(`DELETE FROM attendance_sessions WHERE id=? AND status='CLOSED'
      AND EXISTS(SELECT 1 FROM removed_attendance ra WHERE ra.session_id=? AND ra.status='REMOVED' AND ra.removed_at=?)
      AND NOT EXISTS(SELECT 1 FROM attendance_records r WHERE r.attendance_session_id=?)`).bind(sessionId, sessionId, now, sessionId),
    // Finalize marked the lesson COMPLETED. Without its Attendance it is an ended, unrecorded lesson again.
    db.prepare(`UPDATE lesson_instances SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='COMPLETED'
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=?)
      AND EXISTS(SELECT 1 FROM removed_attendance ra WHERE ra.session_id=? AND ra.status='REMOVED' AND ra.removed_at=?)`)
      .bind(session.lesson_instance_id, session.lesson_instance_id, sessionId, now),
    // The QR countdown belongs to the removed round. Kept, it would close the next Start QR at once.
    db.prepare(`UPDATE lesson_qr_credentials SET first_check_in_at=NULL,duration_minutes=NULL,qr_expires_at=NULL,manual_activated_at=NULL,manual_cutoff_at=NULL
      WHERE COALESCE(active_lesson_instance_id,lesson_instance_id)=?
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=?)
      AND EXISTS(SELECT 1 FROM removed_attendance ra WHERE ra.session_id=? AND ra.status='REMOVED' AND ra.removed_at=?)`)
      .bind(session.lesson_instance_id, session.lesson_instance_id, sessionId, now),
  ]);
  if (!results[2]?.meta.changes) return { id: sessionId, ok: false, error: "This Attendance changed while removing. Refresh and try again." };
  return { id: sessionId, ok: true, lessonId: String(session.lesson_instance_id) };
}

function insertRow(db: ApplicationDatabase, table: "attendance_sessions" | "attendance_records", row: Row, guard: string, guardValues: unknown[]): DatabasePreparedStatement {
  const columns = Object.keys(row).filter(name => COLUMN.test(name));
  return db.prepare(`INSERT INTO ${table} (${columns.join(",")}) SELECT ${columns.map(() => "?").join(",")} WHERE ${guard}`)
    .bind(...columns.map(name => row[name] ?? null), ...guardValues);
}

async function restoreOne(db: ApplicationDatabase, sessionId: string, actorId: string, now: string): Promise<RemovalOutcome> {
  const saved = await db.prepare("SELECT * FROM removed_attendance WHERE session_id=? AND status='REMOVED'").bind(sessionId).first<Row>();
  if (!saved) return { id: sessionId, ok: false, error: "This Attendance is not in Removed." };
  let snapshot: { session?: Row; records?: Row[]; lessonStatus?: unknown };
  try { snapshot = JSON.parse(String(saved.snapshot_json)); } catch { return { id: sessionId, ok: false, error: "The saved Attendance cannot be read." }; }
  const session = snapshot.session, records = snapshot.records ?? [];
  if (!session || String(session.id) !== sessionId) return { id: sessionId, ok: false, error: "The saved Attendance cannot be read." };
  const lesson = await db.prepare("SELECT id,status FROM lesson_instances WHERE id=?").bind(saved.lesson_instance_id).first<Row>();
  if (!lesson || ["CANCELLED", "REPLACED"].includes(String(lesson.status))) return { id: sessionId, ok: false, error: "The lesson no longer exists or was cancelled." };
  if (await db.prepare("SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=? LIMIT 1").bind(saved.lesson_instance_id).first()) {
    return { id: sessionId, ok: false, error: "This lesson has been recorded again, so the removed Attendance cannot come back." };
  }
  const studentIds = [...new Set(records.map(r => String(r.student_id)))];
  if (studentIds.length) {
    const found = (await db.prepare(`SELECT id FROM students WHERE id IN (${studentIds.map(() => "?").join(",")})`).bind(...studentIds).all<Row>()).results;
    if (found.length !== studentIds.length) return { id: sessionId, ok: false, error: "A Student in this Attendance was permanently removed." };
  }
  const sessionGuard = `EXISTS(SELECT 1 FROM removed_attendance ra WHERE ra.session_id=? AND ra.status='REMOVED')
    AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=?)`;
  const results = await db.batch([
    insertRow(db, "attendance_sessions", { ...session, status: "CLOSED" }, sessionGuard, [sessionId, saved.lesson_instance_id]),
    ...records.map(record => insertRow(db, "attendance_records", record,
      `EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.id=?) AND EXISTS(SELECT 1 FROM removed_attendance ra WHERE ra.session_id=? AND ra.status='REMOVED')`, [sessionId, sessionId])),
    // Give the lesson back the COMPLETED status Finalize had set.
    ...(snapshot.lessonStatus === "COMPLETED" ? [db.prepare(`UPDATE lesson_instances SET status='COMPLETED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'
      AND EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.id=?) AND EXISTS(SELECT 1 FROM removed_attendance ra WHERE ra.session_id=? AND ra.status='REMOVED')`)
      .bind(saved.lesson_instance_id, sessionId, sessionId)] : []),
    db.prepare(`UPDATE removed_attendance SET status='RESTORED', restored_by=?, restored_at=? WHERE session_id=? AND status='REMOVED'
      AND EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.id=?)`).bind(actorId, now, sessionId, sessionId),
  ]);
  if (!results.at(-1)?.meta.changes) return { id: sessionId, ok: false, error: "This lesson changed while restoring. Refresh and try again." };
  return { id: sessionId, ok: true, lessonId: String(saved.lesson_instance_id) };
}

async function each(ids: string[], run: (id: string) => Promise<RemovalOutcome>) {
  const outcomes: RemovalOutcome[] = [];
  // One at a time: each session commits or fails on its own.
  for (const id of ids) {
    try { outcomes.push(await run(id)); }
    catch { outcomes.push({ id, ok: false, error: "Could not save this change. Try again." }); }
  }
  return outcomes;
}

export function removeFinalizedAttendance(db: ApplicationDatabase, ids: string[], actorId: string, nowMs = Date.now()) {
  const now = new Date(nowMs).toISOString();
  return each(ids, id => removeOne(db, id, actorId, now));
}

export function restoreRemovedAttendance(db: ApplicationDatabase, ids: string[], actorId: string, nowMs = Date.now()) {
  const now = new Date(nowMs).toISOString();
  return each(ids, id => restoreOne(db, id, actorId, now));
}

/** Removed rows for the Main Admin History "Removed" view. */
export async function listRemovedAttendance(db: ApplicationDatabase) {
  return (await db.prepare(`SELECT ra.session_id AS id, ra.lesson_instance_id, ra.class_id, ra.present_count, ra.absent_count, ra.removed_at,
      li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name,
      CASE WHEN EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=ra.lesson_instance_id) THEN 1 ELSE 0 END AS recorded_again
    FROM removed_attendance ra LEFT JOIN lesson_instances li ON li.id=ra.lesson_instance_id LEFT JOIN classes c ON c.id=ra.class_id
    WHERE ra.status='REMOVED' ORDER BY ra.removed_at DESC LIMIT 500`).all<Row>()).results;
}
