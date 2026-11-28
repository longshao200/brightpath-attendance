import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';

for(const postgres of [false,true])test(`exact receipt confirms lost response and rejects unrelated/superseded intents (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await zoomRepairFixture(t,postgres),operationId=crypto.randomUUID();
 const intent={action:'cancel_lesson',classId:'qa-fixed',occurrenceId:'qa-zoom-source',lessonDate:h.date,operationId};
 const check=(actor='qa-admin',overrides={})=>h.call(actor,'zoom-schedule',{...intent,action:'lifecycle_status',lessonAction:intent.action,...overrides});
 assert.equal((await check()).body.status,'UNCONFIRMED');
 const cancelled=await h.call('qa-admin','app',intent);assert.equal(cancelled.status,200,JSON.stringify(cancelled));
 const count=h.calls.length,saved=await h.exec('SELECT * FROM audit_logs ORDER BY id');
 const confirmed=await check();assert.equal(confirmed.body.status,'CONFIRMED');assert.equal(confirmed.body.result.cancelledOccurrence.id,intent.occurrenceId);assert.equal(confirmed.body.result.retried,true);
 await h.exec("UPDATE teachers SET zoom_scheduling_enabled=0 WHERE id='qa-ngck'");
 assert.equal((await check('ngck')).body.status,'CONFIRMED','Class members can reconcile their Class Detail action without Zoom booking capability');
 assert.equal(h.calls.length,count);assert.deepEqual(await h.exec('SELECT * FROM audit_logs ORDER BY id'),saved,'status read cannot change receipts');
 for(const change of [{operationId:crypto.randomUUID()},{lessonAction:'restore_lesson'},{occurrenceId:'qa-zoom-sibling'}])assert.notEqual((await check('qa-admin',change)).body.status,'CONFIRMED');
 assert.equal((await check('qa-outsider')).status,403);
 assert.equal((await h.call('qa-admin','app',{action:'restore_lesson',classId:intent.classId,occurrenceId:intent.occurrenceId})).status,200);
 assert.equal((await check()).body.status,'SUPERSEDED');
 assert.equal(h.calls.filter(c=>['POST','PATCH','DELETE'].includes(c.method)).length,0);
});

test('Soft Cancel releases one occurrence while a sibling in the same recurring meeting stays busy',async t=>{
 const h=await zoomRepairFixture(t),date=h.deps.addDays(h.date,7);
 await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('qa-next','qa-fixed','qa-fixed-slot','qa-junwei','REGULAR','ACTIVE',?,'09:00','10:00')",[date]);
 const cancelled=await h.call('qa-admin','app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:'qa-zoom-source',lessonDate:h.date});assert.equal(cancelled.status,200);
 const collision=await h.call('ngck','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',classSlotId:'qa-fixed-slot',lessonDate:date,startTime:'09:00',endTime:'10:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});
 assert.equal(collision.status,409,JSON.stringify(collision));assert.equal(collision.body.code,'ZOOM_ACCOUNT_BUSY');
 assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='qa-next'")).results[0].status,'ACTIVE');
});

test('Replacement receipt cannot reactivate a Regular superseded by a later cancellation',async t=>{
 const h=await zoomRepairFixture(t),bookingId=crypto.randomUUID();
 const booked=await h.call('qa-admin','zoom-schedule',{action:'submit',bookingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});
 assert.equal(booked.status,201,JSON.stringify(booked));const operationId=crypto.randomUUID();
 const cancelled=await h.call('qa-admin','app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:booked.body.lessonId,lessonDate:h.deps.addDays(h.date,1),operationId});assert.equal(cancelled.status,200,JSON.stringify(cancelled));
 const status=()=>h.call('qa-admin','zoom-schedule',{action:'lifecycle_status',classId:'qa-fixed',occurrenceId:booked.body.lessonId,operationId,lessonAction:'cancel_lesson'});
 assert.equal((await status()).body.status,'CONFIRMED');
 assert.equal((await h.call('qa-admin','app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:'qa-zoom-source',lessonDate:h.date})).status,200);
 assert.equal((await status()).body.status,'SUPERSEDED');
});

test('immediate Zoom projection releases the cancelled slot and restores only the linked Regular',async()=>{
 const {readFile}=await import('node:fs/promises');const {compile}=await import('./support/route-runtime.mjs');
 const source=await readFile(new URL('../components/zoom-schedule.tsx',import.meta.url),'utf8');
 const apply=compile(source.slice(source.indexOf('function applyScheduleResult'),source.indexOf('function ApprovalAccountSelector')),{},'return applyScheduleResult;');
 const original={id:'original',occurrence_id:'original',class_id:'class',class_slot_id:'slot',lesson_date:'2026-10-26',start_time:'09:00',end_time:'10:00',type:'REGULAR',status:'ACTIVE',provider_account_key:'ZOOM_ACCOUNT_1'};
 const sibling={...original,id:'sibling',occurrence_id:'sibling',lesson_date:'2026-11-02'};
 const cancelled=apply({items:[original,sibling],providerReservations:[{...original,status:'ZOOM_RESERVED'}]},{softCancelled:true,cancelledOccurrence:{...original,status:'CANCELLED'}},original);
 assert.deepEqual(cancelled.items,[sibling]);assert.deepEqual(cancelled.providerReservations,[]);
 const replacement={...original,id:'replacement',occurrence_id:'replacement',type:'REPLACEMENT',lesson_date:'2026-10-27',booking_id:'booking'};
 const restored=apply({items:[replacement,sibling],providerReservations:[]},{cancelledOccurrence:{...replacement,status:'CANCELLED'},reactivatedOccurrence:{...original,status:'ACTIVE'}},replacement);
 assert.equal(restored.items.length,2);assert.deepEqual(restored.items.find(r=>r.id==='sibling'),sibling);
 assert.equal(restored.items.find(r=>r.id==='original').lesson_date,original.lesson_date);assert.equal(restored.items.find(r=>r.id==='original').booking_id,null);
});

for(const postgres of [false,true])test(`Replacement recovery preserves a new booking at the original time (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await zoomRepairFixture(t,postgres),bookingId=crypto.randomUUID();
 const booked=await h.call('qa-admin','zoom-schedule',{action:'submit',bookingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});assert.equal(booked.status,201,JSON.stringify(booked));
 const pendingId=crypto.randomUUID();const pending=await h.call('ngck','zoom-schedule',{action:'submit',bookingId:pendingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',classSlotId:'qa-fixed-slot',lessonDate:h.date,startTime:'09:00',endTime:'10:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});assert.equal(pending.status,201,JSON.stringify(pending));
 const intent={action:'cancel_lesson',classId:'qa-fixed',occurrenceId:booked.body.lessonId,lessonDate:h.deps.addDays(h.date,1),operationId:crypto.randomUUID()};
 const blocked=await h.call('qa-admin','app',intent);assert.equal(blocked.status,409,JSON.stringify(blocked));assert.match(blocked.body.error,/now booked/);
 assert.equal(h.calls.filter(c=>c.method==='PATCH').length,1);assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='qa-zoom-source'")).results[0].status,'REPLACED');
 assert.equal((await h.call('ngck','zoom-schedule',{action:'cancel',bookingId:pendingId})).status,200);
 const retry=await h.call('qa-admin','app',intent);assert.equal(retry.status,200,JSON.stringify(retry));assert.equal(retry.body.originalRestoreStatus,'RESTORED');assert.equal(h.calls.filter(c=>c.method==='PATCH').length,2);
});
for(const postgres of [false,true])test(`Soft Restore checks virtual weekly reservations as well as materialized lessons (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await zoomRepairFixture(t,postgres),intent={classId:'qa-fixed',occurrenceId:'qa-zoom-source',lessonDate:h.date};
 assert.equal((await h.call('qa-admin','app',{...intent,action:'cancel_lesson'})).status,200);
 await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,status)VALUES('virtual-conflict','Other real Class','Math','qa-ngck',?,?,'09:00','10:00','ZOOM','ACTIVE')",[new Date(h.date+'T00:00:00Z').getUTCDay(),h.date]);
 await h.exec("INSERT INTO zoom_class_mappings(class_id,provider_account_key,zoom_meeting_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state)VALUES('virtual-conflict','ZOOM_ACCOUNT_1','9999','qa-host','Other real Class','LINKED','MATCHED')");
 const blocked=await h.call('qa-admin','app',{...intent,action:'restore_lesson'});assert.equal(blocked.status,409,JSON.stringify(blocked));assert.match(blocked.body.error,/now booked/);
 await h.exec("UPDATE classes SET status='ARCHIVED' WHERE id='virtual-conflict'");
 assert.equal((await h.call('qa-admin','app',{...intent,action:'restore_lesson'})).status,200);
 assert.equal(h.calls.filter(c=>['POST','PATCH','DELETE'].includes(c.method)).length,0);
});

test('a conflict appearing after PATCH retains the receipt and never repeats the occurrence move',async t=>{
 const h=await zoomRepairFixture(t),bookingId=crypto.randomUUID(),pendingId=crypto.randomUUID();
 const booked=await h.call('qa-admin','zoom-schedule',{action:'submit',bookingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});assert.equal(booked.status,201);
 let injected=false;h.hook(async call=>{if(call.method==='PATCH'&&!injected){injected=true;const pending=await h.call('ngck','zoom-schedule',{action:'submit',bookingId:pendingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',classSlotId:'qa-fixed-slot',lessonDate:h.date,startTime:'09:00',endTime:'10:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});assert.equal(pending.status,201,JSON.stringify(pending));}});
 const intent={action:'cancel_lesson',classId:'qa-fixed',occurrenceId:booked.body.lessonId,lessonDate:h.deps.addDays(h.date,1),operationId:crypto.randomUUID()};
 assert.equal((await h.call('qa-admin','app',intent)).status,409);assert.equal(injected,true);assert.equal(h.calls.filter(c=>c.method==='PATCH').length,2);
 assert.equal((await h.call('qa-admin','app',intent)).status,409);assert.equal(h.calls.filter(c=>c.method==='PATCH').length,2);
 assert.equal((await h.call('ngck','zoom-schedule',{action:'cancel',bookingId:pendingId})).status,200);
 const retry=await h.call('qa-admin','app',intent);assert.equal(retry.status,200,JSON.stringify(retry));assert.equal(retry.body.originalRestoreStatus,'RESTORED');assert.equal(h.calls.filter(c=>c.method==='PATCH').length,2);
});
