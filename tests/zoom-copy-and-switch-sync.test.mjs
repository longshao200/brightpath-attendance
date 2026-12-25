import assert from 'node:assert/strict';
import test from 'node:test';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { zoomAccountMigrationId } from '../lib/zoom-account-migration.mjs';
import { classSaveNotice, completeSavedClassZoomSync, zoomSyncNotice } from '../lib/class-save-feedback.mjs';

// Strict Zoom Identity + Simple Schedule Sync. BrightPath owns the schedule.
// - Switch Zoom Account (Class Save, Retry, Migration Center) is Copy & Switch:
//   create or reuse the target meeting from the saved schedule, verify its
//   identity (account + resolved host + meeting ID + operation marker), switch
//   the mapping. Schedule differences are a non-blocking warning, never PATCHed.
// - Edit Date/Time PATCHes the existing linked meeting and verifies it; same Meeting ID.
// - Switch Account + Edit Time creates the target from the latest saved schedule.

const slots = async (h, accounts = {}, times = {}) => (await h.exec(`SELECT ws.*,pm.provider_account_key FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id WHERE ws.class_id='qa-fixed' ORDER BY ws.id`)).results
  .map(row => ({id:row.id,startDate:String(row.start_date).slice(0,10),startTime:times[row.id]?.[0]??String(row.start_time).slice(0,5),endTime:times[row.id]?.[1]??String(row.end_time).slice(0,5),
    platformType:'ZOOM',providerAccountKey:accounts[row.id]??row.provider_account_key,assignmentMode:row.assignment_mode,teacherIds:row.assignment_mode==='FIXED'?['qa-junwei']:[],status:'ACTIVE'}));
const edit = async (h, accounts, times) => h.call('qa-admin','app',{action:'edit_class',classId:'qa-fixed',name:'QA Zoom',subject:'Math',teacherIds:['qa-junwei','qa-ngck'],startDate:h.today,startTime:'09:00',endTime:'10:00',calendarSyncEnabled:false,weeklySlots:await slots(h,accounts,times)});
const sync = (h, changedZoomSlotIds) => h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId:'qa-fixed',...(changedZoomSlotIds?{changedZoomSlotIds}:{})});
const save = async (h, accounts, times) => {
  const saved = await edit(h, accounts, times);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  return sync(h, saved.body.changedZoomSlotIds);
};
const retry = h => h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'});
const method = (h, verb, account) => h.calls.filter(call => call.method===verb && (!account || call.account===account));
const plain = row => row && {...row};
const mapping = async h => plain((await h.exec("SELECT provider_account_key,zoom_meeting_id,zoom_host_id FROM zoom_class_mappings WHERE class_id='qa-fixed' AND class_slot_id='qa-fixed-slot'")).results[0]);
const pointer = async h => plain((await h.exec("SELECT provider_account_key,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id='qa-fixed-slot'")).results[0]);
const receipt = async (h, from, fromMeeting, to) => JSON.parse((await h.exec('SELECT metadata FROM audit_logs WHERE id=?',[zoomAccountMigrationId('qa-fixed',from,fromMeeting,to)])).results[0].metadata);
const history = async h => Promise.all(['SELECT * FROM attendance_records ORDER BY id','SELECT * FROM attendance_sessions ORDER BY id','SELECT * FROM lesson_calendar_links ORDER BY id'].map(async sql => (await h.exec(sql)).results.map(plain)));
const slotIds = async h => (await h.exec("SELECT id FROM class_weekly_slots WHERE class_id='qa-fixed' ORDER BY id")).results.map(row => row.id);
const onTargetRead = (h, account, mutate) => h.hook(async call => {
  if (call.account !== account || call.method !== 'GET' || !/^\/v2\/meetings\/\d+$/.test(call.path)) return;
  const meeting = h.meetings.get(`${account}:${call.path.split('/').at(-1)}`);
  if (meeting) mutate(meeting);
});
const label = {ZOOM_ACCOUNT_1:'Zoom Account 1',ZOOM_ACCOUNT_3:'Zoom Account 3',ZOOM_ACCOUNT_4:'Zoom Account 2'};

