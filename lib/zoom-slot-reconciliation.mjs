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
    // Do not touch today's upcoming/live lesson or a series with moved/deleted
    // future occurrences. An exact plain week pattern is required.
    if (dateOf(ms) === today || !["available", ""].includes(String(row.status ?? "").toLowerCase())
      || Number(row.duration ?? meeting.duration) !== duration || ms !== stamp(dateOf(ms), time)
      || dates.has(dateOf(ms))) fail();
    dates.add(dateOf(ms));
  }
  return [...dates].sort();
}

/** First version: only extend an ordinary weekly series at one wall-clock
 * time, with the new weekday starting at its first natural future occurrence.
 * A provider exception, incomplete horizon, or >50 resulting dates is not a
 * safe automatic extension. The original series is left untouched. */
export function planSharedZoomAddition(meeting, mapping, members, additions, now = Date.now()) {
  if (!members.length || !additions.length || meeting.type !== 8 || meeting.timezone !== "Asia/Kuala_Lumpur"
    || String(meeting.id) !== String(mapping.zoom_meeting_id) || meeting.host_id !== mapping.zoom_host_id || !/^https:\/\//.test(String(meeting.join_url ?? ""))
    || !meeting.recurrence || Number(meeting.recurrence.type) !== 2 || Number(meeting.recurrence.repeat_interval) !== 1) fail();
  const all = [...members, ...additions], time = minute(members[0].start_time), end = minute(members[0].end_time);
  const duration = (stamp("2026-01-01", end)-stamp("2026-01-01", time))/60000;
  if (!(duration > 0) || all.some(slot => minute(slot.start_time) !== time || minute(slot.end_time) !== end)
    || new Set(all.map(slot => Number(slot.weekday))).size !== all.length) fail();
  const today = dateOf(now), tomorrow = dateOf(now + DAY);
  const oldDays = daysFor(members), newDays = daysFor(all);
  const actualDays = String(meeting.recurrence.weekly_days ?? "").split(",").map(Number).sort((a,b)=>a-b).join(",");
  if (actualDays !== oldDays) fail();
  const original = occurrenceDates(meeting,time,duration,today,now);
  if (!original.length) fail();
  const through = original.at(-1);
  const recurrence = meeting.recurrence;
  // Establish a finite, complete end before expanding. When Zoom supplies an
  // end date use the scheduled last date; otherwise require a full count
  // including earlier occurrences (caller requests previous occurrences).
  if (recurrence.end_date_time) {
    const expiry = Date.parse(recurrence.end_date_time);
    if (!Number.isFinite(expiry) || dateOf(expiry) < through) fail();
    const next = expectedDates(members,tomorrow,dateOf(expiry));
    if (next.at(-1) !== through) fail();
  } else if (!Number.isInteger(Number(recurrence.end_times)) || Number(recurrence.end_times) !== meeting.occurrences.length) fail();
  if (JSON.stringify(expectedDates(members,tomorrow,through)) !== JSON.stringify(original)) fail();
  for (const slot of additions) {
    const first = expectedDates([{...slot,start_date:tomorrow}],tomorrow,through)[0];
    if (!first || slotDate(slot.start_date) !== first) fail();
  }
  const dates = expectedDates(all,tomorrow,through);
  if (dates.length <= original.length || dates.length > 50) fail();
  return { input: {startTime:dates[0]+"T"+time+":00", duration, timezone:"Asia/Kuala_Lumpur",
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
  const boundary = stamp(plan.today, "23:59") + 60000;
  if (JSON.stringify(occurrenceDates(meeting,plan.time,plan.duration,plan.today,Math.max(0, Math.min(now,boundary)))) !== JSON.stringify(plan.dates)) fail();
}
