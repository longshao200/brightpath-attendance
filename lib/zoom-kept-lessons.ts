import type { ApplicationDatabase } from "@/lib/database";
import { deleteZoomMeetingOccurrence, getZoomMeeting, patchZoomMeetingOccurrence, type ZoomProviderAccountKey } from "@/lib/zoom-api";
import { ownerOn, readOccurrences, seriesDates, slotSpec } from "@/lib/zoom-shared-meeting.mjs";
import { lendableDates, loanRules, saveSource } from "@/lib/zoom-extra-source";
import type { SharedSlotSpec } from "@/lib/zoom-occurrence-overrides";

// Extra and Replacement lessons that use an occurrence of the Class's weekly
// Zoom meeting. A change of the weekly schedule rebuilds every occurrence, so
// Edit Class looks up these lessons first and moves each one back to its own
// date and time afterwards, on the same meeting:
// - an Extra borrows the last Regular of the Class; when the change makes
//   another lesson the last one, the Extra borrows that one instead
//   (`followLastLesson`). After class it goes back to that date, at the new
//   weekly time;
// - a same-account Replacement took over its original's occurrence for good;
//   cancelling it later brings the original back at the new weekly time.

type Row = Record<string, unknown>;
type Schedule = { startTime: string; duration: number };
type Occurrence = { id: string; date: string; ms: number; minutes: number; status: string };
type Saved = { id: string; raw: string };
export type KeptLesson = {
  kind: "Extra" | "Replacement"; lessonId: string; account: string; meetingId: string; slotId: string;
  /** The weekly lesson whose occurrence this lesson uses. */
  sourceId: string; sourceDate: string;
  /** Its saved time before this change, and the Extra's or Replacement's own time. */
  before: Schedule; target: Schedule; occurrenceId: string;
  receipt: Saved; sourcePointer?: Saved;
  /** An Extra whose borrowed lesson changes: the one it holds until now. */
  held?: { sourceId: string; sourceDate: string };
  /** The Zoom record of the lesson it borrows from now on. */
  loanPointer?: string | null;
};
/** A lesson that cannot be moved back safely right now, with the reason to show. */
export type HeldLesson = { account: string; meetingId?: string; message: string };

/** A Zoom lesson replaced by a lesson that is not on Zoom: its own occurrence
 * stays on the meeting, so removing the Replacement can bring it back. */
export type OfflineOriginal = { account: string; meetingId: string; slotId: string; sourceId: string; sourceDate: string; receipt: Saved };

/** Shown to the user as it is: dates and lesson kinds only. */
export class KeptLessonError extends Error {}

const day = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? "")).slice(0, 10);
const minute = (value: unknown) => String(value ?? "").slice(0, 5);
const display = (value: unknown) => day(value).split("-").reverse().join("/");
const ms = (value: Schedule) => Date.parse(value.startTime);
const endOf = (value: Schedule) => ms(value) + value.duration * 60_000;
const at = (date: string, time: string, duration: number): Schedule => ({ startTime: `${date}T${time}:00+08:00`, duration });
const lessonSchedule = (row: Row, date = day(row.lesson_date)): Schedule => {
  const start = `${date}T${minute(row.start_time)}:00+08:00`, end = Date.parse(`${date}T${minute(row.end_time)}:00+08:00`);
  return { startTime: start, duration: ((end - Date.parse(start)) / 60_000 + 1440) % 1440 };
};
const localDate = (value: Schedule) => new Date(ms(value) + 8 * 3600_000).toISOString().slice(0, 10);
const live = (row: Occurrence) => ["available", ""].includes(row.status);
const sits = (row: Occurrence, value: Schedule) => live(row) && row.ms === ms(value) && row.minutes === value.duration;

/** Every Extra and Replacement of the Class that still uses its weekly Zoom
 * meeting. `held` are those a schedule change must wait for. Reads only. */
