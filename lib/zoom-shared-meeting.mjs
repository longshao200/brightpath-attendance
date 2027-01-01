// One Zoom meeting shared by several Weekly Slots of a class (Class Model V2).
//
// Zoom's weekly series has one time and one range, and holds at most fifty
// occurrences. The series covers every weekday the class still teaches, from
// the next lesson to the last one, all at once: at most fifty dates. A date on
// which a slot has not started yet, or has already ended, stays on Zoom without
// a lesson in BrightPath. The series runs at the anchor slot's time; lessons of
// slots at another time are moved one occurrence at a time.
// All functions here are pure: they read a Zoom meeting and the saved slots and
// say what to change. Malaysia time (UTC+8) throughout.

const DAY = 86400000;
export const MAX_OCCURRENCES = 50;
export const dateOf = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const minute = value => String(value ?? "").slice(0, 5);
const day = value => String(value ?? "").slice(0, 10);
const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value);
const stamp = (date, time) => Date.parse(`${date}T${time}:00+08:00`);
const addDays = (date, count) => new Date(Date.parse(`${date}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);
const weekdayOf = date => new Date(`${date}T00:00:00Z`).getUTCDay();
const fail = () => { throw new Error("zoom_shared_addition_unverified"); };

/** A saved Weekly Slot as the planner needs it. */
export function slotSpec(slot) {
  const time = minute(slot.start_time ?? slot.time), end = minute(slot.end_time);
  const duration = slot.duration !== undefined ? Number(slot.duration) : (stamp("2026-01-01", end) - stamp("2026-01-01", time)) / 60000;
  const startDate = day(slot.start_date ?? slot.startDate), endDate = day(slot.end_date ?? slot.endDate);
  if (!/^\d\d:\d\d$/.test(time) || !(duration > 0) || !isDate(startDate)) fail();
  return { slotId: slot.class_slot_id === undefined && slot.slotId === undefined ? undefined : String(slot.class_slot_id ?? slot.slotId),
    weekday: Number(slot.weekday), time, duration, startDate, endDate: isDate(endDate) ? endDate : null };
}

const runs = (slot, date) => Boolean(slot) && slot.startDate <= date && (!slot.endDate || date <= slot.endDate);
// One weekday may hold several slots. Zoom keeps one occurrence a day, so a
// date belongs to the earliest-time slot that runs then; a later slot on the
// same day uses the same meeting link without an occurrence of its own. A date
// none of them runs (before, between or after them) belongs to the last one
// started by then, else the first.
const slotOn = (slots, date) => {
  const day = slots.filter(slot => slot.weekday === weekdayOf(date)).sort((a, b) => a.startDate.localeCompare(b.startDate));
  return day.filter(slot => runs(slot, date)).sort((a, b) => a.time.localeCompare(b.time))[0]
    ?? day.filter(slot => slot.startDate <= date).at(-1) ?? day[0];
};
/** The slot whose lesson Zoom holds on this date, or null when none runs.
 * @param {any[]} slots @param {string} date */
export const ownerOn = (slots, date) => { const slot = slotOn(slots, date); return runs(slot, date) ? slot : null; };
// A lesson runs that day: a slot of that weekday is within its Start/End Date.
const lessonOn = (slots, date) => slots.some(slot => slot.weekday === weekdayOf(date) && runs(slot, date));

/** Per date of the new plan: the times BrightPath last set on Zoom for it that
 * are no longer its slot's time, because the slot that owned the date changed
 * (removed, ended, or another row on that day). Dates not yet worked keep the
 * times saved earlier. Pure.
 * @param {any} previous @param {any[]} slots @param {string[]} dates */
export function movedDates(previous, slots, dates) {
  const before = (previous.slots ?? []).map(slotSpec), result = {};
  for (const date of dates) {
    const now = slotOn(slots, date);
    if (!now || !runs(now, date)) continue;
    // Saved times of a date already finished are history, not work.
    const times = (previous.done ?? []).includes(date) ? [] : [...(previous.moved?.[date] ?? [])];
    const was = slotOn(before, date);
    if ((previous.dates ?? []).includes(date) && was && runs(was, date)) times.push([was.time, was.duration]);
    const keep = times.filter(([time, minutes], index, all) => !(time === now.time && minutes === now.duration)
      && all.findIndex(([t, m]) => t === time && m === minutes) === index);
    if (keep.length) result[date] = keep;
  }
  return result;
}

/** The dates the series holds: from the next lesson on or after `from` to the
 * last lesson, on every weekday that still has one, at most `max` dates. Pure.
 * @param {any[]} slots @param {string} from @param {number} [max] @returns {string[]} */
export function seriesDates(slots, from, max = MAX_OCCURRENCES) {
  const firstStart = slots.map(slot => slot.startDate).sort()[0];
  if (!firstStart) return [];
  let begin = firstStart > from ? firstStart : from;
  const last = addDays(begin, 400);
  while (begin <= last && !lessonOn(slots, begin)) begin = addDays(begin, 1);
  const weekdays = new Set(), dates = [];
  for (let date = begin; date <= last; date = addDays(date, 1)) if (lessonOn(slots, date)) weekdays.add(weekdayOf(date));
  for (let date = begin; date <= last && dates.length < max; date = addDays(date, 1)) if (weekdays.has(weekdayOf(date))) dates.push(date);
  while (dates.length && !lessonOn(slots, dates.at(-1))) dates.pop();
  return dates;
}

/** The last lesson of these slots within a year from `from`, or "".
 * @param {any[]} slots @param {string} from */
export function lastLesson(slots, from) {
  return seriesDates(slots, from, 400).at(-1) ?? "";
}

/** The dates of a new meeting for one Weekly Slot: from its next lesson (today
 * while today's lesson has not ended) to its End Date, at most fifty. A slot
 * with no lesson left starts at its Start Date. Pure.
 * @param {any} slot @param {number} [now] */
export function newMeetingPeriod(slot, now = Date.now()) {
  const spec = slotSpec(slot), today = dateOf(now);
  const from = runs(spec, today) && spec.weekday === weekdayOf(today) && ends(today, spec.time, spec.duration) > now ? today : addDays(today, 1);
  let dates = seriesDates([spec], from);
  if (!dates.length) dates = seriesDates([spec], spec.startDate);
  return { spec, dates, through: dates.at(-1) ?? null };
}

/** Only for a meeting last saved when Zoom held one part of the lessons at a
 * time (no `whole`): its part is over and lessons remain, so the rest must be
 * put on Zoom once. A meeting saved since then is never due.
 * @param {{through?: string|null, slots?: any[], whole?: boolean}} state @param {number} [now] */
export function partOver(state, now = Date.now()) {
  if (!state?.through || state.whole || !Array.isArray(state.slots)) return false;
  const today = dateOf(now);
  return state.through < today && seriesDates(state.slots.map(slotSpec), today).length > 0;
}
/** Whether these slots teach after `date`. @param {{slots: any[]}} state @param {string} date */
export function lessonsAfter(state, date) {
  return seriesDates(state.slots.map(slotSpec), addDays(date, 1), 1).length > 0;
}
const atBase = (spec, slot) => slot.time === spec.time && slot.duration === spec.duration;
const ends = (date, time, duration) => stamp(date, time) + duration * 60000;

/** @param {any} meeting */
export function readOccurrences(meeting) {
  if (meeting.type === 2) {
    const ms = Date.parse(meeting.start_time ?? "");
    if (!Number.isFinite(ms)) fail();
    return [{ id: "", date: dateOf(ms), ms, minutes: Number(meeting.duration), status: "available" }];
  }
  if (!Array.isArray(meeting.occurrences)) fail();
  const ids = new Set();
  return meeting.occurrences.map(row => {
    const ms = Date.parse(row.start_time ?? "");
    if (!row.occurrence_id || ids.has(row.occurrence_id) || !Number.isFinite(ms)) fail();
    ids.add(row.occurrence_id);
    return { id: String(row.occurrence_id), date: dateOf(ms), ms, minutes: Number(row.duration ?? meeting.duration), status: String(row.status ?? "").toLowerCase() };
  });
}
const live = row => ["available", ""].includes(row.status);

/** What the shared meeting should look like now, and whether the series itself
 * (weekdays, anchor time or range) must be PATCHed. `previous` is the state
 * saved after the last successful run, if any. Throws when Zoom does not show
 * the meeting this mapping owns, or the slots cannot share one series.
 * @param {any} meeting @param {any} mapping @param {any[]} rawSlots @param {number} [now] @param {any} [previous] */
export function planSharedMeeting(meeting, mapping, rawSlots, now = Date.now(), previous = null) {
  // A one-time (type 2) or no-fixed-time (type 3) meeting becomes the weekly
  // series by one PATCH of the same meeting. This only runs when a save
  // changed the Class: an untouched meeting is never reconciled.
  const oneTime = meeting.type === 2, noFixedTime = meeting.type === 3, convert = oneTime || noFixedTime;
  if (String(meeting.id) !== String(mapping.zoom_meeting_id) || meeting.host_id !== mapping.zoom_host_id) throw new Error("zoom_meeting_identity_changed");
  if (!rawSlots.length || (meeting.type !== 8 && !convert) || !/^https:\/\//.test(String(meeting.join_url ?? ""))) fail();
  if (!convert && (!meeting.recurrence || Number(meeting.recurrence.type) !== 2 || Number(meeting.recurrence.repeat_interval) !== 1)) fail();
  const slots = rawSlots.map(slotSpec);
  // A slot whose time changed since the last run may still have occurrences at
  // its earlier time(s); those are BrightPath's own moves and may move again.
  for (const slot of slots) {
    const before = (previous?.slots ?? []).find(row => row.slotId !== undefined && row.slotId === slot.slotId);
    const was = [...(before?.was ?? []), ...(before ? [[before.time, before.duration]] : [])]
      .filter(([time, minutes], index, all) => !(time === slot.time && minutes === slot.duration) && all.findIndex(([t, m]) => t === time && m === minutes) === index);
    if (was.length) slot.was = was;
  }
  // The anchor keeps its role while it exists; otherwise the earliest slot
  // (input order breaks ties) becomes the anchor. The meeting is never deleted.
  const anchor = slots.find(slot => mapping.class_slot_id !== undefined && mapping.class_slot_id !== null && slot.slotId === String(mapping.class_slot_id))
    ?? [...slots].sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  const today = dateOf(now);
  // Today stays in the series while a lesson of today has not ended.
  const from = slots.some(slot => runs(slot, today) && slot.weekday === weekdayOf(today) && ends(today, slot.time, slot.duration) > now) ? today : addDays(today, 1);
  const future = noFixedTime ? [] : readOccurrences(meeting).filter(row => row.ms + row.minutes * 60000 > now);

  // Every date up to the last lesson, at most fifty. No future lesson (every
  // slot ended): no date at all, and the weekdays stay.
  const range = seriesDates(slots, from);
  const weekdays = new Set(range.length ? range.map(weekdayOf) : slots.map(slot => slot.weekday));
  const weeklyDays = [...weekdays].map(weekday => weekday + 1).sort((a, b) => a - b).join(",");
  const zoomDays = convert ? "" : String(meeting.recurrence.weekly_days ?? "").split(",").map(Number).sort((a, b) => a - b).join(",");
  // A class that runs on past fifty lessons keeps the end its series has, so a
  // save that changes something else does not PATCH the series. A meeting that
  // holds only one part of its lessons (saved without `whole`) gets them all.
  const horizon = previous?.through ?? future.map(row => row.date).sort().at(-1) ?? null;
  const capped = (!previous || previous.whole) && zoomDays === weeklyDays && horizon && horizon >= range[0] && horizon < range.at(-1)
    && seriesDates(slots, from, MAX_OCCURRENCES + 1).length > MAX_OCCURRENCES;
  const dates = capped ? range.filter(date => date <= horizon) : range;
  while (dates.length && !lessonOn(slots, dates.at(-1))) dates.pop();
  const through = dates.at(-1) ?? null;
  // The series runs at the anchor's time while the anchor teaches in this
  // range; otherwise at the time of its first lesson, so a range without the
  // anchor needs no single-occurrence moves for it.
  const anchorTeaches = dates.some(date => date && weekdayOf(date) === anchor.weekday && runs(anchor, date));
  const base = anchorTeaches || !dates.length ? anchor : slotOn(slots, dates[0]);
  const spec = { time: base.time, duration: base.duration, slots };
  // A date whose lesson time changed because of another row (a removed row, or
  // one whose End Date was shortened) keeps the time BrightPath last gave it on
  // Zoom. Remember that time per date, so the date is moved back to its slot's
  // time; the slot's own `was` only knows that slot's earlier times.
  const moved = previous ? movedDates(previous, slots, dates) : {};

  // The series is PATCHed only when its shape changes. Without saved state, the
  // shape is read from Zoom: the weekdays, and the time of the anchor's days.
  let needsPatch = Boolean(dates.length) && convert;
  if (dates.length && !convert) {
    if (zoomDays !== weeklyDays) needsPatch = true;
    if (previous) {
      if (previous.time !== spec.time || previous.duration !== spec.duration || previous.through !== through) needsPatch = true;
      // A Start Date moved earlier, or a re-import that starts earlier: a lesson
      // the last saved rows did not have and Zoom does not hold is new. A lesson
      // they did have and Zoom lacks was taken off on purpose (cancelled).
      const before = (previous.slots ?? []).map(slotSpec), present = new Set(future.filter(live).map(row => row.date));
      if (dates.some(date => lessonOn(slots, date) && !lessonOn(before, date) && !present.has(date))) needsPatch = true;
    } else {
      const baseRows = future.filter(row => live(row) && slotOn(slots, row.date) && atBase(spec, slotOn(slots, row.date)));
      if (baseRows.length && !baseRows.some(row => row.ms === stamp(row.date, spec.time) && row.minutes === spec.duration)) needsPatch = true;
      if (future.map(row => row.date).sort().at(-1) !== through) needsPatch = true;
      // First reconcile of an older shared or imported meeting: a lesson that
      // runs but has no occurrence is restored by the series PATCH (which a
      // cancelled lesson then blocks).
      const present = new Set(future.filter(live).map(row => row.date));
      if (dates.some(date => runs(slotOn(slots, date), date) && !present.has(date))) needsPatch = true;
    }
    // A lesson we deleted earlier that runs again (its End Date was extended)
    // can only come back through a series PATCH.
    if ((previous?.deleted ?? []).some(date => dates.includes(date) && runs(slotOn(slots, date), date))) needsPatch = true;
  }
  // A future occurrence on a date outside the plan (before the first slot
  // starts, after the series range, or every slot ended so no series can be
  // PATCHed) is deleted one at a time. A one-time meeting has no occurrence ID
  // to delete and is left as it is.
  const strays = convert ? [] : [...new Set(future.filter(live).map(row => row.date))].filter(date => !dates.includes(date)).sort();
  return {
    needsPatch, oneTime, dates, strays, through, today, from, time: spec.time, duration: spec.duration, slots, moved, anchorId: anchor.slotId,
    weeklyDays, meetingId: String(meeting.id), hostId: meeting.host_id, joinUrl: meeting.join_url, topic: meeting.topic,
    input: dates.length ? { startTime: `${dates[0]}T${spec.time}:00`, duration: spec.duration, timezone: "Asia/Kuala_Lumpur", ...(convert ? { type: 8 } : {}),
      recurrence: { type: 2, repeatInterval: 1, weeklyDays, endTimes: dates.length } } : null,
  };
}

/** Read-back after a series PATCH: same meeting, the planned weekdays and
 * count, and every future occurrence on a planned date at the series time or
 * its slot's own time. A lesson that runs must be present; a date whose slot
 * does not run may be missing. `now` is clamped to the plan's day so a lost
 * response can still be verified later without another PATCH. */
export function verifySharedSeries(meeting, plan, now = Date.now()) {
  // Allowlisted field names only: they are shown to the admin.
  const mismatch = field => { throw new Error(`zoom_schedule_not_confirmed:${field}`); };
  if (String(meeting.id) !== plan.meetingId || meeting.host_id !== plan.hostId || meeting.join_url !== plan.joinUrl) throw new Error("zoom_meeting_identity_changed");
  if (meeting.topic !== plan.topic) mismatch("topic");
  if (meeting.type !== 8 || meeting.timezone !== "Asia/Kuala_Lumpur" || Number(meeting.recurrence?.type) !== 2 || Number(meeting.recurrence?.repeat_interval) !== 1) mismatch("recurrence");
  if (String(meeting.recurrence?.weekly_days ?? "").split(",").map(Number).sort((a, b) => a - b).join(",") !== plan.weeklyDays) mismatch("weekly_days");
  if (Number(meeting.recurrence?.end_times) !== plan.dates.length) mismatch("occurrence_dates");
  const at = Math.max(0, Math.min(now, stamp(plan.today, "23:59") + 60000));
  const seen = new Set();
  for (const row of readOccurrences(meeting)) {
    if (row.ms + row.minutes * 60000 <= at) continue;
    const slot = slotOn(plan.slots, row.date);
    if (!live(row) || !plan.dates.includes(row.date) || !slot || seen.has(row.date)) mismatch("occurrence_dates");
    const accepted = [[plan.time, plan.duration], [slot.time, slot.duration], ...(slot.was ?? [])];
    if (!accepted.some(([time]) => row.ms === stamp(row.date, time))) mismatch("start_time");
    if (!accepted.some(([time, minutes]) => row.ms === stamp(row.date, time) && row.minutes === minutes)) mismatch(`duration: expected ${slot.duration} min; Zoom has ${row.minutes} min`);
    seen.add(row.date);
  }
  for (const date of plan.dates) {
    const slot = slotOn(plan.slots, date);
    if (runs(slot, date) && !seen.has(date) && ends(date, slot.time, slot.duration) > at && ends(date, plan.time, plan.duration) > at) mismatch("occurrence_dates");
  }
}

/** Dates that need single-occurrence work and whose lesson has not ended: a
 * running slot at another time than the series (move), or a stray date outside
 * the plan (delete). A planned date without a lesson stays on Zoom. Pure, so
 * the worker can tell without Zoom whether work is due. */
export function workWindow(spec, now = Date.now(), size = 5) {
  const planned = spec.dates.filter(date => {
    const slot = slotOn(spec.slots, date);
    if (!slot || !runs(slot, date) || (atBase(spec, slot) && !slot.was?.length && !spec.moved?.[date]?.length)) return false;
    return Math.max(ends(date, spec.time, spec.duration), ends(date, slot.time, slot.duration)) > now;
  });
  const strays = (spec.strays ?? []).filter(date => {
    const slot = slotOn(spec.slots, date);
    return !spec.dates.includes(date) && Math.max(ends(date, spec.time, spec.duration), slot ? ends(date, slot.time, slot.duration) : 0) > now;
  });
  return [...planned, ...strays].sort().slice(0, size);
}

/** Single-occurrence tasks for the window. Move: an occurrence at the series
 * time goes to its slot's time. Delete: an occurrence of a slot that does not
 * run that day. An occurrence that is missing (cancelled), not available, or
 * at any third time (an Extra loan, a manual change) is never touched.
 * `spec.kept` are the exact times of the Extras and Replacements on this
 * meeting: they are left alone, also at the series time or on a lesson day. */
export function planOccurrenceWork(meeting, spec, now = Date.now(), size = 5) {
  const window = workWindow(spec, now, size), tasks = [], done = [], skipped = [];
  if (!window.length) return { window, tasks, done, skipped };
  const byDate = new Map();
  const kept = row => (spec.kept ?? []).some(([start, minutes]) => row.ms === start && row.minutes === minutes);
  for (const row of readOccurrences(meeting)) if (!kept(row)) byDate.set(row.date, byDate.has(row.date) ? null : row);
  for (const date of window) {
    const slot = slotOn(spec.slots, date), row = byDate.get(date);
    const at = ([time, minutes]) => Boolean(row) && row.ms === stamp(date, time) && row.minutes === minutes;
    // Ours: the series time, or an earlier time of this slot that we set.
    const base = at([spec.time, spec.duration]) || (slot?.was ?? []).some(at) || (spec.moved?.[date] ?? []).some(at);
    const own = Boolean(slot) && at([slot.time, slot.duration]);
    if (runs(slot, date)) {
      if (!row || !live(row)) skipped.push(date);
      else if (own) done.push(date);
      else if (base && ends(date, slot.time, slot.duration) > now) {
        tasks.push({ kind: "move", date, occurrenceId: row.id, startTime: new Date(stamp(date, slot.time)).toISOString(), duration: slot.duration });
      } else skipped.push(date);
    } else if (!row || !live(row)) done.push(date);
    else if (base || own) tasks.push({ kind: "delete", date, occurrenceId: row.id });
    else skipped.push(date);
  }
  return { window, tasks, done, skipped };
}

/** Permanent Remove: what brings this meeting back to its plain weekly schedule,
 * every lesson on its own day at its own time. An occurrence anywhere else (an
 * Extra, a Replacement, a day moved on Zoom) goes to a lesson day that is empty:
 * the day it was borrowed from (`home`, occurrence ID to date) or its own day
 * first. One that is left over, also on a day without a lesson, is deleted:
 * Import would read it as one more weekly row. `short` counts the lesson days that
 * no occurrence is left for: only a series PATCH brings those back. Pure.
 * @param {any} meeting @param {any} plan @param {number} [now] @param {Map<string, string>} [home] */
export function weeklyResetWork(meeting, plan, now = Date.now(), home = new Map()) {
  const filled = new Set(), free = [];
  for (const row of readOccurrences(meeting).filter(item => live(item) && item.ms > now)) {
    const slot = plan.dates.includes(row.date) ? ownerOn(plan.slots, row.date) : null;
    if (slot && !filled.has(row.date) && row.ms === stamp(row.date, slot.time) && row.minutes === slot.duration) filled.add(row.date);
    else free.push(row);
  }
  let empty = plan.dates.filter(date => {
    const slot = slotOn(plan.slots, date);
    return runs(slot, date) && !filled.has(date) && stamp(date, slot.time) > now;
  });
  const moves = [];
  for (const belongs of [(row, date) => home.get(row.id) === date, (row, date) => !home.has(row.id) && row.date === date, () => true]) {
    empty = empty.filter(date => {
      const index = free.findIndex(row => belongs(row, date));
      if (index < 0) return true;
      const [row] = free.splice(index, 1), slot = slotOn(plan.slots, date);
      moves.push({ occurrenceId: row.id, startTime: new Date(stamp(date, slot.time)).toISOString(), duration: slot.duration });
      return false;
    });
  }
  return { moves, deletes: free.map(row => row.id), short: empty.length };
}

/** Dates of `done` whose slot does not run: deleted (or already absent). */
export function deletedDates(spec, dates) {
  return dates.filter(date => !runs(slotOn(spec.slots, date), date));
}
