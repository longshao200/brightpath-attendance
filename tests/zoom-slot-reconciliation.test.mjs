import { appRouteSource, homePageSource, sourceOf } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { shouldReconcileZoomSlot } from "../lib/zoom-slot-reconciliation.mjs";
import { planSharedMeeting, verifySharedSeries, planOccurrenceWork, workWindow, deletedDates, partOver } from "../lib/zoom-shared-meeting.mjs";
import { zoomRepairFixture } from "./support/zoom-repair-runtime.mjs";
import { compile } from "./support/route-runtime.mjs";
import { weeklyDefaultEnd, changeWeeklyPlatform, changedZoomRows, changeStartDate, fillZoomEndDates, zoomWeeklyRuleError } from "../lib/zoom-weekly-rule.mjs";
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
    appRouteSource(),
    homePageSource(),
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
  const route=await appRouteSource();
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

test("rows with their own Start and End Dates share one series from the first to the last lesson, all at once", () => {
  const short={...tue,end_date:"2027-01-12"}, late={...wed,start_date:"2027-01-20",start_time:"16:30",end_time:"18:30"};
  const plan=planSharedMeeting(tuesdaysOnly,owner,[short,late],mon);
  // Both weekdays run to the last lesson; nothing is split into parts.
  assert.deepEqual([plan.dates[0],plan.through,plan.weeklyDays,plan.dates.length],["2026-12-22","2027-02-24","3,4",20]);
  assert.doesNotThrow(()=>verifySharedSeries(regenerated(plan),plan,mon));
  // A date without a lesson stays on Zoom: no occurrence is moved or deleted.
  assert.deepEqual(planOccurrenceWork(regenerated(plan),saved(plan),mon,Infinity).tasks,[]);
  // A meeting saved this way is complete: the worker never continues it.
  assert.equal(partOver(saved(plan,{whole:true,through:"2027-01-13"}),Date.parse("2027-01-14T00:05:00+08:00")),false);
});

test("a meeting saved with one part of its lessons gets all of them at the next save, or once its part is over", () => {
  const part={time:"16:30",duration:120,dates:tuesdays.slice(0,2),slots:both.slots,through:tuesdays[1],deleted:[]};
  const zoomPart=zoom(tuesdays.slice(0,2).map(date=>[date,"16:30"]),"3");
  const plan=planSharedMeeting(zoomPart,owner,[tue,wed],mon,part);
  assert.deepEqual([plan.needsPatch,plan.dates.length,plan.through],[true,20,"2027-02-24"]);
  assert.equal(partOver(part,Date.parse("2026-12-29T23:00:00+08:00")),false);
  assert.equal(partOver(part,Date.parse("2026-12-30T00:05:00+08:00")),true);
});

