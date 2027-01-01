import type { ApplicationDatabase } from "@/lib/database";
import { deterministicRegularLessonId } from "@/lib/regular-lesson-dates.mjs";
import { ownerOn, seriesDates, slotSpec } from "@/lib/zoom-shared-meeting.mjs";

// Which weekly lesson an Extra borrows. Owner decision 2026-12-25: always the
// last lesson of the Class, over all its weekly rows on the Zoom meeting (the
// latest End Date), so that a Replacement or a change of the coming lessons
// does not meet the borrowed one. BrightPath keeps rows for the next eight
// lessons only, so a later lesson has no row yet: `saveSource` writes it.

type Row = Record<string, unknown>;
const day = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? "")).slice(0, 10);

export const matchingSlot = `li.class_id=? AND (li.class_slot_id=? OR (li.class_slot_id IS NULL AND CAST(? AS TEXT) IS NULL))
  AND li.type='REGULAR'`;
export const noReplacement = `NOT EXISTS (SELECT 1 FROM lesson_instances repl WHERE repl.replaces_lesson_id=li.id AND repl.status<>'CANCELLED')
  AND NOT EXISTS (SELECT 1 FROM zoom_booking_requests req WHERE req.lesson_type='REPLACEMENT' AND req.status='PENDING'
    AND (req.original_lesson_id=li.id OR (req.original_lesson_id IS NULL AND req.class_id=li.class_id AND req.original_occurrence_date=li.lesson_date)))
  AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.id='zoom-restored-provider:'||li.id)`;
export const loanRules = `li.status='ACTIVE'
  AND (li.platform_type IS NULL OR li.platform_type='ZOOM')
  AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id)
  AND ${noReplacement}`;

/** The saved Regular rows of one weekly row after `today`, with what they allow. */
function savedLessons(db: ApplicationDatabase, classId: unknown, slotId: unknown, today: string) {
  return db.prepare(`SELECT li.*,CASE WHEN ${loanRules} THEN 1 ELSE 0 END AS free,
      CASE WHEN EXISTS(SELECT 1 FROM audit_logs a WHERE a.id='zoom-extra-source:'||li.id) THEN 1 ELSE 0 END AS lent,
      CASE WHEN li.status='CANCELLED' AND li.reason='Class schedule changed' AND EXISTS(SELECT 1 FROM audit_logs a WHERE a.action='CLASS_SCHEDULE_RETIREMENT' AND a.entity_type='LESSON' AND a.entity_id=li.id)
        AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id) THEN 1 ELSE 0 END AS retired
    FROM lesson_instances li WHERE ${matchingSlot} AND li.lesson_date>?`).bind(classId, slotId, slotId, today);
}

/** A lesson of the weekly schedule without a usable row: new, or retired
 * because it lies beyond the eight kept lessons. */
const planned = (classId: unknown, slot: Row, date: string, saved?: Row): Row => ({ id: saved?.id ?? deterministicRegularLessonId(String(classId), date, String(slot.id)), class_id: classId, class_slot_id: slot.id,
  teacher_id: slot.teacher_id ?? null, type: "REGULAR", status: "ACTIVE", lesson_date: date, start_time: slot.start_time, end_time: slot.end_time, unsaved: true });

/** Regular lessons after today that may be lent, latest first. `slotId` null
 * means every weekly row on the account. */