export async function loadKeptLessons(db: ApplicationDatabase, classId: string, now = Date.now()) {
  const kept: KeptLesson[] = [], held: HeldLesson[] = [];
  /** Times of these lessons on Zoom, also of those that cannot be moved back. */
  const own: Array<{ account: string; meetingId: string; start: number; duration: number }> = [];
  const extras = (await db.prepare(`SELECT a.id,a.action,a.metadata,li.status FROM audit_logs a
    JOIN zoom_booking_requests b ON a.id='zoom-extra-move:'||b.id LEFT JOIN lesson_instances li ON li.id=b.approved_lesson_id
    WHERE b.class_id=? AND a.action IN ('ZOOM_EXTRA_LOAN','ZOOM_EXTRA_REVIEW','ZOOM_EXTRA_MOVE')`).bind(classId).all<Row>()).results;
  for (const row of extras) {
    const raw = String(row.metadata), state = JSON.parse(raw), { resource, loan } = state;
    const target: Schedule = state.after, name = `Extra on ${display(localDate(target))}`;
    const hold = (message: string) => { held.push({ account: String(resource.account), meetingId: String(resource.meetingId), message }); };
    const over = endOf(target) <= now;
    if (!over && row.status === "ACTIVE") own.push({ account: String(resource.account), meetingId: String(resource.meetingId), start: ms(target), duration: target.duration });
    if (row.action === "ZOOM_EXTRA_MOVE") {
      // It uses a past lesson's occurrence for good: a new series has none to give back.
      if (!over && row.status === "ACTIVE") hold(`The ${name} uses the Zoom time of a finished lesson and would be lost by this change. Save after that Extra has ended, or cancel it first.`);
      continue;
    }
    if (over && endOf(state.before) <= now) continue;
    if (row.action === "ZOOM_EXTRA_REVIEW") hold(`The ${name} needs a check in Zoom Schedule before the weekly schedule can change.`);
    else if (loan?.status !== "ON_LOAN" || state.phase !== "PUBLISHED") hold(`The ${name} is being updated on Zoom. Try again in a few minutes.`);
    else if (over || row.status !== "ACTIVE") hold(`The Zoom time of the ${name} is being returned to the weekly lesson. Try again later; it takes at most one hour after the Extra ends.`);
    else if (ms(target) <= now) hold(`The ${name} is in progress. Save after it has ended.`);
    else if (resource.meetingType === 2 || !resource.slotId || !state.verifiedOccurrenceId) hold(`The ${name} uses this Class's Zoom meeting. Save after it has ended, or cancel it first.`);
    else kept.push({ kind: "Extra", lessonId: String(state.lessonId), account: String(resource.account), meetingId: String(resource.meetingId), slotId: String(resource.slotId),
      sourceId: String(state.sourceId), sourceDate: localDate(state.before), before: state.before, target, occurrenceId: String(state.verifiedOccurrenceId), receipt: { id: String(row.id), raw } });
  }
  const replacements = (await db.prepare(`SELECT li.id,li.lesson_date,li.start_time,li.end_time,o.id AS source_id,o.class_slot_id,o.start_time AS source_start,o.end_time AS source_end,
      COALESCE(o.original_occurrence_date,o.lesson_date) AS source_date,p.metadata,op.id AS source_pointer_id,op.metadata AS source_pointer,b.provider_account_key,b.provider_meeting_id
    FROM lesson_instances li LEFT JOIN lesson_instances o ON o.id=li.replaces_lesson_id
    LEFT JOIN audit_logs p ON p.id='zoom-v3-resource:'||li.id AND p.action='ZOOM_LIFECYCLE_V3'
    LEFT JOIN audit_logs op ON op.id='zoom-v3-resource:'||o.id AND op.action='ZOOM_LIFECYCLE_V3'
    LEFT JOIN zoom_booking_requests b ON b.approved_lesson_id=li.id AND b.status='BOOKED'
    WHERE li.class_id=? AND li.type='REPLACEMENT' AND li.status='ACTIVE'`).bind(classId).all<Row>()).results;
  const meetings = (await db.prepare("SELECT provider_account_key,zoom_meeting_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED'").bind(classId).all<Row>()).results
    .map(row => `${String(row.provider_account_key)}:${String(row.zoom_meeting_id)}`);
  for (const row of replacements) {
    const target = lessonSchedule(row), pointer = row.metadata ? JSON.parse(String(row.metadata)) : null;
    const account = String(pointer?.resource?.account ?? row.provider_account_key ?? ""), meetingId = String(pointer?.resource?.meetingId ?? row.provider_meeting_id ?? "");
    // On another account, on its own meeting or not on Zoom: the weekly meeting
    // does not hold it. Once it has ended, nothing needs to be moved back.
    if (!meetings.includes(`${account}:${meetingId}`) || pointer?.resource?.meetingType === 2 || pointer?.cancelled || endOf(target) <= now) continue;
    const name = `Replacement on ${display(row.lesson_date)}`;
    own.push({ account, meetingId, start: ms(target), duration: target.duration });
    if (ms(target) <= now) held.push({ account, meetingId, message: `The ${name} is in progress. Save after it has ended.` });
    else if (!pointer?.resource?.occurrenceId || !row.source_id || !row.class_slot_id) held.push({ account, meetingId, message: `The ${name} uses this Class's Zoom meeting. Save after it has ended, or cancel it first.` });
    else kept.push({ kind: "Replacement", lessonId: String(row.id), account, meetingId, slotId: String(row.class_slot_id), sourceId: String(row.source_id), sourceDate: day(row.source_date),
      before: lessonSchedule({ start_time: row.source_start, end_time: row.source_end }, day(row.source_date)), target, occurrenceId: String(pointer.resource.occurrenceId),
      receipt: { id: `zoom-v3-resource:${String(row.id)}`, raw: String(row.metadata) },
      ...(row.source_pointer_id ? { sourcePointer: { id: String(row.source_pointer_id), raw: String(row.source_pointer) } } : {}) });
  }
  // A request that is not approved yet reserves its weekly lesson.
  const requests = (await db.prepare(`SELECT o.lesson_date,pm.provider_account_key FROM zoom_booking_requests b
    JOIN lesson_instances o ON o.class_id=b.class_id AND o.type='REGULAR' AND (o.id=b.original_lesson_id OR (b.original_lesson_id IS NULL AND b.original_occurrence_date=o.lesson_date))
    JOIN class_slot_provider_mappings pm ON pm.slot_id=o.class_slot_id AND pm.provider='ZOOM'
    WHERE b.class_id=? AND b.lesson_type='REPLACEMENT' AND b.status='PENDING' AND o.lesson_date>=? ORDER BY o.lesson_date`)
    .bind(classId, new Date(now + 8 * 3600_000).toISOString().slice(0, 10)).all<Row>()).results;
  for (const row of requests) {
    const account = String(row.provider_account_key), linked = meetings.find(meeting => meeting.startsWith(`${account}:`));
    if (linked) held.push({ account, meetingId: linked.slice(account.length + 1), message: `A Replacement request for the lesson of ${display(row.lesson_date)} is waiting. Approve or reject it first, then save again.` });
  }
  const offline = (await db.prepare(`SELECT a.id,a.metadata,o.id AS source_id,o.class_slot_id,o.lesson_date FROM audit_logs a
    JOIN lesson_instances o ON o.id=a.entity_id AND o.type='REGULAR' AND o.status='REPLACED'
    WHERE a.action='ZOOM_SOFT_REPLACE' AND o.class_id=? AND o.class_slot_id IS NOT NULL AND o.lesson_date>=?`)
    .bind(classId, new Date(now + 8 * 3600_000).toISOString().slice(0, 10)).all<Row>()).results.flatMap((row): OfflineOriginal[] => {
    const raw = String(row.metadata), state = JSON.parse(raw);
    return ["ACTIVE", "REPLACEMENT_CANCELLED"].includes(state.phase) ? [{ account: String(state.resource.account), meetingId: String(state.resource.meetingId),
      slotId: String(row.class_slot_id), sourceId: String(row.source_id), sourceDate: day(row.lesson_date), receipt: { id: String(row.id), raw } }] : [];
  });
  return { kept, held, own, offline };
}

