export function shouldReconcileZoomSlot({ changedSlotIds, classSlotId, current, providerAccountKey, providerMappingStatus, desiredTopic }) {
  if (desiredTopic !== undefined && current?.zoom_topic_snapshot !== desiredTopic) return true;
  if (changedSlotIds === undefined) return true;
  if (changedSlotIds.includes(String(classSlotId))) return true;
  if (!current || String(current.provider_account_key) !== String(providerAccountKey)) return true;
  return current.reconciliation_state !== "MATCHED" || providerMappingStatus !== "ACTIVE";
}

// A series extension must preserve every remaining original occurrence and
// its current expiry. Never apply the normal new-series 50-occurrence default.
const DAY = 86400000;
const dateOf = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const minute = value => String(value ?? "").slice(0, 5);
const slotDate = value => String(value ?? "").slice(0, 10);
const fail = () => { throw new Error("zoom_shared_addition_unverified"); };
const stamp = (date, time) => Date.parse(date + "T" + time + ":00+08:00");
const dayNumber = date => new Date(date + "T00:00:00Z").getUTCDay() + 1;
const daysFor = slots => [...new Set(slots.map(slot => Number(slot.weekday) + 1))].sort((a,b) => a-b).join(",");
function expectedDates(slots, from, through) {
  if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(through)) || Date.parse(through)-Date.parse(from)>366*DAY) fail();
  const dates = [];
  for (let date = from; date <= through; date = new Date(Date.parse(date + "T00:00:00Z") + DAY).toISOString().slice(0,10)) {
    if (slots.some(slot => dayNumber(date) === Number(slot.weekday)+1 && date >= slotDate(slot.start_date))) dates.push(date);
    if (dates.length > 50) fail();
  }
  return dates;
}

// [time, minutes] of a slot. A slot on another time than the series is kept in
// the same meeting by moving its single occurrences (see planOccurrenceOverrides).
const span = slot => [minute(slot.start_time), (stamp("2026-01-01", minute(slot.end_time)) - stamp("2026-01-01", minute(slot.start_time))) / 60000];
const sameSpan = (a, b) => a[0] === b[0] && a[1] === b[1];
function overrideSlots(slots, base) {
  return slots.filter(slot => !sameSpan(span(slot), base)).map(slot => ({
    slotId: slot.class_slot_id === undefined ? undefined : String(slot.class_slot_id), weekday: Number(slot.weekday), time: span(slot)[0], duration: span(slot)[1],
  }));
}
// An occurrence on an override weekday is at the series time until it is moved.
function accepted(base, overrides) {
  return date => {
    const own = overrides.find(row => row.weekday + 1 === dayNumber(date));
    return own ? [base, [own.time, own.duration]] : [base];
  };
}
// Actual future dates may lack a date only when every accepted time there ended.
function sameFutureDates(actual, expected, acceptedAt, now) {
  const has = new Set(actual);
  if (actual.some(date => !expected.includes(date))) fail();
  for (const date of expected) {
    if (!has.has(date) && acceptedAt(date).some(([time, minutes]) => stamp(date, time) + minutes * 60000 > now)) fail();
  }
}

function occurrenceDates(meeting, time, duration, today, now, acceptedAt = () => [[time, duration]]) {
  if (!Array.isArray(meeting.occurrences)) fail();
  const ids = new Set(), dates = new Set();
  for (const row of meeting.occurrences) {
    const ms = Date.parse(row.start_time ?? "");
    if (!row.occurrence_id || ids.has(row.occurrence_id) || !Number.isFinite(ms)) fail();
    ids.add(row.occurrence_id);
    if (dateOf(ms) < today || ms + Number(row.duration ?? meeting.duration) * 60000 <= now) continue;
    // Today's lesson stays in the series while it has not ended. A moved or
    // deleted future occurrence still refuses: an exact plain week is required.
    const minutes = Number(row.duration ?? meeting.duration);
    if (!["available", ""].includes(String(row.status ?? "").toLowerCase())
      || !acceptedAt(dateOf(ms)).some(([at, length]) => length === minutes && ms === stamp(dateOf(ms), at))
      || dates.has(dateOf(ms))) fail();
    dates.add(dateOf(ms));
  }
  return [...dates].sort();
}

/** Extend an ordinary weekly series (or convert a one-time meeting to one)
 * at one wall-clock time, with each new weekday starting at its first natural
 * future occurrence. The Zoom series is one date range: it runs from the first
 * future date to the latest Weekly Slot End Date, and may be extended past the
 * original expiry, never shortened. Zoom cannot end one weekday earlier than
 * another, so it may hold occurrences after a slot's own End Date; lessons in
 * the system still follow each slot's own dates. A provider exception,
 * incomplete horizon, or >50 resulting dates is not a safe automatic extension. */
