import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveClassLifecycle} from '../lib/class-lifecycle-client.mjs';
import {futureRegularDates,currentMalaysiaDate} from '../lib/regular-lesson-dates.mjs';
import {zoomRestoreFixture,FakeZoomError} from './support/zoom-restore-runtime.mjs';
const archive=h=>h.call({action:'remove_class',classId:'qa-class'});
const restore=(h,user)=>h.call({action:'restore_class',classId:'qa-class'},user);
const linked=h=>h.sqlite.prepare("SELECT provider_account_key,zoom_meeting_id,class_slot_id,zoom_host_id FROM zoom_class_mappings WHERE disposition='LINKED' ORDER BY class_slot_id").all();
const slots=h=>h.sqlite.prepare("SELECT slot_id,provider_account_key,external_resource_id,status FROM class_slot_provider_mappings ORDER BY slot_id").all();
function secondSlot(h){h.sqlite.exec("UPDATE class_weekly_slots SET platform_type='ZOOM',weekday=0,start_date='2026-10-04',start_time='12:00',end_time='13:00',status='ACTIVE' WHERE id='qa-sibling-slot';INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('qa-second-zoom','qa-sibling-slot','ZOOM','ZOOM_ACCOUNT_2','101','ACTIVE');INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition,reconciliation_state)VALUES('ZOOM_ACCOUNT_2','101','qa-class','qa-sibling-slot','synthetic-host','LINKED','MATCHED')");const other=structuredClone(h.meetings.get(h.resource('ZOOM_ACCOUNT_1',101)));other.occurrences=other.occurrences.map(row=>({...row,start_time:row.start_time.replace('T02:','T04:')}));h.meetings.set(h.resource('ZOOM_ACCOUNT_2',101),other);}
const status=h=>h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status;
test('imported Class restores fresh even when old series is still accessible; identity, roster and history are retained',async t=>{
 const h=zoomRestoreFixture(t),enrolments=h.sqlite.prepare('SELECT * FROM enrolments').all(),history=h.sqlite.prepare('SELECT * FROM attendance_records').all(),notes=h.sqlite.prepare('SELECT * FROM attendance_sessions').all();
 assert.equal((await archive(h)).status,200);assert.ok(h.meetings.has(h.resource('ZOOM_ACCOUNT_1',101)));h.calls.length=0;
 assert.equal((await restore(h)).status,200);const identity=linked(h)[0];assert.notEqual(identity.zoom_meeting_id,'101');assert.equal(identity.provider_account_key,'ZOOM_ACCOUNT_1');assert.equal(slots(h)[0].external_resource_id,identity.zoom_meeting_id);assert.ok(!h.calls.some(row=>row.method==='GET'&&row.id===101));
 assert.equal(h.meetings.get(h.resource(identity.provider_account_key,identity.zoom_meeting_id)).type,8);assert.deepEqual(h.sqlite.prepare('SELECT * FROM enrolments').all(),enrolments);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').all(),history);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_sessions').all(),notes);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM classes').get().n,1);
});
test('BrightPath-created recurring Class also gets a new identity on Restore',async t=>{
 const h=zoomRestoreFixture(t);h.sqlite.exec("DELETE FROM zoom_class_mappings;UPDATE class_slot_provider_mappings SET external_resource_id=NULL");
 assert.equal((await h.sync.reconcileZoomClassSlots('qa-class',h.admin.id)).status,'MATCHED');const old=linked(h)[0].zoom_meeting_id;assert.notEqual(old,'101');
 assert.equal((await archive(h)).status,200);h.calls.length=0;assert.equal((await restore(h)).status,200);assert.notEqual(linked(h)[0].zoom_meeting_id,old);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);assert.ok(!h.calls.some(row=>row.method==='GET'&&String(row.id)===old));assert.ok(h.meetings.has(h.resource('ZOOM_ACCOUNT_1',101)));
});
test('two-slot provider partial failure publishes no local mapping, and retry creates no duplicate in either account',async t=>{
 const h=zoomRestoreFixture(t);secondSlot(h);await archive(h);const before=linked(h),beforeSlots=slots(h);h.fail=row=>row.method==='TOKEN'&&row.account==='ZOOM_ACCOUNT_2'?new FakeZoomError(403,200):null;
 const failed=await restore(h);assert.equal(failed.status,502);assert.equal(status(h),'ARCHIVED');assert.deepEqual(linked(h),before);assert.deepEqual(slots(h),beforeSlots);assert.equal(failed.body.zoomFailures[0].providerStatus,403);
 h.fail=null;assert.equal((await restore(h)).status,200);assert.equal(status(h),'ACTIVE');assert.equal(h.calls.filter(row=>row.method==='CREATE'&&row.account==='ZOOM_ACCOUNT_1').length,1);assert.equal(h.calls.filter(row=>row.method==='CREATE'&&row.account==='ZOOM_ACCOUNT_2').length,1);
 for(const row of linked(h)){assert.notEqual(row.zoom_meeting_id,'101');const pm=slots(h).find(slot=>slot.slot_id===row.class_slot_id);assert.equal(pm.provider_account_key,row.provider_account_key);assert.equal(pm.external_resource_id,row.zoom_meeting_id);const meeting=h.meetings.get(h.resource(row.provider_account_key,row.zoom_meeting_id));assert.equal(meeting.timezone,'Asia/Kuala_Lumpur');assert.equal(meeting.host_id,'synthetic-host');assert.ok(meeting.occurrences[0].start_time.includes(row.class_slot_id==='qa-slot'?'T02:':'T04:'));}
});
for(const code of [403,503])test(`new Zoom creation rejects ${code}: archived, no local publication or old reuse`,async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const before=linked(h);h.fail=row=>row.method==='CREATE'?new FakeZoomError(code):null;assert.equal((await restore(h)).status,502);assert.equal(status(h),'ARCHIVED');assert.deepEqual(linked(h),before);assert.equal(h.meetings.size,1);
});
test('local final save rollback retains verified provider receipt; safe retry publishes the same meeting',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const before=linked(h),beforeSlots=slots(h);h.sqlite.exec("CREATE TRIGGER synthetic_publish_failure BEFORE UPDATE OF status ON classes WHEN NEW.status='ACTIVE' BEGIN SELECT RAISE(ABORT,'synthetic publication failure');END");
 const failed=await restore(h);assert.equal(failed.status,503);assert.equal(failed.body.code,'ZOOM_RESTORE_SAVE_FAILED');assert.equal(status(h),'ARCHIVED');assert.deepEqual(linked(h),before);assert.deepEqual(slots(h),beforeSlots);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);
 h.sqlite.exec('DROP TRIGGER synthetic_publish_failure');assert.equal((await restore(h)).status,200);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);
});
test('provider POST response loss reconciles marker, never repeats creation',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);h.loseCreate=true;assert.equal((await restore(h)).status,502);assert.equal(status(h),'ARCHIVED');assert.equal((await restore(h)).status,200);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);assert.ok(h.calls.some(row=>row.method==='LIST'));
});
test('lost atomic COMMIT response is authoritatively confirmed with the saved mappings',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const original=h.db.batch;let lost=false;h.db.batch=async statements=>{const result=await original(statements);if(!lost&&status(h)==='ACTIVE'){lost=true;throw new Error('Synthetic lost COMMIT response');}return result;};assert.equal((await restore(h)).status,200);assert.equal(lost,true);assert.equal((await restore(h)).status,200);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);
});
test('Archive→Restore→Archive→Restore creates one fresh series per independent cycle',async t=>{
 const h=zoomRestoreFixture(t),identities=['101'];for(let cycle=0;cycle<2;cycle++){assert.equal((await archive(h)).status,200);assert.equal((await restore(h)).status,200);identities.push(linked(h)[0].zoom_meeting_id);assert.equal((await restore(h)).status,200);}assert.equal(new Set(identities).size,3);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,2);assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='ZOOM_RESTORE_PROVIDER' AND entity_type='CLASS'").get().n,2);
});
test('concurrent Restore requests create at most one meeting and converge safely',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);h.delay=2;const replies=await Promise.all([restore(h),restore(h)]);assert.ok(replies.some(row=>row.status===200));assert.equal((await restore(h)).status,200);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);
});
test('permissions, changed account/slot and missing saved host block new meetings',async t=>{
 const unauthorized=zoomRestoreFixture(t);await archive(unauthorized);assert.notEqual((await restore(unauthorized,unauthorized.teacher('outsider'))).status,200);assert.equal(unauthorized.calls.filter(row=>row.method==='CREATE').length,0);
 for(const change of ["UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_2'","UPDATE zoom_class_mappings SET zoom_host_id='unavailable-synthetic-host'"]){const h=zoomRestoreFixture(t);await archive(h);h.sqlite.exec(change);assert.notEqual((await restore(h)).status,200);assert.equal(status(h),'ARCHIVED');assert.equal(h.calls.filter(row=>row.method==='CREATE').length,0);}
});
test('slot changes just before local publication fail the atomic guard without publishing partial state',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const before=linked(h),original=h.db.batch;h.db.batch=async statements=>{h.sqlite.exec("UPDATE class_weekly_slots SET start_time='12:00' WHERE id='qa-slot'");return original(statements);};const failed=await restore(h);assert.equal(failed.status,503);assert.equal(status(h),'ARCHIVED');assert.deepEqual(linked(h),before);
});

