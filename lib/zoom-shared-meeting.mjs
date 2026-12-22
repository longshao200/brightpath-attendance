// One Zoom meeting shared by several Weekly Slots of a class (Class Model V2).
//
// Zoom's weekly series has one time and one range. BrightPath slots may differ
// in time and in their own Start/End Dates. The series therefore keeps the
// anchor slot's time and runs from today to the latest lesson; every occurrence
// is then either kept, moved to its slot's own time, or deleted because its
// slot does not run that day (before its Start Date or after its End Date).
// All functions here are pure: they read a Zoom meeting and the saved slots and
// say what to change. Malaysia time (UTC+8) throughout.

const DAY = 86400000;
const MAX_OCCURRENCES = 50;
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
// One weekday may hold several slots with dates that do not overlap (a teacher
// handoff). A date belongs to the slot that runs then; a date none of them
// runs (before, between or after them) to the last one started by then, else
// the first.
const slotOn = (slots, date) => {
  const day = slots.filter(slot => slot.weekday === weekdayOf(date)).sort((a, b) => a.startDate.localeCompare(b.startDate));
  return day.find(slot => runs(slot, date)) ?? day.filter(slot => slot.startDate <= date).at(-1) ?? day[0];
};
const overlap = (a, b) => a.startDate <= (b.endDate ?? "9999-12-31") && b.startDate <= (a.endDate ?? "9999-12-31");
const atBase = (spec, slot) => slot.time === spec.time && slot.duration === spec.duration;
const ends = (date, time, duration) => stamp(date, time) + duration * 60000;

