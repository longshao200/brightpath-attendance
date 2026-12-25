// One Zoom meeting shared by several Weekly Slots of a class (Class Model V2).
//
// Zoom's weekly series has one time and one range, and holds at most fifty
// occurrences. BrightPath slots may differ in time and in their own Start/End
// Dates. The series therefore covers one period at a time: from the next
// lesson until a slot starts or ends (or fifty dates), on the weekdays whose
// slots run in that period, at the anchor slot's time. Every occurrence is then
// either kept, moved to its slot's own time, or deleted because its slot does
// not run that day. Once a period is over, the same meeting is moved on to the
// next one (see advanceSharedPeriods in zoom-class-sync.ts).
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

/** The period the series holds now. It starts at the next lesson on or after
 * `from` and takes the weekdays that have a lesson in that first week. It ends
 * before a lesson on another weekday (a slot starting later), or where one of
 * its weekdays stops for more than two weeks (a slot ended), and holds at most
 * fifty dates. A short gap inside a weekday stays in the period; its days are
 * deleted one by one. Pure.
 * @param {any[]} slots @param {string} from */
export function currentPeriod(slots, from) {
  const firstStart = slots.map(slot => slot.startDate).sort()[0];
  let begin = firstStart > from ? firstStart : from;
  const last = addDays(begin, 400);
  while (begin <= last && !lessonOn(slots, begin)) begin = addDays(begin, 1);
  if (begin > last) return { dates: [], weekdays: new Set(slots.map(slot => slot.weekday)) };
  const weekdays = new Set();
  for (let i = 0; i < 7; i++) if (lessonOn(slots, addDays(begin, i))) weekdays.add(weekdayOf(addDays(begin, i)));
  const dates = [];
  for (let date = begin; date <= last && dates.length < MAX_OCCURRENCES; date = addDays(date, 1)) {
    if (!weekdays.has(weekdayOf(date))) {
      if (lessonOn(slots, date)) break;
      continue;
    }
    if (!lessonOn(slots, date) && !lessonOn(slots, addDays(date, 7)) && !lessonOn(slots, addDays(date, 14))) break;
    dates.push(date);
  }
  while (dates.length && !lessonOn(slots, dates.at(-1))) dates.pop();
  return { dates, weekdays };
}

/** The first period of a new meeting for one Weekly Slot: from its next lesson
 * (today while today's lesson has not ended) to its End Date, at most fifty
 * dates. A slot with no lesson left starts at its Start Date. Pure.
 * @param {any} slot @param {number} [now] */
export function newMeetingPeriod(slot, now = Date.now()) {
  const spec = slotSpec(slot), today = dateOf(now);
  const from = runs(spec, today) && spec.weekday === weekdayOf(today) && ends(today, spec.time, spec.duration) > now ? today : addDays(today, 1);
  let dates = currentPeriod([spec], from).dates;
  if (!dates.length) dates = currentPeriod([spec], spec.startDate).dates;
  return { spec, dates, through: dates.at(-1) ?? null };
}

/** Whether the saved period is over while a slot still has lessons after it:
 * the meeting must move on to the next period. Reads no provider.
 * @param {{through?: string|null, slots?: any[]}} state @param {number} [now] */
export function periodDue(state, now = Date.now()) {
  if (!state?.through || !Array.isArray(state.slots)) return false;
  const today = dateOf(now);
  if (state.through >= today) return false;
  return currentPeriod(state.slots.map(slotSpec), today).dates.length > 0;
}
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
// An occurrence a Replacement or an Extra placed on this meeting (the upper
// layer): exactly at that lesson's own date, time and length.
const isUpper = (upper, row) => (upper ?? []).some(own => row.ms === stamp(own.date, own.time) && row.minutes === own.minutes);

// A lesson on top that shares the day's link: an earlier lesson holds the day, so it needs no occurrence itself.
const sharesDay = own => Boolean(own.lesson) && !own.need;

/** Lay the lessons that BrightPath put on top (`placed`: Replacements and
 * Extras) over the Weekly Slots. `off` / `soft` name, per date, the slots whose
 * lesson that day was taken away (replaced, on its own meeting, or cancelled
 * long ago) or cancelled in BrightPath only. Zoom keeps one occurrence a day, at
 * the earliest lesson; the others use the same link. Returns `upper` (every
 * occurrence on top; `need` marks those Zoom must have), `gone` (days whose own
 * occurrence is free) and `away` (days whose own occurrence may be missing). Pure.
 * @param {any[]} slots @param {any[]} placed @param {Map<string, Set<string>>} off @param {Map<string, Set<string>>} soft */