test('shared imported series is rebuilt separately for every explicitly mapped Weekly Slot',async t=>{
 const h=zoomRestoreFixture(t);secondSlot(h);h.sqlite.exec("DELETE FROM zoom_class_mappings WHERE class_slot_id='qa-sibling-slot';UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1' WHERE slot_id='qa-sibling-slot'");
 await archive(h);assert.equal((await restore(h)).status,200);assert.equal(linked(h).length,2);assert.equal(new Set(linked(h).map(row=>row.zoom_meeting_id)).size,2);assert.ok(linked(h).every(row=>row.provider_account_key==='ZOOM_ACCOUNT_1'&&row.zoom_meeting_id!=='101'));assert.equal(h.calls.filter(row=>row.method==='CREATE').length,2);
});
test('nullable slot start_date inherits the saved Class schedule without bypassing the guard',async t=>{
 const h=zoomRestoreFixture(t);h.sqlite.exec("UPDATE class_weekly_slots SET start_date=NULL WHERE id='qa-slot'");await archive(h);assert.equal((await restore(h)).status,200);assert.equal(status(h),'ACTIVE');assert.notEqual(linked(h)[0].zoom_meeting_id,'101');
});

test('late Archive from an earlier generation cannot archive a newly restored Class or cancel its new meeting',async t=>{
 const h=zoomRestoreFixture(t),original=h.db.batch;let intervene=true;
 h.db.batch=async statements=>{
  if(intervene&&statements.length===4){intervene=false;assert.equal((await archive(h)).status,200);assert.equal((await restore(h)).status,200);}
  return original(statements);
 };
 const stale=await archive(h);assert.equal(stale.status,409);assert.equal(stale.body.code,'ZOOM_ARCHIVE_STATE_CHANGED');assert.equal(status(h),'ACTIVE');const row=linked(h)[0];assert.notEqual(row.zoom_meeting_id,'101');assert.ok(h.meetings.has(h.resource(row.provider_account_key,row.zoom_meeting_id)));assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);
});