test("End Date changes: the series follows the last lesson; a day deleted earlier that runs again comes back", () => {
  const previous=saved(both,{whole:true});
  const shorter=planSharedMeeting(moved(both),owner,[{...tue,end_date:"2027-01-12"},{...wed,end_date:"2027-01-13"}],mon,previous);
  assert.deepEqual([shorter.needsPatch,shorter.through],[true,"2027-01-13"]);
  const longer=planSharedMeeting(moved(both),owner,[tue,{...wed,end_date:"2027-03-03"}],mon,previous);
  assert.deepEqual([longer.needsPatch,longer.through,longer.dates.length],[true,"2027-03-03",22]);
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

test("planner limits: at most fifty lessons are planned; one-time and no-fixed-time meetings convert", () => {
  const long=[{...tue,end_date:"2027-12-28"},{...wed,end_date:"2027-12-29"}];
  const fresh=planSharedMeeting({...tuesdaysOnly,occurrences:[]},owner,long,mon);
  assert.deepEqual([fresh.dates.length,fresh.through],[50,"2027-06-09"]);
  // A new weekday needs a series PATCH anyway: all fifty go on Zoom.
  const open=planSharedMeeting(tuesdaysOnly,owner,[{...tue,end_date:null},{...wed,end_date:null}],mon);
  assert.deepEqual([open.dates.length,open.through],[50,"2027-06-09"]);
  // Same weekday and no End Date: the series keeps the end it has.
  const same=planSharedMeeting(tuesdaysOnly,owner,[{...tue,end_date:null}],mon);
  assert.deepEqual([same.needsPatch,same.through],[false,"2027-02-23"]);
  // Exactly fifty lessons with an End Date are all put on Zoom.
  const exact=planSharedMeeting(tuesdaysOnly,owner,[{...tue,end_date:"2027-11-30"}],mon);
  assert.deepEqual([exact.needsPatch,exact.dates.length,exact.through],[true,50,"2027-11-30"]);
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


async function sharedClass(t, postgres = false) {
  const h = await zoomRepairFixture(t, postgres);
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

test("two times on one account: after a new End Date rebuilds the series, every lesson gets its own time again", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  const last = h.deps.addDays(s.second,7*9);
  h.calls.length = 0;
  const saved = await editClass(h, (await fixtureSlots(h)).map(slot => slot.id === "qa-wed" ? {...slot,endDate:last} : slot.id === "qa-fixed-slot" ? {...slot,endDate:h.deps.addDays(s.first,7*9)} : slot));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  assert.equal(seriesPatches(h).length,1);
  // Zoom put every lesson back at the series time; five are moved at once.
  assert.equal(secondDay(s).filter(row => localTime(row.start_time) === "14:00").length,5);
  await s.runWorker();
  assert.equal(secondDay(s).length,10);
  assert.ok(secondDay(s).every(row => localTime(row.start_time) === "14:00"));
  assert.ok(s.parent.occurrences.filter(row => !secondDay(s).includes(row)).every(row => localTime(row.start_time) === "09:00"));
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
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

test("Edit Class shortens the End Date of both rows: the same meeting ends at the last lesson", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  h.calls.length = 0;
  const endDate = h.deps.addDays(s.second,7);
  const saved = await editClass(h, await fixtureSlots(h, {"qa-wed":{endDate},"qa-fixed-slot":{endDate:h.deps.addDays(s.first,7)}}));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal(saved.body.zoomUnchanged,undefined);
  assert.equal(saved.body.zoomSync,"PENDING");
  assert.deepEqual([...saved.body.changedZoomSlotIds].sort(),["qa-fixed-slot","qa-wed"]);
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  await s.runWorker();
  assert.equal(seriesPatches(h).length,1); // the series now ends at the last lesson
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
    .map(sourceOf));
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

test("handoff with a gap keeps the Thursdays nobody teaches on Zoom; a later slot at another time is moved", () => {
  const late = {...thuB,start_date:"2027-04-15"};
  const plan = planSharedMeeting(thuSeries(42),thuOwner,[thuA,late],handoffNow);
  const work = planOccurrenceWork(thuSeries(42),{...plan,strays:plan.strays},handoffNow,Infinity);
  assert.ok(plan.dates.includes("2027-04-01"));
  assert.deepEqual(work.tasks,[]);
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
  weeklySlots.push({id:"qa-again",startDate:h.deps.addDays(first,22),endDate:"",startTime:"09:00",endTime:"10:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-ngck"],status:"ACTIVE"});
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
  weeklySlots.push({id:"qa-wed",startDate:h.deps.addDays(first,1),endDate:"",startTime:"09:00",endTime:"10:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"});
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
    weeklySlots:[row("qa-new-tue",tue,"09:00","13:30"),row("qa-new-wed",wed,"09:00","13:30")]});
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.equal(posts(h).length,1,"one meeting for the Class");
  const meetingId = String(posts(h).length && [...h.meetings.values()].find(meeting => meeting.topic === "QA Two Rows · Math").id);
  const refs = (await h.exec("SELECT slot_id,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id IN ('qa-new-tue','qa-new-wed') ORDER BY slot_id")).results.map(r => ({...r}));
  assert.deepEqual(refs,[{slot_id:"qa-new-tue",external_resource_id:meetingId,status:"ACTIVE"},{slot_id:"qa-new-wed",external_resource_id:`zoom-series:${meetingId}:slot:qa-new-wed`,status:"ACTIVE"}]);
  assert.equal(created.body.zoomSync,"MATCHED");
  const meeting = [...h.meetings.values()].find(m => String(m.id) === meetingId);
  assert.equal(meeting.occurrences.length,50);
  assert.ok(meeting.occurrences.some(row => localDate(row.start_time) === wed),"the second weekday is on the meeting");
  assert.ok(meeting.occurrences.every(row => localTime(row.start_time) === "09:00"));
  assert.equal(h.calls.filter(c => c.method === "PATCH" && /occurrence_id=/.test(c.query)).length,0,"no lesson is moved one by one");
});

// A meeting last saved when Zoom held one part of the lessons at a time (its
// state has no `whole`): when that part is over, the worker puts the rest on the
// same meeting once, through the save's own reconcile.
const overrideState = async h => {
  const row = (await h.exec("SELECT id,metadata FROM audit_logs WHERE action='ZOOM_OCCURRENCE_OVERRIDE'")).results[0];
  return {id: row.id, state: JSON.parse(String(row.metadata))};
};
const endPeriod = async h => {
  const {id, state} = await overrideState(h);
  await h.exec("UPDATE audit_logs SET metadata=? WHERE id=?",[JSON.stringify({...state,whole:undefined,through:h.deps.addDays(h.today,-1)}),id]);
};

test("midnight: a meeting saved with one part of its lessons gets the rest once, on the same meeting", async t => {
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

test("midnight: when Zoom refuses, it is tried again after fifteen minutes, never on a new meeting", async t => {
  const s = await sharedClass(t), {h} = s;
  await s.runWorker();
  await endPeriod(h);
  s.parent.occurrences = s.parent.occurrences.slice(0,2); // Zoom holds only the first part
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

test("source wiring: the worker completes such a meeting before aligning occurrences", async () => {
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

test("one row: more than fifty lessons are refused with the last possible End Date; no End Date puts fifty on Zoom and stays so", async t => {
  const h = await zoomRepairFixture(t);
  const start = h.deps.addDays(h.today,1), last = h.deps.addDays(start,7*49);
  const add = endDate => h.call("qa-admin","app",{action:"add_class",name:"QA Year",subject:"Math",teacherIds:["qa-junwei"],startDate:start,startTime:"09:00",endTime:"10:00",calendarSyncEnabled:false,
    weeklySlots:[{id:"qa-year",startDate:start,endDate,startTime:"09:00",endTime:"10:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"}]});
  const refused = await add(h.deps.addDays(start,7*51));
  assert.equal(refused.status,400,JSON.stringify(refused.body));
  assert.ok(refused.body.error.includes(last.split("-").reverse().join("/")),refused.body.error);
  assert.equal(posts(h).length,0);
  assert.equal((await add("")).status,201);
  const meeting = [...h.meetings.values()].find(row => row.topic === "QA Year · Math");
  assert.equal(Number(meeting.recurrence.end_times),50);
  const row = (await h.exec("SELECT metadata FROM audit_logs WHERE action='ZOOM_OCCURRENCE_OVERRIDE' AND id LIKE ?",[`%:${meeting.id}`])).results[0];
  const state = JSON.parse(String(row.metadata));
  assert.deepEqual([state.whole,state.through],[true,last]);
  // Long after the last lesson the worker still does nothing on Zoom.
  h.calls.length = 0;
  await h.sync.advanceSharedPeriods(h.db, Date.parse(h.deps.addDays(last,3)+"T00:05:00+08:00"));
  assert.equal(h.calls.length,0);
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
    {...fixed,id:"qa-next-term",startDate:h.deps.addDays(first,7*13),endDate:"",providerAccountKey:"ZOOM_ACCOUNT_3"}]);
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
    {...draft.weeklySlots[0],id:crypto.randomUUID(),weekday:weekday(next),startDate:next,endDate,startTime:"14:00",endTime:"16:00",teacherIds:["qa-junwei"]}];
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

// Owner rule 2026-12-25: rows on one Zoom account share one meeting of at most
// fifty lessons; weekdays, dates and times may differ.
const ruleRow = (id, startDate, endDate = "", change = {}) => ({id,weekday:new Date(startDate+"T00:00:00Z").getUTCDay(),startDate,endDate,startTime:"23:00",endTime:"23:30",
  platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_3",status:"ACTIVE",...change});
const ruleToday = "2026-12-25";
const endDates = rows => rows.map(row => row.endDate);

test("weekly defaults count the first lesson on every platform", () => {
  for (const platformType of ["OTHER", "MICROSOFT_TEAMS", "GOOGLE_MEET", "ZOOM"]) {
    const row = ruleRow("sun", "2026-12-20", "", { platformType });
    const [filled] = changeStartDate([row], row.id, row.startDate, "2026-12-20");
    assert.equal(filled.endDate, "2027-11-28");
    assert.equal(changeStartDate([filled], row.id, "2026-12-27", ruleToday)[0].endDate, "2027-12-05");
  }
  assert.equal(weeklyDefaultEnd(""), "");
  assert.equal(weeklyDefaultEnd("2024-02-29"), "2025-02-06");
});

test("a shortened date survives platform switches, account selection and a subsequent save", () => {
  for (const flags of [{ endDateAuto: false }, {}]) {
    let rows = [ruleRow("sun", "2026-12-20", "2027-10-31", flags)];
    for (const platform of ["MICROSOFT_TEAMS", "GOOGLE_MEET", "OTHER", "ZOOM"]) {
      rows = changeWeeklyPlatform(rows, "sun", platform, ruleToday);
      assert.equal(rows[0].endDate, "2027-10-31");
    }
    rows[0].providerAccountKey = "ZOOM_ACCOUNT_3";
    assert.equal(fillZoomEndDates(rows, ["sun"], ruleToday)[0].endDate, "2027-10-31");
    assert.equal(zoomWeeklyRuleError(rows, [], ruleToday), null);
  }
});

test("a switched manual date over shared capacity is reported instead of silently truncated", () => {
  const rows = changeWeeklyPlatform([ruleRow("sun", "2026-12-20", "2027-10-31", { platformType: "OTHER" }),
    ruleRow("fri", ruleToday, "2027-05-28")], "sun", "ZOOM", ruleToday);
  assert.equal(rows[0].endDate, "2027-10-31");
  assert.match(zoomWeeklyRuleError(rows, [], ruleToday), /50 lessons/);
});

test("weekly rule: rows on one Zoom account may have different times, new or saved; the fifty lessons still count together", () => {
  const fri = ruleRow("fri","2026-12-25","2027-03-26"), sat = change => ruleRow("sat","2027-01-02","2027-03-27",change);
  assert.equal(zoomWeeklyRuleError([fri,sat({startTime:"21:00",endTime:"21:30"})],[],ruleToday),null);
  assert.equal(zoomWeeklyRuleError([fri,sat({endTime:"23:45"})],[],ruleToday),null);
  assert.equal(zoomWeeklyRuleError([fri,sat({startTime:"20:00"})],[fri,sat()],ruleToday),null);
  assert.match(zoomWeeklyRuleError([ruleRow("fri","2026-12-25","2027-12-03"),sat({startTime:"21:00",endTime:"21:30"})],[],ruleToday),/at most 50 lessons/);
  assert.deepEqual(endDates(fillZoomEndDates([ruleRow("fri","2026-12-25"),ruleRow("sat","2027-01-02","",{startTime:"21:00",endTime:"21:30"})],["fri","sat"],ruleToday)),["2027-06-11","2027-06-12"]);
});

test("End Date: a Start Date fills the fiftieth lesson; adding Saturday later shortens Friday so both fit", () => {
  const friday = fillZoomEndDates([ruleRow("fri","2026-12-25")],["fri"],ruleToday);
  assert.deepEqual(endDates(friday),["2027-12-03"]);
  // Saved, then opened again: the row no longer knows its End Date was automatic.
  const stored = [ruleRow("fri","2026-12-25","2027-12-03")];
  const rows = fillZoomEndDates([...stored,ruleRow("sat","2027-01-02")],["sat"],ruleToday);
  assert.deepEqual(endDates(rows),["2027-06-11","2027-06-12"]);
  assert.deepEqual(changedZoomRows(rows,stored).map(row => row.id),["fri","sat"]);
  assert.equal(zoomWeeklyRuleError(rows,stored,ruleToday),null);
  // Saturday removed again: Friday gets its fifty back.
  assert.deepEqual(endDates(fillZoomEndDates(rows.slice(0,1),[],ruleToday)),["2027-12-03"]);
});

test("End Date: a chosen date that fits stays; a row on another account or platform is not touched", () => {
  const rows = [ruleRow("fri","2026-12-25","2027-03-26"),ruleRow("mon","2027-01-04","",{providerAccountKey:"ZOOM_ACCOUNT_1"}),ruleRow("tue","2027-01-05","",{platformType:"OTHER",providerAccountKey:""}),ruleRow("sat","2027-01-02")];
  const filled = fillZoomEndDates(rows,["sat"],ruleToday);
  assert.deepEqual(endDates(filled).slice(0,3),["2027-03-26","",""]);
  assert.ok(filled[3].endDate > "2027-03-26");
  assert.equal(zoomWeeklyRuleError(filled,[],ruleToday),null);
});

// Owner's recording 2026-12-25: Saturday until 3 Feb, then a second row.
const recorded = () => [ruleRow("later","2027-02-06","2027-12-04"),ruleRow("first","2026-12-26","2027-02-03")];

test("End Date: changing only the Start Date to any weekday always sets the End Date again, also on a saved row", () => {
  const saved = recorded();
  // The 51st date is a Saturday without a lesson; it must still count.
  const friday = changeStartDate(saved,"later","2027-02-05",ruleToday);
  assert.equal(friday[0].weekday,5);
  assert.deepEqual(endDates(friday),["2027-06-18","2027-02-03"]);
  assert.equal(zoomWeeklyRuleError(friday,saved,ruleToday),null);
  const thursday = changeStartDate(friday,"later","2027-02-04",ruleToday);
  assert.equal(thursday[0].weekday,4);
  assert.deepEqual(endDates(thursday),["2027-06-17","2027-02-03"]);
  // Saved on Friday and opened again: back to Saturday gets the longer End Date.
  const reopened = [ruleRow("later","2027-02-05","2027-06-18"),saved[1]];
  assert.deepEqual(endDates(changeStartDate(reopened,"later","2027-02-06",ruleToday)),["2027-12-04","2027-02-03"]);
  // Typed by hand afterwards: stays.
  const typed = friday.map(row => row.id === "later" ? {...row,endDate:"2027-03-26",endDateAuto:false} : row);
  assert.deepEqual(endDates(fillZoomEndDates(typed,["later"],ruleToday)),["2027-03-26","2027-02-03"]);
  // Emptied while typing, then a date again; other platforms keep their End Date.
  const empty = changeStartDate(saved,"later","",ruleToday);
  assert.deepEqual(endDates(empty),["","2027-02-03"]);
  assert.equal(changeStartDate(empty,"later","2027-02-05",ruleToday)[0].endDate,"2027-06-18");
  assert.equal(changeStartDate([ruleRow("meet","2027-02-06","2027-12-04",{platformType:"GOOGLE_MEET",providerAccountKey:""})],"meet","2027-02-05",ruleToday)[0].endDate,"2027-12-04");
});

test("weekly rule: an End Date past the fiftieth is refused also when the 51st date has no lesson", () => {
  const saved = recorded();
  assert.match(zoomWeeklyRuleError([ruleRow("later","2027-02-05","2027-12-04"),saved[1]],saved,ruleToday),/at most 50 lessons.*18\/06\/2027 or earlier/);
});

test("Friday now, Saturday from next week at the same time: one save puts both weekdays on the same meeting, nothing waits", async t => {
  const {h, parent, first, slots} = await oneRowClass(t);
  const fixed = slots.find(slot => slot.id === "qa-fixed-slot"), later = h.deps.addDays(first,8);
  h.calls.length = 0;
  const day = date => new Date(date+"T00:00:00Z").getUTCDay();
  const rows = fillZoomEndDates([...slots.map(slot => ({...slot,weekday:day(slot.startDate)})),{...fixed,id:"qa-later",weekday:new Date(later+"T00:00:00Z").getUTCDay(),startDate:later,endDate:""}],["qa-later"],h.today);
  const saved = await editClass(h, rows);
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  const dates = parent.occurrences.filter(row => row.status !== "deleted").map(row => localDate(row.start_time));
  assert.equal(dates.length,50);
  assert.ok(dates.includes(later) && dates.includes(h.deps.addDays(first,7)));
  assert.ok(parent.occurrences.every(row => localTime(row.start_time) === "09:00"));
  assert.equal(posts(h).length,0);
  assert.equal(occurrenceCalls(h,"PATCH").length + occurrenceCalls(h,"DELETE").length,0);
});

// Extra and Replacement on the weekly meeting while Edit Class changes it.
async function withKept(t, type, {slot = "qa-fixed-slot", slotTime = "09:00", weekly = type === "EXTRA" ? 12 : 1, day = 3, startTime = "17:00", endTime = "18:00", postgres = false} = {}) {
  const s = await sharedClass(t, postgres), {h} = s;
  // An Extra borrows the last lesson of the Class: give the row of `slot` the latest End Date.
  if (type === "EXTRA") {
    const other = slot === "qa-wed" ? "qa-fixed-slot" : "qa-wed", first = {"qa-wed":s.second,"qa-fixed-slot":s.first};
    const ended = await editClass(h, await fixtureSlots(h,{[slot]:{endDate:h.deps.addDays(first[slot],7*weekly)},[other]:{endDate:h.deps.addDays(first[other],7*(weekly-2))}}));
    assert.equal((await syncClass(h, ended.body.changedZoomSlotIds)).status,200);
  }
  await s.runWorker();
  // The weekly lesson that the Extra borrows, or the Replacement replaces.
  const sourceDate = h.deps.addDays(slot === "qa-wed" ? s.second : s.first,7*weekly), targetDate = h.deps.addDays(h.today,day);
  const source = async () => (await h.exec("SELECT * FROM lesson_instances WHERE class_id='qa-fixed' AND class_slot_id=? AND type='REGULAR' AND lesson_date=?",[slot,sourceDate])).results[0];
  const bookingId = crypto.randomUUID();
  const body = {action:"submit",bookingId,classId:"qa-fixed",classSlotId:slot,type,teacherId:"qa-ngck",lessonDate:targetDate,startTime,endTime,notes:"",calendarSyncEnabled:false,
    ...(type === "REPLACEMENT" ? {originalLessonId:(await source()).id,originalProviderAccountKey:"ZOOM_ACCOUNT_1",originalMeetingId:"5151",originalOccurrenceDate:sourceDate,providerAccountKey:"ZOOM_ACCOUNT_1"} : {})};
  const booked = await h.call(type === "EXTRA" ? "ngck" : "qa-admin","zoom-schedule",body);
  assert.equal(booked.status,201,JSON.stringify(booked.body));
  if (type === "EXTRA") {
    const approved = await h.call("qa-admin","zoom-schedule",{action:"approve",bookingId});
    assert.equal(approved.status,200,JSON.stringify(approved.body));
    // The Zoom meeting is attached after the response. Until then the series is locked for other changes.
    await h.drain();
    await h.extra.processApprovedZoomExtras(h.db, async () => {});
  }
  const lesson = (await h.exec("SELECT * FROM lesson_instances WHERE class_id='qa-fixed' AND type=? AND status='ACTIVE'",[type])).results[0];
  const at = (date, time) => s.parent.occurrences.filter(row => localDate(row.start_time) === date && localTime(row.start_time) === time);
  assert.equal(at(targetDate,startTime).length,1,"the lesson uses an occurrence of the weekly meeting");
  assert.equal(at(sourceDate,slotTime).length,0);
  h.calls.length = 0;
  const receipt = async () => JSON.parse((await h.exec("SELECT metadata FROM audit_logs WHERE id=?",[`zoom-extra-move:${bookingId}`])).results[0].metadata);
  const cancel = () => h.call("qa-admin","app",{action:"cancel_lesson",classId:"qa-fixed",occurrenceId:lesson.id,lessonDate:targetDate});
  return {...s, sourceDate, targetDate, source, bookingId, lesson, at, receipt, cancel};
}
const newTime = async (k, change = {startTime:"11:00",endTime:"12:30"}) => {
  const saved = await editClass(k.h, await fixtureSlots(k.h,{"qa-fixed-slot":change}));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  return syncClass(k.h, saved.body.changedZoomSlotIds);
};

for (const postgres of [false,true]) test(`Edit Class keeps an Extra: the weekly lessons get the new time, the Extra stays, and its day returns at the new time (${postgres ? "PostgreSQL" : "SQLite"})`, async t => {
  const k = await withKept(t,"EXTRA",{postgres}), {h} = k;
  const synced = await newTime(k);
  assert.equal(synced.status,200,JSON.stringify(synced.body));
  await k.runWorker();
  assert.equal(seriesPatches(h).length,1);
  assert.equal(k.at(k.targetDate,"17:00").length,1);
  assert.equal(k.at(k.sourceDate,"11:00").length,0); // still lent to the Extra
  assert.equal(k.at(h.deps.addDays(k.sourceDate,-7),"11:00").length,1);
  assert.ok(secondDay(k).filter(row => localTime(row.start_time) !== "17:00" && localDate(row.start_time) <= h.deps.addDays(k.second,7*10)).every(row => localTime(row.start_time) === "14:00"));
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
  assert.equal((await k.cancel()).status,200);
  await h.drain();
  await h.extra.processApprovedZoomExtras(h.db, async () => {});
  assert.equal((await k.receipt()).loan.status,"RETURNED_EARLY",JSON.stringify((await k.receipt()).loan));
  assert.equal(k.at(k.sourceDate,"11:00").length,1);
  assert.equal(k.at(k.targetDate,"17:00").length,0);
});

for (const postgres of [false,true]) test(`Edit Class keeps a Replacement: its original stays replaced, and cancelling it later restores the new weekly time (${postgres ? "PostgreSQL" : "SQLite"})`, async t => {
  const k = await withKept(t,"REPLACEMENT",{postgres}), {h} = k;
  const synced = await newTime(k);
  assert.equal(synced.status,200,JSON.stringify(synced.body));
  await k.runWorker();
  assert.equal(seriesPatches(h).length,1);
  assert.equal(k.at(k.targetDate,"17:00").length,1);
  assert.equal(k.at(k.sourceDate,"11:00").length,0);
  assert.equal((await k.source()).status,"REPLACED");
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
  const cancelled = await k.cancel();
  assert.equal(cancelled.status,200,JSON.stringify(cancelled.body));
  const source = await k.source();
  assert.deepEqual([source.status,String(source.start_time).slice(0,5),String(source.end_time).slice(0,5)],["ACTIVE","11:00","12:30"]);
  assert.equal(k.at(k.sourceDate,"11:00").length,1);
  assert.equal(k.at(k.targetDate,"17:00").length,0);
});

test("a change that removes the replaced day is refused before Save and names the lesson", async t => {
  for (const type of ["REPLACEMENT"]) {
    const k = await withKept(t,type), {h} = k, show = date => date.split("-").reverse().join("/");
    const before = JSON.stringify(await fixtureSlots(h));
    const otherDay = h.deps.addDays(k.first,2);
    for (const change of [null, {startDate:otherDay}, {endDate:h.deps.addDays(k.sourceDate,-1)}]) {
      const refused = await editClass(h, await fixtureSlots(h,{"qa-fixed-slot":change && {...change,...(change.startDate ? {weekday:new Date(change.startDate+"T00:00:00Z").getUTCDay()} : {})}}));
      assert.equal(refused.status,409,JSON.stringify(refused.body));
      assert.equal(refused.body.code,"ZOOM_LESSON_IN_USE");
      assert.match(refused.body.error,new RegExp(`Replacement on ${show(k.targetDate)} .*${show(k.sourceDate)}`));
    }
    assert.equal(JSON.stringify(await fixtureSlots(h)),before);
    assert.equal(h.calls.length,0);
  }
});

test("a put-back that fails is reported; Retry moves the Extra to its place on the same meeting", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k;
  let moves = 0;
  h.fail(call => call.method === "PATCH" && ++moves === 2 ? {status:500} : null); // the series passes, the Extra does not
  const failed = await newTime(k);
  assert.equal(failed.status,502,JSON.stringify(failed.body));
  assert.equal(k.at(k.targetDate,"17:00").length,0);
  h.fail(null);
  const retried = await h.call("qa-admin","app",{action:"retry_zoom_class_setup",classId:"qa-fixed"});
  assert.equal(retried.status,200,JSON.stringify(retried.body));
  assert.equal(k.at(k.targetDate,"17:00").length,1);
  assert.equal(k.at(k.sourceDate,"11:00").length,0);
  assert.equal(seriesPatches(h).length,1);
  assert.deepEqual((await k.receipt()).before,{startTime:`${k.sourceDate}T11:00:00+08:00`,duration:90});
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
});

test("a change of the other row leaves the Extra alone, also when it has the series time or shares that day", async t => {
  // Same clock time as the series, on a day without a weekly lesson.
  const plain = await withKept(t,"EXTRA",{startTime:"09:00",endTime:"10:00"});
  assert.equal((await syncClass(plain.h,(await editClass(plain.h,await fixtureSlots(plain.h,{"qa-wed":{startTime:"15:00",endTime:"16:00"}}))).body.changedZoomSlotIds)).status,200);
  await plain.runWorker();
  assert.equal(seriesPatches(plain.h).length,0);
  assert.equal(plain.at(plain.targetDate,"09:00").length,1);
  assert.equal((await plain.receipt()).loan.status,"ON_LOAN");
  // On a day of the other row, at the series time: Zoom rebuilds that lesson at the same time first.
  const shared = await withKept(t,"EXTRA",{day:9,startTime:"11:00",endTime:"12:30"});
  assert.equal((await newTime(shared)).status,200);
  await shared.runWorker();
  assert.equal(shared.at(shared.targetDate,"11:00").length,1);
  assert.equal(shared.at(shared.targetDate,"14:00").length,1);
  assert.equal(shared.at(shared.sourceDate,"11:00").length,0);
});

test("an Extra that borrowed a lesson of the row at another time returns it at that row's new time, without a series PATCH", async t => {
  const k = await withKept(t,"EXTRA",{slot:"qa-wed",slotTime:"14:00"}), {h} = k;
  const saved = await editClass(h, await fixtureSlots(h,{"qa-wed":{startTime:"15:00",endTime:"16:00"}}));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,200);
  assert.equal(seriesPatches(h).length,0);
  assert.equal(k.at(k.targetDate,"17:00").length,1);
  assert.equal((await k.cancel()).status,200);
  await h.drain();
  assert.equal((await k.receipt()).loan.status,"RETURNED_EARLY",JSON.stringify((await k.receipt()).loan));
  assert.equal(k.at(k.sourceDate,"15:00").length,1);
});

test("two saves in a row keep the Extra and the Replacement of one Class", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k;
  const secondSource = h.deps.addDays(k.first,14), target = h.deps.addDays(h.today,4);
  const original = (await h.exec("SELECT id FROM lesson_instances WHERE class_slot_id='qa-fixed-slot' AND type='REGULAR' AND lesson_date=?",[secondSource])).results[0];
  const booked = await h.call("qa-admin","zoom-schedule",{action:"submit",bookingId:crypto.randomUUID(),classId:"qa-fixed",classSlotId:"qa-fixed-slot",type:"REPLACEMENT",teacherId:"qa-ngck",lessonDate:target,startTime:"19:00",endTime:"20:00",
    notes:"",calendarSyncEnabled:false,originalLessonId:original.id,originalProviderAccountKey:"ZOOM_ACCOUNT_1",originalMeetingId:"5151",originalOccurrenceDate:secondSource,providerAccountKey:"ZOOM_ACCOUNT_1"});
  assert.equal(booked.status,201,JSON.stringify(booked.body));
  for (const change of [{startTime:"11:00",endTime:"12:30"},{startTime:"08:00",endTime:"09:00"}]) {
    const synced = await newTime(k,change);
    assert.equal(synced.status,200,JSON.stringify(synced.body));
    await k.runWorker();
    // Zoom may give a moved occurrence a new ID.
    for (const [index,row] of [...k.at(k.targetDate,"17:00"),...k.at(target,"19:00")].entries()) row.occurrence_id = `renumbered-${change.startTime}-${index}`;
    assert.equal(k.at(k.targetDate,"17:00").length,1);
    assert.equal(k.at(target,"19:00").length,1);
    assert.equal(k.at(k.sourceDate,change.startTime).length + k.at(secondSource,change.startTime).length,0);
    assert.equal(k.at(h.deps.addDays(k.first,21),change.startTime).length,1);
  }
});

test("a Replacement request that is still waiting is named before Save", async t => {
  const s = await sharedClass(t), {h} = s, date = h.deps.addDays(s.first,7);
  const original = (await h.exec("SELECT id FROM lesson_instances WHERE class_slot_id='qa-fixed-slot' AND type='REGULAR' AND lesson_date=?",[date])).results[0];
  await h.exec(`INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,lesson_date,start_time,end_time,provider_account_key,original_lesson_id,original_occurrence_date)
    VALUES('waiting','qa-fixed','qa-ngck','REPLACEMENT','PENDING',?,'17:00','18:00','ZOOM_ACCOUNT_1',?,?)`,[h.deps.addDays(h.today,3),original.id,date]);
  const refused = await editClass(h, await fixtureSlots(h,{"qa-fixed-slot":{startTime:"11:00",endTime:"12:00"}}));
  assert.equal(refused.status,409,JSON.stringify(refused.body));
  assert.match(refused.body.error,/Replacement request .* is waiting/);
  // A save that does not change Zoom is not stopped.
  assert.equal((await editClass(h, await fixtureSlots(h))).status,200);
});

test("a lesson replaced outside Zoom keeps its occurrence, and removing the Replacement restores it at the new time", async t => {
  const s = await sharedClass(t), {h} = s, date = h.deps.addDays(s.first,7);
  await s.runWorker();
  const original = async () => (await h.exec("SELECT * FROM lesson_instances WHERE class_slot_id='qa-fixed-slot' AND type='REGULAR' AND lesson_date=?",[date])).results[0];
  const lessonDate = h.deps.addDays(h.today,3);
  const created = await h.call("qa-admin","app",{action:"schedule_lesson",classId:"qa-fixed",teacherId:"qa-ngck",type:"REPLACEMENT",originalOccurrenceId:(await original()).id,originalOccurrenceDate:date,
    lessonDate,startTime:"15:00",endTime:"16:00",platformType:"GOOGLE_MEET",allowSimilar:true,calendarSyncEnabled:false});
  assert.equal(created.status,201,JSON.stringify(created.body));
  h.calls.length = 0;
  const synced = await newTime(s);
  assert.equal(synced.status,200,JSON.stringify(synced.body));
  const there = s.parent.occurrences.filter(row => localDate(row.start_time) === date);
  assert.deepEqual(there.map(row => localTime(row.start_time)),["11:00"]);
  there[0].occurrence_id = "renumbered";
  const removed = await h.call("qa-admin","app",{action:"cancel_lesson",classId:"qa-fixed",occurrenceId:created.body.lessonId,lessonDate});
  assert.equal(removed.status,200,JSON.stringify(removed.body));
  assert.equal(removed.body.originalRestoreStatus,"RESTORED",JSON.stringify(removed.body));
  const restored = await original();
  assert.deepEqual([restored.status,String(restored.start_time).slice(0,5),String(restored.end_time).slice(0,5)],["ACTIVE","11:00","12:30"]);
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
});

// Owner decision 2026-12-25: an Extra always borrows the last lesson of the Class, over all its weekly rows.
const saveRows = async (k, change) => {
  const saved = await editClass(k.h, await fixtureSlots(k.h,change));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const synced = await syncClass(k.h, saved.body.changedZoomSlotIds);
  assert.equal(synced.status,200,JSON.stringify(synced.body));
  await k.runWorker();
};
const borrows = async (k, date, slot) => {
  const receipt = await k.receipt(), {h} = k;
  assert.equal(receipt.loan.status,"ON_LOAN");
  assert.equal(receipt.before.startTime.slice(0,10),date);
  assert.equal(k.at(k.targetDate,"17:00").length,1,"the Extra stays on Zoom");
  assert.equal(k.parent.occurrences.filter(row => localDate(row.start_time) === date).length,0,"the borrowed day is empty");
  const lesson = (await h.exec("SELECT status,class_slot_id,lesson_date FROM lesson_instances WHERE id=?",[receipt.sourceId])).results[0];
  assert.deepEqual([lesson.status,lesson.class_slot_id,String(lesson.lesson_date).slice(0,10)],["ACTIVE",slot,date]);
  assert.equal((await h.exec("SELECT class_slot_id FROM lesson_instances WHERE id=?",[k.lesson.id])).results[0].class_slot_id,slot);
  assert.deepEqual((await h.exec("SELECT id FROM audit_logs WHERE id LIKE 'zoom-extra-source:%'")).results.map(row => row.id),[`zoom-extra-source:${receipt.sourceId}`]);
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
};
const givesBack = async (k, date, time) => {
  assert.equal((await k.cancel()).status,200);
  await k.h.drain();
  await k.h.extra.processApprovedZoomExtras(k.h.db, async () => {});
  assert.equal((await k.receipt()).loan.status,"RETURNED_EARLY",JSON.stringify((await k.receipt()).loan));
  assert.equal(k.at(date,time).length,1);
  assert.equal(k.at(k.targetDate,"17:00").length,0);
};

for (const [postgres,keep] of [[false,false],[true,false],[false,true]]) test(`an earlier End Date: the Extra borrows the new last lesson, of whichever row has it (${postgres ? "PostgreSQL" : "SQLite"}, Zoom ${keep ? "keeps" : "rebuilds"} moved days)`, async t => {
  const k = await withKept(t,"EXTRA",{postgres}), {h} = k, was = (await k.receipt()).sourceId;
  if (keep) for (const row of k.at(k.targetDate,"17:00")) row.origin = k.sourceDate+"T09:00:00+08:00";
  h.keepMoved(keep);
  const last = h.deps.addDays(k.second,7*10); // the other row now runs longest
  await saveRows(k,{"qa-fixed-slot":{endDate:h.deps.addDays(k.first,7*5)}});
  await borrows(k,last,"qa-wed");
  assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id=?",[was])).results[0].status,"CANCELLED");
  assert.equal(k.parent.occurrences.filter(row => localDate(row.start_time) === k.sourceDate).length,0);
  await givesBack(k,last,"14:00");
});

for (const keep of [false,true]) test(`a later End Date: the Extra borrows the new last lesson and the day it held is a normal lesson again (Zoom ${keep ? "keeps" : "rebuilds"} moved days)`, async t => {
  const k = await withKept(t,"EXTRA"), {h} = k;
  if (keep) for (const row of k.at(k.targetDate,"17:00")) row.origin = k.sourceDate+"T09:00:00+08:00";
  h.keepMoved(keep);
  const last = h.deps.addDays(k.sourceDate,14);
  await saveRows(k,{"qa-fixed-slot":{endDate:last}});
  await borrows(k,last,"qa-fixed-slot");
  assert.equal(k.at(k.sourceDate,"09:00").length,1);
  await givesBack(k,last,"09:00");
});

test("removing the row whose lesson is borrowed moves the loan to the other row; without any later lesson the save is refused", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k;
  const refused = await editClass(h, await fixtureSlots(h,{"qa-fixed-slot":null,"qa-wed":{endDate:k.second}}));
  assert.equal(refused.status,409,JSON.stringify(refused.body));
  assert.equal(refused.body.code,"ZOOM_LESSON_IN_USE");
  assert.match(refused.body.error,/^The Extra on .* Cancel the Extra first/);
  await saveRows(k,{"qa-fixed-slot":null});
  await borrows(k,h.deps.addDays(k.second,7*10),"qa-wed");
});

test("the change of the borrowed lesson fails halfway; Retry finishes it on the same meeting", async t => {
  for (const keep of [false,true]) for (const failing of [2,3]) {
    const k = await withKept(t,"EXTRA"), {h} = k, last = h.deps.addDays(k.sourceDate,14);
    if (keep) for (const row of k.at(k.targetDate,"17:00")) row.origin = k.sourceDate+"T09:00:00+08:00";
    h.keepMoved(keep);
    let calls = 0;
    h.fail(call => call.method === "PATCH" && ++calls === failing ? {status:500} : null);
    const saved = await editClass(h, await fixtureSlots(h,{"qa-fixed-slot":{endDate:last}}));
    assert.equal((await syncClass(h, saved.body.changedZoomSlotIds)).status,502);
    h.fail(null);
    const retried = await h.call("qa-admin","app",{action:"retry_zoom_class_setup",classId:"qa-fixed"});
    assert.equal(retried.status,200,JSON.stringify(retried.body));
    await k.runWorker();
    await borrows(k,last,"qa-fixed-slot");
    assert.equal(k.at(k.sourceDate,"09:00").length,1);
    assert.equal(seriesPatches(h).length,1);
  }
});

test("while an Extra is on loan, the next lesson can be replaced, and the weekly lesson window keeps the borrowed lesson", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k, next = h.deps.addDays(k.first,7), target = h.deps.addDays(h.today,4);
  const original = (await h.exec("SELECT id FROM lesson_instances WHERE class_slot_id='qa-fixed-slot' AND type='REGULAR' AND lesson_date=?",[next])).results[0];
  const booked = await h.call("qa-admin","zoom-schedule",{action:"submit",bookingId:crypto.randomUUID(),classId:"qa-fixed",classSlotId:"qa-fixed-slot",type:"REPLACEMENT",teacherId:"qa-ngck",lessonDate:target,startTime:"19:00",endTime:"20:00",
    notes:"",calendarSyncEnabled:false,originalLessonId:original.id,originalProviderAccountKey:"ZOOM_ACCOUNT_1",originalMeetingId:"5151",originalOccurrenceDate:next,providerAccountKey:"ZOOM_ACCOUNT_1"});
  assert.equal(booked.status,201,JSON.stringify(booked.body));
  assert.equal(k.at(target,"19:00").length,1);
  assert.equal((await editClass(h, await fixtureSlots(h))).status,200); // runs the eight-lesson window
  await borrows(k,k.sourceDate,"qa-fixed-slot");
  // Given back, it is a plain lesson: an earlier End Date removes it from the schedule.
  await givesBack(k,k.sourceDate,"09:00");
  const id = (await k.receipt()).sourceId;
  assert.equal((await editClass(h, await fixtureSlots(h,{"qa-fixed-slot":{endDate:h.deps.addDays(k.first,7*11)}}))).status,200);
  const lesson = (await h.exec("SELECT status,reason FROM lesson_instances WHERE id=?",[id])).results[0];
  assert.deepEqual([lesson.status,lesson.reason],["CANCELLED","Class schedule changed"]);
  assert.equal((await h.exec("SELECT id FROM audit_logs WHERE id=?",[`zoom-v3-resource:${id}`])).results.length,0);
});

test("two Extras borrow the last two lessons, and follow an earlier End Date together", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k, target = h.deps.addDays(h.today,4), bookingId = crypto.randomUUID();
  const booked = await h.call("ngck","zoom-schedule",{action:"submit",bookingId,classId:"qa-fixed",classSlotId:"qa-fixed-slot",type:"EXTRA",teacherId:"qa-ngck",lessonDate:target,startTime:"19:00",endTime:"20:00",notes:"",calendarSyncEnabled:false});
  assert.equal(booked.status,201,JSON.stringify(booked.body));
  assert.equal((await h.call("qa-admin","zoom-schedule",{action:"approve",bookingId})).status,200);
  await h.extra.processApprovedZoomExtras(h.db, async () => {});
  const days = async () => (await h.exec("SELECT metadata FROM audit_logs WHERE action='ZOOM_EXTRA_LOAN'")).results.map(row => JSON.parse(row.metadata).before.startTime.slice(0,10)).sort();
  assert.deepEqual(await days(),[h.deps.addDays(k.sourceDate,-7),k.sourceDate]);
  h.calls.length = 0;
  await saveRows(k,{"qa-fixed-slot":{endDate:h.deps.addDays(k.sourceDate,-7)}});
  assert.deepEqual(await days(),[h.deps.addDays(k.second,7*10),h.deps.addDays(k.sourceDate,-7)]);
  assert.equal(k.at(k.targetDate,"17:00").length + k.at(target,"19:00").length,2);
});

// Owner decision 2026-12-26: Permanent Remove puts Zoom back to the Weekly Schedule, so Import reads a plain class.
const recoverySource = await readFile(new URL("../lib/recovery.ts", import.meta.url), "utf8");
const removal = async (h, classId = "qa-fixed") => {
  for (const column of ["deleted_by_role TEXT","expires_at TEXT","calendar_cleanup_status TEXT","restored_at TEXT"])
    await h.exec(`ALTER TABLE recovery_snapshots ADD COLUMN ${column}`).catch(() => undefined);
  const recovery = compile(strip(recoverySource),h.routeDeps,"return {createClassRecoverySnapshot,restoreSnapshot,markDeleteFailed};");
  const read = path => readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const deps = {...h.routeDeps,...recovery,deleteOwnedGoogleEventMapping:async () => ({status:"SKIPPED"})};
  const app = compile(strip(await appRouteSource()),deps,"return {POST,GET};");
  const center = compile(strip(await read("app/api/recovery/route.ts")),{...deps,parseSnapshot:JSON.parse,syncLessonToGoogle:async () => {},waitUntil:() => {}},"return {POST};");
  const post = async (route, body) => {
    const response = await route.POST(new Request("https://qa.local/api",{method:"POST",headers:{cookie:h.cookies["qa-admin"],"content-type":"application/json",origin:"https://qa.local"},body:JSON.stringify(body)}));
    return {status:response.status,body:await response.json()};
  };
  return {remove:() => post(app,{action:"permanent_delete_class",classId}),add:draft => post(app,draft),recover:snapshotId => post(center,{action:"restore",snapshotId})};
};
const classStatus = async h => (await h.exec("SELECT status FROM classes WHERE id='qa-fixed'")).results[0].status;
const markers = async h => (await h.exec("SELECT id FROM audit_logs WHERE action='ZOOM_WEEKLY_RESET'")).results.length;
const preview = async h => (await h.call("qa-admin","zoom-import")).body.meetings.find(row => row.providerAccountKey === "ZOOM_ACCOUNT_1" && row.meetingId === "5151");

for (const postgres of [false,true]) test(`Permanent Remove moves the Extra back; Import reads the two weekly rows and an Extra of the new Class borrows the last lesson (${postgres ? "PostgreSQL" : "SQLite"})`, async t => {
  const k = await withKept(t,"EXTRA",{postgres}), {h} = k, {remove,add} = await removal(h);
  const result = await remove();
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(k.at(k.targetDate,"17:00").length,0);
  assert.equal(k.at(k.sourceDate,"09:00").length,1);
  assert.equal(seriesPatches(h).filter(call => call.account === "ZOOM_ACCOUNT_1").length,0,"one moved lesson needs no series change");
  assert.equal(occurrenceCalls(h,"PATCH").filter(call => call.account === "ZOOM_ACCOUNT_1").length,1);
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
  const meeting = await preview(h);
  assert.equal(meeting.disposition,"UNLINKED");
  assert.deepEqual(meeting.movedLessons ?? [],[]);
  assert.deepEqual(meeting.weeklySchedules.map(row => row.startTime).sort(),["09:00","14:00"]);
  const draft = constructZoomClassPrefill(meeting,() => crypto.randomUUID());
  // Exercise both possible import orders regardless of the current weekday.
  draft.weeklySlots.sort((a,b) => (postgres ? -1 : 1) * a.startTime.localeCompare(b.startTime));
  draft.teacherIds = ["qa-ngck"]; draft.weeklySlots.forEach(slot => { slot.teacherIds = ["qa-ngck"]; });
  const added = await add({action:"add_class",...draft,subject:"Math",startDate:draft.weeklySlots[0].startDate,calendarSyncEnabled:false});
  assert.equal(added.status,201,JSON.stringify(added.body));
  assert.equal(added.body.zoomSync,"MATCHED",JSON.stringify(added.body.zoomSync));
  assert.equal((await h.exec("SELECT id FROM audit_logs WHERE id LIKE 'zoom-extra-occurrence:ZOOM_ACCOUNT_1:5151:%'")).results.length,0);
  // The non-anchor slot's later occurrences are aligned by the worker after save.
  await k.runWorker();
  assert.equal(k.at(k.sourceDate,"09:00").length,1);
  assert.equal(k.at(k.sourceDate,"14:00").length,0);
  assert.equal(k.at(h.deps.addDays(k.second,7*10),"14:00").length,1);
});

test("Permanent Remove moves a Replacement back to the lesson it replaced", async t => {
  const k = await withKept(t,"REPLACEMENT"), {h} = k, {remove} = await removal(h);
  assert.equal((await remove()).status,200);
  assert.equal(k.at(k.targetDate,"17:00").length,0);
  assert.equal(k.at(k.sourceDate,"09:00").length,1);
  assert.deepEqual((await preview(h)).movedLessons ?? [],[]);
});

test("Permanent Remove brings back days that were taken off Zoom, with every row at its own time", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k, {remove} = await removal(h), gone = h.deps.addDays(k.first,14), lost = [gone,h.deps.addDays(k.first,21)];
  k.parent.occurrences = k.parent.occurrences.filter(row => !lost.includes(localDate(row.start_time)));
  assert.equal((await remove()).status,200);
  assert.equal(seriesPatches(h).filter(call => call.account === "ZOOM_ACCOUNT_1").length,1);
  assert.deepEqual(lost.map(date => k.at(date,"09:00").length),[1,1]);
  assert.equal(k.at(k.targetDate,"17:00").length,0);
  assert.ok(secondDay(k).length > 5);
  assert.deepEqual([...new Set(secondDay(k).map(row => localTime(row.start_time)))],["14:00"],"a day without a lesson is not left at the series time");
  assert.deepEqual((await preview(h)).movedLessons ?? [],[]);
});

test("Zoom fails: the Class is not deleted, the Extra goes back to its place, and trying again works", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k, {remove} = await removal(h);
  // The move back works, but the read-back fails once.
  let reads = 0;
  h.fail(call => call.account === "ZOOM_ACCOUNT_1" && call.method === "GET" && call.path === "/v2/meetings/5151" && ++reads === 2 ? {status:503} : null);
  const failed = await remove();
  assert.equal(failed.status,502);
  assert.equal(failed.body.error,"Zoom could not be updated. The Class was not deleted. Try again.");
  assert.equal(failed.body.classMutationCommitted,false);
  assert.equal(await classStatus(h),"ACTIVE");
  assert.equal((await h.exec("SELECT id FROM recovery_snapshots WHERE restore_status='AVAILABLE'")).results.length,0);
  assert.equal(k.at(k.targetDate,"17:00").length,1,"the Extra is back");
  assert.equal(await markers(h),0);
  h.fail(null);
  assert.equal((await remove()).status,200);
  assert.equal(k.at(k.targetDate,"17:00").length,0);
});

test("Zoom stays unavailable halfway: Class Detail shows it, and Retry puts the Extra back", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k, {remove} = await removal(h);
  let moved = false;
  h.fail(call => call.account !== "ZOOM_ACCOUNT_1" ? null : moved ? {status:503} : (call.method === "PATCH" && (moved = true), null));
  assert.equal((await remove()).status,502);
  assert.equal(await classStatus(h),"ACTIVE");
  assert.equal(k.at(k.targetDate,"17:00").length,0);
  assert.equal(await markers(h),1);
  assert.equal((await h.exec("SELECT reconciliation_state FROM zoom_class_mappings WHERE provider_account_key='ZOOM_ACCOUNT_1' AND class_id='qa-fixed'")).results[0].reconciliation_state,"SCHEDULE_MISMATCH");
  h.fail(null);
  assert.equal((await syncClass(h,[])).status,200);
  assert.equal(k.at(k.targetDate,"17:00").length,1);
  assert.equal(await markers(h),0);
});

test("a meeting that is gone from Zoom does not stop Permanent Remove", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k, {remove} = await removal(h);
  h.meetings.delete("ZOOM_ACCOUNT_1:5151");
  assert.equal((await remove()).status,200);
  assert.equal(await classStatus(h),"ARCHIVED");
});