export async function loanSources(db: ApplicationDatabase, classId: unknown, account: string, slotId: string | null, today: string): Promise<Row[]> {
  const slotRows = db.prepare(`SELECT s.id,s.weekday,COALESCE(s.start_date,c.start_date) AS start_date,s.end_date,s.start_time,s.end_time,
      CASE WHEN s.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT st.teacher_id FROM class_slot_teachers st WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1),
        CASE WHEN s.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id
    FROM class_weekly_slots s JOIN classes c ON c.id=s.class_id JOIN class_slot_provider_mappings pm ON pm.slot_id=s.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
    WHERE s.class_id=? AND s.status='ACTIVE' AND s.platform_type='ZOOM' AND pm.provider_account_key=? ORDER BY s.id`).bind(classId, account);
  // One weekly row: its lessons are read with the rows in the same transaction.
  const [{ results: slots }, only] = await db.batch([slotRows, ...(slotId ? [savedLessons(db, classId, slotId, today)] : [])]);
  const wanted = slots.filter(slot => !slotId || slot.id === slotId), sources: Row[] = [], known = new Map<string, Row>();
  const saved = slotId ? [only] : wanted.length ? await db.batch(wanted.map(slot => savedLessons(db, classId, slot.id, today))) : [];
  for (const [index, slot] of wanted.entries()) for (const row of saved[index].results) {
    known.set(`${String(slot.id)}:${day(row.lesson_date)}`, row);
    if (Number(row.free) === 1 && Number(row.lent) !== 1) sources.push(row);
  }
  const specs = slots.map(slot => slotSpec({ ...slot, slotId: String(slot.id) }));
  for (const date of seriesDates(specs, today) as string[]) {
    const slot = wanted.find(row => row.id === ownerOn(specs, date)?.slotId), row = slot && known.get(`${String(slot.id)}:${date}`);
    if (slot && date > today && (!row || Number(row.retired) === 1)) sources.push(planned(classId, slot, date, row));
  }
  return sources.sort((a, b) => day(b.lesson_date).localeCompare(day(a.lesson_date)) || String(b.start_time).localeCompare(String(a.start_time)));
}

/** The dates of a new weekly schedule that may be lent, latest first. `slots`
 * are its rows, `dates` its Zoom dates, `own` the lessons that these Extras
 * hold already. */
export async function lendableDates(db: ApplicationDatabase, classId: string, slots: Array<{ slotId?: string }>, dates: string[], own: string[], today: string) {
  const known = new Map<string, Row>(), result: Array<{ date: string; slotId: string; sourceId: string; pointer: string | null }> = [];
  for (const slot of slots) for (const row of (await savedLessons(db, classId, slot.slotId, today).all<Row>()).results) known.set(`${slot.slotId}:${day(row.lesson_date)}`, row);
  for (const date of [...dates].sort().reverse()) {
    const slotId = (ownerOn(slots, date) as { slotId?: string } | null)?.slotId, row = known.get(`${slotId}:${date}`);
    if (!slotId || date <= today || (row && (Number(row.lent) === 1 ? !own.includes(String(row.id)) : Number(row.free) !== 1 && Number(row.retired) !== 1))) continue;
    const saved = row ? await db.prepare("SELECT metadata FROM audit_logs WHERE id=?").bind(`zoom-v3-resource:${String(row.id)}`).first<Row>() : null;
    const pointer = saved ? JSON.parse(String(saved.metadata)) : null;
    if (pointer && (pointer.cancelled || pointer.softCancelled || pointer.resource?.meetingType === 2)) continue;
    result.push({ date, slotId, sourceId: String(row?.id ?? deterministicRegularLessonId(classId, date, slotId)), pointer: saved ? String(saved.metadata) : null });
  }
  return result;
}

/** Writes the borrowed lesson's row when BrightPath has none in use for it. */
export function saveSource(db: ApplicationDatabase, source: Row) {
  return source.unsaved ? [db.prepare(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,lesson_date,start_time,end_time) SELECT ?,?,?,?,'REGULAR',?,?,?
      WHERE NOT EXISTS(SELECT 1 FROM lesson_instances WHERE id=? OR (class_id=? AND type='REGULAR' AND class_slot_id=? AND lesson_date=?))`)
    .bind(source.id, source.class_id, source.class_slot_id, source.teacher_id, source.lesson_date, source.start_time, source.end_time, source.id, source.class_id, source.class_slot_id, source.lesson_date),
  db.prepare(`UPDATE lesson_instances SET status='ACTIVE',reason=NULL,teacher_id=?,start_time=?,end_time=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='CANCELLED' AND reason='Class schedule changed'
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id)`)
    .bind(source.teacher_id, source.start_time, source.end_time, source.id)] : [];
}