test('published provider progress cannot activate an edited Class with a stale topic or schedule',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);h.sqlite.exec("CREATE TRIGGER fail_save BEFORE UPDATE OF status ON classes WHEN NEW.status='ACTIVE' BEGIN SELECT RAISE(ABORT,'synthetic save');END");assert.equal((await restore(h)).status,503);h.sqlite.exec("DROP TRIGGER fail_save;UPDATE classes SET name='Edited synthetic Class' WHERE id='qa-class'");const retry=await restore(h);assert.equal(retry.status,502);assert.equal(status(h),'ARCHIVED');assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);
});
test('an uncertain pre-cycle Class receipt is adopted without duplicate POST and preserved across the next archive cycle',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const row=h.sqlite.prepare("SELECT name,subject FROM classes WHERE id='qa-class'").get(),date=futureRegularDates({weekly_day:0,start_date:'2026-10-04'},currentMalaysiaDate(),8)[0];h.loseCreate=true;
 await assert.rejects(h.restored.createFreshZoomRestoreMeeting({key:'zoom-restored-series:qa-class:qa-slot',entityId:'qa-class',entityType:'CLASS',classId:'qa-class',actorId:h.admin.id,providerAccountKey:'ZOOM_ACCOUNT_1',oldMeetingId:'101',oldHostId:'synthetic-host',input:{topic:`${row.name} · ${row.subject}`,startTime:`${date}T10:00:00`,duration:60,timezone:'Asia/Kuala_Lumpur',recurrence:{type:2,repeatInterval:1,weeklyDays:'1',endTimes:50}},guard:async()=>true}),/lost/);
 const original=h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE id='zoom-restored-series:qa-class:qa-slot'").get();assert.equal((await restore(h)).status,200);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);assert.deepEqual(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE id='zoom-restored-series:qa-class:qa-slot'").get(),original);
 for(let cycle=0;cycle<2;cycle++){await archive(h);assert.equal((await restore(h)).status,200);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,cycle+2);assert.deepEqual(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE id='zoom-restored-series:qa-class:qa-slot'").get(),original);}
});
test('Class-restored one-off uses the current saved Class name and retains the recorded host',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();assert.equal((await h.restore()).status,200);await archive(h);h.sqlite.exec("UPDATE classes SET name='Renamed synthetic Class' WHERE id='qa-class'");assert.equal((await restore(h)).status,200);
 const projected=(await h.restored.restoredZoomLessonProjection([h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").get()]))[0];const meeting=h.meetings.get(h.resource(projected.provider_account_key,projected.zoom_meeting_id));assert.equal(meeting.topic,'Renamed synthetic Class · Regular Lesson');assert.equal(meeting.host_id,'synthetic-host');assert.equal(meeting.start_time,'2026-10-18T02:00:00.000Z');
});

test('provider reusing one new identity for two slots cannot activate or merge the Class mappings',async t=>{
 const h=zoomRestoreFixture(t);secondSlot(h);h.sqlite.exec("DELETE FROM zoom_class_mappings WHERE class_slot_id='qa-sibling-slot';UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1' WHERE slot_id='qa-sibling-slot'");await archive(h);const before=linked(h),beforeSlots=slots(h);let creates=0;h.fail=row=>{if(row.method==='CREATE'&&++creates===2)h.next=1000;return null;};const r=await restore(h);assert.equal(r.status,503);assert.equal(status(h),'ARCHIVED');assert.deepEqual(linked(h),before);assert.deepEqual(slots(h),beforeSlots);
});

test('actual lifecycle client can retry known local rollback without repeating Zoom creation',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);h.sqlite.exec("CREATE TRIGGER fail_ui_publication BEFORE UPDATE OF status ON classes WHEN NEW.status='ACTIVE' BEGIN SELECT RAISE(ABORT,'synthetic UI save failure');END");const data=new Map(),storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},actions=[];
 const request=async(_,init)=>{const body=JSON.parse(init.body);actions.push(body.action);const r=await h.call(body);if(r.status>=400)throw Object.assign(new Error(r.body.error),{status:r.status,data:r.body});return r.body;};const payload={action:'restore_class',classId:'qa-class'};
 await assert.rejects(resolveClassLifecycle(request,payload,{accountId:h.admin.id,storage}),error=>error.data.classMutationCommitted===false&&error.data.code==='ZOOM_RESTORE_SAVE_FAILED');assert.equal(status(h),'ARCHIVED');assert.equal(data.size,0);
 h.sqlite.exec('DROP TRIGGER fail_ui_publication');assert.equal((await resolveClassLifecycle(request,payload,{accountId:h.admin.id,storage})).restored,true);assert.deepEqual(actions,['restore_class','restore_class']);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);
});

