import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {v2Fixture,attachNativePostgres} from './support/zoom-restore-v2-runtime.mjs';
import {FakeZoomError} from './support/zoom-restore-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import * as permissions from '../lib/zoom-schedule-permissions.mjs';
const scheduleSource=(await readFile(new URL('../app/api/zoom-schedule/route.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const creates=h=>h.calls.filter(call=>call.method==='CREATE');
async function prepare(t,postgres,options={},bookingState){
 const h=await v2Fixture(t,options);
 if(bookingState){h.replacement();h.sqlite.prepare("UPDATE lesson_instances SET original_occurrence_date='2026-10-18' WHERE id='synthetic-replacement'").run();
  if(bookingState==='pending-linked')h.sqlite.exec("UPDATE zoom_booking_requests SET status='PENDING' WHERE id='synthetic-booking'");
  if(bookingState==='cancelled'){h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='synthetic-replacement';UPDATE zoom_booking_requests SET status='CANCELLED',provider_status='CANCELLED' WHERE id='synthetic-booking'");h.meetings.delete(h.resource('ZOOM_ACCOUNT_2',202));}
 }
 if(postgres)await attachNativePostgres(t,h);else{
  h.read=async(sql,values=[])=>h.sqlite.prepare(sql).all(...values);
  h.exec=async(sql,values=[])=>h.sqlite.prepare(sql).run(...values);
 }
 h.target=async()=>(await h.read("SELECT * FROM lesson_instances WHERE id='synthetic-regular'"))[0];
 h.receipt=async()=>{const row=(await h.read("SELECT metadata FROM audit_logs WHERE id='zoom-restored-provider:synthetic-regular'"))[0];return row?JSON.parse(row.metadata):null;};
 h.run=()=>bookingState?h.cancel('synthetic-replacement',h.bob):h.restore('synthetic-regular',h.bob);
 return h;
}

for(const postgres of [false,true])for(const source of ['created','imported'])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])for(const entry of ['direct','approved','pending-linked','cancelled'])
test(`${postgres?'native DATE/TIME PostgreSQL':'SQLite'} ${source} ${account} ${entry}: exact confirmed activation and idempotent refresh`,async t=>{
 const h=await prepare(t,postgres,{source,account},entry==='direct'?undefined:entry);
 if(entry==='direct')assert.equal((await h.legacyCancel()).status,200);
 const siblings=await h.read("SELECT * FROM lesson_instances WHERE id NOT IN ('synthetic-regular','synthetic-replacement') ORDER BY id"),history=await h.read('SELECT * FROM attendance_records ORDER BY id'),slots=await h.read('SELECT * FROM class_weekly_slots ORDER BY id');
 h.calls.length=0;
 const result=await h.run();assert.equal(result.status,200,JSON.stringify(result.body));
 if(entry!=='direct'){
  assert.equal(result.body.originalRestoreStatus,'RESTORED',JSON.stringify({body:result.body,sqlFailures:h.sqlFailures}));
  assert.equal((await h.read("SELECT status,replaces_lesson_id,lesson_date,original_occurrence_date FROM lesson_instances WHERE id='synthetic-replacement'"))[0].status,'CANCELLED');
  const booking=(await h.read("SELECT status,provider_status FROM zoom_booking_requests WHERE id='synthetic-booking'"))[0];assert.equal(booking.status,'CANCELLED');assert.equal(booking.provider_status,'CANCELLED');
 }
 const row=await h.target(),state=await h.receipt();assert.equal(row.status,'ACTIVE');assert.equal(row.teacher_id,'bob');assert.equal(row.class_slot_id,'qa-slot');assert.equal(state.phase,'VERIFIED');assert.equal(creates(h).length,1);
 const shown=result.body.reactivatedOccurrence;assert.equal(shown.occurrence_id,row.id);assert.equal(shown.provider_account_key,account);assert.equal(shown.zoom_host_id,'synthetic-host');assert.equal(shown.zoom_start_time,'2026-10-18T02:00:00.000Z');assert.equal(shown.zoom_duration,60);assert.equal(shown.zoom_join_url,`https://zoom.us/j/${state.meetingId}`);assert.notEqual(state.meetingId,state.oldMeetingId);
 assert.deepEqual(await h.read("SELECT * FROM lesson_instances WHERE id NOT IN ('synthetic-regular','synthetic-replacement') ORDER BY id"),siblings);assert.deepEqual(await h.read('SELECT * FROM attendance_records ORDER BY id'),history);assert.deepEqual(await h.read('SELECT * FROM class_weekly_slots ORDER BY id'),slots);
 if(postgres){assert.deepEqual(h.sqlFailures,[]);assert.ok(h.sqlExecutions.some(query=>query.sql.startsWith("UPDATE lesson_instances SET status='ACTIVE'")&&query.changes===1));}
 // Refresh/read and another request retain the same durable operation.
 assert.equal((await h.target()).status,'ACTIVE');assert.equal((await h.run()).status,200);assert.equal((await h.receipt()).operationId,state.operationId);assert.equal(creates(h).length,1);
});

for(const postgres of [false,true])test(`${postgres?'native PostgreSQL':'SQLite'} inherited start date is inclusive on the first Regular date`,async t=>{
 const h=await v2Fixture(t);h.replacement();h.sqlite.exec("UPDATE classes SET start_date='2026-10-18' WHERE id='qa-class'");
 if(postgres)await attachNativePostgres(t,h);
 const result=await h.cancel('synthetic-replacement');assert.equal(result.body.originalRestoreStatus,'RESTORED',JSON.stringify(result.body));assert.equal(creates(h).length,1);
});

for(const postgres of [false,true])for(const entry of ['direct','approved'])for(const failure of ['POST','GET','lost POST','activation error','activation zero rows','changed guard'])
test(`${postgres?'native PostgreSQL':'SQLite'} ${entry} / ${failure}: failure retains receipts and retries without duplicate generation`,async t=>{
 const h=await prepare(t,postgres,{},entry==='direct'?undefined:entry);if(entry==='direct')await h.legacyCancel();h.calls.length=0;
 const original=h.db.prepare.bind(h.db);let block=true;
 if(failure.startsWith('activation'))h.db.prepare=sql=>{const statement=original(sql);if(sql.startsWith("UPDATE lesson_instances SET status='ACTIVE'")){const run=statement.run;statement.run=async()=>{if(block){if(failure==='activation error')throw new Error('Synthetic failed activation');return{meta:{changes:0}};}return run();};}return statement;};
 if(failure==='lost POST')h.loseCreate=true;
 h.fail=call=>{if(!block)return null;if(failure==='POST'&&call.method==='CREATE')return new FakeZoomError(429,200);if(failure==='GET'&&call.method==='GET'&&Number(call.id)>1000)return new FakeZoomError(503);return null;};
 if(failure==='changed guard'){
  let changed=false;const exec=h.exec;h.db.prepare=sql=>{const statement=original(sql);if(sql.includes('SELECT ws.start_time,ws.end_time')){const first=statement.first;statement.first=async()=>{if(!changed){changed=true;await exec("UPDATE class_weekly_slots SET end_time='11:01' WHERE id='qa-slot'");}return first();};}return statement;};
 }
 let result;try{result=await h.run();}catch(error){assert.equal(failure,'activation error');assert.match(error.message,/Synthetic failed activation/);}
 if(result){if(entry==='direct')assert.notEqual(result.status,200);else{assert.equal(result.body.cancellationStatus,'CANCELLED');assert.notEqual(result.body.originalRestoreStatus,'RESTORED');assert.equal((await h.read("SELECT status FROM lesson_instances WHERE id='synthetic-replacement'"))[0].status,'CANCELLED');}}
 assert.notEqual((await h.target()).status,'ACTIVE');const first=await h.receipt();
 if(failure.startsWith('activation'))assert.equal(first.phase,'VERIFIED');
 if(['lost POST','GET'].includes(failure))assert.ok(['CREATING','CREATED'].includes(first.phase));
 block=false;h.fail=null;h.db.prepare=original;if(failure==='changed guard')await h.exec("UPDATE class_weekly_slots SET end_time='11:00' WHERE id='qa-slot'");
 const retry=await h.run();assert.equal(retry.status,200,JSON.stringify(retry.body));assert.equal((await h.target()).status,'ACTIVE');assert.equal(creates(h).length,failure==='POST'?2:1);if(first)assert.equal((await h.receipt()).operationId,first.operationId);
});

for(const postgres of [false,true])test(`${postgres?'native PostgreSQL':'SQLite'} actual PENDING request cancellation leaves active source unchanged and makes no provider call`,async t=>{
 const h=await v2Fixture(t);h.sqlite.exec("ALTER TABLE zoom_booking_requests ADD COLUMN teacher_id TEXT;INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,status,provider_status,provider_account_key)VALUES('pending-request','qa-class','bob','REPLACEMENT','2026-10-19','14:00','15:00','PENDING','DISABLED','ZOOM_ACCOUNT_2')");
 h.sqlite.exec(`INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata)VALUES('pending-source','ZOOM_BOOKING_SOURCE','ZOOM_BOOKING','pending-request','{"originalLessonId":"synthetic-regular","classSlotId":"qa-slot","originalProviderAccountKey":"ZOOM_ACCOUNT_1","originalMeetingId":"101"}')`);
 if(postgres)await attachNativePostgres(t,h);
 const api=compile(scheduleSource,{...h.deps,...h.sdk,...permissions,env:{},requireUser:async()=>h.admin},'return POST;');
 const before=await h.db.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").first();h.calls.length=0;
 const response=await api(new Request('https://qa.local/api/zoom-schedule',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'cancel',bookingId:'pending-request'})}));
 assert.equal(response.status,200,JSON.stringify(await response.json()));assert.deepEqual(await h.db.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").first(),before);assert.equal(before.status,'ACTIVE');assert.equal(h.calls.length,0);assert.equal((await h.db.prepare("SELECT status FROM zoom_booking_requests WHERE id='pending-request'").first()).status,'CANCELLED');
});

