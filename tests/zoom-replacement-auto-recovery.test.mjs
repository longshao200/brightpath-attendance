import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRestoreFixture,FakeZoomError} from './support/zoom-restore-runtime.mjs';
const row=(h,id)=>h.sqlite.prepare('SELECT * FROM lesson_instances WHERE id=?').get(id);
const deletes=h=>h.calls.filter(c=>c.method==='DELETE'&&c.id===202).length;
const creations=h=>h.calls.filter(c=>c.method==='CREATE').length;
const ledger=(h,id='synthetic-regular')=>JSON.parse(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE id=?").get(`zoom-restored-provider:${id}`).metadata);

test('two confirmed phases restore exact source with fresh account/host/link, retain Replacement history and siblings/notes',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();const sibling=row(h,'qa-sibling'),history=h.sqlite.prepare('SELECT * FROM attendance_sessions').all(),records=h.sqlite.prepare('SELECT * FROM attendance_records').all(),mappings=h.sqlite.prepare('SELECT * FROM zoom_class_mappings').all();
 const r=await h.cancel('synthetic-replacement');assert.equal(r.status,200);assert.equal(r.body.cancellationStatus,'CANCELLED');assert.equal(r.body.originalRestoreStatus,'RESTORED');assert.equal(r.body.partialSuccess,false);assert.equal(row(h,'synthetic-regular').status,'ACTIVE');assert.equal(row(h,'synthetic-replacement').status,'CANCELLED');assert.equal(row(h,'synthetic-replacement').replaces_lesson_id,'synthetic-regular');
 const meeting=r.body.reactivatedOccurrence;assert.notEqual(meeting.zoom_meeting_id,'101');assert.equal(meeting.provider_account_key,'ZOOM_ACCOUNT_1');assert.equal(meeting.zoom_host_id,'synthetic-host');assert.match(meeting.zoom_join_url,/https:\/\/zoom.us\/j\//);assert.equal(ledger(h).replacementRecoveryId,r.body.sourceRecoveryOperationId);assert.equal(ledger(h).phase,'VERIFIED');assert.equal(deletes(h),1);assert.equal(creations(h),1);
 assert.deepEqual(row(h,'qa-sibling'),sibling);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_sessions').all(),history);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').all(),records);assert.deepEqual(h.sqlite.prepare('SELECT * FROM zoom_class_mappings').all(),mappings);
 for(let i=0;i<3;i++){const retry=await h.cancel('synthetic-replacement');assert.equal(retry.body.originalRestoreStatus,'RESTORED');assert.equal(retry.body.sourceRecoveryOperationId,r.body.sourceRecoveryOperationId);}assert.equal(deletes(h),1);assert.equal(creations(h),1);
});

for(const failure of ['reject','lost-create','verify-timeout'])test(`${failure}: confirmed Replacement cancellation survives source failure and safe retry`,async t=>{
 const h=zoomRestoreFixture(t);h.replacement();if(failure==='reject')h.fail=c=>c.method==='CREATE'?new FakeZoomError(403,200):null;if(failure==='lost-create')h.loseCreate=true;if(failure==='verify-timeout')h.fail=c=>c.method==='GET'&&c.id>=1000?new FakeZoomError(503):null;
 const first=await h.cancel('synthetic-replacement');assert.equal(first.status,200);assert.equal(first.body.cancellationStatus,'CANCELLED');assert.equal(first.body.partialSuccess,true);assert.ok(['BLOCKED','UNCONFIRMED'].includes(first.body.originalRestoreStatus));assert.match(first.body.originalRestoreWarning,/Replacement cancelled/);assert.equal(first.body.reactivatedOccurrence,null);assert.equal(row(h,'synthetic-replacement').status,'CANCELLED');assert.equal(row(h,'synthetic-regular').status,'REPLACED');
 const state=ledger(h);assert.equal(state.phase,failure==='reject'?'READY':failure==='lost-create'?'CREATING':'CREATED');const projected=(await h.restored.restoredZoomLessonProjection([row(h,'synthetic-regular')]))[0];assert.equal(projected.zoom_meeting_id,null);assert.equal(projected.zoom_join_url,null);
 h.fail=null;const retry=await h.cancel('synthetic-replacement');assert.equal(retry.body.originalRestoreStatus,'RESTORED');assert.equal(retry.body.sourceRecoveryOperationId,first.body.sourceRecoveryOperationId);assert.equal(deletes(h),1);assert.equal([...h.meetings.values()].filter(m=>m.type===2).length,1);assert.equal(creations(h),failure==='reject'?2:1);
});