test("Recovery after Permanent Remove puts the Extra back and takes the cancelled day off again", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k, {remove,recover} = await removal(h), gone = h.deps.addDays(k.first,14);
  await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE class_id='qa-fixed' AND class_slot_id='qa-fixed-slot' AND type='REGULAR' AND lesson_date=?",[gone]);
  k.parent.occurrences = k.parent.occurrences.filter(row => localDate(row.start_time) !== gone);
  const removed = await remove();
  assert.equal(removed.status,200,JSON.stringify(removed.body));
  assert.equal(k.at(gone,"09:00").length,1);
  const recovered = await recover(removed.body.recoverySnapshotId);
  assert.equal(recovered.status,200,JSON.stringify(recovered.body));
  assert.ok(!(recovered.body.warnings ?? []).some(text => text.includes("Zoom does not show")),JSON.stringify(recovered.body));
  assert.equal(await classStatus(h),"ACTIVE");
  assert.equal(k.at(k.targetDate,"17:00").length,1);
  assert.equal(k.at(k.sourceDate,"09:00").length,0);
  assert.equal(k.at(gone,"09:00").length,0);
  assert.equal(await markers(h),0);
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
  // The Monday row now also teaches on a day that Permanent Remove took off Zoom.
  const later = h.deps.addDays(k.second,7*11);
  assert.equal(k.parent.occurrences.filter(row => localDate(row.start_time) === later).length,0);
  await saveRows(k,{"qa-wed":{endDate:later}});
  assert.equal(k.at(later,"14:00").length,1);
  assert.equal(k.at(k.targetDate,"17:00").length,1);
});