// Account 1 -> Account 3 and Account 1 -> Account 2, on both databases.
for (const postgres of [false,true]) for (const to of ['ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4']) test(`${postgres?'PostgreSQL':'SQLite'} Account 1 -> ${to}: Copy & Switch commits with a duration discrepancy as a warning and never PATCHes`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  const original = structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151')), before = await history(h), ids = await slotIds(h);
  // Zoom reports 45 min on every occurrence of the new meeting: a real schedule difference, not an identity issue.
  onTargetRead(h, to, meeting => { meeting.duration = 45; for (const row of meeting.occurrences) row.duration = 45; });
  const synced = await save(h, {'qa-fixed-slot':to});
  h.hook(null);
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.zoomSync, 'MATCHED');
  const [migration] = synced.body.zoomMigrations;
  assert.equal(migration.status, 'COMMITTED');
  assert.match(migration.scheduleWarning, /duration: expected 60 min; Zoom has 45 min/);
  assert.equal(method(h,'POST').length, 1); assert.equal(method(h,'POST',to).length, 1);
  // No PATCH (on either meeting) and no DELETE because of the discrepancy.
  assert.deepEqual(method(h,'PATCH'), []); assert.deepEqual(method(h,'DELETE'), []);
  assert.deepEqual(await mapping(h), {provider_account_key:to,zoom_meeting_id:migration.meetingId,zoom_host_id:'qa-host'});
  assert.deepEqual(await pointer(h), {provider_account_key:to,external_resource_id:migration.meetingId,status:'ACTIVE'});
  assert.equal((await receipt(h,'ZOOM_ACCOUNT_1','5151',to)).phase, 'COMMITTED');
  assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_1:5151'), original);
  assert.deepEqual(await history(h), before); assert.deepEqual(await slotIds(h), ids);

  // The notice reports the switch as a success and the schedule difference as a warning.
  const notice = classSaveNotice({classSaved:true,...synced.body});
  assert.match(notice, new RegExp(`Class saved\\. Zoom account switched to ${label[to]}\\. Warning: the Zoom meeting schedule differs from the saved schedule \\(duration: expected 60 min; Zoom has 45 min\\); it was not changed automatically\\.`));
  assert.doesNotMatch(notice, /sync failed|zoom\.us|pwd/i);

  // Safe retries: nothing more is created or changed.
  for (const response of [await retry(h), await sync(h,[])]) assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(method(h,'POST').length, 1); assert.deepEqual(method(h,'PATCH'), []);
});

