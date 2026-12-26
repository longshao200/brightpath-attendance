import assert from 'node:assert/strict';
import test from 'node:test';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { constructZoomClassPrefill } from '../lib/zoom-import-prefill.mjs';
import { completeSavedClassZoomSync, classSaveNotice } from '../lib/class-save-feedback.mjs';

const booking = h => ({action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',classSlotId:'qa-zoom-sibling-slot',type:'EXTRA',lessonDate:h.deps.addDays(h.date,1),startTime:'16:00',endTime:'17:00',providerAccountKey:'ZOOM_ACCOUNT_2'});
const replacement = (h, id='qa-zoom-sibling') => ({...booking(h),type:'REPLACEMENT',originalLessonId:id,classSlotId:id==='qa-zoom-source'?'qa-fixed-slot':'qa-zoom-sibling-slot',originalProviderAccountKey:id==='qa-zoom-source'?'ZOOM_ACCOUNT_1':'ZOOM_ACCOUNT_2',originalMeetingId:'5151'});
const slots = async h => (await h.exec(`SELECT ws.*,pm.provider_account_key FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id WHERE ws.class_id='qa-fixed' ORDER BY ws.id`)).results.map(row=>({id:row.id,startDate:String(row.start_date).slice(0,10),startTime:row.start_time,endTime:row.end_time,platformType:'ZOOM',providerAccountKey:row.provider_account_key,assignmentMode:row.assignment_mode,teacherIds:row.assignment_mode==='FIXED'?['qa-junwei']:[],status:'ACTIVE'}));
const edit = async (h,name) => h.call('ngck','app',{action:'edit_class',classId:'qa-fixed',name,subject:'Math',teacherIds:['qa-junwei','qa-ngck'],startDate:h.today,startTime:'09:00',endTime:'10:00',calendarSyncEnabled:false,weeklySlots:await slots(h)});

for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} saved Zoom ON/OFF controls direct requests, old sessions, Teacher View and bootstrap without changing Class access`,async t=>{
  const h=await zoomRepairFixture(t,postgres),view=await h.teacherView('ngck');
  for(const enabled of [false,true,false]) {
    const saved=await h.updateTeacher(enabled);
    await h.drain();
    assert.ok(h.notices.some(event=>event.account==='qa-ngck'&&event.scopes.includes('app')&&event.scopes.includes('zoom')));
    assert.equal(h.notices.some(event=>event.account==='qa-outsider'),false);
    assert.equal(saved.status,200);
    for(const cookie of [h.cookies.ngck,view]) {
      assert.equal((await h.call('ngck','app',undefined,cookie)).body.user.zoomSchedulingEnabled,enabled);
      assert.equal((await h.call('ngck','zoom-schedule',undefined,cookie)).status,enabled?200:403);
      // Import is for the Main Admin only, whatever the Teacher's Zoom setting.
      assert.equal((await h.call('ngck','zoom-import',undefined,cookie)).status,403);
      const requestBody={...booking(h),...(cookie===view?{startTime:'17:00',endTime:'18:00'}:{})};
      const response=await h.call('ngck','zoom-schedule',requestBody,cookie);
      assert.equal(response.status,enabled?201:403);
      if(enabled)assert.equal(response.body.status,'PENDING');
      const imported={action:'add_class',name:'Blocked import',subject:'Math',startDate:h.date,importSource:{providerAccountKey:'ZOOM_ACCOUNT_1',meetingId:'9999'},weeklySlots:[{id:crypto.randomUUID(),startDate:h.date,startTime:'14:00',endTime:'15:00',assignmentMode:'TEAM',teacherIds:[],platformType:'ZOOM',providerAccountKey:'ZOOM_ACCOUNT_1',status:'ACTIVE'}]};
      assert.equal((await h.call('ngck','app',imported,cookie)).status,403);
      assert.equal((await h.call('ngck','zoom-import',{action:'ignore',meetingId:'9999',providerAccountKey:'ZOOM_ACCOUNT_1'},cookie)).status,403);
    }
    const app=await h.call('ngck','app');assert.ok(app.body.classes.some(row=>row.id==='qa-fixed'));assert.ok(app.body.classes.some(row=>row.id==='qa-team'));
    assert.equal((await h.call('qa-admin','zoom-schedule')).status,200);
  }
  assert.equal((await h.call('qa-outsider','zoom-schedule',booking(h))).status,403);
  const me=await h.auth.getUser(h.request('ngck','/api/auth/me'));assert.equal(me.zoomSchedulingEnabled,false);
  const actor=await h.auth.getUser(new Request('https://qa.local/api/auth/me',{headers:{cookie:view}}));assert.equal(actor.role,'TEACHER');assert.equal(actor.actorRole,'MAIN_ADMIN');assert.equal(actor.zoomSchedulingEnabled,false);
});

for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_4'])test(`Import review rename on ${account} updates the reused meeting (name and schedule), retains Class on failure and retries identically`,async t=>{
  const h=await zoomRepairFixture(t),meetingId='9191';
  h.meetings.set(`${account}:${meetingId}`,{...structuredClone(h.meetings.get("ZOOM_ACCOUNT_1:5151")),id:Number(meetingId),topic:'Imported old name',start_time:`${h.date}T18:00:00+08:00`,occurrences:[],recurrence:{type:2,repeat_interval:1,weekly_days:[h.date,...(account==='ZOOM_ACCOUNT_4'?[h.deps.addDays(h.date,2)]:[])].map(date=>new Date(date+'T00:00:00Z').getUTCDay()+1).join(',')}});
  const draft=constructZoomClassPrefill({providerAccountKey:account,meetingId,hostId:'qa-host',topic:'Imported old name',detectedSubject:'Math',weeklySchedules:[{weekday:0,startDate:h.date,startTime:'18:00',endTime:'19:00'},...(account==='ZOOM_ACCOUNT_4'?[{weekday:2,startDate:h.deps.addDays(h.date,2),startTime:'18:00',endTime:'19:00'}]:[])]},()=>crypto.randomUUID());
  draft.name='Reviewed new name';draft.teacherIds=['qa-junwei','qa-ngck'];draft.weeklySlots.forEach(slot=>{slot.teacherIds=['qa-ngck'];});
  const body={action:'add_class',...draft,startDate:h.date,calendarSyncEnabled:false};
  const recurrence=structuredClone(h.meetings.get(`${account}:${meetingId}`).recurrence);
  h.fail(call=>call.account===account&&call.method==='PATCH');
  const saved=await h.call('qa-admin','app',body);assert.equal(saved.status,201);assert.equal(saved.body.classSaved,true);assert.equal(saved.body.zoomSync,'FAILED');assert.match(classSaveNotice(saved.body),/Class saved.*Zoom sync failed/);
  const identities=await h.identity();
  h.fail(null);const retried=await h.call('qa-admin','app',body);assert.equal(retried.status,200);assert.equal(retried.body.retried,true);assert.equal(retried.body.zoomSync,'MATCHED');
  assert.deepEqual(await h.identity(),identities);
  // QA 2026-12-24: a weekly Import is scheduled from its rows on the same
  // meeting (same weekdays here); it is never a new meeting.
  assert.equal(h.meetings.get(`${account}:${meetingId}`).topic,'Reviewed new name · Math');const days=value=>String(value).split(',').map(Number).sort().join();assert.equal(days(h.meetings.get(`${account}:${meetingId}`).recurrence.weekly_days),days(recurrence.weekly_days));
  assert.equal(h.calls.filter(call=>call.method==='POST').length,0);
  const patches=h.calls.filter(call=>call.method==='PATCH');assert.ok(patches.every(call=>call.account===account&&call.path.endsWith('/9191')));
  const scheduled=structuredClone(h.meetings.get(`${account}:${meetingId}`).recurrence);
  const before=h.calls.length;assert.equal((await h.call('qa-admin','app',body)).body.zoomSync,'MATCHED');assert.equal(h.calls.length,before);
  assert.equal((await h.call('qa-admin','app',{...body,importSource:{...body.importSource,meetingId:'9292'}})).status,409);
  assert.equal((await h.call('qa-admin','app',{...body,importSource:{...body.importSource,providerAccountKey:account==='ZOOM_ACCOUNT_1'?'ZOOM_ACCOUNT_4':'ZOOM_ACCOUNT_1'}})).status,400);
  const renamed=await h.call('ngck','app',{...body,action:'edit_class',classId:saved.body.id,name:'Imported multi-slot rename'});
  assert.equal(renamed.status,200);assert.deepEqual(renamed.body.changedZoomSlotIds,[]);
  assert.equal((await h.call('ngck','app',{action:'sync_saved_class_zoom',classId:saved.body.id,changedZoomSlotIds:[]})).body.zoomSync,'MATCHED');
  assert.equal(h.meetings.get(`${account}:${meetingId}`).topic,'Imported multi-slot rename · Math');
  assert.deepEqual(h.meetings.get(`${account}:${meetingId}`).recurrence,scheduled);assert.deepEqual(await h.identity(),identities);
  assert.equal(h.calls.filter(call=>call.method==='POST'||call.method==='DELETE').length,0);

});

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} Edit Class name-only save updates exact slots on both accounts, failed names retry without another edit`,async t=>{
  const h=await zoomRepairFixture(t,postgres),identity=await h.identity();
  const original=[...h.meetings].map(([key,row])=>[key,structuredClone(row.recurrence)]);
  h.fail(call=>call.account==='ZOOM_ACCOUNT_2'&&call.method==='PATCH');
  const saved=await edit(h,'Renamed shared Class');assert.equal(saved.status,200);assert.equal(saved.body.classSaved,true);assert.deepEqual(saved.body.changedZoomSlotIds,[]);
  const completed=await completeSavedClassZoomSync(saved.body,async body=>{const response=await h.call('ngck','app',body);return response.body;});
  assert.equal(completed.zoomSync,'FAILED');assert.match(classSaveNotice(completed),/Class saved.*Zoom sync failed/);
  assert.equal(h.meetings.get('ZOOM_ACCOUNT_1:5151').topic,'Renamed shared Class · Math');assert.equal(h.meetings.get('ZOOM_ACCOUNT_2:5151').topic,'QA Zoom · Math');
  const pending=(await h.call('ngck','app')).body.slotProviderMappings.find(row=>row.slot_id==='qa-zoom-sibling-slot');assert.equal(pending.zoom_topic_snapshot,'QA Zoom · Math');
  h.fail(null);const start=h.calls.length;
  const savedAgain=await edit(h,'Renamed shared Class');assert.equal(savedAgain.status,200);assert.deepEqual(savedAgain.body.changedZoomSlotIds,[]);
  assert.equal((await h.call('ngck','app',{action:'sync_saved_class_zoom',classId:'qa-fixed',changedZoomSlotIds:[]})).body.zoomSync,'MATCHED');
  assert.deepEqual(h.calls.slice(start).filter(call=>call.method==='PATCH').map(call=>call.account),['ZOOM_ACCOUNT_2']);
  assert.equal(h.meetings.get('ZOOM_ACCOUNT_2:5151').topic,'Renamed shared Class · Math');assert.deepEqual(await h.identity(),identity);
  for(const [key,value]of original)assert.deepEqual(h.meetings.get(key).recurrence,value);
  const before=h.calls.length;assert.equal((await h.call('ngck','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'})).body.zoomSync,'MATCHED');assert.equal(h.calls.length,before);
  assert.ok(h.calls.filter(call=>call.method==='PATCH').every(call=>Object.keys(call.body).join()==='topic'));assert.equal(h.calls.filter(call=>call.method==='POST'||call.method==='DELETE').length,0);
});