export function layUpper(slots, placed, off, soft) {
  const upper = [], gone = new Set(), away = new Set(soft.keys());
  for (const date of new Set([...off.keys(), ...placed.map(row => row.date)])) {
    const own = slots.filter(slot => slot.weekday === weekdayOf(date) && runs(slot, date)).sort((a, b) => a.time.localeCompare(b.time));
    const left = own.filter(slot => !off.get(date)?.has(String(slot.slotId))), taught = left.filter(slot => !soft.get(date)?.has(String(slot.slotId)));
    const rows = placed.filter(row => row.date === date).sort((a, b) => a.time.localeCompare(b.time));
    const first = rows.find(row => row.lesson);
    const holds = Boolean(first) && !rows.some(row => !row.lesson && !row.kept) && !(taught[0] && taught[0].time <= first.time);
    for (const row of rows) upper.push(holds && row === first ? { ...row, need: true } : row);
    if (holds || !left.length) { if (holds || off.has(date)) { gone.add(date); away.add(date); } }
    else if (left[0] !== own[0]) {
      // The day's first lesson is away and a later one is taught: that one now holds the day.
      upper.push({ date, time: left[0].time, minutes: left[0].duration, need: true });
      gone.add(date); away.add(date);
    }
  }
  return { upper, gone, away: [...away].sort() };
}

// A lesson on top belongs to this period unless its date comes in a later one.
const neededNow = (slots, dates, upper, now) => {
  const next = dates.length ? currentPeriod(slots, addDays(dates.at(-1), 1)).dates[0] : null;
  return upper.filter(own => own.need && stamp(own.date, own.time) > now && (!next || own.date < next));
};
const spareCount = (dates, need, gone) => Math.max(0, need.length - dates.filter(date => gone.has(date)).length);

/** Compare Zoom with the plan and say how to put the missing lessons on it.
 * An occurrence BrightPath no longer needs (the day of a replaced lesson, a
 * spare after the last date, a place a Replacement left) is moved to a missing
 * lesson; what is left over is deleted. `short` counts the lessons that still
 * need a new occurrence. `regular` also looks for weekly lessons. Pure.
 * @param {any} meeting @param {any} plan @param {{upper: any[], gone: Set<string>, away: string[]}} layer @param {any[]} vacated @param {boolean} regular @param {number} [now] */
export function planUpperFit(meeting, plan, layer, vacated, regular, now = Date.now()) {
  const rows = readOccurrences(meeting).filter(row => live(row) && row.id && row.ms + row.minutes * 60000 > now), taken = new Set(), missing = [], freed = new Set();
  const take = match => { const row = rows.find(item => !taken.has(item) && match(item)); if (row) taken.add(row); return Boolean(row); };
  const sharing = layer.upper.filter(sharesDay);
  for (const own of layer.upper) {
    if (sharesDay(own)) continue;
    const found = take(row => isUpper([own], row));
    if (!found && plan.need.some(item => item.date === own.date && item.time === own.time && item.minutes === own.minutes)) missing.push(own);
  }
  for (const date of plan.dates) {
    if (layer.gone.has(date)) continue;
    // The day may still stand at the time of another lesson that held it: its later lesson while the first one
    // was away, or a lesson on top that has left or no longer holds the day.
    const slot = slotOn(plan.slots, date), at = (row, time, minutes) => row.ms === stamp(date, time) && row.minutes === minutes;
    const later = row => runs(slot, date) && !at(row, plan.time, plan.duration) && (((isUpper(vacated, row) || isUpper(sharing, row)) && !at(row, slot.time, slot.duration))
      || plan.slots.some(other => other.weekday === slot.weekday && other.time > slot.time && at(row, other.time, other.duration)));
    if (rows.some(row => row.date === date && !taken.has(row) && later(row))) freed.add(date);
    const found = take(row => row.date === date && !later(row));
    // `away` is here a day cancelled in BrightPath only: it keeps its place on Zoom, so it gets that back too.
    if (!found && (freed.has(date) || (regular && !layer.away.includes(date))) && runs(slot, date) && stamp(date, slot.time) > now) missing.push({ date, time: slot.time, minutes: slot.duration });
  }
  const free = rows.filter(row => !taken.has(row) && (layer.gone.has(row.date) || freed.has(row.date) || isUpper(vacated, row) || isUpper(sharing, row)
    || (plan.through && row.date > plan.through && row.ms === stamp(row.date, plan.time) && row.minutes === plan.duration)));
  const moves = [], waiting = [];
  for (const pass of [true, false]) for (const own of pass ? missing : waiting.splice(0)) {
    const at = free.findIndex(row => !pass || row.date === own.date);
    if (at < 0) waiting.push(own);
    else moves.push({ occurrenceId: free.splice(at, 1)[0].id, startTime: new Date(stamp(own.date, own.time)).toISOString(), duration: own.minutes });
  }
  return { moves, deletes: free.map(row => row.id), short: waiting.length };
}

