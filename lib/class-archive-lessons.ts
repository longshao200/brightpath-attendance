import type { ApplicationDatabase } from "@/lib/database";

type Row = Record<string, unknown>;
const day = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? "")).slice(0, 10);
const startsAfter = (date: unknown, time: unknown, now: number) => Date.parse(`${day(date)}T${String(time).slice(0, 5)}:00+08:00`) > now;

/** The Extra and Replacement lessons of a Class that have not started and have no Attendance. Reads only. */
export async function comingMovedLessons(db: ApplicationDatabase, classId: string, now = Date.now()) {
  const rows = (await db.prepare(`SELECT li.id,li.type,li.lesson_date,li.start_time,li.teacher_id,li.qr_revision,li.replaces_lesson_id,
      o.id AS original_id,o.lesson_date AS original_date,o.start_time AS original_start,ws.status AS slot_status,CAST(ws.end_date AS TEXT) AS slot_end,o.class_slot_id AS original_slot,
      p.metadata AS pointer,s.metadata AS soft
    FROM lesson_instances li LEFT JOIN lesson_instances o ON o.id=li.replaces_lesson_id AND o.class_id=li.class_id AND o.type='REGULAR' AND o.status='REPLACED'
    LEFT JOIN class_weekly_slots ws ON ws.id=o.class_slot_id
    LEFT JOIN audit_logs p ON p.id='zoom-v3-resource:'||li.id AND p.action='ZOOM_LIFECYCLE_V3'
    LEFT JOIN audit_logs s ON s.id='zoom-soft-replace:'||li.id AND s.action='ZOOM_SOFT_REPLACE'
    WHERE li.class_id=? AND li.type IN ('EXTRA','REPLACEMENT') AND li.status='ACTIVE' AND li.lesson_date>=?
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id)`)
    .bind(classId, new Date(now + 8 * 3600_000).toISOString().slice(0, 10)).all<Row>()).results;
  return rows.filter(row => startsAfter(row.lesson_date, row.start_time, now));
}

/** Owner decision 2027-01-02: Restore brings back the Weekly Schedule only. Cancels these lessons, and the Regular
 * that a Replacement took over runs again when it is still to come. Zoom is put back first by
 * `resetZoomToWeeklySchedule`. The loan of an Extra stays open: after a Restore the worker sees the Regular at home
 * on Zoom and ends it. Nothing is deleted. */
export function cancelMovedLessons(db: ApplicationDatabase, rows: Row[], actorId: string, now = Date.now()) {
  return rows.flatMap(row => {
    const cancelled = "EXISTS(SELECT 1 FROM lesson_instances t WHERE t.id=? AND t.status='CANCELLED')";
    const returns = row.original_id && startsAfter(row.original_date, row.original_start, now)
      && (!row.original_slot || (row.slot_status === "ACTIVE" && (!row.slot_end || day(row.slot_end) >= day(row.original_date))));
    const revision = Number(row.qr_revision ?? 0);
    return [
      db.prepare(`UPDATE lesson_instances SET status='CANCELLED',reason='Class archived',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'
        AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id)`).bind(row.id),
      // Like Cancel: the printed QR of an Extra stays valid if that lesson is restored later.
      ...(row.type === "EXTRA" ? [db.prepare("UPDATE lesson_instances SET qr_revision=? WHERE id=? AND status='CANCELLED' AND qr_revision=?").bind(revision, row.id, revision + 1)] : []),
      ...(returns ? [db.prepare(`UPDATE lesson_instances SET status='ACTIVE',reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='REPLACED' AND ${cancelled}
        AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id)
        AND NOT EXISTS(SELECT 1 FROM lesson_instances other WHERE other.replaces_lesson_id=lesson_instances.id AND other.status!='CANCELLED')`).bind(row.original_id, row.id)] : []),
      // An Extra that is on Zoom keeps its booking, like Cancel: it names the loan that is still to end.
      db.prepare(`UPDATE zoom_booking_requests SET status='CANCELLED',provider_status=CASE WHEN provider_meeting_id IS NULL OR provider_meeting_kind='RECURRING' THEN 'CANCELLED' ELSE provider_status END,updated_at=CURRENT_TIMESTAMP
        WHERE approved_lesson_id=? AND status='BOOKED' AND NOT (lesson_type='EXTRA' AND provider_meeting_kind='RECURRING' AND provider_meeting_id IS NOT NULL) AND ${cancelled}`).bind(row.id, row.id),
      ...(row.pointer ? [db.prepare(`UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=? AND ${cancelled}`)
        .bind(JSON.stringify({ ...JSON.parse(String(row.pointer)), cancelled: true }), `zoom-v3-resource:${String(row.id)}`, row.pointer, row.id)] : []),
      ...(row.soft ? [db.prepare(`UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=? AND ${cancelled}`)
        .bind(JSON.stringify({ ...JSON.parse(String(row.soft)), phase: returns ? "RESTORED" : "HISTORICAL" }), `zoom-soft-replace:${String(row.id)}`, row.soft, row.id)] : []),
      db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'LESSON_CANCELLED','LESSON_INSTANCE',?,? WHERE ${cancelled}`)
        .bind(crypto.randomUUID(), actorId, row.id, JSON.stringify({ scheduledTeacherId: row.teacher_id ?? null, classArchived: true }), row.id),
    ];
  });
}
