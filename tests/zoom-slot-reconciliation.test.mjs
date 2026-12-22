import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { shouldReconcileZoomSlot, planSharedZoomAddition, verifySharedZoomAddition } from "../lib/zoom-slot-reconciliation.mjs";

const healthy = { provider_account_key: "ZOOM_ACCOUNT_1", reconciliation_state: "MATCHED" };

test("unchanged healthy Zoom slots require zero provider reconciliation calls", () => {
  assert.equal(shouldReconcileZoomSlot({ changedSlotIds: [], classSlotId: "slot-a", current: healthy, providerAccountKey: "ZOOM_ACCOUNT_1", providerMappingStatus: "ACTIVE" }), false);
});

test("reconciliation invokes no API for unchanged slots and verifies changed schedules", async () => {
  const providerCalls = [];
  async function reconcile(input) {
    if (!shouldReconcileZoomSlot(input)) return;
    providerCalls.push("PATCH");
    providerCalls.push("GET verify");
  }

  await reconcile({ changedSlotIds: [], classSlotId: "slot-a", current: healthy, providerAccountKey: "ZOOM_ACCOUNT_1", providerMappingStatus: "ACTIVE" });
  assert.deepEqual(providerCalls, []);
  await reconcile({ changedSlotIds: ["slot-a"], classSlotId: "slot-a", current: healthy, providerAccountKey: "ZOOM_ACCOUNT_1", providerMappingStatus: "ACTIVE" });
  assert.deepEqual(providerCalls, ["PATCH", "GET verify"]);
});

test("changed, missing, unhealthy, or remapped slots still reconcile", () => {
  const base = { changedSlotIds: ["slot-a"], classSlotId: "slot-a", current: healthy, providerAccountKey: "ZOOM_ACCOUNT_1", providerMappingStatus: "ACTIVE" };
  assert.equal(shouldReconcileZoomSlot(base), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: [], current: null }), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: [], current: { ...healthy, reconciliation_state: "SCHEDULE_MISMATCH" } }), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: [], providerMappingStatus: "DISABLED" }), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: [], providerAccountKey: "ZOOM_ACCOUNT_2" }), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: undefined }), true);
});

test("Class mutation calls and timings distinguish database, Zoom, Calendar, response, and authoritative refresh", async () => {
  const [route, client] = await Promise.all([
    readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
  ]);
  const edit = route.slice(route.indexOf('case "edit_class"'), route.indexOf('case "sync_saved_class_zoom"'));
  const projection = route.slice(route.indexOf('case "sync_saved_class_zoom"'), route.indexOf('case "retry_zoom_class_setup"'));
  assert.match(edit, /changedZoomSlotIds/);
  assert.doesNotMatch(edit, /await reconcileZoomClassSlots/);
  assert.match(projection, /reconcileZoomClassSlots\(classId, user\.id, changedZoomSlotIds\)/);
  for (const stage of ["db_ms", "materialization_ms", "response_lookup_ms", "provider_ms", "provider_requests"]) assert.ok(edit.includes(stage));
  assert.match(route, /brightpath_deferred_calendar_sync.*elapsed_ms/);
  assert.match(client, /authoritative_refresh_ms/);
  assert.match(client, /Refreshing saved Class and timetable data/);
});