for(const postgres of [false,true])test(`${postgres?'native PostgreSQL':'SQLite'} Class Detail Restore resumes the exact recorded Replacement recovery after activation failure`,async t=>{
 const h=await prepare(t,postgres,{},'approved'),original=h.db.prepare.bind(h.db);
 h.db.prepare=sql=>{const statement=original(sql);if(sql.startsWith("UPDATE lesson_instances SET status='ACTIVE'"))statement.run=async()=>({meta:{changes:0}});return statement;};
 const failed=await h.run();assert.equal(failed.body.cancellationStatus,'CANCELLED');assert.notEqual(failed.body.originalRestoreStatus,'RESTORED');assert.equal((await h.target()).status,'REPLACED');const state=await h.receipt();assert.equal(state.phase,'VERIFIED');
 h.db.prepare=original;
 const retry=await h.restore('synthetic-regular',h.bob);assert.equal(retry.status,200,JSON.stringify(retry.body));assert.equal((await h.target()).status,'ACTIVE');assert.equal((await h.receipt()).operationId,state.operationId);assert.equal(creates(h).length,1);assert.equal((await h.read("SELECT status FROM lesson_instances WHERE id='synthetic-replacement'"))[0].status,'CANCELLED');
});

for(const postgres of [false,true])for(const mutation of ['unconfirmed cancellation','other original','completed generation'])test(`${postgres?'native PostgreSQL':'SQLite'} Class Detail refuses ${mutation} instead of guessing a recovery`,async t=>{
 const h=await prepare(t,postgres,{},'approved'),original=h.db.prepare.bind(h.db);
 h.db.prepare=sql=>{const statement=original(sql);if(sql.startsWith("UPDATE lesson_instances SET status='ACTIVE'"))statement.run=async()=>({meta:{changes:0}});return statement;};await h.run();h.db.prepare=original;
 const state=await h.receipt(),row=(await h.read("SELECT id,metadata FROM audit_logs WHERE action='ZOOM_REPLACEMENT_CANCEL'"))[0],cancel=JSON.parse(row.metadata);
 if(mutation==='completed generation')await h.exec("INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata)VALUES(?,'REPLACEMENT_SOURCE_RESTORED','LESSON_INSTANCE','synthetic-regular','{}')",[`replacement-source-restored:${state.replacementRecoveryId}`]);
 else{if(mutation==='unconfirmed cancellation')cancel.phase='CANCELLING';else cancel.originalLessonId='qa-sibling';await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?',[JSON.stringify(cancel),row.id]);}
 const result=await h.restore();assert.notEqual(result.status,200);assert.equal((await h.target()).status,'REPLACED');assert.equal(creates(h).length,1);assert.equal((await h.receipt()).operationId,state.operationId);
});
