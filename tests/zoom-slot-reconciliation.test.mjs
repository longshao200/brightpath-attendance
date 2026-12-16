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