const fixedNow = Date.parse("2026-12-15T12:00:00+08:00");
const owner = {zoom_meeting_id:"5151",zoom_host_id:"host"};
const monday = {weekday:1,start_date:"2026-12-07",start_time:"19:00",end_time:"20:00"};
const wednesday = {weekday:3,start_date:"2026-12-16",start_time:"19:00",end_time:"20:00"};
function makeSeries(dates, days="2") {
  return {id:5151,host_id:"host",join_url:"https://zoom.us/j/5151",type:8,topic:"Math",timezone:"Asia/Kuala_Lumpur",
    duration:60,recurrence:{type:2,repeat_interval:1,weekly_days:days,end_times:dates.length},
    occurrences:dates.map((date,i)=>({occurrence_id:String(i+1),start_time:date+"T19:00:00+08:00",duration:60,status:"available"}))};
}
const originalDates = ["2026-12-07","2026-12-14","2026-12-21","2026-12-28","2027-01-04"];
test("shared addition preserves original future date horizon and calculates the expanded count", () => {
  const plan=planSharedZoomAddition(makeSeries(originalDates),owner,[monday],[wednesday],fixedNow);
  assert.equal(plan.input.recurrence.weeklyDays,"2,4");
  assert.equal(plan.input.recurrence.endTimes,6);
  assert.deepEqual(plan.dates,["2026-12-16","2026-12-21","2026-12-23","2026-12-28","2026-12-30","2027-01-04"]);
  assert.doesNotThrow(()=>verifySharedZoomAddition(makeSeries(plan.dates,"2,4"),plan,fixedNow));
});
test("shared addition rejects a later-than-natural start and incompatible duration", () => {
  for(const slot of [{...wednesday,start_date:"2026-12-23"},{...wednesday,end_time:"20:30"}])
    assert.throws(()=>planSharedZoomAddition(makeSeries(originalDates),owner,[monday],[slot],fixedNow),/unverified/);
});
test("shared addition refuses incomplete or moved future occurrences and one-off meetings", () => {
  for (const modify of [
    m=>m.occurrences.splice(3,1),
    m=>{m.occurrences[3].start_time="2026-12-29T19:00:00+08:00";},
    m=>{m.occurrences[3].status="deleted";},
    m=>{m.type=2;},
    m=>{m.host_id="another-host";},
  ]) {
    const meeting=makeSeries(originalDates); modify(meeting);
    assert.throws(()=>planSharedZoomAddition(meeting,owner,[monday],[wednesday],fixedNow),/unverified/);
  }
});
test("shared addition never shortens expiry to fit fifty occurrences", () => {
  const dates=Array.from({length:50},(_,i)=>new Date(Date.parse("2026-12-21")+7*i*86400000).toISOString().slice(0,10));
  assert.throws(()=>planSharedZoomAddition(makeSeries(dates),owner,[monday],[wednesday],fixedNow),/unverified/);
});
test("read-back rejects a shortened series, changed join link and missing occurrence", () => {
  const plan=planSharedZoomAddition(makeSeries(originalDates),owner,[monday],[wednesday],fixedNow);
  for(const alter of [m=>m.occurrences.pop(),m=>{m.join_url="https://zoom.us/j/999";},m=>{m.recurrence.weekly_days="2";}]) {
    const after=makeSeries(plan.dates,"2,4");alter(after);
    assert.throws(()=>verifySharedZoomAddition(after,plan,fixedNow),/unverified/);
  }
  assert.doesNotThrow(()=>verifySharedZoomAddition(makeSeries(plan.dates,"2,4"),plan,fixedNow+86400000));
});
test("shared addition accepts a complete end-date bounded series without losing its last original date", () => {
  const series=makeSeries(originalDates);
  delete series.recurrence.end_times;
  series.recurrence.end_date_time="2027-01-04T12:00:00Z";
  const plan=planSharedZoomAddition(series,owner,[monday],[wednesday],fixedNow);
  assert.equal(plan.dates.at(-1),"2027-01-04");
});