test('new series occurrence duration must match the saved slot, not only its parent meeting',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const before=linked(h);h.fail=row=>{if(row.method==='GET'&&row.id!==101){const meeting=h.meetings.get(h.resource(row.account,row.id));if(meeting?.occurrences?.length)meeting.occurrences[0].duration=90;}return null;};const result=await restore(h);assert.equal(result.status,502);assert.equal(status(h),'ARCHIVED');assert.deepEqual(linked(h),before);assert.equal(h.calls.filter(row=>row.method==='CREATE').length,1);
});

test('eight shared-source Weekly Slots publish separately within the D1 parameter limit',async t=>{
 const h=zoomRestoreFixture(t);for(let i=1;i<8;i++){const hour=10+i;h.sqlite.prepare("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,status,platform_type) VALUES(?,'qa-class',0,'2026-10-04',?,?,'ACTIVE','ZOOM')").run(`synthetic-slot-${i}`,`${hour}:00`,`${hour+1}:00`);h.sqlite.prepare("INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status) VALUES(?,?,'ZOOM','ZOOM_ACCOUNT_1','101','ACTIVE')").run(`synthetic-pm-${i}`,`synthetic-slot-${i}`);}
 const prepare=h.db.prepare;h.db.prepare=sql=>{const statement=prepare(sql),bind=statement.bind;statement.bind=(...values)=>{assert.ok(values.length<=100,'D1 binding limit');return bind.apply(statement,values);};return statement;};assert.equal((await archive(h)).status,200);assert.equal((await restore(h)).status,200);assert.equal(linked(h).length,8);assert.equal(new Set(linked(h).map(row=>row.zoom_meeting_id)).size,8);
});