test('lost cancellation response and concurrent cancellation requests reconcile one receipt and one source POST',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();h.loseDelete=true;h.delay=5;
 const results=await Promise.all([h.cancel('synthetic-replacement'),h.cancel('synthetic-replacement'),h.cancel('synthetic-replacement')]);assert.ok(results.some(r=>r.status===200));const retry=await h.cancel('synthetic-replacement');assert.equal(retry.body.originalRestoreStatus,'RESTORED');assert.equal(deletes(h),1);assert.equal(creations(h),1);
});

for(const mutation of ["INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,status)VALUES('source-lock','synthetic-regular','qa-class','OPEN')","INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,status)VALUES('source-lock','synthetic-regular','qa-class','CLOSED')","UPDATE class_weekly_slots SET status='ARCHIVED' WHERE id='qa-slot'","UPDATE lesson_instances SET lesson_date='2000-01-01' WHERE id='synthetic-regular'","UPDATE lesson_instances SET replaces_lesson_id='qa-sibling' WHERE id='synthetic-replacement'","INSERT INTO lesson_instances(id,class_id,type,status,replaces_lesson_id)VALUES('competing','qa-class','REPLACEMENT','ACTIVE','synthetic-regular')"])
test(`ineligible source remains protected after independently confirmed Replacement cancel: ${mutation.split(' ')[0]}`,async t=>{
 const h=zoomRestoreFixture(t);h.replacement();h.sqlite.exec(mutation);const original=row(h,'synthetic-regular'),sibling=row(h,'qa-sibling');const r=await h.cancel('synthetic-replacement');assert.equal(r.body.cancellationStatus,'CANCELLED');assert.notEqual(r.body.originalRestoreStatus,'RESTORED');assert.equal(row(h,'synthetic-replacement').status,'CANCELLED');assert.equal(creations(h),0);assert.deepEqual(row(h,'synthetic-regular'),original);assert.deepEqual(row(h,'qa-sibling'),sibling);
});

test('unconfirmed provider cancellation cannot activate local Replacement cancellation or start Regular creation',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();h.fail=c=>c.method==='DELETE'?new FakeZoomError(403,200):null;const r=await h.cancel('synthetic-replacement');assert.equal(r.status,502);assert.equal(r.body.originalRestoreStatus,'NOT_STARTED');assert.equal(row(h,'synthetic-replacement').status,'ACTIVE');assert.equal(row(h,'synthetic-regular').status,'REPLACED');assert.equal(creations(h),0);h.fail=null;assert.equal((await h.cancel('synthetic-replacement')).body.originalRestoreStatus,'RESTORED');
});

test('unauthorized Teacher cannot cancel or restore either phase; allowed saved team operates exact source',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();assert.equal((await h.cancel('synthetic-replacement',h.teacher('outsider'))).status,403);assert.equal(h.calls.length,0);assert.equal((await h.cancel('synthetic-replacement',h.teacher('bob'))).body.originalRestoreStatus,'RESTORED');
});

test('503 before provider DELETE is authoritatively read before a safe retry; no source creation before confirmation',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();h.fail=c=>c.method==='DELETE'?new FakeZoomError(503):null;assert.equal((await h.cancel('synthetic-replacement')).status,502);assert.equal(creations(h),0);h.fail=null;assert.equal((await h.cancel('synthetic-replacement')).status,502);assert.equal(creations(h),0);assert.equal((await h.cancel('synthetic-replacement')).body.originalRestoreStatus,'RESTORED');assert.equal(deletes(h),2);assert.equal(creations(h),1);
});
test('response loss after completed activation and a second linked Replacement use durable generations without reusing cancelled meeting',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();const first=await h.cancel('synthetic-replacement'),oldId=first.body.reactivatedOccurrence.zoom_meeting_id;assert.equal((await h.cancel('synthetic-replacement')).body.reactivatedOccurrence.zoom_meeting_id,oldId);assert.equal(creations(h),1);
 h.sqlite.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='synthetic-regular';INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id)VALUES('second-replacement','qa-class','qa-slot','alice','REPLACEMENT','ACTIVE','2026-10-20','14:00','15:00','synthetic-regular');INSERT INTO zoom_booking_requests(id,class_id,approved_lesson_id,lesson_type,lesson_date,start_time,end_time,provider_account_key,provider_meeting_id,provider_status,status,updated_at)VALUES('second-booking','qa-class','second-replacement','REPLACEMENT','2026-10-20','14:00','15:00','ZOOM_ACCOUNT_2','203','BOOKED','BOOKED',NULL)");h.meetings.set(h.resource('ZOOM_ACCOUNT_2',203),{id:203,type:2,host_id:'synthetic-host'});
 const r=await h.call({action:'cancel_lesson',classId:'qa-class',occurrenceId:'second-replacement',lessonDate:'2026-10-20'});assert.equal(r.body.originalRestoreStatus,'RESTORED');assert.notEqual(r.body.reactivatedOccurrence.zoom_meeting_id,oldId);assert.notEqual(r.body.sourceRecoveryOperationId,first.body.sourceRecoveryOperationId);assert.equal(h.meetings.has(h.resource('ZOOM_ACCOUNT_1',oldId)),false);assert.equal(row(h,'synthetic-replacement').status,'CANCELLED');assert.equal(creations(h),2);
});