test('Account 3 -> Account 1 is the same Copy & Switch: a stale top-level duration is not even a warning', async t => {
  const h = await zoomRepairFixture(t);
  h.meetings.set('ZOOM_ACCOUNT_3:6363', {...structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151')),id:6363,join_url:'https://zoom.us/j/6363?pwd=qa'});
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key='ZOOM_ACCOUNT_3',zoom_meeting_id='6363' WHERE class_id='qa-fixed' AND class_slot_id='qa-fixed-slot'");
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_3',external_resource_id='6363' WHERE slot_id='qa-fixed-slot'");
  const original = structuredClone(h.meetings.get('ZOOM_ACCOUNT_3:6363'));
  onTargetRead(h, 'ZOOM_ACCOUNT_1', meeting => { if (meeting.id !== 5151) meeting.duration = 90; });
  const synced = await save(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_1'});
  h.hook(null);
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  const [migration] = synced.body.zoomMigrations;
  assert.equal(migration.status, 'COMMITTED'); assert.equal(migration.scheduleWarning, undefined);
  assert.notEqual(migration.meetingId, '5151');
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:migration.meetingId,zoom_host_id:'qa-host'});
  assert.deepEqual(method(h,'PATCH'), []);
  assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_3:6363'), original);
  assert.equal(classSaveNotice({classSaved:true,...synced.body}), 'Class saved. Zoom account switched to Zoom Account 1.');
});

for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} Edit Date/Time PATCHes the linked meeting, verifies it and keeps the same Meeting ID`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  const before = await mapping(h), ids = await slotIds(h);
  const synced = await save(h, {}, {'qa-fixed-slot':['19:00','20:30']});
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.zoomSync, 'MATCHED'); assert.equal(synced.body.zoomScheduleSync, 'MATCHED');
  assert.equal(synced.body.zoomMigrations, undefined);
  assert.deepEqual(await mapping(h), before);
  assert.deepEqual(method(h,'POST'), []); assert.deepEqual(method(h,'DELETE'), []);
  assert.deepEqual(method(h,'PATCH').map(call => [call.account,call.path]), [['ZOOM_ACCOUNT_1','/v2/meetings/5151']]);
  const meeting = h.meetings.get('ZOOM_ACCOUNT_1:5151');
  assert.equal(meeting.duration, 90); assert.match(meeting.start_time, /T19:00/);
  assert.deepEqual(await pointer(h), {provider_account_key:'ZOOM_ACCOUNT_1',external_resource_id:'5151',status:'ACTIVE'});
  assert.deepEqual(await slotIds(h), ids);
  assert.equal(classSaveNotice({classSaved:true,...synced.body}), 'Class saved.');
});

test('Edit Date/Time verification uses occurrence durations: a stale top-level value passes, a real mismatch fails and keeps the mapping', async t => {
  const h = await zoomRepairFixture(t);
  let patched = false;
  h.hook(call => { if (call.path === '/v2/meetings/5151' && call.method === 'PATCH') patched = true;
    if (patched && call.path === '/v2/meetings/5151' && call.method === 'GET') h.meetings.get('ZOOM_ACCOUNT_1:5151').duration = 75; });
  const stale = await save(h, {}, {'qa-fixed-slot':['19:00','20:00']});
  h.hook(null);
  assert.equal(stale.status, 200, JSON.stringify(stale.body));

  patched = false;
  h.hook(call => { if (call.path === '/v2/meetings/5151' && call.method === 'PATCH') patched = true;
    if (patched && call.path === '/v2/meetings/5151' && call.method === 'GET') for (const row of h.meetings.get('ZOOM_ACCOUNT_1:5151').occurrences) row.duration = 45; });
  const failed = await save(h, {}, {'qa-fixed-slot':['18:00','19:00']});
  h.hook(null);
  assert.equal(failed.status, 502);
  assert.equal(failed.body.zoomScheduleSync, 'FAILED');
  assert.match(failed.body.zoomScheduleFailureReason, /does not match the saved schedule \(duration: expected 60 min; Zoom has 45 min\)/);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:'5151',zoom_host_id:'qa-host'});
  assert.equal((await pointer(h)).status, 'DISABLED');
  assert.deepEqual(method(h,'POST'), []);
  // Retry PATCHes the same meeting again; still no new meeting.
  const repaired = await retry(h);
  assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
  assert.deepEqual(method(h,'POST'), []); assert.equal((await mapping(h)).zoom_meeting_id, '5151');
});

for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} Switch Account + Edit Time in one save creates the target from the latest saved schedule`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  const original = structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151'));
  const synced = await save(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'}, {'qa-fixed-slot':['19:00','20:30']});
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  const [migration] = synced.body.zoomMigrations;
  assert.equal(migration.status, 'COMMITTED'); assert.equal(migration.scheduleWarning, undefined);
  const created = h.meetings.get(`ZOOM_ACCOUNT_3:${migration.meetingId}`);
  assert.equal(created.duration, 90); assert.match(created.start_time, /T11:00:00/); // 19:00 Malaysia time
  assert.equal(method(h,'POST').length, 1); assert.deepEqual(method(h,'PATCH'), []);
  assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_1:5151'), original);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_3',zoom_meeting_id:migration.meetingId,zoom_host_id:'qa-host'});
});