/** An Extra always borrows the last lesson of the Class. Points each Extra to
 * the last lessons of the new weekly rows; one that holds such a lesson already
 * keeps it. An Extra stays as it is when no later lesson is left: then
 * `keptLessonIssue` names it. Reads only. */
export async function followLastLesson(db: ApplicationDatabase, classId: string, kept: KeptLesson[], rows: SharedSlotSpec[], dates: string[], now = Date.now()) {
  const extras = kept.filter(lesson => lesson.kind === "Extra");
  if (!extras.length) return kept;
  const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  const free = await lendableDates(db, classId, rows, dates, extras.map(lesson => lesson.held?.sourceId ?? lesson.sourceId), today);
  const last = free.slice(0, extras.length), holds = (lesson: KeptLesson) => lesson.held?.sourceDate ?? lesson.sourceDate;
  const taken = new Set(extras.map(holds).filter(date => last.some(item => item.date === date)));
  return kept.map(lesson => {
    if (lesson.kind !== "Extra") return lesson;
    const own = last.find(item => item.date === holds(lesson) && item.sourceId === (lesson.held?.sourceId ?? lesson.sourceId));
    const next = own ?? last.find(item => {
      const slot = ownerOn(rows, item.date) as SharedSlotSpec;
      return !taken.has(item.date) && ms(at(item.date, slot.time, slot.duration)) > endOf(lesson.target);
    });
    if (!next) return lesson;
    taken.add(next.date);
    if (own) return lesson.held ? { ...lesson, ...lesson.held, slotId: next.slotId, held: undefined, loanPointer: undefined } : lesson;
    return { ...lesson, slotId: next.slotId, sourceId: next.sourceId, sourceDate: next.date, loanPointer: next.pointer,
      held: lesson.held ?? { sourceId: lesson.sourceId, sourceDate: lesson.sourceDate } };
  });
}