test('name verification failure keeps the saved snapshot pending and retries the same meeting',async t=>{
  const h=await zoomRepairFixture(t);h.fail(call=>call.method==='GET'&&call.account==='ZOOM_ACCOUNT_1');
  await h.exec("UPDATE classes SET name='Verify failure' WHERE id='qa-fixed'");
  assert.equal((await h.sync.reconcileZoomClassSlots('qa-fixed','qa-ngck',[])).status,'FAILED');
  assert.equal((await h.exec("SELECT zoom_topic_snapshot FROM zoom_class_mappings WHERE provider_account_key='ZOOM_ACCOUNT_1'")).results[0].zoom_topic_snapshot,'QA Zoom · Math');
  h.fail(null);assert.equal((await h.call('ngck','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'})).body.zoomSync,'MATCHED');
});

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} Replacement keeps exact original and stable slot through Teacher request/Admin approval on both accounts`,async t=>{
  const h=await zoomRepairFixture(t,postgres);
  const sources=(await h.call('ngck','zoom-schedule')).body.replacementSourceLessons;
  for(const [id,account,slot]of [['qa-zoom-source','ZOOM_ACCOUNT_1','qa-fixed-slot'],['qa-zoom-sibling','ZOOM_ACCOUNT_2','qa-zoom-sibling-slot']]) {
    const source=sources.find(row=>row.id===id);assert.equal(source.original_provider_account_key,account);assert.equal(source.class_slot_id,slot);
  }
  const body=replacement(h);assert.equal((await h.call('ngck','zoom-schedule',{...body,teacherId:''})).status,403);
  // A Zoom Slot Request may target a non-Zoom Class, but a source that belongs to another Class is still refused (no request saved).
  for(const forged of [{classSlotId:'qa-fixed-slot'},{originalProviderAccountKey:'ZOOM_ACCOUNT_1'},{originalMeetingId:'9999'},{classId:'qa-team'}]) assert.equal((await h.call('ngck','zoom-schedule',{...body,bookingId:crypto.randomUUID(),...forged})).status,409);
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM zoom_booking_requests')).results[0].n,0);
  assert.equal((await h.call('qa-outsider','zoom-schedule',body)).status,403);
  const before=h.calls.length,request=await h.call('ngck','zoom-schedule',body);assert.equal(request.status,201);assert.equal(request.body.status,'PENDING');assert.equal(h.calls.length,before);
  assert.equal((await h.call('ngck','zoom-schedule',{...body})).body.retried,true);
  const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:body.bookingId,providerAccountKey:'ZOOM_ACCOUNT_2'});assert.equal(approved.status,200);
  const lesson=(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[approved.body.lessonId])).results[0];assert.equal(lesson.type,'REPLACEMENT');assert.equal(lesson.teacher_id,'qa-ngck');assert.equal(lesson.class_slot_id,'qa-zoom-sibling-slot');assert.equal(lesson.replaces_lesson_id,'qa-zoom-sibling');
  assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='qa-zoom-source'")).results[0].status,'ACTIVE');
  assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='qa-zoom-sibling'")).results[0].status,'REPLACED');
  assert.equal(h.calls.filter(call=>call.method==='POST').length,0);assert.equal(h.calls.filter(call=>call.method==='DELETE').length,0);const patch=h.calls.filter(call=>call.method==='PATCH');assert.equal(patch.length,1);assert.equal(patch[0].account,'ZOOM_ACCOUNT_2');assert.equal(patch[0].query,'?occurrence_id=ZOOM_ACCOUNT_2-occ');
});

for(const state of ['OPEN','CLOSED','CANCELLED','mapping-account','mapping-meeting','slot-archived'])test(`Replacement submit/approval rejects stale ${state} source before provider writes`,async t=>{
  const h=await zoomRepairFixture(t),body=replacement(h);assert.equal((await h.call('ngck','zoom-schedule',body)).status,201);
  if(['OPEN','CLOSED'].includes(state))await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,expires_at)VALUES('qa-lock','qa-zoom-sibling','qa-fixed','qa-ngck','qa-hash','qa-code',?,?)",[state,new Date(Date.now()+86400000).toISOString()]);
  else if(state==='CANCELLED')await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-zoom-sibling'");
  else if(state==='mapping-account')await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1',external_resource_id='9999' WHERE slot_id='qa-zoom-sibling-slot'");
  else if(state==='mapping-meeting')await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='9999' WHERE slot_id='qa-zoom-sibling-slot'");
  else await h.exec("UPDATE class_weekly_slots SET status='DISABLED' WHERE id='qa-zoom-sibling-slot'");
  assert.equal((await h.call('ngck','zoom-schedule',{...body,bookingId:crypto.randomUUID()})).status,409);
  assert.equal((await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:body.bookingId,providerAccountKey:'ZOOM_ACCOUNT_2'})).status,409);
  assert.equal(h.calls.filter(call=>call.method==='POST').length,0);
});