// Owner decisions 2027-01-02: Archive gives the borrowed lesson back like Permanent Remove does, and Restore
// brings back the Weekly Schedule only. `old` is a Class archived before that, still with its lesson on Zoom.
for (const type of ["EXTRA","REPLACEMENT"]) for (const postgres of [false,true]) for (const old of [false,true]) test(`Archive moves the ${type} back to the weekly lesson on the same meeting, and it does not return with Restore (${postgres ? "PostgreSQL" : "SQLite"}${old ? ", archived earlier" : ""})`, async t => {
  const k = await withKept(t,type,{postgres}), {h} = k;
  const lesson = async () => (await h.exec("SELECT * FROM lesson_instances WHERE id=?",[k.lesson.id])).results[0];
  // Class Restore accepts only rows at the series time (an older rule): keep the 09:00 row.
  const saved = await editClass(h,(await fixtureSlots(h)).filter(slot => slot.id !== "qa-wed"));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await syncClass(h,saved.body.changedZoomSlotIds)).status,200);
  assert.equal(k.at(k.targetDate,"17:00").length,1);
  const qr = (await lesson()).qr_revision;
  if (old) await h.exec("UPDATE classes SET status='ARCHIVED' WHERE id='qa-fixed'");
  else {
    const archived = await h.call("qa-admin","app",{action:"remove_class",classId:"qa-fixed"});
    assert.equal(archived.status,200,JSON.stringify(archived.body));
    assert.equal(await classStatus(h),"ARCHIVED");
    assert.equal(k.at(k.targetDate,"17:00").length,0);
    assert.equal(k.at(k.sourceDate,"09:00").length,1);
    assert.equal((await lesson()).status,"CANCELLED");
    assert.equal((await k.source()).status,"ACTIVE");
  }
  await h.extra.processApprovedZoomExtras(h.db, async () => {});
  const restored = await h.call("qa-admin","app",{action:"restore_class",classId:"qa-fixed"});
  assert.equal(restored.status,200,JSON.stringify(restored.body));
  await h.drain();
  await h.extra.processApprovedZoomExtras(h.db, async () => {});
  assert.equal(await classStatus(h),"ACTIVE");
  assert.equal(k.at(k.targetDate,"17:00").length,0);
  assert.equal(k.at(k.sourceDate,"09:00").length,1);
  assert.equal((await lesson()).status,"CANCELLED");
  assert.deepEqual([(await k.source()).status,(await k.source()).reason],["ACTIVE",null]);
  if (type === "EXTRA") {
    assert.equal(Number((await lesson()).qr_revision),Number(qr));
    assert.equal((await k.receipt()).loan.status,"RETURNED_EARLY",JSON.stringify((await k.receipt()).loan));
    assert.equal((await h.exec("SELECT id FROM audit_logs WHERE action='ZOOM_EXTRA_SOURCE'")).results.length,0);
  } else assert.equal((await h.exec("SELECT status FROM zoom_booking_requests WHERE id=?",[k.bookingId])).results[0].status,"CANCELLED");
  assert.equal(await markers(h),0);
  assert.equal(posts(h).length + meetingDeletes(h).length,0);
});