export function planSharedZoomAddition(meeting, mapping, members, additions, now = Date.now()) {
  const oneTime = meeting.type === 2;
  // Zoom reports start times as UTC instants and every check below compares
  // instants, so a meeting created in another time zone (common for imported
  // meetings) is compared correctly; the PATCH sets Asia/Kuala_Lumpur.
  if (!members.length || !additions.length || (meeting.type !== 8 && !oneTime)
    || String(meeting.id) !== String(mapping.zoom_meeting_id) || meeting.host_id !== mapping.zoom_host_id || !/^https:\/\//.test(String(meeting.join_url ?? ""))) fail();
  if (!oneTime && (!meeting.recurrence || Number(meeting.recurrence.type) !== 2 || Number(meeting.recurrence.repeat_interval) !== 1)) fail();
  // The series keeps the time of its anchor slot (the mapping's representative,
  // else the first member). Slots at another time join the same meeting and
  // their occurrences are moved one by one after the series PATCH.
  const all = [...members, ...additions];
  const anchor = members.find(slot => mapping.class_slot_id !== undefined && String(slot.class_slot_id) === String(mapping.class_slot_id)) ?? members[0];
  const base = span(anchor), [time, duration] = base, end = minute(anchor.end_time);
  if (all.some(slot => !(span(slot)[1] > 0)) || new Set(all.map(slot => Number(slot.weekday))).size !== all.length) fail();
  const overrides = overrideSlots(all, base), acceptedAt = accepted(base, overrides);
  // The rebuilt series starts today while today's lesson has not ended, so a
  // PATCH at any time keeps that lesson; otherwise it starts tomorrow.
  const today = dateOf(now);
  let from = stamp(today, end) > now ? today : dateOf(now + DAY);
  const oldDays = daysFor(members), newDays = daysFor(all);
  let original;
  if (oneTime) {
    // A one-time meeting is converted in place (same ID and join link) at the
    // slot time. Its lesson is kept while it has not ended; after that the
    // meeting is rebuilt from tomorrow like a series that ran out.
    const ms = Date.parse(meeting.start_time ?? "");
    if (members.length !== 1 || !Number.isFinite(ms) || Number(meeting.duration) !== duration
      || ms !== stamp(dateOf(ms), time) || String(dayNumber(dateOf(ms))) !== oldDays) fail();
    original = ms + duration * 60000 > now ? [dateOf(ms)] : [];
  } else {
    const actualDays = String(meeting.recurrence.weekly_days ?? "").split(",").map(Number).sort((a,b)=>a-b).join(",");
    if (actualDays !== oldDays) fail();
    original = occurrenceDates(meeting,time,duration,today,now,acceptedAt);
  }
  const endDates = all.map(slot => slotDate(slot.end_date)).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date));
  let through;
  if (original.length) {
    const originalThrough = original.at(-1);
    if (!oneTime) {
      const recurrence = meeting.recurrence;
      // Establish a finite, complete end before expanding. When Zoom supplies an
      // end date use the scheduled last date; otherwise require a full count
      // including earlier occurrences (caller requests previous occurrences).
      if (recurrence.end_date_time) {
        const expiry = Date.parse(recurrence.end_date_time);
        if (!Number.isFinite(expiry) || dateOf(expiry) < originalThrough) fail();
        const next = expectedDates(members,from,dateOf(expiry));
        if (next.at(-1) !== originalThrough) fail();
      } else if (!Number.isInteger(Number(recurrence.end_times)) || Number(recurrence.end_times) !== meeting.occurrences.length) fail();
    }
    sameFutureDates(original, expectedDates(members,from,originalThrough), acceptedAt, now);
    // The new range ends at the latest configured End Date; open-ended slots
    // keep the original horizon. Never end before the original last date.
    through = [originalThrough, ...endDates].sort().at(-1);
  } else {
    // Every original lesson has ended: nothing remains to preserve, so the
    // same meeting is rebuilt for the new range, from tomorrow. Only a series
    // that provably ran out (not one whose lessons were deleted) qualifies,
    // and the range needs an End Date.
    const recurrence = meeting.recurrence ?? {}, occurrences = meeting.occurrences ?? [];
    const last = occurrences.map(row => dateOf(Date.parse(row.start_time ?? ""))).sort().at(-1);
    const ranOut = oneTime || (recurrence.end_date_time
      ? Number.isFinite(Date.parse(recurrence.end_date_time)) && dateOf(Date.parse(recurrence.end_date_time)) <= today
      : occurrences.length > 0 && Number(recurrence.end_times) === occurrences.length && last <= today);
    if (!ranOut || !endDates.length) fail();
    from = dateOf(now + DAY);
    through = [...endDates].sort().at(-1);
  }
  for (const slot of additions) {
    const first = expectedDates([{...slot,start_date:from}],from,through)[0];
    if (!first || slotDate(slot.start_date) !== first) fail();
    if (/^\d{4}-\d{2}-\d{2}$/.test(slotDate(slot.end_date)) && slotDate(slot.end_date) < first) fail();
  }
  const dates = expectedDates(all,from,through);
  if (dates.length <= original.length || dates.length > 50) fail();
  return { input: {startTime:dates[0]+"T"+time+":00", duration, timezone:"Asia/Kuala_Lumpur", ...(oneTime ? {type:8} : {}),
    recurrence:{type:2,repeatInterval:1,weeklyDays:newDays,endTimes:dates.length}},
    dates, time, duration, overrides, today, joinUrl:meeting.join_url, hostId:meeting.host_id, meetingId:String(meeting.id), topic:meeting.topic };
}