function readOccurrences(meeting) {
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
  const oneTime = meeting.type === 2;
  if (!rawSlots.length || (meeting.type !== 8 && !oneTime) || String(meeting.id) !== String(mapping.zoom_meeting_id)
    || meeting.host_id !== mapping.zoom_host_id || !/^https:\/\//.test(String(meeting.join_url ?? ""))) fail();
  if (!oneTime && (!meeting.recurrence || Number(meeting.recurrence.type) !== 2 || Number(meeting.recurrence.repeat_interval) !== 1)) fail();
  const slots = rawSlots.map(slotSpec);
  // A slot whose time changed since the last run may still have occurrences at
  // its earlier time(s); those are BrightPath's own moves and may move again.
  for (const slot of slots) {
    const before = (previous?.slots ?? []).find(row => row.slotId !== undefined && row.slotId === slot.slotId);
    const was = [...(before?.was ?? []), ...(before ? [[before.time, before.duration]] : [])]
      .filter(([time, minutes], index, all) => !(time === slot.time && minutes === slot.duration) && all.findIndex(([t, m]) => t === time && m === minutes) === index);
    if (was.length) slot.was = was;
  }
  // Zoom repeats a weekday once a week: two slots on one weekday may share only
  // when their dates do not overlap (a teacher handoff).
  if (slots.some((slot, i) => slots.slice(0, i).some(other => other.weekday === slot.weekday && overlap(other, slot)))) fail();
  // The anchor keeps its role while it exists; otherwise the earliest slot
  // (input order breaks ties) becomes the anchor. The meeting is never deleted.
  const anchor = slots.find(slot => mapping.class_slot_id !== undefined && mapping.class_slot_id !== null && slot.slotId === String(mapping.class_slot_id))
    ?? [...slots].sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  const spec = { time: anchor.time, duration: anchor.duration, slots };
  const today = dateOf(now);
  // Today stays in the series while a lesson of today has not ended.
  const from = slots.some(slot => runs(slot, today) && slot.weekday === weekdayOf(today) && ends(today, slot.time, slot.duration) > now) ? today : addDays(today, 1);
  const future = readOccurrences(meeting).filter(row => row.ms + row.minutes * 60000 > now);

  // Range: to the last lesson of the latest-ending slot. A slot without an End
  // Date keeps the existing horizon (or fifty weeks for a meeting with none).
  const lastLesson = slot => {
    if (!slot.endDate) return null;
    let date = slot.endDate;
    while (weekdayOf(date) !== slot.weekday) date = addDays(date, -1);
    return date >= (slot.startDate > from ? slot.startDate : from) ? date : null;
  };
  const open = slots.some(slot => !slot.endDate);
  const lastDates = slots.map(lastLesson).filter(Boolean).sort();
  const horizon = previous?.through ?? future.map(row => row.date).sort().at(-1) ?? null;
  let through = open ? [horizon, ...lastDates].filter(Boolean).sort().at(-1) ?? null : lastDates.at(-1) ?? null;
  const weekdays = new Set(slots.map(slot => slot.weekday));
  const dates = [];
  // Every slot has ended: no future lesson, so no planned date at all (not a
  // fresh fifty-occurrence range).
  const ended = !open && !lastDates.length;
  // The series starts at the first lesson: no slot runs before its Start Date.
  const firstStart = slots.map(slot => slot.startDate).sort()[0];
  const begin = firstStart > from ? firstStart : from;
  for (let date = begin; !ended && (through ? date <= through : dates.length < MAX_OCCURRENCES) && date <= addDays(begin, 400); date = addDays(date, 1)) {
    if (weekdays.has(weekdayOf(date))) dates.push(date);
  }
  if (dates.length > MAX_OCCURRENCES) {
    // A dated range that Zoom cannot hold is refused; an open one is capped.
    if (!open) fail();
    dates.length = MAX_OCCURRENCES;
  }
  through = dates.at(-1) ?? null;
  const weeklyDays = [...weekdays].map(weekday => weekday + 1).sort((a, b) => a - b).join(",");

  // The series is PATCHed only when its shape changes. Without saved state, the
  // shape is read from Zoom: the weekdays, and the time of the anchor's days.
  let needsPatch = Boolean(dates.length) && oneTime;
  if (dates.length && !oneTime) {
    const zoomDays = String(meeting.recurrence.weekly_days ?? "").split(",").map(Number).sort((a, b) => a - b).join(",");
    if (zoomDays !== weeklyDays) needsPatch = true;
    if (previous) {
      if (previous.time !== spec.time || previous.duration !== spec.duration || previous.through !== through) needsPatch = true;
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
  const strays = oneTime ? [] : [...new Set(future.filter(live).map(row => row.date))].filter(date => !dates.includes(date)).sort();
  return {
    needsPatch, oneTime, dates, strays, through, today, from, time: spec.time, duration: spec.duration, slots, anchorId: anchor.slotId,
    weeklyDays, meetingId: String(meeting.id), hostId: meeting.host_id, joinUrl: meeting.join_url, topic: meeting.topic,
    input: dates.length ? { startTime: `${dates[0]}T${spec.time}:00`, duration: spec.duration, timezone: "Asia/Kuala_Lumpur", ...(oneTime ? { type: 8 } : {}),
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
    if (!accepted.some(([time, minutes]) => row.ms === stamp(row.date, time) && row.minutes === minutes)) mismatch("duration");
    seen.add(row.date);
  }
  for (const date of plan.dates) {
    const slot = slotOn(plan.slots, date);
    if (runs(slot, date) && !seen.has(date) && ends(date, slot.time, slot.duration) > at && ends(date, plan.time, plan.duration) > at) mismatch("occurrence_dates");
  }
}

/** Dates that need single-occurrence work and whose lesson has not ended: a
 * running slot at another time than the series (move), or a date whose slot
 * does not run (delete). Pure, so the worker can tell without Zoom whether work
 * is due. */
export function workWindow(spec, now = Date.now(), size = 5) {
  const planned = spec.dates.filter(date => {
    const slot = slotOn(spec.slots, date);
    if (!slot || (runs(slot, date) && atBase(spec, slot) && !slot.was?.length)) return false;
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
 * at any third time (an Extra loan, a manual change) is never touched. */
export function planOccurrenceWork(meeting, spec, now = Date.now(), size = 5) {
  const window = workWindow(spec, now, size), tasks = [], done = [], skipped = [];
  if (!window.length) return { window, tasks, done, skipped };
  const byDate = new Map();
  for (const row of readOccurrences(meeting)) byDate.set(row.date, byDate.has(row.date) ? null : row);
  for (const date of window) {
    const slot = slotOn(spec.slots, date), row = byDate.get(date);
    const at = ([time, minutes]) => Boolean(row) && row.ms === stamp(date, time) && row.minutes === minutes;
    // Ours: the series time, or an earlier time of this slot that we set.
    const base = at([spec.time, spec.duration]) || (slot?.was ?? []).some(at);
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

/** Dates of `done` whose slot does not run: deleted (or already absent). */
export function deletedDates(spec, dates) {
  return dates.filter(date => !runs(slotOn(spec.slots, date), date));
}