// Shared series range: Zoom runs from the first future date to the latest slot
// End Date (extended if needed, never shortened); lessons follow each slot.
const rangeNow = Date.parse("2026-12-21T10:00:00+08:00");
const rangeOwner = {zoom_meeting_id:"8951",zoom_host_id:"host"};
const tuesday = {weekday:2,start_date:"2026-12-22",end_date:"2026-12-22",start_time:"11:30",end_time:"13:30"};
const wedFrom23 = {weekday:3,start_date:"2026-12-23",end_date:"2026-12-25",start_time:"11:30",end_time:"13:30"};
function rangeSeries(dates, days="3") {
  return {id:8951,host_id:"host",join_url:"https://zoom.us/j/8951",type:8,topic:"BA · Math",timezone:"Asia/Kuala_Lumpur",
    duration:120,recurrence:{type:2,repeat_interval:1,weekly_days:days,end_times:dates.length},
    occurrences:dates.map((date,i)=>({occurrence_id:String(i+1),start_time:date+"T11:30:00+08:00",duration:120,status:"available"}))};
}
test("shared addition extends the Zoom series past its original expiry to the latest slot End Date", () => {
  const plan=planSharedZoomAddition(rangeSeries(["2026-12-22"]),rangeOwner,[tuesday],[wedFrom23],rangeNow);
  assert.deepEqual(plan.dates,["2026-12-22","2026-12-23"]);
  assert.equal(plan.input.recurrence.weeklyDays,"3,4");
  assert.equal(plan.input.recurrence.endTimes,2);
  assert.equal(plan.input.type,undefined);
  assert.doesNotThrow(()=>verifySharedZoomAddition(rangeSeries(plan.dates,"3,4"),plan,rangeNow));
});
test("Zoom range may hold a weekday after its own slot End Date", () => {
  const plan=planSharedZoomAddition(rangeSeries(["2026-12-22"]),rangeOwner,[tuesday],[{...wedFrom23,end_date:"2026-12-30"}],rangeNow);
  assert.deepEqual(plan.dates,["2026-12-22","2026-12-23","2026-12-29","2026-12-30"]);
});
test("an earlier slot End Date never shortens the original Zoom series", () => {
  const original=["2026-12-22","2026-12-29","2027-01-05"];
  const plan=planSharedZoomAddition(rangeSeries(original),rangeOwner,[tuesday],[wedFrom23],rangeNow);
  assert.equal(plan.dates.at(-1),"2027-01-05");
  assert.deepEqual(plan.dates,["2026-12-22","2026-12-23","2026-12-29","2026-12-30","2027-01-05"]);
});
test("addition whose End Date precedes its first natural date is refused", () => {
  assert.throws(()=>planSharedZoomAddition(rangeSeries(["2026-12-22"]),rangeOwner,[tuesday],[{...wedFrom23,end_date:"2026-12-22"}],rangeNow),/unverified/);
});
test("a future one-time meeting is converted in place to a weekly series", () => {
  const oneTime={id:8951,host_id:"host",join_url:"https://zoom.us/j/8951",type:2,topic:"BA · Math",timezone:"Asia/Kuala_Lumpur",duration:120,start_time:"2026-12-22T03:30:00Z"};
  const plan=planSharedZoomAddition(oneTime,rangeOwner,[tuesday],[wedFrom23],rangeNow);
  assert.equal(plan.input.type,8);
  assert.equal(plan.meetingId,"8951");
  assert.equal(plan.joinUrl,"https://zoom.us/j/8951");
  assert.deepEqual(plan.dates,["2026-12-22","2026-12-23"]);
  assert.doesNotThrow(()=>verifySharedZoomAddition(rangeSeries(plan.dates,"3,4"),plan,rangeNow));
  for (const change of [{start_time:"2026-12-21T05:00:00Z"},{start_time:"2026-12-22T04:00:00Z"},{duration:60},{start_time:"2026-12-23T03:30:00Z"}])
    assert.throws(()=>planSharedZoomAddition({...oneTime,...change},rangeOwner,[tuesday],[wedFrom23],rangeNow),/unverified/);
});
test("the Zoom update request carries the type only for an in-place conversion", async () => {
  const api=await readFile(new URL("../lib/zoom-api.ts",import.meta.url),"utf8");
  assert.match(api,/input\.type === undefined \? \{\} : \{ type: input\.type \}/);
  const sync=await readFile(new URL("../lib/zoom-class-sync.ts",import.meta.url),"utf8");
  assert.match(sync,/SELECT ws\.id AS class_slot_id,ws\.weekday,ws\.start_date,ws\.end_date,ws\.start_time/);
});
test("a per-lesson Zoom receipt (e.g. Soft Cancel then Restore) does not block a shared addition; real Zoom changes are still refused by the planner", async () => {
  const sync=await readFile(new URL("../lib/zoom-class-sync.ts",import.meta.url),"utf8");
  const guard=sync.slice(sync.indexOf("const exceptions = await db.prepare"),sync.indexOf('if (exceptions) throw new Error("zoom_shared_addition_busy")'));
  assert.ok(guard.length>0);
  assert.doesNotMatch(guard,/zoom-v3-resource:|zoom-restored-provider:|zoom-extra-source:/);
  const plan=planSharedZoomAddition(rangeSeries(["2026-12-22"]),rangeOwner,[tuesday],[wedFrom23],rangeNow);
  assert.deepEqual(plan.dates,["2026-12-22","2026-12-23"]);
  for (const modify of [m=>{m.occurrences=[];m.recurrence.end_times=0;},m=>{m.occurrences[0].start_time="2026-12-22T15:00:00+08:00";},m=>{m.occurrences[0].status="deleted";}]) {
    const meeting=rangeSeries(["2026-12-22"]); modify(meeting);
    assert.throws(()=>planSharedZoomAddition(meeting,rangeOwner,[tuesday],[wedFrom23],rangeNow),/unverified/);
  }
});

