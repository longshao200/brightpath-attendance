import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { shouldReconcileZoomSlot } from "../lib/zoom-slot-reconciliation.mjs";
import { planSharedMeeting, verifySharedSeries, planOccurrenceWork, workWindow, deletedDates, periodDue } from "../lib/zoom-shared-meeting.mjs";
import { zoomRepairFixture } from "./support/zoom-repair-runtime.mjs";
import { compile } from "./support/route-runtime.mjs";
import { strip } from "./support/cross-account-runtime.mjs";
import * as sharedMeeting from "../lib/zoom-shared-meeting.mjs";
import { weeklySlotDuplicateError } from "../lib/weekly-slot-duplicates.mjs";
import { constructZoomClassPrefill } from "../lib/zoom-import-prefill.mjs";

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

test("Edit Class blocks Weekly Schedule changes only while a shared Zoom PATCH is unconfirmed", async () => {
  const route=await readFile(new URL("../app/api/app/route.ts",import.meta.url),"utf8");
  assert.doesNotMatch(route,/Retry the pending shared Zoom setup before changing Weekly Schedules/);
  assert.match(route,/zoom-share-plan:\$\{String\(previous\.provider_account_key\)\}:\$\{share\[1\]\}/);
  assert.match(route,/if \(slots && uncertainShare && \(/);
  assert.match(route,/resetPendingIds\.has\(slot\.id\)/);
  assert.match(route,/external_resource_id LIKE 'zoom-share:%'/);
});

// One Zoom meeting shared by Weekly Slots at different times and dates. The
// series keeps the anchor slot's time and runs to the latest lesson; every
// other time is moved one occurrence at a time, and a day whose slot does not
// run (before its Start Date, after its End Date) is deleted one at a time.
const tue = {class_slot_id:"tue",weekday:2,start_date:"2026-12-22",end_date:"2027-02-23",start_time:"16:30",end_time:"18:30"};
const wed = {class_slot_id:"wed",weekday:3,start_date:"2026-12-23",end_date:"2027-02-24",start_time:"09:00",end_time:"10:00"};
const owner = {zoom_meeting_id:"8300",zoom_host_id:"host",class_slot_id:"tue"};
const weekly = (from,count) => Array.from({length:count},(_,i)=>new Date(Date.parse(from+"T00:00:00Z")+i*7*86400000).toISOString().slice(0,10));
const tuesdays = weekly("2026-12-22",10), wednesdays = weekly("2026-12-23",10);
const zoom = (rows,days) => ({id:8300,host_id:"host",join_url:"https://zoom.us/j/8300",type:8,topic:"BA · Math",timezone:"Asia/Kuala_Lumpur",duration:120,
  recurrence:{type:2,repeat_interval:1,weekly_days:days,end_times:rows.length},
  occurrences:rows.map(([date,time,duration=120],i)=>({occurrence_id:String(1000+i),start_time:`${date}T${time}:00+08:00`,duration,status:"available"}))});
const mon = Date.parse("2026-12-21T12:00:00+08:00");
// What Zoom holds right after a series PATCH of the plan, and after the moves.
const regenerated = plan => zoom(plan.dates.map(date=>[date,plan.time,plan.duration]),plan.weeklyDays);
const moved = (plan,time="09:00",minutes=60) => zoom(plan.dates.map(date=>wednesdays.includes(date)?[date,time,minutes]:[date,plan.time,plan.duration]),plan.weeklyDays);
const saved = (plan,extra={}) => ({time:plan.time,duration:plan.duration,dates:plan.dates,slots:plan.slots,through:plan.through,deleted:[],...extra});
const tuesdaysOnly = zoom(tuesdays.map(date=>[date,"16:30"]),"3");
const both = planSharedMeeting(tuesdaysOnly,owner,[tue,wed],mon);

test("a weekday at another time joins the same meeting; the series keeps the anchor time to the latest lesson", () => {
  assert.equal(both.needsPatch,true);
  assert.equal(both.anchorId,"tue");
  assert.deepEqual([both.time,both.duration,both.weeklyDays,both.through,both.dates.length],["16:30",120,"3,4","2027-02-24",20]);
  assert.deepEqual(both.input,{startTime:"2026-12-22T16:30:00",duration:120,timezone:"Asia/Kuala_Lumpur",recurrence:{type:2,repeatInterval:1,weeklyDays:"3,4",endTimes:20}});
  assert.doesNotThrow(()=>verifySharedSeries(regenerated(both),both,mon));
  const step=planOccurrenceWork(regenerated(both),saved(both),mon);
  assert.deepEqual(step.tasks.map(task=>[task.kind,task.date,task.startTime,task.duration]),wednesdays.slice(0,5).map(date=>["move",date,new Date(`${date}T09:00:00+08:00`).toISOString(),60]));
  assert.deepEqual(planOccurrenceWork(moved(both),saved(both),mon).tasks,[]);
});

test("a slot that ends early ends the period: Zoom holds both weekdays until then, never days nobody teaches", () => {
  const short={...tue,end_date:"2027-01-12"};
  const plan=planSharedMeeting(tuesdaysOnly,owner,[short,wed],mon);
  assert.deepEqual([plan.through,plan.weeklyDays,plan.dates.length],["2027-01-13","3,4",8]);
  // Only this period's Wednesdays are moved; no Tuesday after the End Date is on Zoom.
  assert.deepEqual(workWindow(saved(plan),mon,Infinity),wednesdays.filter(date=>date<="2027-01-13"));
  assert.deepEqual(planOccurrenceWork(moved(plan),saved(plan),mon,Infinity).tasks.filter(task=>task.kind==="delete"),[]);
  // After the period, the same meeting holds only the Wednesdays, at their own time.
  const after=Date.parse("2027-01-14T00:05:00+08:00");
  assert.equal(periodDue(saved(plan),Date.parse("2027-01-13T23:59:00+08:00")),false);
  assert.equal(periodDue(saved(plan),after),true);
  const next=planSharedMeeting(moved(plan),owner,[short,wed],after,saved(plan));
  assert.deepEqual([next.meetingId,next.needsPatch,next.weeklyDays,next.time,next.through,next.dates.length],["8300",true,"4","09:00","2027-02-24",6]);
  assert.deepEqual(workWindow(saved(next),after,Infinity),[]);
  assert.equal(periodDue(saved(next),Date.parse("2027-02-25T00:05:00+08:00")),false); // nothing left
});

test("End Date changes: shortening a slot ends the period earlier, a day deleted earlier that runs again comes back", () => {
  const previous=saved(both);
  const shorter=planSharedMeeting(moved(both),owner,[{...tue,end_date:"2027-01-12"},wed],mon,previous);
  assert.deepEqual([shorter.needsPatch,shorter.through],[true,"2027-01-13"]);
  // Extending one slot past the period does not move the series now; the worker continues it later.
  const longer=planSharedMeeting(moved(both),owner,[tue,{...wed,end_date:"2027-03-03"}],mon,previous);
  assert.deepEqual([longer.needsPatch,longer.through],[false,"2027-02-24"]);
  assert.equal(periodDue(saved(longer),Date.parse("2027-02-25T00:05:00+08:00")),true);
  // A day deleted earlier that runs again needs the series PATCH to bring it back.
  const restored=planSharedMeeting(moved(both),owner,[tue,wed],mon,{...previous,deleted:["2027-01-19"]});
  assert.equal(restored.needsPatch,true);
});

test("a non-anchor time change moves its occurrences again without a series PATCH", () => {
  const plan=planSharedMeeting(moved(both),owner,[tue,{...wed,start_time:"10:00",end_time:"11:00"}],mon,saved(both));
  assert.equal(plan.needsPatch,false);
  const wedSpec=plan.slots.find(slot=>slot.slotId==="wed");
  assert.deepEqual(wedSpec.was,[["09:00",60]]);
  const step=planOccurrenceWork(moved(both),saved(plan),mon);
  assert.deepEqual(step.tasks.map(task=>[task.date,task.startTime,task.duration]),wednesdays.slice(0,5).map(date=>[date,new Date(`${date}T10:00:00+08:00`).toISOString(),60]));
  // Back at the anchor time, earlier moves are moved back too.
  const back=planSharedMeeting(moved(both),owner,[tue,{...wed,start_time:"16:30",end_time:"18:30"}],mon,saved(both));
  assert.deepEqual(planOccurrenceWork(moved(both),saved(back),mon).tasks.map(task=>task.startTime),wednesdays.slice(0,5).map(date=>new Date(`${date}T16:30:00+08:00`).toISOString()));
});

test("an anchor time change PATCHes the series; the other slot is moved again afterwards", () => {
  const plan=planSharedMeeting(moved(both),owner,[{...tue,start_time:"16:00",end_time:"18:00"},wed],mon,saved(both));
  assert.equal(plan.needsPatch,true);
  assert.equal(plan.input.startTime,"2026-12-22T16:00:00");
  const all=planOccurrenceWork(regenerated(plan),saved(plan),mon,Infinity);
  assert.deepEqual(all.tasks.map(task=>task.date),wednesdays);
  assert.doesNotThrow(()=>verifySharedSeries(moved(plan),plan,mon));
});

test("removing a slot drops its weekday; removing the anchor hands the series to the other slot", () => {
  const withoutWed=planSharedMeeting(moved(both),owner,[tue],mon,saved(both));
  assert.deepEqual([withoutWed.needsPatch,withoutWed.weeklyDays,withoutWed.dates.length,withoutWed.anchorId],[true,"3",10,"tue"]);
  const withoutTue=planSharedMeeting(moved(both),owner,[wed],mon,saved(both));
  assert.deepEqual([withoutTue.needsPatch,withoutTue.anchorId,withoutTue.time,withoutTue.duration,withoutTue.weeklyDays],[true,"wed","09:00",60,"4"]);
  assert.equal(withoutTue.input.startTime,"2026-12-23T09:00:00");
  assert.equal(withoutTue.meetingId,"8300");
});

test("read-back names the field that differs; single-occurrence work never touches lessons it does not own", () => {
  assert.throws(()=>verifySharedSeries({...regenerated(both),topic:"Old"},both,mon),/zoom_schedule_not_confirmed:topic/);
  assert.throws(()=>verifySharedSeries({...regenerated(both),host_id:"other"},both,mon),/zoom_meeting_identity_changed/);
  const third=regenerated(both); third.occurrences[1].start_time="2026-12-23T13:00:00+08:00";
  assert.throws(()=>verifySharedSeries(third,both,mon),/zoom_schedule_not_confirmed:start_time/);
  const short=regenerated(both); short.occurrences[2].duration=30;
  assert.throws(()=>verifySharedSeries(short,both,mon),/zoom_schedule_not_confirmed:duration/);
  // Extra loan (another time) and a cancelled lesson are skipped, never moved.
  const busy=regenerated(both); busy.occurrences[3].status="deleted";
  const step=planOccurrenceWork(third,saved(both),mon), cancelled=planOccurrenceWork(busy,saved(both),mon);
  assert.ok(step.skipped.includes("2026-12-23") && !step.tasks.some(task=>task.date==="2026-12-23"));
  assert.ok(cancelled.skipped.includes("2026-12-30") && !cancelled.tasks.some(task=>task.date==="2026-12-30"));
});

test("planner limits: more than fifty lessons are planned fifty at a time; one-time and no-fixed-time meetings convert", () => {
  const long=[{...tue,end_date:"2027-12-28"},{...wed,end_date:"2027-12-29"}];
  const fresh=planSharedMeeting({...tuesdaysOnly,occurrences:[]},owner,long,mon);
  assert.deepEqual([fresh.dates.length,fresh.through],[50,"2027-06-09"]);
  // An existing series keeps its end on a save; it is not cut and not refused.
  const kept=planSharedMeeting(tuesdaysOnly,owner,long,mon);
  assert.deepEqual([kept.dates.length,kept.through],[19,"2027-02-23"]);
  assert.equal(periodDue(saved(kept),Date.parse("2027-02-24T00:05:00+08:00")),true);
  const open=planSharedMeeting(tuesdaysOnly,owner,[{...tue,end_date:null},{...wed,end_date:null}],mon);
  assert.equal(open.through,"2027-02-23"); // the open range keeps the existing horizon
  assert.equal(open.dates.length,19);
  const oneTime={id:8300,host_id:"host",join_url:"https://zoom.us/j/8300",type:2,topic:"BA · Math",timezone:"Asia/Kuala_Lumpur",start_time:"2026-12-22T08:30:00Z",duration:120};
  const converted=planSharedMeeting(oneTime,owner,[tue,wed],mon);
  assert.deepEqual([converted.needsPatch,converted.input.type,converted.input.startTime],[true,8,"2026-12-22T16:30:00"]);
  // Type 3 (no fixed time) becomes the weekly series of the same meeting.
  const noFixedTime={id:8300,host_id:"host",join_url:"https://zoom.us/j/8300",type:3,topic:"BA · Math",timezone:"Asia/Kuala_Lumpur",duration:60};
  const type8=planSharedMeeting(noFixedTime,owner,[tue,wed],mon);
  assert.deepEqual([type8.needsPatch,type8.meetingId,type8.input.type,type8.input.recurrence.weeklyDays,type8.dates.length],[true,"8300",8,"3,4",20]);
});

test("when every slot has ended there are zero future lessons: no series PATCH, each remaining occurrence is deleted", () => {
  const ended=[{...tue,start_date:"2026-12-01",end_date:"2026-12-15"},{...wed,start_date:"2026-12-02",end_date:"2026-12-16"}];
  const plan=planSharedMeeting(moved(both),owner,ended,mon,saved(both));
  assert.deepEqual([plan.dates.length,plan.needsPatch,plan.input,plan.through],[0,false,null,null]);
  assert.deepEqual(plan.strays,[...tuesdays,...wednesdays].sort());
  const spec={...saved(plan),strays:plan.strays};
  const all=planOccurrenceWork(moved(both),spec,mon,Infinity);
  assert.deepEqual(all.tasks.map(task=>task.kind),Array(20).fill("delete"));
  const empty=zoom([],"3,4");
  const done=planOccurrenceWork(empty,spec,mon,Infinity);
  assert.deepEqual([done.tasks.length,done.done.length],[0,20]);
  assert.equal(deletedDates(spec,done.done).length,20);
  // No saved state, no End Date on Zoom's side: still zero, never a fresh fifty.
  assert.equal(planSharedMeeting(tuesdaysOnly,owner,ended,mon).dates.length,0);
  // Ended today after the lesson: nothing left either.
  const today=planSharedMeeting(tuesdaysOnly,owner,[{...tue,end_date:"2026-12-22"}],Date.parse("2026-12-22T19:00:00+08:00"));
  assert.deepEqual([today.dates.length,today.needsPatch],[0,false]);
});

test("after today's lesson ended the plan starts tomorrow", () => {
  const evening=Date.parse("2026-12-22T19:00:00+08:00");
  const plan=planSharedMeeting(tuesdaysOnly,owner,[tue,wed],evening);
  assert.equal(plan.dates[0],"2026-12-23");
  assert.equal(plan.input.startTime,"2026-12-23T16:30:00");
});

// Actual route, DB writes, reconciler, worker and a fake Zoom.
const fixtureSlots = async (h, change = {}) => (await h.exec(`SELECT ws.*,pm.provider_account_key FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id
  WHERE ws.class_id='qa-fixed' AND ws.status='ACTIVE' ORDER BY ws.id`)).results
  .map(row => ({id:row.id,startDate:String(row.start_date).slice(0,10),endDate:row.end_date?String(row.end_date).slice(0,10):"",startTime:String(row.start_time).slice(0,5),endTime:String(row.end_time).slice(0,5),
    platformType:"ZOOM",providerAccountKey:row.provider_account_key,assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE",...change[row.id]}))
  .filter(slot => change[slot.id] !== null);
const editClass = (h, weeklySlots) => h.call("qa-admin","app",{action:"edit_class",classId:"qa-fixed",name:"QA Zoom",subject:"Math",teacherIds:["qa-junwei","qa-ngck"],startDate:h.today,startTime:"09:00",endTime:"10:00",calendarSyncEnabled:false,weeklySlots});
const syncClass = (h, changedZoomSlotIds) => h.call("qa-admin","app",{action:"sync_saved_class_zoom",classId:"qa-fixed",changedZoomSlotIds});
const seriesPatches = h => h.calls.filter(call => call.method==="PATCH" && call.path==="/v2/meetings/5151" && !call.query);
const occurrenceCalls = (h, verb) => h.calls.filter(call => call.method===verb && call.path==="/v2/meetings/5151" && call.query.includes("occurrence_id"));
const meetingDeletes = h => h.calls.filter(call => call.method==="DELETE" && call.path==="/v2/meetings/5151" && !call.query);
const localDate = iso => new Date(Date.parse(iso)+8*3600000).toISOString().slice(0,10);
const localTime = iso => new Date(Date.parse(iso)+8*3600000).toISOString().slice(11,16);
const overridesSource = await readFile(new URL("../lib/zoom-occurrence-overrides.ts",import.meta.url),"utf8");

async function sharedClass(t) {
  const h = await zoomRepairFixture(t);
  const first = h.deps.addDays(h.today,1), second = h.deps.addDays(h.today,2);
  const weekday = date => new Date(date+"T00:00:00Z").getUTCDay();
  await h.exec("UPDATE class_weekly_slots SET start_date=?,weekday=? WHERE id='qa-fixed-slot'",[first,weekday(first)]);
  await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id='qa-fixed-occ'",[h.deps.addDays(h.today,-7)]);
  await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id='qa-zoom-source'",[h.deps.addDays(h.today,-14)]);
  const parent = h.meetings.get("ZOOM_ACCOUNT_1:5151");
  parent.start_time = first+"T09:00:00+08:00";
  parent.recurrence = {type:2,repeat_interval:1,weekly_days:String(weekday(first)+1),end_times:8};
  parent.occurrences = Array.from({length:8},(_,i)=>({occurrence_id:"original-"+i,start_time:h.deps.addDays(first,7*i)+"T09:00:00+08:00",duration:60,status:"available"}));
  const weeklySlots = await fixtureSlots(h);
  weeklySlots.push({id:"qa-wed",startDate:second,endDate:"",startTime:"14:00",endTime:"15:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"});
  const saved = await editClass(h, weeklySlots);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const synced = await syncClass(h, saved.body.changedZoomSlotIds);
  assert.equal(synced.status,200,JSON.stringify(synced.body));
  const worker = compile(strip(overridesSource),{...sharedMeeting,...h.zoom},"return {maintainZoomOccurrenceOverrides};");
  const runWorker = async () => { for (let i = 0; i < 6; i++) await worker.maintainZoomOccurrenceOverrides(h.db); };
  return {h, parent, first, second, runWorker};
}
const secondDay = (s) => s.parent.occurrences.filter(row => new Date(Date.parse(row.start_time)+8*3600000).getUTCDay() === new Date(s.second+"T00:00:00Z").getUTCDay());

test("Edit Class adds a weekday at another time: one series PATCH, the next five moved at save, the rest by the worker", async t => {
  const s = await sharedClass(t), {h} = s;
  assert.equal(seriesPatches(h).length,1);
  assert.equal(occurrenceCalls(h,"PATCH").length,Math.min(5,secondDay(s).length));
  assert.equal(meetingDeletes(h).length,0);
  const member = (await h.exec("SELECT external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id='qa-wed'")).results[0];
  assert.deepEqual({...member},{external_resource_id:"zoom-series:5151:slot:qa-wed",status:"ACTIVE"});
  await s.runWorker();
  assert.ok(secondDay(s).length > 5);
  assert.ok(secondDay(s).every(row => localTime(row.start_time)==="14:00"));
  const calls = h.calls.length; await s.runWorker();
  assert.equal(h.calls.length,calls); // nothing left: no Zoom request
});

test("Edit Class removes the anchor slot: the meeting stays, the other slot becomes the anchor", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  h.calls.length = 0;
  const saved = await editClass(h, await fixtureSlots(h, {"qa-fixed-slot":null}));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  assert.equal(meetingDeletes(h).length,0);
  assert.ok(h.meetings.has("ZOOM_ACCOUNT_1:5151"));
  const anchor = (await h.exec("SELECT class_slot_id FROM zoom_class_mappings WHERE class_id='qa-fixed' AND zoom_meeting_id='5151' AND provider_account_key='ZOOM_ACCOUNT_1'")).results;
  assert.deepEqual(anchor.map(row => row.class_slot_id),["qa-wed"]);
  assert.equal(s.parent.recurrence.weekly_days,String(new Date(s.second+"T00:00:00Z").getUTCDay()+1));
  assert.ok(s.parent.occurrences.every(row => localTime(row.start_time)==="14:00"));
});

test("Edit Class removes the other slot: its weekday leaves the series and the meeting stays", async t => {
  const s = await sharedClass(t), {h} = s;
  h.calls.length = 0;
  const saved = await editClass(h, await fixtureSlots(h, {"qa-wed":null}));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  assert.equal(seriesPatches(h).length,1);
  assert.equal(meetingDeletes(h).length,0);
  assert.equal(s.parent.recurrence.weekly_days,String(new Date(s.first+"T00:00:00Z").getUTCDay()+1));
  assert.ok(s.parent.occurrences.every(row => localTime(row.start_time)==="09:00"));
});

test("Edit Class changes only a shared slot's End Date: the period ends there, the same meeting keeps only the days taught", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  h.calls.length = 0;
  const endDate = h.deps.addDays(s.second,7);
  const saved = await editClass(h, await fixtureSlots(h, {"qa-wed":{endDate}}));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal(saved.body.zoomUnchanged,undefined);
  assert.equal(saved.body.zoomSync,"PENDING");
  assert.deepEqual(saved.body.changedZoomSlotIds,["qa-wed"]);
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  await s.runWorker();
  assert.equal(seriesPatches(h).length,1); // the series now ends with this period
  assert.equal(occurrenceCalls(h,"DELETE").length,0); // no day nobody teaches was put on Zoom
  assert.deepEqual(secondDay(s).map(row => localDate(row.start_time)),[s.second,endDate]);
  assert.equal(meetingDeletes(h).length,0);
});

test("Edit Class changes the other slot's time: its occurrences move again without a series PATCH", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  h.calls.length = 0;
  const saved = await editClass(h, await fixtureSlots(h, {"qa-wed":{startTime:"15:00",endTime:"16:00"}}));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  await s.runWorker();
  assert.equal(seriesPatches(h).length,0);
  assert.ok(secondDay(s).every(row => localTime(row.start_time)==="15:00"));
  assert.ok(s.parent.occurrences.filter(row => !secondDay(s).includes(row)).every(row => localTime(row.start_time)==="09:00"));
});

test("a move that fails at save is reported; Retry continues without a second series PATCH", async t => {
  const h = await zoomRepairFixture(t);
  const first = h.deps.addDays(h.today,1), second = h.deps.addDays(h.today,2), weekday = date => new Date(date+"T00:00:00Z").getUTCDay();
  await h.exec("UPDATE class_weekly_slots SET start_date=?,weekday=? WHERE id='qa-fixed-slot'",[first,weekday(first)]);
  await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id IN ('qa-fixed-occ','qa-zoom-source')",[h.deps.addDays(h.today,-7)]);
  const parent = h.meetings.get("ZOOM_ACCOUNT_1:5151");
  parent.start_time = first+"T09:00:00+08:00";
  parent.recurrence = {type:2,repeat_interval:1,weekly_days:String(weekday(first)+1),end_times:8};
  parent.occurrences = Array.from({length:8},(_,i)=>({occurrence_id:"original-"+i,start_time:h.deps.addDays(first,7*i)+"T09:00:00+08:00",duration:60,status:"available"}));
  const weeklySlots = await fixtureSlots(h);
  weeklySlots.push({id:"qa-wed",startDate:second,endDate:"",startTime:"14:00",endTime:"15:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"});
  const saved = await editClass(h, weeklySlots);
  let patches = 0;
  h.fail(call => call.method==="PATCH" && call.path==="/v2/meetings/5151" && ++patches===3 ? {status:500} : null);
  const failed = await syncClass(h, saved.body.changedZoomSlotIds);
  assert.equal(failed.status,502,JSON.stringify(failed.body));
  assert.equal(seriesPatches(h).length,1);
  h.fail(null);
  const retried = await h.call("qa-admin","app",{action:"retry_zoom_class_setup",classId:"qa-fixed"});
  assert.equal(retried.status,200,JSON.stringify(retried.body));
  assert.equal(seriesPatches(h).length,1);
  assert.equal(meetingDeletes(h).length,0);
});

// A teacher saves while the background worker is working on the same meeting.
const workerFor = (h, db = h.db) => compile(strip(overridesSource),{...sharedMeeting,...h.zoom},"return {maintainZoomOccurrenceOverrides};").maintainZoomOccurrenceOverrides.bind(null, db);

test("worker running, teacher saves a new time in the middle: the worker stops and Zoom ends at the new time", async t => {
  const s = await sharedClass(t), {h} = s, worker = workerFor(h);
  assert.ok(secondDay(s).length > 6);
  let saved = null;
  h.hook(async call => {
    if (saved || call.method!=="PATCH" || !call.query.includes("occurrence_id")) return;
    saved = await editClass(h, await fixtureSlots(h, {"qa-wed":{startTime:"15:00",endTime:"16:00"}}));
  });
  h.calls.length = 0;
  await worker();
  h.hook(null);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal(occurrenceCalls(h,"PATCH").length,1); // stopped before its second move
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  await s.runWorker();
  assert.ok(secondDay(s).every(row => localTime(row.start_time)==="15:00"));
});

test("save finishes between the worker's first check and its lock: the worker drops its old plan", async t => {
  const s = await sharedClass(t), {h} = s;
  let injected = false;
  const db = {prepare: sql => h.db.prepare(sql), batch: async statements => {
    if (!injected) {
      injected = true;
      const saved = await editClass(h, await fixtureSlots(h, {"qa-wed":{startTime:"15:00",endTime:"16:00"}}));
      assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
      h.calls.length = 0;
    }
    return h.db.batch(statements);
  }};
  await workerFor(h, db)();
  assert.ok(injected);
  // Nothing went back to 14:00, and the old plan made no Zoom call at all.
  assert.equal(h.calls.length,0);
  assert.ok(secondDay(s).every(row => localTime(row.start_time)!=="14:00"));
  await s.runWorker();
  assert.ok(secondDay(s).every(row => localTime(row.start_time)==="15:00"));
});

test("worker deletes a day while the teacher extends the End Date: the save brings the day back", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  const all = secondDay(s).map(row => localDate(row.start_time));
  // A one-week gap on that weekday stays in the period; its day is deleted one by one.
  const gap = await fixtureSlots(h, {"qa-wed":{endDate:h.deps.addDays(s.second,28)}});
  gap.push({...gap.find(slot => slot.id === "qa-wed"),id:"qa-wed-2",startDate:h.deps.addDays(s.second,42),endDate:""});
  const short = await editClass(h, gap);
  assert.equal((await syncClass(h, short.body.changedZoomSlotIds)).status,200);
  assert.ok(all.length - 1 > 5); // work left for the worker
  let extended = null;
  h.hook(async call => {
    if (extended || call.method!=="DELETE" || !call.query.includes("occurrence_id")) return;
    extended = await editClass(h, (await fixtureSlots(h, {"qa-wed":{endDate:""}})).filter(slot => slot.id !== "qa-wed-2"));
  });
  await workerFor(h)();
  h.hook(null);
  assert.equal(extended.status,200,JSON.stringify(extended.body));
  h.calls.length = 0;
  assert.equal((await syncClass(h, extended.body.changedZoomSlotIds)).status,200);
  assert.equal(seriesPatches(h).length,1); // the deleted day comes back
  await s.runWorker();
  assert.deepEqual(secondDay(s).map(row => localDate(row.start_time)),all);
  assert.ok(secondDay(s).every(row => localTime(row.start_time)==="14:00"));
});

test("a save waits for the worker's short lock instead of failing", async t => {
  const s = await sharedClass(t), {h} = s;
  await h.exec("UPDATE audit_logs SET metadata=? WHERE id='zoom-v3-lock:ZOOM_ACCOUNT_1:5151'",[JSON.stringify({owner:"worker"})]);
  setTimeout(() => { void h.exec("UPDATE audit_logs SET metadata=? WHERE id='zoom-v3-lock:ZOOM_ACCOUNT_1:5151'",[JSON.stringify({owner:null})]); }, 1200);
  const saved = await editClass(h, await fixtureSlots(h, {"qa-wed":{startTime:"15:00",endTime:"16:00"}}));
  const synced = await syncClass(h, saved.body.changedZoomSlotIds);
  assert.equal(synced.status,200,JSON.stringify(synced.body));
});

test("source wiring: route marks every Zoom End Date change, the reconciler never retires a shared meeting, the worker runs", async () => {
  const [route,sync,worker,overrides]=await Promise.all(["../app/api/app/route.ts","../lib/zoom-class-sync.ts","../worker/index.ts","../lib/zoom-occurrence-overrides.ts"]
    .map(path=>readFile(new URL(path,import.meta.url),"utf8")));
  assert.match(route,/\|\| String\(previous\.end_date \?\? ""\)\.slice\(0, 10\) !== String\(slot\.endDate \?\? ""\)/);
  assert.match(route,/sharedAdditions\.set\(slot\.id, `zoom-share:\$\{meetingId\}:slot:\$\{slot\.id\}`\)/);
  assert.doesNotMatch(sync,/reconcileSharedZoomSlots|reconcileAddedZoomSlots/);
  assert.match(sync,/existing\.results\.filter\(\(row\) => !sharedMappings\.has\(row\) && !wantedIds\.has/);
  assert.match(worker,/maintainZoomOccurrenceOverrides\(db\)/);
  assert.match(overrides,/export const SAVE_WINDOW = 5, BATCH = 5;/);
  assert.match(overrides,/zoom-v3-lock:\$\{state\.account\}:\$\{state\.meetingId\}/);
});

// #414: a teacher handoff on one weekday. Two slots on Thursday with dates that
// do not overlap share one meeting; each date belongs to the slot that runs then.
const thuA = {class_slot_id:"thu-a",weekday:4,start_date:"2027-01-07",end_date:"2027-03-25",start_time:"20:30",end_time:"22:00"};
const thuB = {...thuA,class_slot_id:"thu-b",start_date:"2027-04-01",end_date:"2027-10-21"};
const thuOwner = {zoom_meeting_id:"5151",zoom_host_id:"host",class_slot_id:"thu-a"};
const thursdays = count => Array.from({length:count},(_,i)=>new Date(Date.UTC(2027,0,7+i*7)).toISOString().slice(0,10));
const thuSeries = count => ({id:5151,host_id:"host",join_url:"https://zoom.us/j/5151",type:8,topic:"Math",timezone:"Asia/Kuala_Lumpur",duration:90,
  recurrence:{type:2,repeat_interval:1,weekly_days:"5",end_times:count},
  occurrences:thursdays(count).map((date,i)=>({occurrence_id:String(i+1),start_time:`${date}T20:30:00+08:00`,duration:90,status:"available"}))});
const handoffNow = Date.parse("2026-12-22T15:00Z");

test("Thursday teacher handoff keeps one Meeting ID and runs the series to the later slot's End Date", () => {
  const plan = planSharedMeeting(thuSeries(12),thuOwner,[thuA,thuB],handoffNow);
  assert.deepEqual([plan.needsPatch,plan.meetingId,plan.weeklyDays,plan.through,plan.dates.length],[true,"5151","5","2027-10-21",42]);
  assert.doesNotThrow(()=>verifySharedSeries(thuSeries(42),plan,handoffNow));
  // Zoom already holds exactly these Thursdays: nothing to PATCH or move.
  const covered = planSharedMeeting(thuSeries(42),thuOwner,[thuA,thuB],handoffNow);
  assert.equal(covered.needsPatch,false);
  assert.deepEqual(workWindow({...covered,strays:covered.strays},handoffNow,Infinity),[]);
  // A series longer than the later slot's End Date is shortened to it (each slot
  // follows its own End Date on Zoom); #414 kept such a series unchanged.
  const longer = planSharedMeeting(thuSeries(50),thuOwner,[thuA,thuB],handoffNow);
  assert.deepEqual([longer.needsPatch,longer.through],[true,"2027-10-21"]);
});

test("handoff with a gap deletes the Thursdays nobody teaches; a later slot at another time is moved", () => {
  const late = {...thuB,start_date:"2027-04-15"};
  const plan = planSharedMeeting(thuSeries(42),thuOwner,[thuA,late],handoffNow);
  const work = planOccurrenceWork(thuSeries(42),{...plan,strays:plan.strays},handoffNow,Infinity);
  assert.deepEqual(work.tasks.map(task=>[task.kind,task.date]),[["delete","2027-04-01"],["delete","2027-04-08"]]);
  const other = planSharedMeeting(thuSeries(42),thuOwner,[thuA,{...thuB,start_time:"20:00",end_time:"21:30"}],handoffNow);
  const moves = planOccurrenceWork(thuSeries(42),{...other,strays:other.strays},handoffNow,Infinity).tasks;
  assert.equal(moves.length,30);
  assert.ok(moves.every(task=>task.kind==="move" && task.date>="2027-04-01" && task.startTime.endsWith("T12:00:00.000Z")));
});

test("same-weekday slots with overlapping dates share one meeting: each day keeps the earliest time", () => {
  const late = {...thuA,class_slot_id:"thu-late",start_time:"22:30",end_time:"23:30"};
  for (const slots of [[thuA,late],[late,thuA]]) {
    const plan = planSharedMeeting(thuSeries(12),thuOwner,slots,handoffNow);
    assert.deepEqual([plan.weeklyDays,plan.time,plan.anchorId],["5","20:30","thu-a"]);
    // The 20:30 occurrence stays; the 22:30 lesson uses the same link, nothing is moved or deleted.
    assert.deepEqual(planOccurrenceWork(thuSeries(12),plan,handoffNow,50).tasks,[]);
  }
  // Where only the later slot runs, its days move to its own time.
  const after = planSharedMeeting(thuSeries(12),thuOwner,[thuA,{...late,end_date:"2027-04-29"}],handoffNow);
  const due = workWindow(after,handoffNow,50);
  assert.ok(due.length > 0 && due.every(date => date > thuA.end_date));
});

test("Edit Class hands Thursday to another teacher on the same Meeting ID, then removes the first slot", async t => {
  const h = await zoomRepairFixture(t);
  const first = h.deps.addDays(h.today,1), weekday = date => new Date(date+"T00:00:00Z").getUTCDay();
  await h.exec("UPDATE class_weekly_slots SET start_date=?,weekday=? WHERE id='qa-fixed-slot'",[first,weekday(first)]);
  await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id IN ('qa-fixed-occ','qa-zoom-source')",[h.deps.addDays(h.today,-7)]);
  const parent = h.meetings.get("ZOOM_ACCOUNT_1:5151");
  parent.start_time = first+"T09:00:00+08:00";
  parent.recurrence = {type:2,repeat_interval:1,weekly_days:String(weekday(first)+1),end_times:8};
  parent.occurrences = Array.from({length:8},(_,i)=>({occurrence_id:"original-"+i,start_time:h.deps.addDays(first,7*i)+"T09:00:00+08:00",duration:60,status:"available"}));
  const link = parent.join_url;
  const handoff = h.deps.addDays(first,21);
  const weeklySlots = await fixtureSlots(h, {"qa-fixed-slot":{endDate:h.deps.addDays(first,14)}});
  weeklySlots.push({id:"qa-thu-b",startDate:handoff,endDate:"",startTime:"09:00",endTime:"10:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-ngck"],status:"ACTIVE"});
  const saved = await editClass(h, weeklySlots);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  const member = (await h.exec("SELECT external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id='qa-thu-b'")).results[0];
  assert.deepEqual({...member},{external_resource_id:"zoom-series:5151:slot:qa-thu-b",status:"ACTIVE"});
  assert.equal(h.calls.filter(call=>call.method==="POST").length,0);
  assert.equal(parent.join_url,link);
  assert.deepEqual(parent.occurrences.map(row=>localDate(row.start_time)),Array.from({length:8},(_,i)=>h.deps.addDays(first,7*i)));
  h.calls.length = 0;
  const removed = await editClass(h, await fixtureSlots(h, {"qa-fixed-slot":null}));
  assert.equal(removed.status,200,JSON.stringify(removed.body));
  assert.equal((await syncClass(h, removed.body.changedZoomSlotIds)).status,200);
  assert.equal(meetingDeletes(h).length,0);
  assert.ok(h.meetings.has("ZOOM_ACCOUNT_1:5151"));
  const anchor = (await h.exec("SELECT class_slot_id FROM zoom_class_mappings WHERE class_id='qa-fixed' AND zoom_meeting_id='5151' AND provider_account_key='ZOOM_ACCOUNT_1'")).results;
  assert.deepEqual(anchor.map(row=>row.class_slot_id),["qa-thu-b"]);
  assert.equal(localDate(parent.occurrences[0].start_time),handoff);
});

// One Class keeps one Meeting ID per Zoom account through every Edit Class.
const posts = h => h.calls.filter(call => call.method === "POST" && /\/users\/[^/]+\/meetings$/.test(call.path));
async function thursdayClass(t) {
  const h = await zoomRepairFixture(t);
  const first = h.deps.addDays(h.today,1), weekday = date => new Date(date+"T00:00:00Z").getUTCDay();
  await h.exec("UPDATE class_weekly_slots SET start_date=?,weekday=? WHERE id='qa-fixed-slot'",[first,weekday(first)]);
  await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id IN ('qa-fixed-occ','qa-zoom-source')",[h.deps.addDays(h.today,-7)]);
  const parent = h.meetings.get("ZOOM_ACCOUNT_1:5151");
  parent.start_time = first+"T09:00:00+08:00";
  parent.recurrence = {type:2,repeat_interval:1,weekly_days:String(weekday(first)+1),end_times:8};
  parent.occurrences = Array.from({length:8},(_,i)=>({occurrence_id:"original-"+i,start_time:h.deps.addDays(first,7*i)+"T09:00:00+08:00",duration:60,status:"available"}));
  return {h, parent, first};
}
const memberOf = async (h, slotId) => ({...(await h.exec("SELECT external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id=?",[slotId])).results[0]});

test("same time, later dates, in one save that also changes another row: the new row joins the original meeting", async t => {
  const {h, parent, first} = await thursdayClass(t);
  const link = parent.join_url;
  // The saved row comes back as "09:00:00" (database format); the new one is typed "09:00".
  // Same save also fixes the existing row's wrong end time (10:00 -> 10:30).
  const weeklySlots = (await fixtureSlots(h, {"qa-fixed-slot":{endDate:h.deps.addDays(first,14),startTime:"09:00:00",endTime:"10:30"}}));
  weeklySlots.push({id:"qa-thu-later",startDate:h.deps.addDays(first,21),endDate:"",startTime:"09:00",endTime:"10:30",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-ngck"],status:"ACTIVE"});
  const saved = await editClass(h, weeklySlots);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  assert.deepEqual(await memberOf(h,"qa-thu-later"),{external_resource_id:"zoom-series:5151:slot:qa-thu-later",status:"ACTIVE"});
  assert.equal(posts(h).length,0);
  assert.equal(parent.join_url,link);
});

test("a row deleted and added again in one save joins the original meeting, not a new one", async t => {
  const {h, first} = await thursdayClass(t);
  // The account-2 row is deleted in the same save the new account-1 row is added.
  const weeklySlots = await fixtureSlots(h, {"qa-fixed-slot":{endDate:h.deps.addDays(first,14)},"qa-zoom-sibling-slot":null});
  weeklySlots.push({id:"qa-again",startDate:h.deps.addDays(first,22),endDate:"",startTime:"14:00",endTime:"15:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-ngck"],status:"ACTIVE"});
  const saved = await editClass(h, weeklySlots);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  assert.deepEqual(await memberOf(h,"qa-again"),{external_resource_id:"zoom-series:5151:slot:qa-again",status:"ACTIVE"});
  assert.equal(posts(h).length,0);
});

test("same weekday, same dates, another time: the row joins the original meeting; that day keeps the earlier time", async t => {
  const {h, parent, first} = await thursdayClass(t);
  const weeklySlots = await fixtureSlots(h);
  weeklySlots.push({...weeklySlots.find(slot => slot.id === "qa-fixed-slot"),id:"qa-same-day",startTime:"11:00",endTime:"12:00"});
  const saved = await editClass(h, weeklySlots);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  assert.deepEqual(await memberOf(h,"qa-same-day"),{external_resource_id:"zoom-series:5151:slot:qa-same-day",status:"ACTIVE"});
  assert.equal(posts(h).length,0);
  assert.equal(occurrenceCalls(h,"DELETE").length,0);
  const firstDay = parent.occurrences.find(row => localDate(row.start_time) === first);
  assert.equal(localTime(firstDay.start_time),"09:00");
});

test("a row that reaches sync without a meeting is reported, never given its own; saving the Class again joins it", async t => {
  const {h, first} = await thursdayClass(t);
  const weekday = date => new Date(date+"T00:00:00Z").getUTCDay(), later = h.deps.addDays(first,2);
  await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type)VALUES('qa-orphan','qa-fixed',?,?,'15:00','16:00','FIXED','ZOOM')",[weekday(later),later]);
  await h.exec("INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('map-orphan','qa-orphan','ZOOM','ZOOM_ACCOUNT_1','slot:qa-orphan','DISABLED')");
  const result = await h.sync.reconcileZoomClassSlots("qa-fixed","qa-admin");
  assert.equal(result.status,"FAILED");
  assert.equal(posts(h).length,0);
  const saved = await editClass(h, (await fixtureSlots(h)).map(slot => slot.id === "qa-orphan" ? {...slot,startTime:"15:00",endTime:"16:00"} : slot));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  assert.equal((await memberOf(h,"qa-orphan")).external_resource_id,"zoom-series:5151:slot:qa-orphan");
  assert.equal(posts(h).length,0);
});

test("a meeting deleted on Zoom is reported; no replacement meeting is created", async t => {
  const {h, first} = await thursdayClass(t);
  h.meetings.delete("ZOOM_ACCOUNT_1:5151");
  const saved = await editClass(h, await fixtureSlots(h, {"qa-fixed-slot":{startTime:"10:00",endTime:"11:00"}}));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const synced = await syncClass(h, saved.body.changedZoomSlotIds);
  assert.notEqual(synced.status,200);
  assert.equal(posts(h).length,0);
  assert.ok(!h.meetings.has("ZOOM_ACCOUNT_1:5151"));
  void first;
});

test("a cancelled lesson no longer blocks adding a weekday: its day is removed again after the series update", async t => {
  const {h, parent, first} = await thursdayClass(t);
  const cancelled = h.deps.addDays(first,7);
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('qa-cancelled','qa-fixed','qa-fixed-slot','qa-junwei','REGULAR','CANCELLED',?,'09:00','10:00',0)",[cancelled]);
  parent.occurrences = parent.occurrences.filter(row => localDate(row.start_time) !== cancelled);
  const weeklySlots = await fixtureSlots(h);
  weeklySlots.push({id:"qa-wed",startDate:h.deps.addDays(first,1),endDate:"",startTime:"14:00",endTime:"15:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"});
  const saved = await editClass(h, weeklySlots);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const synced = await syncClass(h, saved.body.changedZoomSlotIds);
  assert.equal(synced.status,200,JSON.stringify(synced.body));
  assert.equal(seriesPatches(h).length,1);
  assert.ok(!parent.occurrences.some(row => localDate(row.start_time) === cancelled), "the cancelled day stays off Zoom");
  assert.deepEqual(await memberOf(h,"qa-wed"),{external_resource_id:"zoom-series:5151:slot:qa-wed",status:"ACTIVE"});
  assert.equal(posts(h).length,0);
});

test("Add Class with two Zoom rows on one account creates one meeting; the second row joins it", async t => {
  const h = await zoomRepairFixture(t);
  const tue = h.deps.addDays(h.today,1), wed = h.deps.addDays(h.today,2);
  const row = (id, startDate, startTime, endTime) => ({id,startDate,endDate:"",startTime,endTime,platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"});
  const created = await h.call("qa-admin","app",{action:"add_class",name:"QA Two Rows",subject:"Math",teacherIds:["qa-junwei"],startDate:tue,startTime:"09:00",endTime:"13:30",calendarSyncEnabled:false,
    weeklySlots:[row("qa-new-tue",tue,"09:00","13:30"),row("qa-new-wed",wed,"13:30","15:30")]});
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.equal(posts(h).length,1,"one meeting for the Class");
  const meetingId = String(posts(h).length && [...h.meetings.values()].find(meeting => meeting.topic === "QA Two Rows · Math").id);
  const refs = (await h.exec("SELECT slot_id,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id IN ('qa-new-tue','qa-new-wed') ORDER BY slot_id")).results.map(r => ({...r}));
  assert.deepEqual(refs,[{slot_id:"qa-new-tue",external_resource_id:meetingId,status:"ACTIVE"},{slot_id:"qa-new-wed",external_resource_id:`zoom-series:${meetingId}:slot:qa-new-wed`,status:"ACTIVE"}]);
  assert.equal(created.body.zoomSync,"MATCHED");
  // Real Zoom reads an occurrence start_time as Malaysia wall-clock time: the
  // Wednesday lesson must land at 13:30 local, not at 05:30 (its UTC clock).
  const meeting = [...h.meetings.values()].find(m => String(m.id) === meetingId);
  const malaysiaTime = iso => new Date(Date.parse(iso) + 8*3600000).toISOString().slice(11,16);
  const wednesday = meeting.occurrences.find(row => localDate(row.start_time) === wed);
  assert.ok(wednesday,"the Wednesday lesson is on the meeting");
  assert.equal(malaysiaTime(wednesday.start_time),"13:30");
  const moves = h.calls.filter(c => c.method === "PATCH" && /occurrence_id=/.test(c.query));
  assert.ok(moves.length > 0,"the Wednesday lesson was moved to its own time");
  for (const move of moves) {
    const body = move.body;
    assert.match(String(body.start_time),/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/,"local time, no Z");
    assert.equal(body.timezone,"Asia/Kuala_Lumpur");
  }
});

// Method 1: a shared meeting holds one period of lessons at a time. When its
// last date has passed and lessons continue, the worker moves the same meeting
// on to the next period through the save's own reconcile.
const overrideState = async h => {
  const row = (await h.exec("SELECT id,metadata FROM audit_logs WHERE action='ZOOM_OCCURRENCE_OVERRIDE'")).results[0];
  return {id: row.id, state: JSON.parse(String(row.metadata))};
};
const endPeriod = async h => {
  const {id, state} = await overrideState(h);
  await h.exec("UPDATE audit_logs SET metadata=? WHERE id=?",[JSON.stringify({...state,through:h.deps.addDays(h.today,-1)}),id]);
};

test("midnight: the period on Zoom is over, the worker moves the same meeting on to the next one", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  // Nothing due: the worker reads only the database.
  h.calls.length = 0;
  await h.sync.advanceSharedPeriods(h.db);
  assert.equal(h.calls.length,0);
  await endPeriod(h);
  await h.sync.advanceSharedPeriods(h.db);
  assert.equal(seriesPatches(h).length,1);
  assert.equal(posts(h).length,0);
  assert.equal(meetingDeletes(h).length,0);
  const {state} = await overrideState(h);
  assert.equal(state.meetingId,"5151");
  assert.ok(state.through > h.today);
  assert.equal(s.parent.occurrences.length,50);
  assert.deepEqual([...new Set((await h.identity()).results.map(row => String(row.zoom_meeting_id)))],["5151"]);
  // Done: the next minute makes no request.
  h.calls.length = 0;
  await h.sync.advanceSharedPeriods(h.db);
  assert.equal(h.calls.length,0);
});

test("midnight: a switch Zoom refuses is tried again after fifteen minutes, never on a new meeting", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  await endPeriod(h);
  h.fail(({method}) => method === "PATCH" ? {status:500} : null);
  h.calls.length = 0;
  await h.sync.advanceSharedPeriods(h.db);
  const {state} = await overrideState(h);
  assert.ok(Date.parse(state.nextAttemptAt) > Date.now() + 14 * 60000);
  assert.equal(posts(h).length,0);
  // Within the wait: no request at all.
  h.calls.length = 0;
  await h.sync.advanceSharedPeriods(h.db);
  assert.equal(h.calls.length,0);
  // After it: the same meeting moves on.
  h.fail(null);
  await h.sync.advanceSharedPeriods(h.db, Date.now() + 16 * 60000);
  assert.equal(seriesPatches(h).length,1);
  assert.equal(posts(h).length,0);
  assert.ok((await overrideState(h)).state.through > h.today);
});

test("source wiring: the worker switches periods before aligning occurrences", async () => {
  const worker = await readFile(new URL("../worker/index.ts",import.meta.url),"utf8");
  assert.match(worker,/advanceSharedPeriods\(db\)[\s\S]*?\.then\(\(\) => maintainZoomOccurrenceOverrides\(db\)\)/);
});

// Method 1 for a Class with one Zoom row: the meeting holds lessons up to the
// End Date (at most fifty), never the fixed fifty-week series.
test("one row: a new meeting's first period runs to the End Date, at most fifty lessons", () => {
  const now = Date.parse("2026-12-24T01:00:00Z"); // Thursday 09:00 in Malaysia
  const slot = (endDate) => ({class_slot_id:"s",weekday:4,start_date:"2026-12-24",end_date:endDate,start_time:"15:30",end_time:"17:30"});
  const short = sharedMeeting.newMeetingPeriod(slot("2027-03-25"), now);
  assert.equal(short.dates.length,14);
  assert.equal(short.dates[0],"2026-12-24");
  assert.equal(short.through,"2027-03-25");
  const year = sharedMeeting.newMeetingPeriod(slot("2027-12-16"), now);
  assert.equal(year.dates.length,50);
  assert.equal(year.through,"2027-12-02");
  const open = sharedMeeting.newMeetingPeriod(slot(null), now);
  assert.equal(open.dates.length,50);
});

async function oneRowClass(t) {
  const h = await zoomRepairFixture(t);
  const first = h.deps.addDays(h.today,1), weekday = date => new Date(date+"T00:00:00Z").getUTCDay();
  await h.exec("UPDATE class_weekly_slots SET start_date=?,weekday=? WHERE id='qa-fixed-slot'",[first,weekday(first)]);
  await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id IN ('qa-fixed-occ','qa-zoom-source')",[h.deps.addDays(h.today,-7)]);
  const parent = h.meetings.get("ZOOM_ACCOUNT_1:5151");
  parent.start_time = first+"T09:00:00+08:00";
  parent.recurrence = {type:2,repeat_interval:1,weekly_days:String(weekday(first)+1),end_times:50};
  parent.occurrences = Array.from({length:50},(_,i)=>({occurrence_id:"original-"+i,start_time:h.deps.addDays(first,7*i)+"T09:00:00+08:00",duration:60,status:"available"}));
  const slots = await fixtureSlots(h);
  return {h, parent, first, slots};
}

test("one row: shortening the End Date ends the same meeting there, no fifty-week series", async t => {
  const {h, parent, first, slots} = await oneRowClass(t);
  const endDate = h.deps.addDays(first,21);
  h.calls.length = 0;
  const saved = await editClass(h, slots.map(slot => slot.id === "qa-fixed-slot" ? {...slot,endDate} : slot));
  assert.deepEqual(saved.body.changedZoomSlotIds,["qa-fixed-slot"]);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const synced = await syncClass(h, saved.body.changedZoomSlotIds);
  assert.equal(synced.status,200,JSON.stringify(synced.body));
  assert.equal(seriesPatches(h).length,1);
  assert.equal(posts(h).length,0);
  assert.equal(meetingDeletes(h).length,0);
  const future = parent.occurrences.filter(row => row.status !== "deleted" && localDate(row.start_time) >= first).map(row => localDate(row.start_time));
  assert.deepEqual(future,[first,h.deps.addDays(first,7),h.deps.addDays(first,14),endDate]);
  // Nothing left for the worker: one time, no gaps.
  h.calls.length = 0;
  const worker = compile(strip(overridesSource),{...sharedMeeting,...h.zoom},"return {maintainZoomOccurrenceOverrides};");
  await worker.maintainZoomOccurrenceOverrides(h.db);
  assert.equal(h.calls.length,0);
});

test("one row: an unchanged save sends nothing to Zoom", async t => {
  const {h, slots} = await oneRowClass(t);
  h.calls.length = 0;
  const saved = await editClass(h, slots);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  if (saved.body.changedZoomSlotIds?.length) await syncClass(h, saved.body.changedZoomSlotIds);
  assert.equal(h.calls.filter(call => ["PATCH","POST","DELETE"].includes(call.method)).length,0);
});

test("one row: Add Class creates one meeting up to the End Date and saves its period for the night switch", async t => {
  const h = await zoomRepairFixture(t);
  const start = h.deps.addDays(h.today,1), endDate = h.deps.addDays(start,63);
  const created = await h.call("qa-admin","app",{action:"add_class",name:"QA One Row",subject:"Math",teacherIds:["qa-junwei"],startDate:start,startTime:"09:00",endTime:"10:00",calendarSyncEnabled:false,
    weeklySlots:[{id:"qa-one",startDate:start,endDate,startTime:"09:00",endTime:"10:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"}]});
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.equal(posts(h).length,1);
  assert.equal(created.body.zoomSync,"MATCHED");
  const meeting = [...h.meetings.values()].find(row => row.topic === "QA One Row · Math");
  assert.equal(Number(meeting.recurrence.end_times),10);
  assert.equal(localDate(meeting.occurrences.at(-1).start_time),endDate);
  const row = (await h.exec("SELECT metadata FROM audit_logs WHERE action='ZOOM_OCCURRENCE_OVERRIDE' AND id LIKE ?",[`%:${meeting.id}`])).results[0];
  const state = JSON.parse(String(row.metadata));
  assert.equal(state.through,endDate);
  assert.equal(state.meetingId,String(meeting.id));
});

test("one row: a year of lessons starts with fifty; at night the same meeting moves on to the rest", async t => {
  const h = await zoomRepairFixture(t);
  const start = h.deps.addDays(h.today,1), endDate = h.deps.addDays(start,7*51);
  const created = await h.call("qa-admin","app",{action:"add_class",name:"QA Year",subject:"Math",teacherIds:["qa-junwei"],startDate:start,startTime:"09:00",endTime:"10:00",calendarSyncEnabled:false,
    weeklySlots:[{id:"qa-year",startDate:start,endDate,startTime:"09:00",endTime:"10:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"}]});
  assert.equal(created.status,201,JSON.stringify(created.body));
  const meeting = [...h.meetings.values()].find(row => row.topic === "QA Year · Math");
  assert.equal(Number(meeting.recurrence.end_times),50);
  const row = (await h.exec("SELECT id,metadata FROM audit_logs WHERE action='ZOOM_OCCURRENCE_OVERRIDE' AND id LIKE ?",[`%:${meeting.id}`])).results[0];
  const state = JSON.parse(String(row.metadata));
  assert.equal(state.through,h.deps.addDays(start,7*49));
  // The fiftieth lesson has passed: the worker moves the same meeting on.
  await h.exec("UPDATE audit_logs SET metadata=? WHERE id=?",[JSON.stringify({...state,through:h.deps.addDays(h.today,-1)}),row.id]);
  h.calls.length = 0;
  await h.sync.advanceSharedPeriods(h.db);
  assert.equal(posts(h).length,0);
  assert.equal(h.calls.filter(call => call.method==="PATCH" && call.path===`/v2/meetings/${meeting.id}` && !call.query).length,1);
  assert.ok(JSON.parse(String((await h.exec("SELECT metadata FROM audit_logs WHERE id=?",[row.id])).results[0].metadata)).through > h.today);
});

// QA 2026-12-24 H1: a date's time on Zoom came from another row (an earlier
// lesson the same day). Removing that row, or ending it earlier, must move the
// date back to its own slot's time and length, read back from Zoom.
async function earlyLessonClass(t) {
  const s = await oneRowClass(t), {h, parent, first} = s;
  const early = {id:"qa-early",startDate:h.deps.addDays(first,7),endDate:h.deps.addDays(first,14),startTime:"07:15",endTime:"08:45",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"};
  const saved = await editClass(h, [...s.slots, early]);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  const worker = compile(strip(overridesSource),{...sharedMeeting,...h.zoom},"return {maintainZoomOccurrenceOverrides};");
  const runWorker = async () => { for (let i = 0; i < 6; i++) await worker.maintainZoomOccurrenceOverrides(h.db); };
  await runWorker();
  const at = date => parent.occurrences.filter(row => row.status !== "deleted" && localDate(row.start_time) === date).map(row => [localTime(row.start_time), Number(row.duration)]);
  const days = [h.deps.addDays(first,7), h.deps.addDays(first,14)];
  for (const date of days) assert.deepEqual(at(date),[["07:15",90]],"the earlier lesson owns the day on Zoom");
  assert.deepEqual(at(first),[["09:00",60]]);
  return {...s, early, runWorker, at, days};
}

test("H1: removing the earlier lesson's row moves those days back to the regular time and length", async t => {
  const s = await earlyLessonClass(t), {h} = s;
  h.calls.length = 0;
  const saved = await editClass(h, s.slots);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  await s.runWorker();
  for (const date of s.days) assert.deepEqual(s.at(date),[["09:00",60]]);
  assert.equal(posts(h).length,0);
  assert.equal(meetingDeletes(h).length,0);
  assert.equal(occurrenceCalls(h,"PATCH").length,2,"only the two affected days are moved");
});

test("H1: ending the earlier lesson sooner moves only the day it no longer runs", async t => {
  const s = await earlyLessonClass(t), {h} = s;
  h.calls.length = 0;
  const saved = await editClass(h, [...s.slots, {...s.early, endDate: s.days[0]}]);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  await s.runWorker();
  assert.deepEqual(s.at(s.days[0]),[["07:15",90]]);
  assert.deepEqual(s.at(s.days[1]),[["09:00",60]]);
  assert.equal(posts(h).length,0);
  assert.equal(occurrenceCalls(h,"PATCH").length,1);
});

test("H1: a day someone else moved on Zoom is not taken back", () => {
  const spec = {time:"14:00",duration:120,dates:["2027-01-11"],slots:[{slotId:"a",weekday:1,time:"14:00",duration:120,startDate:"2027-01-04",endDate:null}],
    moved:{"2027-01-11":[["07:15",90]]}};
  const meeting = {type:8,occurrences:[{occurrence_id:"x",start_time:"2027-01-11T02:00:00Z",duration:30,status:"available"}]}; // 10:00 MYT: an Extra loan or a manual change
  const work = planOccurrenceWork(meeting, spec, Date.parse("2027-01-01T00:00:00Z"));
  assert.deepEqual(work.tasks,[]);
  assert.deepEqual(work.skipped,["2027-01-11"]);
  const ours = planOccurrenceWork({type:8,occurrences:[{occurrence_id:"x",start_time:"2027-01-10T23:15:00Z",duration:90,status:"available"}]}, spec, Date.parse("2027-01-01T00:00:00Z"));
  assert.equal(ours.tasks[0].kind,"move");
  assert.equal(ours.tasks[0].duration,120);
});

// QA 2026-12-24 H2: one duplicate rule for Add Class, Import and Edit Class.
// Same weekday, time and platform is a duplicate only when a date has both rows.
test("H2: duplicate rule, examples A to D from the design", () => {
  const row = (startDate, endDate, account = "ZOOM_ACCOUNT_1") => ({weekday:1,startTime:"14:00",endTime:"16:00",platformType:"ZOOM",providerAccountKey:account,startDate,endDate});
  assert.equal(weeklySlotDuplicateError([row("2027-01-04","2027-03-29"),row("2027-04-05","2027-06-28")]),null,"A: same account, terms apart");
  assert.equal(weeklySlotDuplicateError([row("2027-04-05","2027-06-28"),row("2027-01-04","2027-03-29")]),null,"A in the other order");
  assert.equal(weeklySlotDuplicateError([row("2027-01-04","2027-03-29"),row("2027-04-05","2027-06-28","ZOOM_ACCOUNT_2")]),null,"B: another account");
  assert.match(weeklySlotDuplicateError([row("2027-01-04","2027-03-29"),row("2027-03-29","2027-06-28")]),
    /Duplicate identical Weekly Slots are not allowed: Weekly Schedule 1 and Weekly Schedule 2 both teach on 2027-03-29/,"C: the last day of one is the first of the other");
  assert.match(weeklySlotDuplicateError([row("2027-01-04","2027-03-29"),row("2027-03-29","2027-06-28","ZOOM_ACCOUNT_2")]),/both teach on 2027-03-29/,"C on another account");
  assert.match(weeklySlotDuplicateError([row("2027-01-04",null),row("2027-04-05",null)]),
    /Weekly Schedule 1 has no End Date and overlaps Weekly Schedule 2 from 2027-04-05\. Set an End Date for Weekly Schedule 1\./,"D: the system does not choose the End Date");
  assert.match(weeklySlotDuplicateError([row("2027-04-05",null),row("2027-01-04",null)]),/Weekly Schedule 2 has no End Date and overlaps Weekly Schedule 1 from 2027-04-05/);
  assert.equal(weeklySlotDuplicateError([row("2027-01-04",null),{...row("2027-01-04",null),startTime:"15:00",endTime:"17:00"}]),null,"another time is no duplicate");
  // Other platforms keep the earlier rule: the same weekday and time is a duplicate.
  const room = (startDate, endDate) => ({...row(startDate,endDate),platformType:"OTHER",platformOtherName:"Room"});
  assert.match(weeklySlotDuplicateError([room("2027-01-04","2027-03-29"),room("2027-04-05","2027-06-28")]),/^Duplicate identical Weekly Slots are not allowed\.$/);
});

const termRow = (id, startDate, endDate, account = "ZOOM_ACCOUNT_1") => ({id,startDate,endDate,startTime:"14:00",endTime:"16:00",platformType:"ZOOM",providerAccountKey:account,assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"});
const addTermClass = (h, name, weeklySlots) => h.call("qa-admin","app",{action:"add_class",name,subject:"Math",teacherIds:["qa-junwei"],startDate:weeklySlots[0].startDate,startTime:"14:00",endTime:"16:00",calendarSyncEnabled:false,weeklySlots});

test("H2: Add Class saves two terms at the same time on one account as one meeting", async t => {
  const h = await zoomRepairFixture(t), start = h.deps.addDays(h.today,1);
  const created = await addTermClass(h,"QA Terms",[termRow("qa-term-1",start,h.deps.addDays(start,7*11)),termRow("qa-term-2",h.deps.addDays(start,7*13),h.deps.addDays(start,7*24))]);
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.equal(posts(h).length,1,"one meeting for both terms");
  const meeting = [...h.meetings.values()].find(row => row.topic === "QA Terms · Math");
  const mapped = (await h.exec("SELECT DISTINCT external_resource_id FROM class_slot_provider_mappings WHERE slot_id IN ('qa-term-1','qa-term-2')")).results.map(row => String(row.external_resource_id));
  assert.ok(mapped.every(ref => ref === String(meeting.id) || ref.startsWith(`zoom-series:${meeting.id}:`)),JSON.stringify(mapped));
});

test("H2: Add Class gives each Zoom account its own meeting when the terms change account", async t => {
  const h = await zoomRepairFixture(t), start = h.deps.addDays(h.today,1);
  const created = await addTermClass(h,"QA Two Accounts",[termRow("qa-acc-1",start,h.deps.addDays(start,7*11)),termRow("qa-acc-2",h.deps.addDays(start,7*13),h.deps.addDays(start,7*24),"ZOOM_ACCOUNT_2")]);
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.deepEqual(posts(h).map(call => call.account).sort(),["ZOOM_ACCOUNT_1","ZOOM_ACCOUNT_2"]);
});

test("H2: Add Class still refuses two rows that teach on the same day, and writes nothing", async t => {
  const h = await zoomRepairFixture(t), start = h.deps.addDays(h.today,1), seam = h.deps.addDays(start,7*11);
  for (const rows of [[termRow("qa-c-1",start,seam),termRow("qa-c-2",seam,h.deps.addDays(start,7*24))],[termRow("qa-d-1",start,""),termRow("qa-d-2",h.deps.addDays(start,7*13),"")]]) {
    const refused = await addTermClass(h,"QA Clash",rows);
    assert.equal(refused.status,400,JSON.stringify(refused.body));
    assert.match(refused.body.error,/Duplicate identical Weekly Slots are not allowed: Weekly Schedule 1/);
  }
  assert.equal((await h.exec("SELECT id FROM classes WHERE name='QA Clash'")).results.length,0);
  assert.equal(h.calls.filter(call => call.method !== "GET").length,0);
});

test("H2: Edit Class accepts the second term on another Zoom account", async t => {
  const {h, first, slots} = await oneRowClass(t);
  const fixed = slots.find(slot => slot.id === "qa-fixed-slot");
  const saved = await editClass(h, [...slots.map(slot => slot.id === "qa-fixed-slot" ? {...slot,endDate:h.deps.addDays(first,7*11)} : slot),
    {...fixed,id:"qa-next-term",startDate:h.deps.addDays(first,7*13),endDate:"",providerAccountKey:"ZOOM_ACCOUNT_2"}]);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
});

// QA 2026-12-24 I1: Import works like Add Class on the same meeting.
test("Import: rows may change and be added; the same meeting is scheduled from them, never a new one", async t => {
  const h = await zoomRepairFixture(t), account = "ZOOM_ACCOUNT_1", meetingId = "9393";
  const start = h.deps.addDays(h.today,1), weekday = date => new Date(date+"T00:00:00Z").getUTCDay();
  h.meetings.set(`${account}:${meetingId}`,{...structuredClone(h.meetings.get("ZOOM_ACCOUNT_1:5151")),id:Number(meetingId),topic:"Old Zoom name",
    start_time:`${start}T14:00:00+08:00`,duration:120,recurrence:{type:2,repeat_interval:1,weekly_days:String(weekday(start)+1),end_times:50},
    occurrences:Array.from({length:50},(_,i)=>({occurrence_id:"imp-"+i,start_time:h.deps.addDays(start,7*i)+"T14:00:00+08:00",duration:120,status:"available"}))});
  const draft = constructZoomClassPrefill({providerAccountKey:account,meetingId,hostId:"qa-host",topic:"Old Zoom name",detectedSubject:"Math",
    weeklySchedules:[{weekday:weekday(start),startDate:start,startTime:"14:00",endTime:"16:00"}]},() => crypto.randomUUID());
  const next = h.deps.addDays(start,1), endDate = h.deps.addDays(start,7*9);
  draft.name = "QA Imported"; draft.teacherIds = ["qa-junwei"];
  draft.weeklySlots = [{...draft.weeklySlots[0],endDate,teacherIds:["qa-junwei"]},
    {...draft.weeklySlots[0],id:crypto.randomUUID(),weekday:weekday(next),startDate:next,endDate,startTime:"14:30",endTime:"17:30",teacherIds:["qa-junwei"]}];
  h.calls.length = 0;
  const saved = await h.call("qa-admin","app",{action:"add_class",...draft,startDate:start,calendarSyncEnabled:false});
  assert.equal(saved.status,201,JSON.stringify(saved.body));
  assert.equal(posts(h).length,0,"Import never creates a meeting");
  assert.equal(posts(h).length,0,"Import never creates a meeting");
  assert.equal(h.calls.filter(call => call.method === "DELETE" && !call.query).length,0);
  const meeting = h.meetings.get(`${account}:${meetingId}`);
  assert.equal(meeting.topic,"QA Imported · Math");
  assert.deepEqual(String(meeting.recurrence.weekly_days).split(",").map(Number).sort(),[weekday(start)+1,weekday(next)+1].sort());
  const live = meeting.occurrences.filter(row => row.status !== "deleted").map(row => localDate(row.start_time)).sort();
  assert.ok(live.at(-1) <= endDate,`Zoom stops at the End Date, got ${live.at(-1)}`);
  const ids = (await h.exec("SELECT DISTINCT external_resource_id FROM class_slot_provider_mappings pm JOIN class_weekly_slots ws ON ws.id=pm.slot_id WHERE ws.class_id=?",[saved.body.id])).results.map(row => String(row.external_resource_id));
  assert.ok(ids.length === 2 && ids.every(ref => ref === meetingId || ref.startsWith(`zoom-series:${meetingId}:`)),JSON.stringify(ids));
});