/** What the shared meeting should look like now, and whether the series itself
 * (weekdays, anchor time or range) must be PATCHed. `previous` is the state
 * saved after the last successful run, if any. Throws when Zoom does not show
 * the meeting this mapping owns, or the slots cannot share one series.
 * `upper` lists the Replacement/Extra occurrences on the meeting: never strays.
 * Those marked `need` must be on Zoom in this period; when `gone` days cannot
 * give them an occurrence, the series gets spare ones after its last date.
 * @param {any} meeting @param {any} mapping @param {any[]} rawSlots @param {number} [now] @param {any} [previous] @param {any[]} [upper] @param {Set<string>} [gone] */
export function planSharedMeeting(meeting, mapping, rawSlots, now = Date.now(), previous = null, upper = [], gone = new Set()) {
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

  // Period: from the next lesson, while the same weekdays have running slots,
  // at most fifty dates. No future lesson (every slot ended): no date at all.
  const period = currentPeriod(slots, from), weekdays = period.weekdays;
  // A period cut at fifty dates keeps the end the series already has (saved,
  // else Zoom's last occurrence), so a save does not move it; the worker
  // extends it once it is reached.
  const regular = future.filter(row => !isUpper(upper, row));
  const horizon = previous?.through ?? regular.map(row => row.date).sort().at(-1) ?? null;
  const capped = period.dates.length === MAX_OCCURRENCES && horizon && horizon >= period.dates[0] && horizon < period.dates.at(-1);
  const dates = capped ? period.dates.filter(date => date <= horizon) : period.dates;
  while (dates.length && !lessonOn(slots, dates.at(-1))) dates.pop();
  // Every lesson placed on top needs an occurrence too: one of a day that is no
  // longer taught, else a spare. All of them count towards Zoom's fifty; what
  // does not fit moves to the next period.
  let need = neededNow(slots, dates, upper, now), spares = spareCount(dates, need, gone);
  while (dates.length > 1 && dates.length + spares > MAX_OCCURRENCES) {
    do dates.pop(); while (dates.length > 1 && !lessonOn(slots, dates.at(-1)));
    need = neededNow(slots, dates, upper, now); spares = spareCount(dates, need, gone);
  }
  const count = dates.length + spares;
  const through = dates.at(-1) ?? null;
  // The series runs at the anchor's time while the anchor teaches in this
  // period; otherwise at the time of the period's first lesson, so a period
  // without the anchor needs no single-occurrence moves for it.
  const anchorTeaches = dates.some(date => date && weekdayOf(date) === anchor.weekday && runs(anchor, date));
  const base = anchorTeaches || !dates.length ? anchor : slotOn(slots, dates[0]);
  const spec = { time: base.time, duration: base.duration, slots };
  // A date whose lesson time changed because of another row (a removed row, or
  // one whose End Date was shortened) keeps the time BrightPath last gave it on
  // Zoom. Remember that time per date, so the date is moved back to its slot's
  // time; the slot's own `was` only knows that slot's earlier times.
  const moved = previous ? movedDates(previous, slots, dates) : {};
  const weeklyDays = [...weekdays].map(weekday => weekday + 1).sort((a, b) => a - b).join(",");

  // The series is PATCHed only when its shape changes. Without saved state, the
  // shape is read from Zoom: the weekdays, and the time of the anchor's days.
  let needsPatch = Boolean(dates.length) && convert;
  if (dates.length && !convert) {
    const zoomDays = String(meeting.recurrence.weekly_days ?? "").split(",").map(Number).sort((a, b) => a - b).join(",");
    if (zoomDays !== weeklyDays) needsPatch = true;
    if (previous) {
      if (previous.time !== spec.time || previous.duration !== spec.duration || previous.through !== through) needsPatch = true;
    } else {
      const baseRows = future.filter(row => live(row) && slotOn(slots, row.date) && atBase(spec, slotOn(slots, row.date)));
      if (baseRows.length && !baseRows.some(row => row.ms === stamp(row.date, spec.time) && row.minutes === spec.duration)) needsPatch = true;
      if (regular.map(row => row.date).sort().at(-1) !== through) needsPatch = true;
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
  const strays = convert ? [] : [...new Set(future.filter(row => live(row) && !isUpper(upper, row)).map(row => row.date))].filter(date => !dates.includes(date)).sort();
  return {
    needsPatch, oneTime, dates, count, need, strays, through, today, from, time: spec.time, duration: spec.duration, slots, moved, anchorId: anchor.slotId,
    weeklyDays, meetingId: String(meeting.id), hostId: meeting.host_id, joinUrl: meeting.join_url, topic: meeting.topic,
    input: dates.length ? { startTime: `${dates[0]}T${spec.time}:00`, duration: spec.duration, timezone: "Asia/Kuala_Lumpur", ...(convert ? { type: 8 } : {}),
      recurrence: { type: 2, repeatInterval: 1, weeklyDays, endTimes: count } } : null,
  };
}

/** Read-back after a series PATCH: same meeting, the planned weekdays and
 * count, and every future occurrence on a planned date at the series time or
 * its slot's own time. A lesson that runs must be present; a date whose slot
 * does not run may be missing. The upper layer is expected too: an occurrence of
 * a Replacement/Extra (`plan.upper`) is accepted, and a day whose lesson was
 * replaced or cancelled (`plan.away`) may be missing. `plan.partial`: the lessons
 * on top are not placed yet, so spare occurrences after the last date are fine
 * and a missing lesson is not judged. `now` is clamped to the plan's day so a lost
 * response can still be verified later without another PATCH. */
export function verifySharedSeries(meeting, plan, now = Date.now()) {
  // Allowlisted field names only: they are shown to the admin.
  const mismatch = field => { throw new Error(`zoom_schedule_not_confirmed:${field}`); };
  if (String(meeting.id) !== plan.meetingId || meeting.host_id !== plan.hostId || meeting.join_url !== plan.joinUrl) throw new Error("zoom_meeting_identity_changed");
  if (meeting.topic !== plan.topic) mismatch("topic");
  if (meeting.type !== 8 || meeting.timezone !== "Asia/Kuala_Lumpur" || Number(meeting.recurrence?.type) !== 2 || Number(meeting.recurrence?.repeat_interval) !== 1) mismatch("recurrence");
  if (String(meeting.recurrence?.weekly_days ?? "").split(",").map(Number).sort((a, b) => a - b).join(",") !== plan.weeklyDays) mismatch("weekly_days");
  if (Number(meeting.recurrence?.end_times) !== (plan.count ?? plan.dates.length)) mismatch("occurrence_dates");
  const at = Math.max(0, Math.min(now, stamp(plan.today, "23:59") + 60000));
  const seen = new Set();
  for (const row of readOccurrences(meeting)) {
    if (row.ms + row.minutes * 60000 <= at) continue;
    const slot = slotOn(plan.slots, row.date);
    const regular = live(row) && plan.dates.includes(row.date) && slot && !seen.has(row.date)
      && [[plan.time, plan.duration], [slot.time, slot.duration], ...(slot.was ?? [])].some(([time, minutes]) => row.ms === stamp(row.date, time) && row.minutes === minutes);
    if (!regular && (live(row) ? isUpper(plan.upper, row) : plan.away?.includes(row.date))) continue;
    if (plan.partial && live(row) && plan.through && row.date > plan.through && row.ms === stamp(row.date, plan.time) && row.minutes === plan.duration) continue;
    if (!live(row) || !plan.dates.includes(row.date) || !slot || seen.has(row.date)) mismatch("occurrence_dates");
    const accepted = [[plan.time, plan.duration], [slot.time, slot.duration], ...(slot.was ?? [])];
    if (!accepted.some(([time]) => row.ms === stamp(row.date, time))) mismatch("start_time");
    if (!accepted.some(([time, minutes]) => row.ms === stamp(row.date, time) && row.minutes === minutes)) mismatch(`duration: expected ${slot.duration} min; Zoom has ${row.minutes} min`);
    seen.add(row.date);
  }
  if (!plan.partial) for (const date of plan.dates) {
    const slot = slotOn(plan.slots, date);
    if (runs(slot, date) && !seen.has(date) && !plan.away?.includes(date) && ends(date, slot.time, slot.duration) > at && ends(date, plan.time, plan.duration) > at) mismatch("occurrence_dates");
  }
}

/** Dates that need single-occurrence work and whose lesson has not ended: a
 * running slot at another time than the series (move), or a date whose slot
 * does not run (delete). Pure, so the worker can tell without Zoom whether work
 * is due. */
export function workWindow(spec, now = Date.now(), size = 5) {
  const planned = spec.dates.filter(date => {
    const slot = slotOn(spec.slots, date);
    if (!slot || (runs(slot, date) && atBase(spec, slot) && !slot.was?.length && !spec.moved?.[date]?.length)) return false;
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
 * at any third time (a manual change) is never touched, nor is an occurrence of
 * a Replacement or an Extra (`spec.upper`), whatever its date and time. */
export function planOccurrenceWork(meeting, spec, now = Date.now(), size = 5) {
  const window = workWindow(spec, now, size), tasks = [], done = [], skipped = [];
  if (!window.length) return { window, tasks, done, skipped };
  const byDate = new Map(), onTop = (spec.upper ?? []).filter(own => !sharesDay(own));
  for (const row of readOccurrences(meeting)) if (!isUpper(onTop, row)) byDate.set(row.date, byDate.has(row.date) ? null : row);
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

/** Dates of `done` whose slot does not run: deleted (or already absent). */
export function deletedDates(spec, dates) {
  return dates.filter(date => !runs(slotOn(spec.slots, date), date));
}
