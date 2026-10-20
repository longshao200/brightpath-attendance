import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import {strip} from './support/cross-account-runtime.mjs';
import {ZoomTokenCache} from '../lib/zoom-token-cache.mjs';
for(const postgres of [false,true])test(`source snapshots share one transaction, retain ordered evidence and fail closed (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await zoomRepairFixture(t,postgres);
 const bookingId=crypto.randomUUID();
 const submitted=await h.call('ngck','zoom-schedule',{action:'submit',bookingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',providerAccountKey:'ZOOM_ACCOUNT_2',calendarSyncEnabled:false});
 assert.equal(submitted.status,201,JSON.stringify(submitted));
 const booking=(await h.exec('SELECT * FROM zoom_booking_requests WHERE id=?',[bookingId])).results[0];
 const original=await h.schedule.approvalOriginalLesson(booking);
 const snapshot=compile(strip(await readFile('lib/zoom-replacement-booking-lifecycle.ts','utf8')),h.routeDeps,'return sourceFrames;');
 let batches=0,missing=-1;const batch=h.db.batch.bind(h.db);
 h.db.batch=async statements=>{batches++;const results=await batch(statements);if(missing>=0)results[missing]={...results[missing],results:[]};return results;};
 const frames=await snapshot(original,booking);
 assert.equal(batches,1);
 assert.deepEqual(frames.map(f=>f.table),['zoom_booking_requests','lesson_instances','classes','class_weekly_slots','class_slot_provider_mappings','zoom_class_mappings','audit_logs']);
 assert.equal(frames[0].row.id,bookingId);assert.equal(frames[1].row.id,original.id);
 assert.equal(frames[4].row.provider_account_key,'ZOOM_ACCOUNT_1');
 for(missing=0;missing<frames.length;missing++)await assert.rejects(snapshot(original,booking),/exact original source changed/);
 assert.equal(h.calls.filter(c=>['POST','DELETE','PATCH'].includes(c.method)).length,0);
});
test('provider timings cover successful and failed body reads without exposing paths or payloads',async()=>{
 const logs=[],originalInfo=console.info;console.info=(name,value)=>logs.push({name,...value});
 try{
  let failure=false;
  const source=strip(await readFile('lib/zoom-api.ts','utf8'));
  const request=compile(source,{env:{},ZoomTokenCache,fetch:async()=>failure?Response.json({code:3001,message:'private-provider-body'},{status:404}):Response.json({private:'private-response'})},'return zoomRequest;');
  await request('ZOOM_ACCOUNT_2','/meetings/123456?occurrence_id=private-occurrence','private-token');
  failure=true;await assert.rejects(request('ZOOM_ACCOUNT_1','/users/private-host/meetings','private-token'),e=>e.status===404&&e.zoomCode===3001);
  assert.equal(logs.length,2);assert.equal(logs[0].occurrence,true);assert.equal(logs[0].status,200);assert.equal(logs[1].status,404);
  assert.ok(logs.every(log=>Number.isFinite(log.duration_ms)));
  assert.doesNotMatch(JSON.stringify(logs),/private|123456/);
 }finally{console.info=originalInfo;}
});
