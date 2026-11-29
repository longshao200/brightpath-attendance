import assert from 'node:assert/strict';
import test from 'node:test';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { constructZoomClassPrefill } from '../lib/zoom-import-prefill.mjs';
import { planZoomAccountMigrations, zoomAccountMigrationId, zoomMigrationMeetingIssues } from '../lib/zoom-account-migration.mjs';

// Decision Log 2026-11-30: a Zoom account change creates and verifies a new
// meeting on the target account before the mapping moves; the original
// meeting is retained and retries never create a duplicate.

const slots = async (h, accounts = {}) => (await h.exec(`SELECT ws.*,pm.provider_account_key FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id WHERE ws.class_id='qa-fixed' ORDER BY ws.id`)).results
  .map(row => ({id:row.id,startDate:String(row.start_date).slice(0,10),startTime:String(row.start_time).slice(0,5),endTime:String(row.end_time).slice(0,5),platformType:'ZOOM',providerAccountKey:accounts[row.id]??row.provider_account_key,assignmentMode:row.assignment_mode,teacherIds:row.assignment_mode==='FIXED'?['qa-junwei']:[],status:'ACTIVE'}));
const edit = async (h, accounts, actor = 'qa-admin') => h.call(actor,'app',{action:'edit_class',classId:'qa-fixed',name:'QA Zoom',subject:'Math',teacherIds:['qa-junwei','qa-ngck'],startDate:h.today,startTime:'09:00',endTime:'10:00',calendarSyncEnabled:false,weeklySlots:await slots(h,accounts)});
const sync = (h, changedZoomSlotIds) => h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId:'qa-fixed',...(changedZoomSlotIds?{changedZoomSlotIds}:{})});
const retry = h => h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'});
const posts = (h, account) => h.calls.filter(call => call.method==='POST' && (!account || call.account===account));
const touchedOriginal = h => h.calls.filter(call => call.account==='ZOOM_ACCOUNT_1' && call.path==='/v2/meetings/5151' && call.method!=='GET');
const receipt = async (h, id = zoomAccountMigrationId('qa-fixed','ZOOM_ACCOUNT_1','5151','ZOOM_ACCOUNT_3')) => {
  const row = (await h.exec("SELECT metadata FROM audit_logs WHERE id=?",[id])).results[0];
  return row ? JSON.parse(row.metadata) : null;
};
const plain = row => row && {...row};
const mapping = async (h, slotId = 'qa-fixed-slot') => plain((await h.exec("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,disposition FROM zoom_class_mappings WHERE class_id='qa-fixed' AND class_slot_id=?",[slotId])).results[0]);
const pointer = async (h, slotId = 'qa-fixed-slot') => plain((await h.exec("SELECT provider_account_key,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id=?",[slotId])).results[0]);
const rows = async (h, queries) => Promise.all(queries.map(async sql => (await h.exec(sql)).results.map(plain)));
// Attendance, sessions and Calendar links are never touched by a save or a migration.
const attendance = h => rows(h, ['SELECT * FROM attendance_records ORDER BY id','SELECT * FROM attendance_sessions ORDER BY id','SELECT * FROM lesson_calendar_links ORDER BY id']);
// Lessons and stable slots may follow the ordinary Class save, but the provider migration itself changes none of them.
const schedule = h => rows(h, ['SELECT * FROM lesson_instances ORDER BY id','SELECT id,class_id,weekday,start_date,start_time,end_time,status FROM class_weekly_slots ORDER BY id']);