/** Why this lesson cannot be moved back after the change, or null. `rows` are
 * the Class's new weekly rows on its Zoom account, `dates` their Zoom dates. */
export function keptLessonIssue(lesson: KeptLesson, rows: SharedSlotSpec[], dates: string[]) {
  const name = `${lesson.kind} on ${display(localDate(lesson.target))}`, source = display(lesson.sourceDate);
  const first = lesson.kind === "Extra" ? "borrowed" : "replaces";
  const owner = ownerOn(rows, lesson.sourceDate) as SharedSlotSpec | null;
  if (!dates.includes(lesson.sourceDate) || owner?.slotId !== lesson.slotId) {
    return `The ${name} ${first} the weekly lesson of ${source}, and this change removes the lesson on that day. Cancel the ${lesson.kind} first, then save again.`;
  }
  // The Extra gives the day back after class, so the weekly lesson must be later.
  if (lesson.kind === "Extra" && ms(at(lesson.sourceDate, owner.time, owner.duration)) <= endOf(lesson.target)) {
    return `The ${name} ${first} the weekly lesson of ${source}, and this change starts that lesson before the Extra ends. Cancel the Extra first, or choose a later time.`;
  }
  const targetDate = localDate(lesson.target), other = ownerOn(rows, targetDate) as SharedSlotSpec | null;
  if (other && dates.includes(targetDate) && ms(at(targetDate, other.time, other.duration)) === ms(lesson.target) && !(targetDate === lesson.sourceDate && other.slotId === lesson.slotId)) {
    return `The ${name} starts at the same time as a weekly lesson of this change. Choose another time, or cancel the ${lesson.kind} first.`;
  }
  return null;
}

type WeeklyRow = { id: unknown; status?: unknown; platformType?: unknown; providerAccountKey?: unknown; weekday: unknown; startDate: unknown; endDate?: unknown; startTime: unknown; endTime: unknown };
/** Edit Class, before anything is saved: the reason this weekly schedule cannot
 * be saved while an Extra or Replacement uses the Zoom meeting, or null. Only
 * Zoom accounts whose rows change are looked at. */
export async function keptLessonSaveError(db: ApplicationDatabase, classId: string, rows: WeeklyRow[], previous: WeeklyRow[], changedIds: string[], now = Date.now()) {
  const onZoom = (row: WeeklyRow) => row.platformType === "ZOOM" && (row.status ?? "ACTIVE") === "ACTIVE";
  const accounts = new Set<string>();
  for (const row of rows) if (onZoom(row) && changedIds.includes(String(row.id))) accounts.add(String(row.providerAccountKey));
  for (const old of previous.filter(onZoom)) {
    const next = rows.find(row => String(row.id) === String(old.id));
    if (!next || !onZoom(next) || changedIds.includes(String(old.id))) accounts.add(String(old.providerAccountKey));
  }
  if (!accounts.size) return null;
  const { kept, held } = await loadKeptLessons(db, classId, now);
  const waiting = held.find(lesson => accounts.has(lesson.account));
  if (waiting) return waiting.message;
  const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  const byAccount = new Map<string, SharedSlotSpec[]>();
  for (const lesson of kept) {
    if (!accounts.has(lesson.account)) continue;
    const specs = rows.filter(row => onZoom(row) && row.providerAccountKey === lesson.account)
      .map(row => slotSpec({ slotId: String(row.id), weekday: row.weekday, start_date: row.startDate, end_date: row.endDate, start_time: row.startTime, end_time: row.endTime })) as SharedSlotSpec[];
    byAccount.set(lesson.account, specs);
  }
  for (const [account, specs] of byAccount) {
    const dates = seriesDates(specs, today) as string[];
    for (const lesson of await followLastLesson(db, classId, kept.filter(item => item.account === account), specs, dates, now)) {
      const issue = keptLessonIssue(lesson, specs, dates);
      if (issue) return issue;
    }
  }
  return null;
}

/** The occurrence that already is this lesson, and the weekly day it came
 * from. Zoom may give a moved occurrence a new ID: then its own day is empty
 * and one occurrence sits at its time. An Extra that changes its lesson may
 * still come from the one it held (`held`). `day` is null for an occurrence
 * whose own day is no longer in the schedule (`dates`). */