test("Zoom fails: the Class is not archived and the Extra is back in its place", async t => {
  const k = await withKept(t,"EXTRA"), {h} = k;
  let reads = 0;
  h.fail(call => call.account === "ZOOM_ACCOUNT_1" && call.method === "GET" && call.path === "/v2/meetings/5151" && ++reads === 2 ? {status:503} : null);
  const failed = await h.call("qa-admin","app",{action:"remove_class",classId:"qa-fixed"});
  assert.equal(failed.status,502);
  assert.equal(failed.body.error,"Zoom could not be updated. The Class was not archived. Try again.");
  assert.equal(failed.body.classMutationCommitted,false);
  assert.equal(await classStatus(h),"ACTIVE");
  assert.equal(k.at(k.targetDate,"17:00").length,1);
  assert.equal(await markers(h),0);
});

// A Start Date moved earlier with the same End Date: the last lesson does not
// change, so the series must also be updated for a lesson that is new.
test("an earlier Start Date needs a series PATCH; a lesson taken off Zoom does not", () => {
  const later = {...tue,start_date:"2026-12-29"}, rows = tuesdays.slice(1).map(date => [date,"16:30"]);
  const first = planSharedMeeting(zoom(rows,"3"),owner,[later],mon), state = saved(first,{whole:true});
  assert.equal(planSharedMeeting(zoom(rows,"3"),owner,[later],mon,state).needsPatch,false);
  const earlier = planSharedMeeting(zoom(rows,"3"),owner,[tue],mon,state);
  assert.equal(earlier.needsPatch,true);
  assert.deepEqual([earlier.through,earlier.input.startTime,earlier.input.recurrence.endTimes],[first.through,"2026-12-22T16:30:00",10]);
  assert.equal(planSharedMeeting(zoom(rows.filter((_,i) => i !== 2),"3"),owner,[later],mon,state).needsPatch,false,"a cancelled day is not new");
  assert.equal(planSharedMeeting(zoom(tuesdays.map(date => [date,"16:30"]),"3"),owner,[tue],mon,state).needsPatch,false,"Zoom already holds the earlier day");
});

