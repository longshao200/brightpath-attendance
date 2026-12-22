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

function occurrenceDates(meeting, time, duration, today, now) {
  if (!Array.isArray(meeting.occurrences)) fail();
  const ids = new Set(), dates = new Set();
  for (const row of meeting.occurrences) {
    const ms = Date.parse(row.start_time ?? "");
    if (!row.occurrence_id || ids.has(row.occurrence_id) || !Number.isFinite(ms)) fail();
    ids.add(row.occurrence_id);
    if (dateOf(ms) < today || ms + Number(row.duration ?? meeting.duration) * 60000 <= now) continue;
    // Today's lesson stays in the series while it has not ended. A moved or
    // deleted future occurrence still refuses: an exact plain week is required.
    if (!["available", ""].includes(String(row.status ?? "").toLowerCase())
      || Number(row.duration ?? meeting.duration) !== duration || ms !== stamp(dateOf(ms), time)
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
  const all = [...members, ...additions], time = minute(members[0].start_time), end = minute(members[0].end_time);
  const duration = (stamp("2026-01-01", end)-stamp("2026-01-01", time))/60000;
  if (!(duration > 0) || all.some(slot => minute(slot.start_time) !== time || minute(slot.end_time) !== end)
    || all.some((slot,i) => all.slice(0,i).some(other => Number(other.weekday) === Number(slot.weekday)
      && !((other.end_date && slotDate(other.end_date) < slotDate(slot.start_date))
        || (slot.end_date && slotDate(slot.end_date) < slotDate(other.start_date)))))) fail();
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
    original = occurrenceDates(meeting,time,duration,today,now);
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
    if (JSON.stringify(expectedDates(members,from,originalThrough)) !== JSON.stringify(original)) fail();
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
    if (members.some(member => Number(member.weekday) === Number(slot.weekday))) {
      const start = slotDate(slot.start_date);
      if (dayNumber(start) !== Number(slot.weekday)+1 || start > through || start < from
        || (slot.end_date && slotDate(slot.end_date) < start)) fail();
      continue;
    }
    const first = expectedDates([{...slot,start_date:from}],from,through)[0];
    if (!first || slotDate(slot.start_date) !== first) fail();
    if (/^\d{4}-\d{2}-\d{2}$/.test(slotDate(slot.end_date)) && slotDate(slot.end_date) < first) fail();
  }
  const dates = expectedDates(all,from,through);
  const reuse = !oneTime && additions.every(slot => members.some(member => Number(member.weekday) === Number(slot.weekday)))
    && JSON.stringify(dates) === JSON.stringify(original);
  if (!dates.length || (!reuse && dates.length <= original.length) || dates.length > 50) fail();
  return { reuse, input: {startTime:dates[0]+"T"+time+":00", duration, timezone:"Asia/Kuala_Lumpur", ...(oneTime ? {type:8} : {}),
    recurrence:{type:2,repeatInterval:1,weeklyDays:newDays,endTimes:dates.length}},
    dates, time, duration, today, joinUrl:meeting.join_url, hostId:meeting.host_id, meetingId:String(meeting.id), topic:meeting.topic };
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
  const expected = plan.dates.filter(date => stamp(date, plan.time) + plan.duration * 60000 > at);
  if (JSON.stringify(occurrenceDates(meeting,plan.time,plan.duration,plan.today,at)) !== JSON.stringify(expected)) fail();
}