function placed(rows: Occurrence[], lesson: KeptLesson, kept: KeptLesson[], slots: SharedSlotSpec[], dates?: string[]): { row: Occurrence; day: string | null } | null {
  const there = rows.filter(row => sits(row, lesson.target)), found = there.find(row => row.id === lesson.occurrenceId) ?? (there.length === 1 ? there[0] : null);
  if (!found) return null;
  // A weekly day that still has its own lesson: Zoom rebuilt the series.
  const empty = (day: string) => !rows.some(row => live(row) && row !== found && row.date === day && !kept.some(other => other !== lesson && sits(row, other.target)));
  const gone = lesson.held && dates && !dates.includes(lesson.held.sourceDate);
  const day = lesson.held && !gone && empty(lesson.held.sourceDate) ? lesson.held.sourceDate : empty(lesson.sourceDate) ? lesson.sourceDate : null;
  if (!day && !gone) return null;
  if (found.id === lesson.occurrenceId || found.date === day) return { row: found, day };
  // With a new ID it must not be the weekly lesson of that day.
  return ownerOn(slots, found.date) && rows.filter(row => live(row) && row.date === found.date).length < 2 ? null : { row: found, day };
}

/** The meeting as it would be without these lessons: each one back on its
 * weekly day, so the planner and the read-back see a plain weekly series. */
export function withoutKeptLessons<T extends { type?: number; occurrences?: unknown }>(meeting: T, kept: KeptLesson[], slots: SharedSlotSpec[], plan?: { time: string; duration: number; dates: string[] }): T {
  if (!kept.length || !Array.isArray(meeting.occurrences)) return meeting;
  const rows = readOccurrences(meeting) as Occurrence[];
  const back = new Map(kept.flatMap(lesson => {
    const found = placed(rows, lesson, kept, slots, plan?.dates);
    if (!found) return [];
    const slot = found.day ? ownerOn(slots, found.day) as SharedSlotSpec | null : null;
    return [[found.row.id, !found.day ? null : plan ? at(found.day, plan.time, plan.duration)
      : found.day === (lesson.held?.sourceDate ?? lesson.sourceDate) ? lesson.before : slot ? at(found.day, slot.time, slot.duration) : null] as const];
  }));
  return { ...meeting, occurrences: (meeting.occurrences as Row[]).flatMap(row => {
    const id = String(row.occurrence_id), weekly = back.get(id);
    return !back.has(id) ? [row] : weekly ? [{ ...row, start_time: weekly.startTime, duration: weekly.duration }] : [];
  }) };
}

const SETTLE_READS = 3, SETTLE_MS = 1500;
type PutBack = {
  db: ApplicationDatabase; account: ZoomProviderAccountKey; token: string; meetingId: string; kept: KeptLesson[];
  slots: SharedSlotSpec[]; dates: string[]; series: { time: string; duration: number }; lock: Lock; onRequest: () => void;
};

const lostTime = (lesson: KeptLesson) => new KeptLessonError(`The Zoom time for the ${lesson.kind} on ${display(localDate(lesson.target))} could not be found. The meeting and its link are unchanged; check this lesson in Zoom Schedule.`);

type Lock = { id: string; owner: string };
// audit_logs.action is NOT NULL: a changed receipt or a lost lock aborts the whole batch.
const replaceReceipt = (db: ApplicationDatabase, lock: Lock, saved: Saved, next: unknown) => db.prepare(`UPDATE audit_logs SET action=CASE WHEN metadata=? AND EXISTS(SELECT 1 FROM audit_logs l WHERE l.id=? AND l.metadata=?) THEN action ELSE NULL END,metadata=? WHERE id=?`)
  .bind(saved.raw, lock.id, lock.owner, JSON.stringify(next), saved.id);
/** The weekly lesson returns at the new time. */
const retime = (db: ApplicationDatabase, sourceId: string, before: Schedule) => db.prepare(`UPDATE lesson_instances SET start_time=?,end_time=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND type='REGULAR' AND status IN ('ACTIVE','REPLACED')
  AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id)`)
  .bind(before.startTime.slice(11, 16), new Date(endOf(before) + 8 * 3600_000).toISOString().slice(11, 16), sourceId);

/** Saves the new weekly time of lessons replaced outside Zoom, so removing the
 * Replacement later restores them at that time. No Zoom call. */
export async function retimeOfflineOriginals(db: ApplicationDatabase, offline: OfflineOriginal[], slots: SharedSlotSpec[], lock: Lock) {
  const statements = offline.flatMap(lesson => {
    const slot = ownerOn(slots, lesson.sourceDate) as SharedSlotSpec | null, state = JSON.parse(lesson.receipt.raw);
    if (slot?.slotId !== lesson.slotId) return [];
    const schedule = at(lesson.sourceDate, slot.time, slot.duration);
    // The series change may give the occurrence a new ID: found by its date and time.
    return JSON.stringify(schedule) === JSON.stringify(state.schedule) ? []
      : [retime(db, lesson.sourceId, schedule), replaceReceipt(db, lock, lesson.receipt, { ...state, schedule, rescheduled: true })];
  });
  if (statements.length) await db.batch(statements);
}