// "Today" is no longer frozen: the series is rebuilt from today while today's
// lesson has not ended, and from tomorrow once the original series ran out.
const at = (clock) => Date.parse(`2026-12-22T${clock}:00+08:00`);
const wedTo31 = {...wedFrom23,end_date:"2026-12-31"};
test("before today's lesson starts, the addition keeps today's lesson in the same series", () => {
  const plan=planSharedZoomAddition(rangeSeries(["2026-12-22"]),rangeOwner,[tuesday],[wedTo31],at("03:47"));
  assert.deepEqual(plan.dates,["2026-12-22","2026-12-23","2026-12-29","2026-12-30"]);
  assert.equal(plan.input.startTime,"2026-12-22T11:30:00");
  assert.equal(plan.input.recurrence.endTimes,4);
  const after=rangeSeries(plan.dates,"3,4");
  assert.doesNotThrow(()=>verifySharedZoomAddition(after,plan,at("03:48")));
  assert.doesNotThrow(()=>verifySharedZoomAddition(after,plan,at("14:00")));
});
test("during today's lesson the addition still keeps today's occurrence", () => {
  const plan=planSharedZoomAddition(rangeSeries(["2026-12-22"]),rangeOwner,[tuesday],[wedTo31],at("12:00"));
  assert.equal(plan.dates[0],"2026-12-22");
});
test("after the only original lesson ended, the same meeting is rebuilt from tomorrow", () => {
  const plan=planSharedZoomAddition(rangeSeries(["2026-12-22"]),rangeOwner,[tuesday],[wedTo31],at("14:00"));
  assert.deepEqual(plan.dates,["2026-12-23","2026-12-29","2026-12-30"]);
  assert.equal(plan.meetingId,"8951");
  assert.doesNotThrow(()=>verifySharedZoomAddition(rangeSeries(plan.dates,"3,4"),plan,at("14:01")));
});
test("a series whose remaining lesson was deleted on Zoom is not rebuilt", () => {
  const deleted=rangeSeries(["2026-12-22"]); deleted.occurrences=[];
  assert.throws(()=>planSharedZoomAddition(deleted,rangeOwner,[tuesday],[wedTo31],at("03:47")),/unverified/);
  const open=rangeSeries(["2026-12-22"]);
  assert.throws(()=>planSharedZoomAddition(open,rangeOwner,[tuesday],[{...wedTo31,end_date:null}],at("14:00")),/unverified/);
});
test("an imported one-time meeting joins at any time of its lesson day, in any UTC+8 zone", () => {
  const oneTime={id:8951,host_id:"host",join_url:"https://zoom.us/j/8951",type:2,topic:"BA · Math",timezone:"Asia/Singapore",duration:120,start_time:"2026-12-22T03:30:00Z"};
  const plan=planSharedZoomAddition(oneTime,rangeOwner,[tuesday],[wedFrom23],at("03:47"));
  assert.equal(plan.input.type,8);
  assert.equal(plan.input.timezone,"Asia/Kuala_Lumpur");
  assert.deepEqual(plan.dates,["2026-12-22","2026-12-23"]);
  assert.deepEqual(planSharedZoomAddition(oneTime,rangeOwner,[tuesday],[wedFrom23],at("13:09")).dates,["2026-12-22","2026-12-23"]);
  // After the lesson ended the same meeting is rebuilt from tomorrow.
  const later=planSharedZoomAddition(oneTime,rangeOwner,[tuesday],[{...wedFrom23,end_date:"2027-01-07"}],at("14:00"));
  assert.equal(later.input.type,8);
  assert.equal(later.meetingId,"8951");
  assert.deepEqual(later.dates,["2026-12-23","2026-12-29","2026-12-30","2027-01-05","2027-01-06"]);
  // A wrong time or wrong weekday is still refused.
  assert.throws(()=>planSharedZoomAddition({...oneTime,start_time:"2026-12-22T04:00:00Z"},rangeOwner,[tuesday],[wedFrom23],at("03:47")),/unverified/);
  assert.throws(()=>planSharedZoomAddition({...oneTime,duration:60},rangeOwner,[tuesday],[wedFrom23],at("03:47")),/unverified/);
});
test("Edit Class blocks Weekly Schedule changes only while a shared Zoom PATCH is unconfirmed", async () => {
  const route=await readFile(new URL("../app/api/app/route.ts",import.meta.url),"utf8");
  assert.doesNotMatch(route,/Retry the pending shared Zoom setup before changing Weekly Schedules/);
  assert.match(route,/zoom-share-plan:\$\{String\(previous\.provider_account_key\)\}:\$\{share\[1\]\}/);
  assert.match(route,/if \(slots && uncertainShare && \(/);
  assert.match(route,/resetPendingIds\.has\(slot\.id\)/);
  assert.match(route,/external_resource_id LIKE 'zoom-share:%'/);
});

test("Thursday teacher handoff keeps a covered series or extends its existing ID", () => {
  const now = Date.parse("2026-12-22T15:00Z");
  const a = {weekday:4,start_date:"2027-01-07",end_date:"2027-03-25",start_time:"20:30",end_time:"22:00"};
  const b = {...a,start_date:"2027-04-01",end_date:"2027-10-21"};
  function series(count) {
    const dates = Array.from({length:count},(_,i)=>new Date(Date.UTC(2027,0,7+i*7)).toISOString().slice(0,10));
    const meeting = makeSeries(dates,"5");
    meeting.duration = 90;
    meeting.occurrences.forEach((row,i)=>Object.assign(row,{duration:90,start_time:dates[i]+"T20:30:00+08:00"}));
    return meeting;
  }
  const plan = planSharedZoomAddition(series(12),owner,[a],[b],now);
  assert.equal(plan.reuse,false);
  assert.equal(plan.meetingId,"5151");
  assert.equal(plan.input.recurrence.weeklyDays,"5");
  assert.equal(plan.dates.at(-1),b.end_date);
  verifySharedZoomAddition(series(42),plan,now);
  assert.equal(planSharedZoomAddition(series(50),owner,[a],[b],now).reuse,true);
  for (const change of [{start_date:a.end_date},{end_time:"22:30"},{start_time:"20:00"}]) {
    assert.throws(()=>planSharedZoomAddition(series(12),owner,[a],[{...b,...change}],now));
  }
  assert.throws(()=>planSharedZoomAddition(series(12),owner,[{...a,end_date:null}],[b],now));
  assert.throws(()=>planSharedZoomAddition(series(12),owner,[a],[b,b],now));
});