async function importedClass(t, postgres) {
  const h = await zoomRepairFixture(t,postgres), account = "ZOOM_ACCOUNT_1", meetingId = "9494", day = h.deps.addDays;
  const start = day(h.today,15), endDate = day(start,7*9), weekday = new Date(start+"T00:00:00Z").getUTCDay();
  h.meetings.set(`${account}:${meetingId}`,{...structuredClone(h.meetings.get("ZOOM_ACCOUNT_1:5151")),id:Number(meetingId),topic:"Old Zoom name",
    start_time:`${start}T14:00:00+08:00`,duration:120,recurrence:{type:2,repeat_interval:1,weekly_days:String(weekday+1),end_times:10},
    occurrences:Array.from({length:10},(_,i)=>({occurrence_id:"early-"+i,start_time:day(start,7*i)+"T14:00:00+08:00",duration:120,status:"available"}))});
  const meeting = h.meetings.get(`${account}:${meetingId}`);
  const draft = startDate => {
    const made = constructZoomClassPrefill({providerAccountKey:account,meetingId,hostId:"qa-host",topic:meeting.topic,detectedSubject:"Math",
      weeklySchedules:[{weekday,startDate:start,startTime:"14:00",endTime:"16:00"}]},() => crypto.randomUUID());
    return {action:"add_class",...made,mutationId:crypto.randomUUID(),name:"QA Early",teacherIds:["qa-junwei"],startDate,calendarSyncEnabled:false,
      weeklySlots:[{...made.weeklySlots[0],startDate,endDate,teacherIds:["qa-junwei"]}]};
  };
  const onZoom = () => meeting.occurrences.filter(row => row.status !== "deleted").map(row => localDate(row.start_time)).sort();
  const patches = () => h.calls.filter(call => call.method === "PATCH" && call.path === `/v2/meetings/${meetingId}` && !call.query).length;
  const first = draft(start), created = await h.call("qa-admin","app",first);
  assert.equal(created.status,201,JSON.stringify(created.body));
  h.calls.length = 0;
  return {h, start, earlier:day(start,-7), endDate, draft, onZoom, patches, classId:created.body.id, slot:first.weeklySlots[0]};
}
const weeklyUntil = (from, until) => weekly(from,60).filter(date => date <= until);