/** The Extra borrows another lesson from now on: its receipt, its claims and
 * its weekly row point to that lesson, and the one it held is a plain weekly
 * lesson again, or is retired when the schedule no longer has it (`slots` is
 * empty then). */
async function changeLoan(db: ApplicationDatabase, lock: Lock, lesson: KeptLesson, held: { sourceId: string; sourceDate: string }, slot: SharedSlotSpec, before: Schedule, verifiedOccurrenceId: string, moved: string | undefined, slots: SharedSlotSpec[], parent: unknown) {
  const state = JSON.parse(lesson.receipt.raw), key = JSON.stringify(state.key), classId = String(state.loan.classId);
  const teacher = (await db.prepare(`SELECT CASE WHEN s.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT st.teacher_id FROM class_slot_teachers st WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1),
      CASE WHEN s.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id FROM class_weekly_slots s JOIN classes c ON c.id=s.class_id WHERE s.id=?`).bind(slot.slotId).first<Row>())?.teacher_id ?? null;
  const saved = await db.prepare("SELECT teacher_id FROM lesson_instances WHERE id=? AND status='ACTIVE'").bind(lesson.sourceId).first<Row>();
  const resource = { ...state.resource, slotId: lesson.slotId, occurrenceId: moved ?? state.resource.occurrenceId };
  const next = { ...state, sourceId: lesson.sourceId, resource, before, verifiedOccurrenceId, parent, loan: { ...state.loan, teacher: saved ? saved.teacher_id : teacher, pointer: lesson.loanPointer ?? null } };
  const times = [before.startTime.slice(11, 16), new Date(endOf(before) + 8 * 3600_000).toISOString().slice(11, 16)];
  const claim = (name: string, was: string, now: string) => db.prepare("UPDATE audit_logs SET id=?,entity_id=? WHERE id=? AND action='ZOOM_EXTRA_SOURCE' AND metadata=?").bind(`zoom-extra-${name}:${now}`, lesson.sourceId, `zoom-extra-${name}:${was}`, key);
  const occurrence = (id: string) => `${lesson.account}:${lesson.meetingId}:${id}`;
  const back = ownerOn(slots, held.sourceDate) as SharedSlotSpec | null, approval = `zoom-extra-approval:${String(state.bookingId)}`;
  const approved = await db.prepare("SELECT metadata FROM audit_logs WHERE id=?").bind(approval).first<Row>(), series = approved ? JSON.parse(String(approved.metadata)) : null;
  const pointer = await db.prepare("SELECT metadata FROM audit_logs WHERE id=?").bind(`zoom-v3-resource:${held.sourceId}`).first<Row>(), old = pointer ? JSON.parse(String(pointer.metadata)) : null;
  return [
    ...saveSource(db, { id: lesson.sourceId, class_id: classId, class_slot_id: lesson.slotId, teacher_id: teacher, lesson_date: lesson.sourceDate, start_time: times[0], end_time: times[1], unsaved: true }),
    retime(db, lesson.sourceId, before),
    // Someone may have taken this lesson in the meantime: then nothing is saved, and a Retry looks again.
    db.prepare(`UPDATE audit_logs SET action=CASE WHEN EXISTS(SELECT 1 FROM lesson_instances li WHERE li.id=? AND ${loanRules}) AND NOT EXISTS(SELECT 1 FROM audit_logs c WHERE c.id=?) THEN action ELSE NULL END WHERE id=?`)
      .bind(lesson.sourceId, `zoom-extra-source:${lesson.sourceId}`, lesson.receipt.id),
    replaceReceipt(db, lock, lesson.receipt, next),
    claim("source", held.sourceId, lesson.sourceId),
    claim("occurrence", occurrence(state.resource.occurrenceId), occurrence(resource.occurrenceId)),
    db.prepare("UPDATE lesson_instances SET class_slot_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND type='EXTRA'").bind(lesson.slotId, lesson.lessonId),
    ...(series?.series ? [db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({ ...series, series: { ...series.series, slotId: lesson.slotId } }), approval, String(approved!.metadata))] : []),
    // Its Zoom record names an occurrence and a time that no longer hold.
    ...(old && !old.cancelled && !old.softCancelled ? [db.prepare("UPDATE audit_logs SET id=?,action='ZOOM_EXTRA_RETURN_SUPERSEDED' WHERE id=? AND metadata=?")
      .bind(`zoom-v3-resource:${held.sourceId}:superseded:${crypto.randomUUID()}`, `zoom-v3-resource:${held.sourceId}`, String(pointer!.metadata))] : []),
    ...(back ? [retime(db, held.sourceId, at(held.sourceDate, back.time, back.duration))] : [
      db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata) SELECT ?,'CLASS_SCHEDULE_RETIREMENT','LESSON',id,? FROM lesson_instances WHERE id=? AND status='ACTIVE'")
        .bind(crypto.randomUUID(), JSON.stringify({ classId, classSlotId: state.resource.slotId }), held.sourceId),
      db.prepare("UPDATE lesson_instances SET status='CANCELLED',reason='Class schedule changed',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'").bind(held.sourceId),
    ]),
  ];
}