for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} Main Admin moves a Weekly Schedule to Zoom Account 3: create, verify, then switch the mapping and retain the original`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  const original = structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151')), sibling = await mapping(h,'qa-zoom-sibling-slot'), before = await attendance(h), slotIds = (await schedule(h))[1].map(row => row.id);
  const saved = await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'});
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.changedZoomSlotIds, ['qa-fixed-slot']);
  assert.equal((await receipt(h)).phase, 'READY');
  // The save itself never contacts Zoom and keeps the original association.
  assert.equal(h.calls.length, 0);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:'5151',zoom_host_id:'qa-host',class_slot_id:'qa-fixed-slot',disposition:'LINKED'});

  const saveState = await schedule(h);
  // While the new meeting is read back, BrightPath still points at the original.
  const observed = [];
  h.hook(async call => { if (call.account==='ZOOM_ACCOUNT_3' && /^\/v2\/meetings\/\d+$/.test(call.path) && call.method==='GET') observed.push(await mapping(h)); });
  const synced = await sync(h, saved.body.changedZoomSlotIds);
  h.hook(null);
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.zoomSync, 'MATCHED');
  assert.ok(observed.length >= 1 && observed.every(row => row.provider_account_key==='ZOOM_ACCOUNT_1' && row.zoom_meeting_id==='5151'));

  assert.equal(posts(h).length, 1); assert.equal(posts(h,'ZOOM_ACCOUNT_3').length, 1);
  const created = String(posts(h)[0] && [...h.meetings.keys()].find(key => key.startsWith('ZOOM_ACCOUNT_3:')).split(':')[1]);
  assert.equal(synced.body.zoomMeetingId, created);
  assert.deepEqual(synced.body.zoomMigrations.map(row => [row.status,row.fromAccount,row.fromMeetingId,row.toAccount,row.meetingId,row.oldMeetingRetained]), [['COMMITTED','ZOOM_ACCOUNT_1','5151','ZOOM_ACCOUNT_3',created,true]]);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_3',zoom_meeting_id:created,zoom_host_id:'qa-host',class_slot_id:'qa-fixed-slot',disposition:'LINKED'});
  assert.deepEqual(await pointer(h), {provider_account_key:'ZOOM_ACCOUNT_3',external_resource_id:created,status:'ACTIVE'});
  const meeting = h.meetings.get(`ZOOM_ACCOUNT_3:${created}`);
  assert.equal(meeting.topic, 'QA Zoom · Math'); assert.equal(meeting.duration, 60); assert.equal(meeting.type, 8);

  // The original meeting is never PATCHed, deleted or cancelled.
  assert.deepEqual(touchedOriginal(h), []);
  assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_1:5151'), original);
  assert.equal(h.calls.some(call => call.method==='DELETE'), false);
  const done = await receipt(h);
  assert.equal(done.phase, 'COMMITTED'); assert.equal(done.oldMeetingRetained, true);
  assert.equal(done.fromAccount, 'ZOOM_ACCOUNT_1'); assert.equal(done.fromMeetingId, '5151'); assert.equal(done.fromHostId, 'qa-host');

  // Unrelated slot/account, stable slot IDs, lessons, Attendance and Calendar are unchanged.
  assert.deepEqual(await mapping(h,'qa-zoom-sibling-slot'), sibling);
  assert.deepEqual(await attendance(h), before);
  assert.deepEqual(await schedule(h), saveState);
  assert.deepEqual(saveState[1].map(row => row.id), slotIds);

  // Retries and later saves are idempotent: no second meeting.
  for (const response of [await retry(h), await sync(h,[]), await sync(h)]) assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal((await edit(h)).status, 200); assert.equal((await sync(h,[])).status, 200);
  assert.equal(posts(h).length, 1); assert.deepEqual(touchedOriginal(h), []);
});

test('read-back verification failure keeps the original mapping; retry verifies the same new meeting without a second POST', async t => {
  const h = await zoomRepairFixture(t);
  assert.equal((await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'})).status, 200);
  h.fail(call => call.account==='ZOOM_ACCOUNT_3' && call.method==='GET' && /^\/v2\/meetings\/\d+$/.test(call.path));
  const failed = await sync(h, ['qa-fixed-slot']);
  assert.equal(failed.status, 502); assert.equal(failed.body.zoomSync, 'FAILED');
  assert.match(failed.body.zoomFailureReason, /original meeting and association are retained/);
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_1'); assert.equal((await mapping(h)).zoom_meeting_id, '5151');
  assert.equal((await pointer(h)).status, 'DISABLED');
  const pending = await receipt(h);
  assert.equal(pending.phase, 'CREATED'); assert.ok(pending.meetingId);
  h.fail(null);
  const recovered = await retry(h);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(posts(h).length, 1);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_3',zoom_meeting_id:pending.meetingId,zoom_host_id:'qa-host',class_slot_id:'qa-fixed-slot',disposition:'LINKED'});
  assert.ok(h.meetings.has('ZOOM_ACCOUNT_1:5151')); assert.deepEqual(touchedOriginal(h), []);
});

test('a lost POST response is recovered by its operation marker, never by a second POST', async t => {
  const h = await zoomRepairFixture(t);
  assert.equal((await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'})).status, 200);
  h.loseResponse('POST');
  assert.equal((await sync(h, ['qa-fixed-slot'])).status, 502);
  assert.equal((await receipt(h)).phase, 'CREATING');
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_1');
  assert.equal((await retry(h)).status, 200);
  assert.equal(posts(h).length, 1);
  const created = [...h.meetings.keys()].filter(key => key.startsWith('ZOOM_ACCOUNT_3:'));
  assert.equal(created.length, 1);
  assert.equal((await mapping(h)).zoom_meeting_id, created[0].split(':')[1]);
});

test('a provider failure before creation retains the original mapping and the retry creates exactly one meeting', async t => {
  const h = await zoomRepairFixture(t);
  assert.equal((await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'})).status, 200);
  h.fail(call => call.account==='ZOOM_ACCOUNT_3' && call.path==='/v2/users');
  assert.equal((await sync(h, ['qa-fixed-slot'])).status, 502);
  assert.equal((await receipt(h)).phase, 'READY'); assert.equal(posts(h).length, 0);
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_1');
  h.fail(null);
  assert.equal((await retry(h)).status, 200); assert.equal(posts(h).length, 1);
});

test('concurrent sync and retry requests create at most one target meeting', async t => {
  const h = await zoomRepairFixture(t);
  assert.equal((await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'})).status, 200);
  await Promise.all([sync(h, ['qa-fixed-slot']), retry(h), retry(h)]);
  assert.equal((await retry(h)).status, 200);
  assert.equal(posts(h).length, 1);
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_3');
});

test('reverting before commit supersedes the request; moving again reuses the meeting already created', async t => {
  const h = await zoomRepairFixture(t);
  assert.equal((await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'})).status, 200);
  h.fail(call => call.account==='ZOOM_ACCOUNT_3' && call.method==='GET' && /^\/v2\/meetings\/\d+$/.test(call.path));
  assert.equal((await sync(h, ['qa-fixed-slot'])).status, 502);
  const first = await receipt(h); h.fail(null);
  const reverted = await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_1'});
  assert.equal(reverted.status, 200);
  assert.equal((await receipt(h)).superseded, true);
  assert.equal((await sync(h, reverted.body.changedZoomSlotIds)).status, 200);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:'5151',zoom_host_id:'qa-host',class_slot_id:'qa-fixed-slot',disposition:'LINKED'});
  const moved = await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'});
  assert.equal(moved.status, 200);
  const reopened = await receipt(h);
  assert.equal(reopened.superseded, undefined); assert.equal(reopened.meetingId, first.meetingId);
  assert.equal((await sync(h, moved.body.changedZoomSlotIds)).status, 200);
  assert.equal(posts(h).length, 1);
  assert.equal((await mapping(h)).zoom_meeting_id, first.meetingId);
});

test('a Teacher cannot move a linked Weekly Schedule to another Zoom account; nothing is saved', async t => {
  const h = await zoomRepairFixture(t);
  const before = await pointer(h);
  const denied = await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_3'}, 'ngck');
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /Only the Main Admin/);
  assert.deepEqual(await pointer(h), before);
  assert.equal(await receipt(h), null);
  // Ordinary Teacher saves without an account change still work.
  assert.equal((await edit(h, {}, 'ngck')).status, 200);
});

test('an account mismatch without a migration request fails closed and never deletes the original meeting', async t => {
  const h = await zoomRepairFixture(t);
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_3',status='DISABLED' WHERE slot_id='qa-fixed-slot'");
  const result = await h.sync.reconcileZoomClassSlots('qa-fixed','qa-admin',['qa-fixed-slot']);
  assert.equal(result.status, 'FAILED');
  assert.match(result.failureReason, /without a migration request/);
  assert.equal(h.calls.some(call => ['POST','DELETE','PATCH'].includes(call.method)), false);
  assert.ok(h.meetings.has('ZOOM_ACCOUNT_1:5151'));
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_1');
});

test('an imported multi-weekday meeting moves as one new recurring meeting with both weekdays', async t => {
  const h = await zoomRepairFixture(t), account = 'ZOOM_ACCOUNT_1';
  const dates = [h.date, h.deps.addDays(h.date,2)];
  h.meetings.set(`${account}:9191`, {id:9191,host_id:'qa-host',topic:'Imported · Math',type:8,timezone:'Asia/Kuala_Lumpur',start_time:`${dates[0]}T18:00:00+08:00`,duration:60,join_url:'https://zoom.us/j/9191',
    recurrence:{type:2,repeat_interval:1,weekly_days:dates.map(date=>new Date(date+'T00:00:00Z').getUTCDay()+1).sort((a,b)=>a-b).join(','),end_times:50},occurrences:[]});
  await h.zoom.updateZoomMeeting(account,await h.zoom.getZoomAccessToken(account),9191,{startTime:`${dates[0]}T18:00:00`,recurrence:{type:2,repeatInterval:1,weeklyDays:h.meetings.get(`${account}:9191`).recurrence.weekly_days,endTimes:50}});
  const draft = constructZoomClassPrefill({providerAccountKey:account,meetingId:'9191',hostId:'qa-host',topic:'Imported · Math',weeklySchedules:dates.map(startDate=>({startDate,startTime:'18:00',endTime:'19:00'}))},()=>crypto.randomUUID());
  draft.teacherIds=['qa-ngck']; draft.weeklySlots.forEach(slot => { slot.teacherIds=['qa-ngck']; });
  const body = {action:'add_class',...draft,subject:'Math',startDate:dates[0],calendarSyncEnabled:false};
  const added = await h.call('ngck','app',body); assert.equal(added.status, 201, JSON.stringify(added.body));
  const classId = added.body.id, original = structuredClone(h.meetings.get(`${account}:9191`));
  h.calls.length = 0;
  // Splitting one shared meeting across accounts is rejected.
  const split = await h.call('qa-admin','app',{...body,action:'edit_class',classId,weeklySlots:body.weeklySlots.map((slot,index)=>({...slot,providerAccountKey:index?account:'ZOOM_ACCOUNT_3'}))});
  assert.equal(split.status, 409); assert.match(split.body.error, /same Zoom account together/);
  const saved = await h.call('qa-admin','app',{...body,action:'edit_class',classId,weeklySlots:body.weeklySlots.map(slot=>({...slot,providerAccountKey:'ZOOM_ACCOUNT_3'}))});
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const synced = await h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId,changedZoomSlotIds:saved.body.changedZoomSlotIds});
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(posts(h).length, 1);
  assert.equal(posts(h)[0].body.recurrence.weekly_days.split(',').length, 2);
  const moved = (await h.exec('SELECT provider_account_key,zoom_meeting_id,class_slot_id FROM zoom_class_mappings WHERE class_id=?',[classId])).results;
  assert.equal(moved.length, 1); assert.equal(moved[0].provider_account_key, 'ZOOM_ACCOUNT_3');
  const pointers = (await h.exec('SELECT slot_id,provider_account_key,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id IN (?,?) ORDER BY slot_id',body.weeklySlots.map(slot=>slot.id))).results;
  assert.ok(pointers.every(row => row.provider_account_key==='ZOOM_ACCOUNT_3' && row.status==='ACTIVE'));
  assert.deepEqual(pointers.map(row=>row.external_resource_id).sort(), [moved[0].zoom_meeting_id, `zoom-series:${moved[0].zoom_meeting_id}:slot:${pointers.find(row=>row.slot_id!==moved[0].class_slot_id).slot_id}`].sort());
  assert.deepEqual(h.meetings.get(`${account}:9191`), original);
  assert.equal(h.calls.some(call => call.account===account && call.method!=='GET'), false);
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId})).status, 200);
  assert.equal(posts(h).length, 1);
});

// Pure planner and verification contracts.
const owner = {provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:'42',zoom_host_id:'host-1',class_slot_id:'a'};
const previous = [{id:'a',provider_account_key:'ZOOM_ACCOUNT_1',external_resource_id:'42'},{id:'b',provider_account_key:'ZOOM_ACCOUNT_1',external_resource_id:'zoom-series:42:slot:b'}];
const submit = (a, b) => [{id:'a',status:'ACTIVE',platformType:'ZOOM',providerAccountKey:a},{id:'b',status:'ACTIVE',platformType:'ZOOM',providerAccountKey:b}];
const plan = (overrides) => planZoomAccountMigrations({classId:'c',actorId:'admin',actorIsMainAdmin:true,previousSlots:previous,submittedSlots:submit('ZOOM_ACCOUNT_2','ZOOM_ACCOUNT_2'),mappings:[owner],receipts:[],operationId:()=>'op',...overrides});

test('planner records one receipt for a shared meeting and none when the account is unchanged', () => {
  const result = plan();
  assert.equal(result.error, undefined);
  assert.deepEqual(result.inserts, [{id:'zoom-account-migration:c:ZOOM_ACCOUNT_1:42:ZOOM_ACCOUNT_2',state:{phase:'READY',operationId:'op',classId:'c',fromAccount:'ZOOM_ACCOUNT_1',fromMeetingId:'42',fromHostId:'host-1',toAccount:'ZOOM_ACCOUNT_2',slotIds:['a','b'],requestedBy:'admin'}}]);
  assert.deepEqual(plan({submittedSlots:submit('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_1')}), {inserts:[],updates:[]});
  assert.equal(plan({submittedSlots:submit('ZOOM_ACCOUNT_2','ZOOM_ACCOUNT_3')}).error.status, 409);
  assert.equal(plan({actorIsMainAdmin:false}).error.status, 403);
});

test('planner never duplicates, reopens superseded receipts with their meeting, and supersedes stale targets', () => {
  const id = 'zoom-account-migration:c:ZOOM_ACCOUNT_1:42:ZOOM_ACCOUNT_2';
  const open = {phase:'CREATED',operationId:'op',meetingId:'777',toAccount:'ZOOM_ACCOUNT_2',slotIds:['a','b']};
  assert.deepEqual(plan({receipts:[{id,state:open}]}), {inserts:[],updates:[]});
  const reopened = plan({receipts:[{id,state:{...open,superseded:true}}]});
  assert.equal(reopened.updates.length, 1); assert.equal(reopened.updates[0].state.meetingId, '777'); assert.equal('superseded' in reopened.updates[0].state, false);
  const stale = plan({submittedSlots:submit('ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_3'),receipts:[{id,state:open}]});
  assert.equal(stale.inserts.length, 1);
  assert.deepEqual(stale.updates, [{id,before:open,state:{...open,superseded:true}}]);
  // A Teacher save keeps an open Main Admin request but never starts or reopens one.
  const teacher = plan({actorIsMainAdmin:false,previousSlots:previous.map(slot=>({...slot,provider_account_key:'ZOOM_ACCOUNT_2'})),receipts:[{id,state:open}]});
  assert.deepEqual(teacher, {inserts:[],updates:[]});
});

test('verification separates identity from schedule issues', () => {
  const expected = {meetingId:'9',hostId:'h',agenda:'BrightPath Account Migration op',account:'ZOOM_ACCOUNT_2',topic:'T',duration:60,startTime:'09:00',weeklyDays:'2',startDates:['2026-12-07']};
  assert.deepEqual(zoomMigrationMeetingIssues({id:9,host_id:'other',agenda:expected.agenda,join_url:'https://zoom.us/j/9'},expected).identity, ['host']);
  assert.deepEqual(zoomMigrationMeetingIssues({id:9,host_id:'h',agenda:'someone else',join_url:'https://zoom.us/j/9'},expected).identity, ['operation']);
  assert.deepEqual(zoomMigrationMeetingIssues({id:10,host_id:'h',agenda:expected.agenda,join_url:'https://zoom.us/j/10'},expected).identity, ['identity']);
});