test('a time edit after an unfinished switch reuses the already-created target, warns and does not PATCH it', async t => {
  const h = await zoomRepairFixture(t);
  h.fail(call => call.account==='ZOOM_ACCOUNT_3' && call.method==='GET' && /^\/v2\/meetings\/\d+$/.test(call.path));
  const pending = await save(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'});
  h.fail(null);
  assert.equal(pending.status, 502);
  const created = (await receipt(h,'ZOOM_ACCOUNT_1','5151','ZOOM_ACCOUNT_3')).meetingId;
  const synced = await save(h, {}, {'qa-fixed-slot':['19:00','20:00']});
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  const [migration] = synced.body.zoomMigrations;
  assert.deepEqual([migration.status, migration.meetingId], ['COMMITTED', created]);
  assert.match(migration.scheduleWarning, /start_time/);
  assert.equal(method(h,'POST').length, 1); assert.deepEqual(method(h,'PATCH'), []);
});

for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} wrong host on the target is rejected; the original stays linked and a retry reuses the same meeting`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  onTargetRead(h, 'ZOOM_ACCOUNT_3', meeting => { meeting.host_id = 'someone-else'; });
  const failed = await save(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'});
  h.hook(null);
  assert.equal(failed.status, 502);
  const [migration] = failed.body.zoomMigrations;
  assert.equal(migration.status, 'FAILED');
  assert.match(migration.failureReason, /identity could not be verified \(host\)/);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:'5151',zoom_host_id:'qa-host'});
  assert.equal((await receipt(h,'ZOOM_ACCOUNT_1','5151','ZOOM_ACCOUNT_3')).phase, 'CREATED');
  assert.deepEqual(method(h,'PATCH'), []);
  assert.match(classSaveNotice({classSaved:true,zoomSync:'FAILED',...failed.body}), /Zoom account switch to Zoom Account 3 failed\. The new Zoom meeting identity could not be verified \(host\)\..*Retry Zoom setup from Class details\./);

  // The meeting's host is put back: Retry verifies the same meeting, no second POST.
  const created = (await receipt(h,'ZOOM_ACCOUNT_1','5151','ZOOM_ACCOUNT_3')).meetingId;
  h.meetings.get(`ZOOM_ACCOUNT_3:${created}`).host_id = 'qa-host';
  const repaired = await retry(h);
  assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
  assert.equal(method(h,'POST').length, 1);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_3',zoom_meeting_id:created,zoom_host_id:'qa-host'});
  assert.match(zoomSyncNotice(repaired.body), /^Zoom account switched to Zoom Account 3\.$/);
});

test('without the configured host on the target account, nothing is created and no arbitrary host is chosen', async t => {
  const h = await zoomRepairFixture(t);
  h.usersByAccount.set('ZOOM_ACCOUNT_3', [{id:'arbitrary-host',type:2,email:'someone@example.test'}]);
  const failed = await save(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'});
  assert.equal(failed.status, 502);
  assert.equal(failed.body.zoomMigrations[0].status, 'FAILED');
  assert.deepEqual(method(h,'POST'), []); assert.deepEqual(method(h,'PATCH'), []);
  assert.equal([...h.meetings.values()].some(meeting => meeting.host_id === 'arbitrary-host'), false);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:'5151',zoom_host_id:'qa-host'});
});

test('Class Save feedback keeps account-switch success apart from schedule-sync status, including on a 502', async () => {
  const committed = {status:'COMMITTED',toAccount:'ZOOM_ACCOUNT_3',fromAccount:'ZOOM_ACCOUNT_1',fromMeetingId:'5151',meetingId:'7001',slotIds:['s'],oldMeetingRetained:true};
  // A committed switch with another Weekly Schedule's PATCH failing: the switch is not reported as failed.
  const body = {ok:false,classSaved:true,zoomSync:'FAILED',zoomScheduleSync:'FAILED',zoomScheduleFailureReason:'Zoom returned a meeting that does not match the saved schedule (start_time).',zoomMigrations:[committed],error:'Class saved. Zoom update is incomplete.'};
  const error = Object.assign(new Error(body.error), {status:502, body});
  const completed = await completeSavedClassZoomSync({classSaved:true,classId:'c',zoomSync:'PENDING'}, async () => { throw error; });
  assert.equal(completed.zoomSync, 'FAILED'); assert.deepEqual(completed.zoomMigrations, [committed]);
  assert.equal(classSaveNotice(completed), 'Class saved. Zoom account switched to Zoom Account 3. Zoom schedule sync failed. Retry Zoom setup from Class details.');
  // Success carries the switch too.
  const ok = await completeSavedClassZoomSync({classSaved:true,classId:'c',zoomSync:'PENDING'}, async () => ({zoomSync:'MATCHED',zoomScheduleSync:'SKIPPED',zoomMigrations:[{...committed,scheduleWarning:'start_time'}]}));
  assert.equal(classSaveNotice(ok), 'Class saved. Zoom account switched to Zoom Account 3. Warning: the Zoom meeting schedule differs from the saved schedule (start_time); it was not changed automatically.');
  // An unreadable gateway 502 still reports a plain failure.
  const gateway = await completeSavedClassZoomSync({classSaved:true,classId:'c',zoomSync:'PENDING'}, async () => { throw new Error('Bad gateway'); });
  assert.equal(classSaveNotice(gateway), 'Class saved. Zoom sync failed. Retry Zoom setup from Class details.');
  // Older responses without zoomScheduleSync.
  assert.equal(zoomSyncNotice({zoomSync:'FAILED',zoomMigrations:[committed]}), 'Zoom account switched to Zoom Account 3. Zoom schedule sync failed. Retry Zoom setup from Class details.');
});


// Edit Class shared addition: actual route, DB relationship writes, reconciler,
// provider mock and read-back. The other account has the same numeric ID and
// must remain entirely untouched.
for (const loseResponse of [false,true]) test(`Edit Class shared slot extends one exact series without duplicate meetings (lost PATCH response: ${loseResponse})`, async t => {
  const h=await zoomRepairFixture(t);
  const first=h.deps.addDays(h.today,1), second=h.deps.addDays(h.today,2);
  const weekday=date=>new Date(date+"T00:00:00Z").getUTCDay();
  await h.exec("UPDATE class_weekly_slots SET start_date=?,weekday=? WHERE id='qa-fixed-slot'",[first,weekday(first)]);
  await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id='qa-fixed-occ'",[h.deps.addDays(h.today,-7)]);
  await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id='qa-zoom-source'",[h.deps.addDays(h.today,-14)]);
  const parent=h.meetings.get("ZOOM_ACCOUNT_1:5151");
  parent.start_time=first+"T09:00:00+08:00";
  parent.recurrence={type:2,repeat_interval:1,weekly_days:String(weekday(first)+1),end_times:4};
  parent.occurrences=Array.from({length:4},(_,i)=>({occurrence_id:"original-"+i,start_time:h.deps.addDays(first,7*i)+"T09:00:00+08:00",duration:60,status:"available"}));
  const other=structuredClone(h.meetings.get("ZOOM_ACCOUNT_2:5151")), originalLink=parent.join_url, last=parent.occurrences.at(-1).start_time;
  const submitted=await slots(h);
  submitted.push({id:"qa-added-shared",startDate:second,startTime:"09:00",endTime:"10:00",platformType:"ZOOM",providerAccountKey:"ZOOM_ACCOUNT_1",assignmentMode:"FIXED",teacherIds:["qa-junwei"],status:"ACTIVE"});
  const saved=await h.call("qa-admin","app",{action:"edit_class",classId:"qa-fixed",name:"QA Zoom",subject:"Math",teacherIds:["qa-junwei","qa-ngck"],startDate:h.today,startTime:"09:00",endTime:"10:00",calendarSyncEnabled:false,weeklySlots:submitted});
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const member=async()=>plain((await h.exec("SELECT external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id='qa-added-shared'")).results[0]);
  assert.deepEqual(await member(),{external_resource_id:"zoom-share:5151:slot:qa-added-shared",status:"DISABLED"});
  assert.equal(method(h,"PATCH").length,0);
  if(loseResponse) h.losePatchResponse();
  const firstSync=await sync(h,saved.body.changedZoomSlotIds);
  if(loseResponse){
    assert.equal(firstSync.status,502,JSON.stringify(firstSync.body));
    assert.equal((await member()).status,"DISABLED");
    const recovered=await retry(h);
    assert.equal(recovered.status,200,JSON.stringify(recovered.body));
  } else assert.equal(firstSync.status,200,JSON.stringify(firstSync.body));
  assert.deepEqual(await member(),{external_resource_id:"zoom-series:5151:slot:qa-added-shared",status:"ACTIVE"});
  assert.equal(parent.join_url,originalLink);
  // No End Date: the same meeting gets all fifty lessons at once.
  assert.equal(parent.occurrences.length,50);
  assert.ok(Date.parse(parent.occurrences.at(-1).start_time)>Date.parse(last));
  assert.deepEqual(h.meetings.get("ZOOM_ACCOUNT_2:5151"),other);
  assert.equal(method(h,"PATCH").length,1);
  assert.equal(method(h,"POST").length,0);assert.equal(method(h,"DELETE").length,0);
  const again=await sync(h,saved.body.changedZoomSlotIds);
  assert.equal(again.status,200,JSON.stringify(again.body));assert.equal(method(h,"PATCH").length,1);
});