/** After the weekly series is right: move each Extra and Replacement from its
 * weekly day to its own date and time (nothing to do when it is there already),
 * read Zoom back, and save the new occurrence and the new weekly time. Safe to
 * run again after a failure: it looks at what Zoom shows. Never creates a
 * meeting. The caller holds the meeting's lock. Returns the days it deleted. */
export async function putBackKeptLessons({ db, account, token, meetingId, kept, slots, dates, series, lock, onRequest }: PutBack) {
  const deleted: string[] = [];
  if (!kept.length) return deleted;
  const load = async () => { onRequest(); return (await getZoomMeeting(account, token, Number(meetingId), { showPreviousOccurrences: true })).data; };
  let meeting = await load(), rows = readOccurrences(meeting) as Occurrence[];
  const from = new Map<KeptLesson, string>(), uncertain: unknown[] = [];
  const move = async (row: Occurrence, target: Schedule) => {
    onRequest();
    // A lost answer may still have moved it: the read-back below decides.
    try { await patchZoomMeetingOccurrence(account, token, Number(meetingId), row.id, target); } catch (error) { uncertain.push(error); }
    rows = rows.map(other => other === row ? { ...row, ms: ms(target), date: localDate(target), minutes: target.duration } : other);
  };
  const settled = new Set<KeptLesson>(), arrive: Array<{ lesson: KeptLesson; day: string | null }> = [];
  for (const lesson of kept) {
    const found = placed(rows, lesson, kept, slots, dates);
    if (!found) continue;
    settled.add(lesson);
    if (found.day !== lesson.sourceDate) arrive.push({ lesson, day: found.day });
  }
  const settledRows = () => [...settled].map(lesson => rows.find(row => sits(row, lesson.target)));
  /** The weekly occurrence of the lesson's own day. */
  const weekly = (lesson: KeptLesson) => {
    const slot = ownerOn(slots, lesson.sourceDate) as SharedSlotSpec | null, taken = settledRows();
    const day = rows.filter(row => live(row) && row.date === lesson.sourceDate && !taken.includes(row));
    const times: Array<[string, number]> = [[series.time, series.duration], ...(slot ? [[slot.time, slot.duration] as [string, number], ...(slot.was ?? [])] : [])];
    const ours = day.filter(row => times.some(([time, duration]) => sits(row, at(lesson.sourceDate, time, duration))));
    return ours.length === 1 ? ours[0] : null;
  };
  // An Extra that is in its place but borrows another lesson from now on stays
  // where it is. The new last lesson fills the day it held; when that day is no
  // longer in the schedule, the new last day only becomes empty.
  const filled: Array<{ from: string; day: string | null }> = [];
  for (const { lesson, day } of arrive) {
    const row = weekly(lesson), slot = day ? ownerOn(slots, day) as SharedSlotSpec | null : null;
    if (!row) throw lostTime(lesson);
    if (day && slot) await move(row, at(day, slot.time, slot.duration));
    else {
      onRequest();
      await deleteZoomMeetingOccurrence(account, token, Number(meetingId), row.id).catch(error => { uncertain.push(error); });
      rows = rows.filter(item => item !== row);
    }
    filled.push({ from: lesson.sourceDate, day: slot ? day : null });
  }
  while (settled.size < kept.length) {
    const open = kept.filter(lesson => !settled.has(lesson));
    const busy = (lesson: KeptLesson) => rows.find(row => live(row) && row.ms === ms(lesson.target) && row !== weekly(lesson));
    const lesson = open.find(item => !busy(item)) ?? open[0], row = weekly(lesson);
    if (!row) throw lostTime(lesson);
    const other = busy(lesson);
    if (other) {
      // A weekly lesson that still has to go to its own time, or a day without a lesson.
      const slot = ownerOn(slots, other.date) as SharedSlotSpec | null;
      if (slot && ms(at(other.date, slot.time, slot.duration)) !== other.ms) await move(other, at(other.date, slot.time, slot.duration));
      else if (!slot) {
        onRequest();
        await deleteZoomMeetingOccurrence(account, token, Number(meetingId), other.id).catch(error => { uncertain.push(error); });
        rows = rows.filter(item => item !== other);
        deleted.push(other.date);
      } else throw new KeptLessonError(`The ${lesson.kind} on ${display(localDate(lesson.target))} starts at the same time as another lesson of this Class.`);
    }
    from.set(lesson, row.id);
    await move(row, lesson.target);
    settled.add(lesson);
  }
  if (from.size || filled.length) {
    // Zoom can show a move a moment after it answers. Reads only.
    for (let read = 0; ; read++) {
      meeting = await load();
      rows = readOccurrences(meeting) as Occurrence[];
      const shown = kept.every(lesson => rows.filter(row => sits(row, lesson.target)).length === 1
        && (!from.has(lesson) || !rows.some(row => live(row) && row.id === from.get(lesson) && !sits(row, lesson.target))))
        && filled.every(({ from: left, day }) => {
          const on = (date: string) => rows.some(row => live(row) && row.date === date && !kept.some(lesson => sits(row, lesson.target)));
          return !on(left) && (!day || on(day));
        });
      if (shown) break;
      if (uncertain.length) throw uncertain[0];
      if (read === SETTLE_READS) throw new Error("zoom_occurrence_override_unverified");
      await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS));
    }
  }
  const statements = [];
  const replace = (saved: Saved, next: unknown) => replaceReceipt(db, lock, saved, next);
  for (const lesson of kept) {
    const slot = ownerOn(slots, lesson.sourceDate) as SharedSlotSpec, before = at(lesson.sourceDate, slot.time, slot.duration);
    const row = rows.find(item => sits(item, lesson.target))!;
    if (lesson.held) {
      statements.push(...await changeLoan(db, lock, lesson, lesson.held, slot, before, row.id, from.get(lesson), dates.includes(lesson.held.sourceDate) ? slots : [],
        { topic: meeting.topic, timezone: meeting.timezone, recurrence: meeting.recurrence }));
      continue;
    }
    const source = await db.prepare("SELECT teacher_id,status,lesson_date,start_time,end_time FROM lesson_instances WHERE id=? AND type='REGULAR'").bind(lesson.sourceId).first<Row>();
    if (!source) throw new Error("zoom_shared_addition_unverified");
    // The weekly lesson returns at the new time. Edit Class already changed a
    // normal one; a replaced one, or one with a Zoom record, is changed here.
    if (day(source.lesson_date) === lesson.sourceDate && ["ACTIVE", "REPLACED"].includes(String(source.status)) && JSON.stringify(lessonSchedule(source)) !== JSON.stringify(before)) {
      statements.push(retime(db, lesson.sourceId, before));
    }
    const state = JSON.parse(lesson.receipt.raw);
    if (lesson.kind === "Extra") {
      const resource = { ...state.resource, occurrenceId: from.get(lesson) ?? state.resource.occurrenceId };
      const next = { ...state, resource, before, verifiedOccurrenceId: row.id, parent: { topic: meeting.topic, timezone: meeting.timezone, recurrence: meeting.recurrence }, loan: { ...state.loan, teacher: source.teacher_id } };
      if (JSON.stringify(next) === lesson.receipt.raw) continue;
      statements.push(replace(lesson.receipt, next));
      const claim = (id: string) => `zoom-extra-occurrence:${account}:${meetingId}:${id}`;
      if (resource.occurrenceId !== state.resource.occurrenceId) statements.push(db.prepare("UPDATE audit_logs SET id=? WHERE id=? AND action='ZOOM_EXTRA_SOURCE' AND metadata=?")
        .bind(claim(resource.occurrenceId), claim(state.resource.occurrenceId), JSON.stringify(state.key)));
    } else {
      const next = { ...state, resource: { ...state.resource, occurrenceId: row.id } };
      if (JSON.stringify(next) !== lesson.receipt.raw) statements.push(replace(lesson.receipt, next));
      if (lesson.sourcePointer) {
        const pointer = JSON.parse(lesson.sourcePointer.raw), changed = { ...pointer, resource: { ...pointer.resource, occurrenceId: row.id }, schedule: before };
        if (JSON.stringify(changed) !== lesson.sourcePointer.raw) statements.push(replace(lesson.sourcePointer, changed));
      }
    }
  }
  if (statements.length) await db.batch(statements);
  return deleted;
}