test('past cancelled Zoom Replacement can retry its future source; non-Zoom past cancellation restriction stays unchanged',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();h.loseCreate=true;await h.cancel('synthetic-replacement');h.sqlite.exec("UPDATE lesson_instances SET lesson_date='2000-01-01' WHERE id='synthetic-replacement'");const body={action:'cancel_lesson',classId:'qa-class',occurrenceId:'synthetic-replacement',lessonDate:'2000-01-01'};
 assert.equal((await h.call(body)).body.originalRestoreStatus,'RESTORED');assert.equal(deletes(h),1);assert.equal(creations(h),1);
 h.sqlite.exec("UPDATE classes SET platform_type='OTHER';UPDATE class_weekly_slots SET platform_type='OTHER';DELETE FROM zoom_booking_requests");assert.equal((await h.call(body)).status,409);
});

test('provider reuse of a previously cancelled restored Regular identity cannot be marked successful',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();const r=await h.cancel('synthetic-replacement'),oldId=Number(r.body.reactivatedOccurrence.zoom_meeting_id);h.sqlite.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='synthetic-regular';INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id)VALUES('another-replacement','qa-class','qa-slot','alice','REPLACEMENT','ACTIVE','2026-10-20','14:00','15:00','synthetic-regular');INSERT INTO zoom_booking_requests(id,class_id,approved_lesson_id,lesson_type,lesson_date,start_time,end_time,provider_account_key,provider_meeting_id,provider_status,status,updated_at)VALUES('another-booking','qa-class','another-replacement','REPLACEMENT','2026-10-20','14:00','15:00','ZOOM_ACCOUNT_2','203','BOOKED','BOOKED',NULL)");h.meetings.set(h.resource('ZOOM_ACCOUNT_2',203),{id:203,type:2});h.next=oldId-1;
 const result=await h.call({action:'cancel_lesson',classId:'qa-class',occurrenceId:'another-replacement',lessonDate:'2026-10-20'});assert.equal(result.body.cancellationStatus,'CANCELLED');assert.equal(result.body.originalRestoreStatus,'UNCONFIRMED');assert.equal(row(h,'synthetic-regular').status,'REPLACED');assert.equal(result.body.reactivatedOccurrence,null);assert.equal(ledger(h).supersededMeetingId,String(oldId));
});

test('late activation database failure retains verified meeting and resumes local phase without cancelling or creating again',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();const prepare=h.db.prepare.bind(h.db);let fail=true;
 h.db.prepare=sql=>{const statement=prepare(sql);if(sql.includes("UPDATE lesson_instances SET status='ACTIVE',reason=NULL")){const run=statement.run.bind(statement);statement.run=async()=>{if(fail){fail=false;throw new Error('Synthetic activation failure');}return run();};}return statement;};
 const first=await h.cancel('synthetic-replacement');assert.equal(first.body.cancellationStatus,'CANCELLED');assert.equal(first.body.originalRestoreStatus,'UNCONFIRMED');assert.equal(first.body.partialSuccess,true);assert.equal(first.body.reactivatedOccurrence,null);assert.equal(row(h,'synthetic-regular').status,'REPLACED');assert.equal(ledger(h).phase,'VERIFIED');
 const retry=await h.cancel('synthetic-replacement');assert.equal(retry.body.originalRestoreStatus,'RESTORED');assert.equal(retry.body.sourceRecoveryOperationId,first.body.sourceRecoveryOperationId);assert.equal(deletes(h),1);assert.equal(creations(h),1);
});

test('lost DELETE followed by verification503 resumes authority check after refresh without another DELETE',async t=>{
 const h=zoomRestoreFixture(t);h.replacement();h.loseDelete=true;h.fail=c=>c.method==='GET'&&c.id===202?new FakeZoomError(503):null;const first=await h.cancel('synthetic-replacement');assert.equal(first.body.cancellationStatus,'UNCONFIRMED');assert.equal(first.body.originalRestoreStatus,'NOT_STARTED');assert.equal(row(h,'synthetic-replacement').status,'ACTIVE');assert.equal(creations(h),0);
 h.fail=null;assert.equal((await h.cancel('synthetic-replacement')).body.originalRestoreStatus,'RESTORED');assert.equal(deletes(h),1);assert.equal(creations(h),1);
});