export function verifySharedZoomAddition(meeting, plan, now = Date.now()) {
  if (String(meeting.id) !== plan.meetingId || meeting.host_id !== plan.hostId || meeting.join_url !== plan.joinUrl
    || meeting.topic !== plan.topic || meeting.type !== 8 || meeting.timezone !== "Asia/Kuala_Lumpur"
    || Number(meeting.recurrence?.type) !== 2 || Number(meeting.recurrence?.repeat_interval) !== 1
    || String(meeting.recurrence?.weekly_days ?? "").split(",").map(Number).sort((a,b)=>a-b).join(",") !== plan.input.recurrence.weeklyDays
    || Number(meeting.recurrence?.end_times) !== plan.dates.length) fail();
  // Use the original operation boundary, so a lost response can be verified
  // later without another mutation (provided Zoom still returns the full plan).
  const boundary = stamp(plan.today, "23:59") + 60000, at = Math.max(0, Math.min(now,boundary));
  const acceptedAt = accepted([plan.time, plan.duration], plan.overrides ?? []);
  sameFutureDates(occurrenceDates(meeting,plan.time,plan.duration,plan.today,at,acceptedAt), plan.dates, acceptedAt, at);
}

/** The next `size` occurrences of override slots that have not ended, from the
 * series dates. Pure, so the worker can tell without Zoom whether work is due. */
export function overrideWindow(spec, now = Date.now(), size = 5) {
  const own = date => (spec.overrides ?? []).find(row => row.weekday + 1 === dayNumber(date));
  return spec.dates.filter(date => own(date) && stamp(date, own(date).time) + own(date).duration * 60000 > now).slice(0, size);
}

/** Single-occurrence moves that bring the window to each slot's own time. An
 * occurrence that is missing, not available, or at a time that is neither the
 * series time nor the slot's time (an Extra loan, a manual change) is skipped,
 * never moved. Already moved occurrences need no request. */
export function planOccurrenceOverrides(meeting, spec, now = Date.now(), size = 5) {
  const window = overrideWindow(spec, now, size), tasks = [], aligned = [], skipped = [];
  if (!window.length) return { window, tasks, aligned, skipped };
  if (!Array.isArray(meeting.occurrences)) fail();
  const byDate = new Map();
  for (const row of meeting.occurrences) {
    const ms = Date.parse(row.start_time ?? "");
    if (!row.occurrence_id || !Number.isFinite(ms)) fail();
    if (byDate.has(dateOf(ms))) byDate.set(dateOf(ms), null); else byDate.set(dateOf(ms), row);
  }
  for (const date of window) {
    const own = spec.overrides.find(row => row.weekday + 1 === dayNumber(date)), row = byDate.get(date);
    if (!row || !["available", ""].includes(String(row.status ?? "").toLowerCase())) { skipped.push(date); continue; }
    const ms = Date.parse(row.start_time), minutes = Number(row.duration ?? meeting.duration), target = stamp(date, own.time);
    if (ms === target && minutes === own.duration) aligned.push(date);
    else if (ms === stamp(date, spec.time) && minutes === spec.duration && target + own.duration * 60000 > now) {
      tasks.push({ date, occurrenceId: String(row.occurrence_id), startTime: new Date(target).toISOString(), duration: own.duration });
    } else skipped.push(date);
  }
  return { window, tasks, aligned, skipped };
}