for (const postgres of [false,true]) test(`Edit Class: an earlier Start Date puts the new lesson on the same meeting, a cancelled one stays off (${postgres ? "PostgreSQL" : "SQLite"})`, async t => {
  const k = await importedClass(t,postgres), {h} = k, cancelled = h.deps.addDays(k.start,14);
  await h.exec("DELETE FROM lesson_instances WHERE class_id=? AND lesson_date=?",[k.classId,cancelled]);
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('qa-early-cancelled',?,?,'qa-junwei','REGULAR','CANCELLED',?,'14:00','16:00',0)",[k.classId,k.slot.id,cancelled]);
  const meeting = h.meetings.get("ZOOM_ACCOUNT_1:9494");
  meeting.occurrences = meeting.occurrences.filter(row => localDate(row.start_time) !== cancelled);
  const save = async () => {
    h.calls.length = 0;
    const edited = await h.call("qa-admin","app",{action:"edit_class",classId:k.classId,name:"QA Early",subject:"Math",teacherIds:["qa-junwei"],startDate:k.earlier,startTime:"14:00",endTime:"16:00",calendarSyncEnabled:false,
      weeklySlots:[{...k.slot,startDate:k.earlier}]});
    assert.equal(edited.status,200,JSON.stringify(edited.body));
    const synced = await h.call("qa-admin","app",{action:"sync_saved_class_zoom",classId:k.classId,changedZoomSlotIds:edited.body.changedZoomSlotIds});
    assert.equal(synced.status,200,JSON.stringify(synced.body));
  };
  await save();
  assert.equal(k.patches(),1);
  assert.equal(posts(h).length,0);
  const expected = weeklyUntil(k.earlier,k.endDate).filter(date => date !== cancelled);
  assert.deepEqual(k.onZoom(),expected);
  // Saving the same schedule again sends nothing to Zoom.
  await save();
  assert.equal(h.calls.filter(call => call.method !== "GET").length,0);
  assert.deepEqual(k.onZoom(),expected);
});

for (const postgres of [false,true]) test(`Permanent Remove, then Import the same meeting with an earlier Start Date: the new lesson is on Zoom (${postgres ? "PostgreSQL" : "SQLite"})`, async t => {
  const k = await importedClass(t,postgres), {h} = k, {remove} = await removal(h,k.classId);
  const removed = await remove();
  assert.equal(removed.status,200,JSON.stringify(removed.body));
  h.calls.length = 0;
  const again = await h.call("qa-admin","app",k.draft(k.earlier));
  assert.equal(again.status,201,JSON.stringify(again.body));
  assert.equal(k.patches(),1);
  assert.equal(posts(h).length,0);
  assert.deepEqual(k.onZoom(),weeklyUntil(k.earlier,k.endDate));
});
