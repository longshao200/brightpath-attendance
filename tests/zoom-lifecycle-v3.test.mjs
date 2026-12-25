import {withDatabaseUpdates} from '../lib/database-update-context.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import {strip} from './support/cross-account-runtime.mjs';
const row=async(h,id)=>(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[id])).results[0];
const writes=h=>h.calls.filter(call=>['PATCH','POST','DELETE'].includes(call.method));
async function addWeeklySource(f){
 const id='qa-zoom-source-next',date=f.h.deps.addDays(f.h.date,14),occurrenceId='next-week-occurrence';
 await f.h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES(?,?,'qa-fixed-slot','qa-junwei','REGULAR','ACTIVE',?,'09:00','10:00',0)",[id,f.source.class_id,date]);
 f.meeting.occurrences.push({occurrence_id:occurrenceId,start_time:`${date}T09:00:00+08:00`,duration:60,status:'available'});
 return{id,date,occurrenceId};
}
function replacementBody(f,id,sourceId,sourceDate,targetDate){
 return {...f.body,bookingId:id,originalLessonId:sourceId,originalOccurrenceDate:sourceDate,lessonDate:targetDate};
}
async function setup(t,postgres=false,v3=true){
 const h=await zoomRepairFixture(t,postgres,v3),source=await row(h,'qa-zoom-source');
 const meeting=h.meetings.get('ZOOM_ACCOUNT_1:5151');
 meeting.occurrences.push({occurrence_id:'sibling',start_time:`${h.deps.addDays(h.date,7)}T09:00:00+08:00`,duration:60,status:'available'});
 const initial=structuredClone(meeting),sourceId=source.id;
 const body={action:'submit',bookingId:crypto.randomUUID(),classId:source.class_id,teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:sourceId,classSlotId:source.class_slot_id,originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',originalOccurrenceDate:h.date,providerAccountKey:'ZOOM_ACCOUNT_1',notes:'V3 regression',calendarSyncEnabled:false};
 const edit=async(id,target={},operationId=crypto.randomUUID(),expected)=>h.call('qa-admin','app',{action:'edit_scheduled_lesson',classId:source.class_id,occurrenceId:id,operationId,expected:expected??await row(h,id),lessonDate:h.deps.addDays(h.date,1),startTime:'15:00',endTime:'16:00',...target});
 const cancel=async(id=sourceId)=>h.call('qa-admin','app',{action:'cancel_lesson',classId:source.class_id,occurrenceId:id,lessonDate:(await row(h,id)).lesson_date});
 // Seed the former provider-deleted state explicitly for backward recovery tests.
 const legacyService=compile(strip(await readFile(new URL('../lib/zoom-lifecycle-v3.ts',import.meta.url),'utf8')),{...h.deps,...h.zoom,zoomLifecycleV3Enabled:()=>true,...await import('../lib/zoom-occurrence-v3.mjs')},'return zoomV3LessonAction;');
 const legacyCancel=async()=>{try{const lesson=await row(h,sourceId);lesson.lesson_date=lesson.lesson_date instanceof Date?lesson.lesson_date.toISOString().slice(0,10):String(lesson.lesson_date).slice(0,10);return{status:200,body:await legacyService('CANCEL',lesson,{},'qa-admin',async()=>true)};}catch(error){return{status:409,body:{error:error.message}};}};
 const restore=()=>h.call('qa-admin','app',{action:'restore_lesson',classId:source.class_id,occurrenceId:sourceId});
 return {h,source,meeting,initial,body,edit,cancel,legacyCancel,restore};
}
for(const postgres of [false,true])test(`Regular Edit preserves identity/history and siblings (${postgres?'Postgres':'SQLite'})`,async t=>{
 const f=await setup(t,postgres),{h}=f;
 const result=await f.edit(f.source.id);assert.equal(result.status,200,JSON.stringify(result));
 const saved=await row(h,f.source.id);assert.equal(saved.type,'REGULAR');assert.equal(String(saved.lesson_date).slice(0,10),h.deps.addDays(h.date,1));assert.equal(saved.class_slot_id,f.source.class_slot_id);
 assert.equal(f.meeting.id,5151);assert.equal(f.meeting.join_url,f.initial.join_url);assert.deepEqual(f.meeting.occurrences[1],f.initial.occurrences[1]);
 assert.deepEqual(writes(h).map(c=>c.method),['PATCH']);assert.equal(writes(h)[0].query,'?occurrence_id=ZOOM_ACCOUNT_1-occ');
 const projection=await h.call('qa-admin','zoom-schedule');assert.equal(projection.status,200,JSON.stringify(projection));assert.equal(projection.body.items.filter(r=>r.occurrence_id===f.source.id).length,1);
});
for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])test(`same account Replacement moves original and cancellation PATCHes back: ${account}`,async t=>{
 const f=await setup(t),{h}=f;
 if(account==='ZOOM_ACCOUNT_2'){
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='6161' WHERE slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='6161' WHERE class_slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key=? WHERE slot_id='qa-fixed-slot'",[account]);
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key=? WHERE class_slot_id='qa-fixed-slot'",[account]);
  const meeting=structuredClone(f.meeting);h.meetings.set(`${account}:5151`,meeting);f.body.providerAccountKey=account;f.body.originalProviderAccountKey=account;
 }
 const booked=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(booked.status,201,JSON.stringify(booked));assert.equal(booked.body.providerMeetingId,'5151');
 const replacement=await row(h,booked.body.lessonId);assert.equal(replacement.replaces_lesson_id,f.source.id);assert.equal((await row(h,f.source.id)).status,'REPLACED');
 const edit=await f.edit(replacement.id,{lessonDate:String(replacement.lesson_date).slice(0,10),startTime:'16:00',endTime:'17:00'});assert.equal(edit.status,200,JSON.stringify(edit));assert.equal((await row(h,replacement.id)).type,'REPLACEMENT');
 const cancelled=await f.cancel(replacement.id);assert.equal(cancelled.status,200,JSON.stringify(cancelled));assert.equal((await row(h,replacement.id)).status,'CANCELLED');assert.equal((await row(h,f.source.id)).status,'ACTIVE');
 const target=h.meetings.get(`${account}:5151`);assert.equal(Date.parse(target.occurrences[0].start_time),Date.parse(f.initial.occurrences[0].start_time));assert.equal(target.join_url,f.initial.join_url);
 assert.deepEqual(writes(h).map(c=>c.method),['PATCH','PATCH','PATCH']);assert.ok(writes(h).every(c=>c.account===account));
 const retry=await f.cancel(replacement.id);assert.equal(retry.status,200,JSON.stringify(retry));assert.equal(writes(h).length,3);
});
test('PostgreSQL repeated same-account Replacement reuses recurring identity and preserves cancelled history',async t=>{
 const f=await setup(t,true),{h}=f,originalMeeting=structuredClone(f.meeting),mappings=await h.identity();
 await h.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)VALUES('retained-history','qa-fixed','qa-ngck','qa-zoom-sibling','CLOSED','history-token','history-code','2099-01-01T00:00:00Z','Retained sibling lesson note')");
 const history=await h.exec('SELECT * FROM attendance_sessions ORDER BY id');
 const first=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(first.status,201,JSON.stringify(first));assert.equal(first.body.providerMeetingId,'5151');
 const firstBooking=(await h.exec('SELECT * FROM zoom_booking_requests WHERE id=?',[f.body.bookingId])).results[0];
 assert.equal(firstBooking.provider_meeting_kind,'RECURRING');
 const firstReplacement=await row(h,first.body.lessonId);
 assert.equal((await f.cancel(firstReplacement.id)).status,200);
 const cancelled=await h.exec('SELECT * FROM zoom_booking_requests WHERE id=?',[f.body.bookingId]);
 assert.equal(cancelled.results[0].status,'CANCELLED');assert.equal(cancelled.results[0].provider_meeting_id,'5151');
 f.body.bookingId=crypto.randomUUID();
 const second=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(second.status,201,JSON.stringify(second));assert.equal(second.body.providerMeetingId,'5151');
 const secondReplacement=await row(h,second.body.lessonId);
 assert.equal(secondReplacement.replaces_lesson_id,f.source.id);
 const bookings=await h.exec('SELECT id,status,provider_account_key,provider_meeting_id,provider_meeting_kind,approved_lesson_id FROM zoom_booking_requests ORDER BY id');
 assert.equal(bookings.results.length,2);assert.ok(bookings.results.every(booking=>booking.provider_account_key==='ZOOM_ACCOUNT_1'&&booking.provider_meeting_id==='5151'&&booking.provider_meeting_kind==='RECURRING'));
 assert.equal(bookings.results.find(booking=>booking.id===f.body.bookingId).status,'BOOKED');
 assert.equal(bookings.results.find(booking=>booking.id!==f.body.bookingId).status,'CANCELLED');
 const projection=await h.call('qa-admin','zoom-schedule'),projected=projection.body.items.find(item=>item.occurrence_id===secondReplacement.id);
 assert.equal(projected.zoom_meeting_id,'5151');assert.equal(projected.zoom_join_url,originalMeeting.join_url);
 assert.deepEqual(await h.identity(),mappings);assert.deepEqual(await h.exec('SELECT * FROM attendance_sessions ORDER BY id'),history);
 assert.equal(f.meeting.id,originalMeeting.id);assert.equal(f.meeting.join_url,originalMeeting.join_url);
 assert.deepEqual(f.meeting.occurrences[1],originalMeeting.occurrences[1]);
 assert.deepEqual(writes(h).map(call=>call.method),['PATCH','PATCH','PATCH']);
 assert.ok(writes(h).every(call=>call.account==='ZOOM_ACCOUNT_1'&&call.query==='?occurrence_id=ZOOM_ACCOUNT_1-occ'));
 assert.equal((await f.cancel(secondReplacement.id)).status,200);
 f.body.bookingId=crypto.randomUUID();
 const third=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(third.status,201,JSON.stringify(third));assert.equal(third.body.providerMeetingId,'5151');
 assert.equal((await f.cancel(third.body.lessonId)).status,200);
 const cycles=await h.exec("SELECT status,provider_meeting_id,provider_meeting_kind FROM zoom_booking_requests WHERE lesson_type='REPLACEMENT' ORDER BY created_at,id");
 assert.equal(cycles.results.length,3);assert.ok(cycles.results.every(booking=>booking.status==='CANCELLED'&&booking.provider_meeting_id==='5151'&&booking.provider_meeting_kind==='RECURRING'));
 assert.deepEqual(writes(h).map(call=>call.method),['PATCH','PATCH','PATCH','PATCH','PATCH','PATCH']);
 assert.ok(writes(h).every(call=>call.account==='ZOOM_ACCOUNT_1'&&call.query==='?occurrence_id=ZOOM_ACCOUNT_1-occ'));
 assert.equal((await row(h,f.source.id)).status,'ACTIVE');assert.deepEqual(await h.identity(),mappings);
 assert.deepEqual(await h.exec('SELECT * FROM attendance_sessions ORDER BY id'),history);assert.equal(f.meeting.join_url,originalMeeting.join_url);
 await h.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,status,provider_account_key,provider_meeting_id)VALUES('one-off-a','qa-fixed','qa-junwei','EXTRA',?,'10:00','11:00','BOOKED','ZOOM_ACCOUNT_2','9001')",[h.date]);
 await assert.rejects(h.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,status,provider_account_key,provider_meeting_id)VALUES('one-off-b','qa-fixed','qa-junwei','EXTRA',?,'11:00','12:00','BOOKED','ZOOM_ACCOUNT_2','9001')",[h.date]),/zoom_booking_requests_provider_identity_unique/);
});
test('PostgreSQL independent pending requests allow exact-source Soft Cancel/Restore and sequential approvals',async t=>{
 const f=await setup(t,true),{h}=f,next=await addWeeklySource(f),firstId=crypto.randomUUID(),secondId=crypto.randomUUID();
 const firstBody=replacementBody(f,firstId,f.source.id,h.date,h.deps.addDays(h.date,1));
 const first=await h.call('ngck','zoom-schedule',firstBody);assert.equal(first.status,201,JSON.stringify(first));assert.equal(first.body.status,'PENDING');
 assert.deepEqual(writes(h),[]);assert.equal((await h.exec("SELECT COUNT(*) AS n FROM audit_logs WHERE id LIKE 'zoom-v3-lock:%'")).results[0].n,0);
 const sameSourceCancel=await h.call('qa-admin','app',{action:'cancel_lesson',classId:f.source.class_id,occurrenceId:f.source.id,lessonDate:h.date});
 assert.equal(sameSourceCancel.status,409);assert.equal((await row(h,f.source.id)).status,'ACTIVE');assert.deepEqual(writes(h),[]);
 const cancelOther=await h.call('qa-admin','app',{action:'cancel_lesson',classId:f.source.class_id,occurrenceId:next.id,lessonDate:next.date});
 assert.equal(cancelOther.status,200,JSON.stringify(cancelOther));assert.equal(cancelOther.body.softCancelled,true);
 const restoreOther=await h.call('qa-admin','app',{action:'restore_lesson',classId:f.source.class_id,occurrenceId:next.id});
 assert.equal(restoreOther.status,200,JSON.stringify(restoreOther));assert.equal((await row(h,next.id)).status,'ACTIVE');assert.deepEqual(writes(h),[]);
 const lock=async()=>{const saved=await h.exec("SELECT metadata FROM audit_logs WHERE id='zoom-v3-lock:ZOOM_ACCOUNT_1:5151'");return saved.results[0]?JSON.parse(saved.results[0].metadata):null;};
 assert.equal((await lock()).owner,null);
 const secondBody=replacementBody(f,secondId,next.id,next.date,h.deps.addDays(next.date,1));
 const second=await h.call('ngck','zoom-schedule',secondBody);assert.equal(second.status,201,JSON.stringify(second));assert.equal(second.body.status,'PENDING');
 assert.deepEqual(writes(h),[]);
 const pending=await h.exec("SELECT id,status,original_lesson_id,provider_meeting_id FROM zoom_booking_requests WHERE id IN (?,?) ORDER BY id",[firstId,secondId]);
 assert.equal(pending.results.length,2);assert.ok(pending.results.every(booking=>booking.status==='PENDING'&&booking.provider_meeting_id===null));
 assert.deepEqual(new Set(pending.results.map(booking=>booking.original_lesson_id)),new Set([f.source.id,next.id]));
 const firstApproved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:firstId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(firstApproved.status,200,JSON.stringify(firstApproved));assert.equal(firstApproved.body.providerMeetingId,'5151');assert.equal((await lock()).owner,null);
 assert.deepEqual(writes(h).map(call=>call.query),['?occurrence_id=ZOOM_ACCOUNT_1-occ']);
 const secondApproved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:secondId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(secondApproved.status,200,JSON.stringify(secondApproved));assert.equal(secondApproved.body.providerMeetingId,'5151');assert.equal((await lock()).owner,null);
 assert.deepEqual(writes(h).map(call=>call.query),['?occurrence_id=ZOOM_ACCOUNT_1-occ','?occurrence_id=next-week-occurrence']);
 assert.deepEqual([firstApproved.body.providerMeetingId,secondApproved.body.providerMeetingId],['5151','5151']);
 assert.equal(f.meeting.join_url,f.initial.join_url);assert.deepEqual(f.meeting.occurrences[1],f.initial.occurrences[1]);
 assert.equal(f.meeting.occurrences[2].occurrence_id,next.occurrenceId);assert.equal(Date.parse(f.meeting.occurrences[2].start_time),Date.parse(`${h.deps.addDays(next.date,1)}T14:00:00+08:00`));
});
test('PostgreSQL uncertain occurrence PATCH retains the parent lock until same-operation reconciliation',async t=>{
 const f=await setup(t,true),{h}=f,next=await addWeeklySource(f),firstId=crypto.randomUUID(),secondId=crypto.randomUUID();
 const firstBody=replacementBody(f,firstId,f.source.id,h.date,h.deps.addDays(h.date,1));
 const secondBody=replacementBody(f,secondId,next.id,next.date,h.deps.addDays(next.date,1));
 assert.equal((await h.call('ngck','zoom-schedule',firstBody)).body.status,'PENDING');
 assert.equal((await h.call('ngck','zoom-schedule',secondBody)).body.status,'PENDING');
 let patched=false;h.hook(call=>{if(call.method==='PATCH')patched=true;});h.fail(call=>patched&&call.method==='GET');
 const uncertain=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:firstId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(uncertain.status,409,JSON.stringify(uncertain));assert.equal(writes(h).length,1);
 const lockKey='zoom-v3-lock:ZOOM_ACCOUNT_1:5151',lock=async()=>{const result=await h.exec('SELECT metadata FROM audit_logs WHERE id=?',[lockKey]);return JSON.parse(result.results[0].metadata);};
 const retained=await lock();assert.ok(retained.owner);assert.equal((await row(h,f.source.id)).status,'ACTIVE');
 h.fail(null);
 const blocked=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:secondId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(blocked.status,409,JSON.stringify(blocked));assert.equal(writes(h).length,1);assert.equal((await lock()).owner,retained.owner);
 h.hook(null);
 const reconciled=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:firstId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(reconciled.status,200,JSON.stringify(reconciled));assert.equal((await lock()).owner,null);assert.equal(writes(h).length,1);
 const nextApproved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:secondId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(nextApproved.status,200,JSON.stringify(nextApproved));assert.equal((await lock()).owner,null);
 assert.deepEqual(writes(h).map(call=>call.query),['?occurrence_id=ZOOM_ACCOUNT_1-occ','?occurrence_id=next-week-occurrence']);
});
for(const postgres of [false,true])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])test(`Legacy provider Cancel → fresh Restore → Edit → Replacement → Cancel Replacement (${account}, ${postgres?'Postgres':'SQLite'})`,async t=>{
 const f=await setup(t,postgres),{h}=f;
 if(account==='ZOOM_ACCOUNT_2'){
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='6161' WHERE slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='6161' WHERE class_slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key=? WHERE slot_id='qa-fixed-slot'",[account]);
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key=? WHERE class_slot_id='qa-fixed-slot'",[account]);
  h.meetings.set(`${account}:5151`,structuredClone(f.meeting));
 }
 // Imported shared-series membership and another Weekly Slot/account must survive.
 await h.exec("UPDATE zoom_class_mappings SET class_slot_id=NULL WHERE class_slot_id='qa-fixed-slot'");
 await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='zoom-series:5151:slot:qa-fixed-slot' WHERE slot_id='qa-fixed-slot'");
 const mappings=await h.identity(),sibling=await row(h,'qa-zoom-sibling'),other=structuredClone(h.meetings.get(`${account==='ZOOM_ACCOUNT_1'?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1'}:5151`));
 await h.exec('INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)VALUES(?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),f.source.class_id,f.source.teacher_id,'qa-fixed-occ','CLOSED',crypto.randomUUID(),crypto.randomUUID(),'2099-01-01T00:00:00Z','Historical Note retained through Restore']);
 const history=await h.exec('SELECT * FROM attendance_sessions');
 assert.equal((await f.legacyCancel()).status,200);assert.equal((await f.legacyCancel()).status,200);
 const cancelReceipt=(await h.exec("SELECT metadata FROM audit_logs WHERE id=(SELECT id FROM audit_logs WHERE action='ZOOM_LIFECYCLE_V3' AND entity_id=? AND id LIKE 'zoom-v3:%' LIMIT 1)",[f.source.id])).results[0].metadata;
 const restored=await f.restore();assert.equal(restored.status,200,JSON.stringify(restored));
 const freshId=restored.body.providerMeetingId;assert.notEqual(freshId,'5151');assert.equal(restored.body.reactivatedOccurrence.zoom_meeting_id,freshId);
 const fresh=h.meetings.get(`${account}:${freshId}`);assert.equal(fresh.type,2);assert.equal(fresh.host_id,'qa-host');const link=fresh.join_url;
 assert.equal((await f.restore()).body.providerMeetingId,freshId);assert.equal(writes(h).filter(c=>c.method==='POST').length,1);
 const edited=await f.edit(f.source.id,{lessonDate:h.date,startTime:'15:00',endTime:'16:30'});assert.equal(edited.status,200,JSON.stringify(edited));
 assert.equal((await row(h,f.source.id)).type,'REGULAR');assert.equal(fresh.duration,90);
 const projection=await h.call('qa-admin','zoom-schedule');const item=projection.body.items.find(r=>r.occurrence_id===f.source.id);assert.equal(item.zoom_meeting_id,freshId);
 const body={...f.body,providerAccountKey:account,originalProviderAccountKey:account};
 const booked=await h.call('qa-admin','zoom-schedule',body);assert.equal(booked.status,201,JSON.stringify(booked));assert.equal(booked.body.providerMeetingId,freshId);
 const replacement=await row(h,booked.body.lessonId);assert.equal(replacement.replaces_lesson_id,f.source.id);assert.equal((await row(h,f.source.id)).status,'REPLACED');
 assert.equal((await f.edit(replacement.id,{lessonDate:String(replacement.lesson_date).slice(0,10),startTime:'16:00',endTime:'17:00'})).status,200);
 assert.equal((await row(h,replacement.id)).type,'REPLACEMENT');assert.equal((await row(h,replacement.id)).replaces_lesson_id,f.source.id);
 // The latest authoritative Regular schedule, rather than the booking snapshot.
 await h.exec("UPDATE lesson_instances SET start_time='13:00',end_time='14:30' WHERE id=?",[f.source.id]);
 assert.equal((await f.cancel(replacement.id)).status,200);assert.equal((await row(h,f.source.id)).status,'ACTIVE');assert.equal((await row(h,replacement.id)).status,'CANCELLED');
 assert.equal(Date.parse(fresh.start_time),Date.parse(`${h.date}T13:00:00+08:00`));assert.equal(fresh.duration,90);assert.equal(fresh.join_url,link);
 assert.deepEqual(writes(h).map(c=>c.method),['DELETE','POST','PATCH','PATCH','PATCH','PATCH']);assert.ok(writes(h).every(c=>c.account===account));assert.ok(writes(h).slice(2).every(c=>c.path===`/v2/meetings/${freshId}`&&c.query===''));
 assert.deepEqual(await h.identity(),mappings);assert.deepEqual(await row(h,'qa-zoom-sibling'),sibling);assert.deepEqual(h.meetings.get(`${account==='ZOOM_ACCOUNT_1'?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1'}:5151`),other);
 const original=h.meetings.get(`${account}:5151`);assert.deepEqual(original.occurrences,[f.initial.occurrences[1]]);
 assert.equal(JSON.parse(cancelReceipt).resource.meetingId,'5151');
 // A second cancellation/restoration cycle must create one new identity only.
 assert.equal((await f.legacyCancel()).status,200);assert.ok(!h.meetings.has(`${account}:${freshId}`));
 const again=await f.restore();assert.equal(again.status,200,JSON.stringify(again));assert.notEqual(again.body.providerMeetingId,freshId);assert.equal(writes(h).filter(c=>c.method==='POST').length,2);assert.deepEqual(await h.exec('SELECT * FROM attendance_sessions'),history);
});
test('lost PATCH response reconciles once; duplicate approvals retain one Replacement',async t=>{
 const f=await setup(t),{h}=f;h.losePatchResponse();
 const responses=await Promise.all([h.call('qa-admin','zoom-schedule',f.body),h.call('qa-admin','zoom-schedule',f.body)]);
 assert.ok(responses.some(r=>r.status===201),JSON.stringify(responses));
 const retry=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(retry.body.status,'BOOKED',JSON.stringify(retry));assert.equal(writes(h).length,1);
 assert.equal((await h.exec('SELECT COUNT(*) AS n FROM lesson_instances WHERE replaces_lesson_id=?',[f.source.id])).results[0].n,1);
});
test('fresh Restore reconciles lost POST and concurrent clicks without duplicate meetings',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.legacyCancel()).status,200);h.loseResponse('POST');
 const responses=await Promise.all([f.restore(),f.restore()]);assert.ok(responses.some(r=>r.status===409),JSON.stringify(responses));
 const retry=await f.restore();assert.equal(retry.status,200,JSON.stringify(retry));assert.equal(writes(h).filter(c=>c.method==='POST').length,1);
 assert.equal((await row(h,f.source.id)).status,'ACTIVE');assert.notEqual(retry.body.providerMeetingId,'5151');
});
for(const timing of ['before','after'])test(`fresh Restore survives DB publication failure ${timing}`,async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.legacyCancel()).status,200);
 const db=h.deps.getDb();let fail=true;
 const wrapped={prepare:sql=>db.prepare(sql),batch:async entries=>{if(!entries.some(entry=>entry.sql.startsWith('UPDATE lesson_instances SET')))return db.batch(entries);if(fail&&timing==='before'){fail=false;throw new Error('Synthetic DB unavailable');}const result=await db.batch(entries);if(fail){fail=false;throw new Error('Synthetic lost commit response');}return result;}};
 const source=strip(await readFile(new URL('../lib/zoom-lifecycle-v3.ts',import.meta.url),'utf8'));
 const {executeZoomLifecycleV3}=compile(source,{...h.deps,...h.zoom,getDb:()=>wrapped,...await import('../lib/zoom-occurrence-v3.mjs')},'return {executeZoomLifecycleV3};');
 const lesson=await db.prepare('SELECT * FROM lesson_instances WHERE id=?').bind(f.source.id).first();
 const options={kind:'RESTORE',operationId:crypto.randomUUID(),lesson,actorId:'qa-admin',authorized:async()=>true};
 await assert.rejects(executeZoomLifecycleV3(options));
 assert.equal((await row(h,f.source.id)).status,timing==='before'?'CANCELLED':'ACTIVE');
 const restored=await executeZoomLifecycleV3(options);assert.equal(restored.ok,true);assert.notEqual(restored.providerMeetingId,'5151');assert.equal(writes(h).filter(c=>c.method==='POST').length,1);
});
for(const mismatch of ['host','link','schedule','siblings','permission'])test(`fresh Restore fails closed on ${mismatch} and preserves its creation receipt`,async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.legacyCancel()).status,200);let created=false;
 h.hook(async c=>{
  if(c.method==='POST')created=true;
  if(c.method==='GET'&&created){
   const fresh=[...h.meetings.values()].find(m=>m.type===2);
   if(fresh&&mismatch==='host')fresh.host_id='wrong-host';
   if(fresh&&mismatch==='link')fresh.join_url='invalid-link';
   if(fresh&&mismatch==='schedule')fresh.duration=15;
   if(mismatch==='siblings')f.meeting.occurrences[0].duration=15;
   if(mismatch==='permission')await h.exec("UPDATE accounts SET status='ARCHIVED' WHERE id='qa-admin'");
  }
 });
 const failed=await f.restore();assert.notEqual(failed.status,200,JSON.stringify(failed));assert.equal((await row(h,f.source.id)).status,'CANCELLED');
 h.hook(null);assert.notEqual((await f.restore()).status,200);assert.equal(writes(h).filter(c=>c.method==='POST').length,1);
 const receipt=(await h.exec("SELECT metadata FROM audit_logs WHERE id=?",[`zoom-restored-provider:${f.source.id}`])).results[0];assert.ok(receipt);assert.ok(JSON.parse(receipt.metadata).meetingId);
});
test('externally recovered old occurrence blocks fresh Restore before creation',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.legacyCancel()).status,200);f.meeting.occurrences.unshift(structuredClone(f.initial.occurrences[0]));
 assert.equal((await f.restore()).status,409);assert.deepEqual(writes(h).map(c=>c.method),['DELETE']);assert.equal((await row(h,f.source.id)).status,'CANCELLED');
});
test('fresh Restore permission and Attendance guards preserve historical records and Notes',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.legacyCancel()).status,200);
 const restore={action:'restore_lesson',classId:f.source.class_id,occurrenceId:f.source.id};assert.equal((await h.call('qa-outsider','app',restore)).status,403);
 await h.exec('INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)VALUES(?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),f.source.class_id,f.source.teacher_id,f.source.id,'CLOSED',crypto.randomUUID(),crypto.randomUUID(),'2099-01-01T00:00:00Z','Preserved historical Note']);
 const before=await h.exec('SELECT * FROM attendance_sessions');assert.equal((await f.restore()).status,409);assert.deepEqual(await h.exec('SELECT * FROM attendance_sessions'),before);assert.equal(writes(h).filter(c=>c.method==='POST').length,0);
});
for(const fail of ['link','siblings','schedule'])test(`unverified ${fail} after PATCH fails closed`,async t=>{
 const f=await setup(t),{h}=f;let fired=false;
 h.hook(async c=>{if(c.method==='GET'&&fired){if(fail==='link')f.meeting.join_url='https://zoom.us/j/changed';if(fail==='siblings')f.meeting.occurrences[1].duration=90;if(fail==='schedule')f.meeting.occurrences[0].duration=15;}if(c.method==='PATCH')fired=true;});
 const result=await f.edit(f.source.id);assert.equal(result.status,409,JSON.stringify(result));assert.equal((await row(h,f.source.id)).start_time,'09:00');assert.equal(writes(h).length,1);
});
test('provider rejects PATCH-back: original never falsely ACTIVE',async t=>{
 const f=await setup(t),{h}=f;const booked=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(booked.status,201,JSON.stringify(booked));
 h.fail(c=>c.method==='PATCH');const failed=await f.cancel(booked.body.lessonId);assert.equal(failed.status,409);assert.equal((await row(h,f.source.id)).status,'REPLACED');assert.equal((await row(h,booked.body.lessonId)).status,'ACTIVE');
 assert.equal((await f.cancel(booked.body.lessonId)).status,409);assert.equal(writes(h).length,2);
});
test('restored one-off PATCH-back failure never reactivates the source or repeats the write',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.legacyCancel()).status,200);assert.equal((await f.restore()).status,200);
 const booked=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(booked.status,201,JSON.stringify(booked));
 const count=writes(h).length;h.fail(c=>c.method==='PATCH');
 assert.equal((await f.cancel(booked.body.lessonId)).status,409);assert.equal((await f.cancel(booked.body.lessonId)).status,409);
 assert.equal((await row(h,f.source.id)).status,'REPLACED');assert.equal((await row(h,booked.body.lessonId)).status,'ACTIVE');assert.equal(writes(h).length,count+1);
});
for(const status of ['OPEN','CLOSED'])test(`Attendance ${status} prevents mutation and keeps historical Notes`,async t=>{
 const f=await setup(t),{h}=f;await h.exec('INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)VALUES(?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),f.source.class_id,f.source.teacher_id,f.source.id,status,crypto.randomUUID(),crypto.randomUUID(),'2099-01-01T00:00:00Z','Historical lesson note']);
 const sessionsBefore=await h.exec('SELECT * FROM attendance_sessions WHERE lesson_instance_id=?',[f.source.id]);
 const before=await row(h,f.source.id);assert.equal((await f.edit(f.source.id)).status,409);assert.equal((await f.cancel()).status,409);assert.deepEqual(await row(h,f.source.id),before);assert.deepEqual(await h.exec('SELECT * FROM attendance_sessions WHERE lesson_instance_id=?',[f.source.id]),sessionsBefore);assert.equal(writes(h).length,0);
});
test('permission boundary and stale client reject before provider writes',async t=>{
 const f=await setup(t),{h}=f;const request={action:'edit_scheduled_lesson',classId:f.source.class_id,occurrenceId:f.source.id,operationId:crypto.randomUUID(),expected:f.source,lessonDate:h.date,startTime:'15:00',endTime:'16:00'};
 assert.equal((await h.call('qa-outsider','app',request)).status,403);
 const changed={...f.source,start_time:'08:00'};assert.equal((await f.edit(f.source.id,{},crypto.randomUUID(),changed)).status,409);assert.equal(writes(h).length,0);
});
test('disabled V3 retains legacy Regular edit but always PATCHes same-account Replacement',async t=>{
 const f=await setup(t,false,false);assert.equal((await f.edit(f.source.id)).body.code,'MANUAL_REBOOKING_REQUIRED');
 const booked=await f.h.call('qa-admin','zoom-schedule',f.body);assert.equal(booked.status,201,JSON.stringify(booked));assert.deepEqual(writes(f.h).map(c=>c.method),['PATCH']);
});

test('imported shared-series member preserves exact source identity and siblings',async t=>{
 const f=await setup(t),{h}=f;
 await h.exec("UPDATE zoom_class_mappings SET class_slot_id=NULL WHERE class_slot_id='qa-fixed-slot'");
 await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='zoom-series:5151:slot:qa-fixed-slot' WHERE slot_id='qa-fixed-slot'");
 const result=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(result.status,201,JSON.stringify(result));
 assert.equal(result.body.providerMeetingId,'5151');assert.deepEqual(f.meeting.occurrences[1],f.initial.occurrences[1]);assert.deepEqual(writes(h).map(c=>c.method),['PATCH']);
});
test('cross-account creation uses only target credentials and retains source cleanup receipt',async t=>{
 const f=await setup(t),{h}=f;const sibling=structuredClone(h.meetings.get('ZOOM_ACCOUNT_2:5151'));
 f.body.providerAccountKey='ZOOM_ACCOUNT_2';const booked=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(booked.status,201,JSON.stringify(booked));
 assert.ok(writes(h).some(c=>c.method==='POST'&&c.account==='ZOOM_ACCOUNT_2'));assert.ok(writes(h).some(c=>c.method==='DELETE'&&c.account==='ZOOM_ACCOUNT_1'));
 assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_2:5151'),sibling);
 const retry=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(retry.body.status,'BOOKED');assert.equal(writes(h).filter(c=>c.method==='POST').length,1);
 const receipt=(await h.exec("SELECT metadata FROM audit_logs WHERE action='ZOOM_REPLACEMENT_BOOKING' AND entity_id=?",[f.body.bookingId])).results[0];assert.equal(JSON.parse(receipt.metadata).resource.account,'ZOOM_ACCOUNT_1');
});
test('cross-account Replacement after fresh Restore cleans up the new source identity only',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.legacyCancel()).status,200);const restored=await f.restore();assert.equal(restored.status,200,JSON.stringify(restored));
 const sourceId=restored.body.providerMeetingId;
 assert.equal((await f.edit(f.source.id,{lessonDate:h.date,startTime:'11:00',endTime:'12:00'})).status,200);
 const original=structuredClone(f.meeting),other=structuredClone(h.meetings.get('ZOOM_ACCOUNT_2:5151'));
 const booked=await h.call('qa-admin','zoom-schedule',{...f.body,providerAccountKey:'ZOOM_ACCOUNT_2'});assert.equal(booked.status,201,JSON.stringify(booked));
 assert.ok(!h.meetings.has(`ZOOM_ACCOUNT_1:${sourceId}`));assert.deepEqual(f.meeting,original);assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_2:5151'),other);
 assert.equal((await row(h,f.source.id)).status,'REPLACED');assert.equal(writes(h).filter(c=>c.method==='POST').length,2);
 assert.ok(writes(h).some(c=>c.method==='DELETE'&&c.account==='ZOOM_ACCOUNT_1'&&c.path===`/v2/meetings/${sourceId}`&&c.query===''));
 const retry=await h.call('qa-admin','zoom-schedule',{...f.body,providerAccountKey:'ZOOM_ACCOUNT_2'});assert.equal(retry.body.status,'BOOKED');assert.equal(writes(h).filter(c=>c.method==='POST').length,2);
});
test('provider occurrence ID rotation is reconciled; cancel uses the new exact ID',async t=>{
 const f=await setup(t),{h}=f;let changed=false;
 h.hook(async c=>{if(c.method==='PATCH')changed=true;if(c.method==='GET'&&changed)f.meeting.occurrences[0].occurrence_id='rotated-id';});
 const result=await f.edit(f.source.id);assert.equal(result.status,200,JSON.stringify(result));h.hook(null);
 assert.equal((await f.legacyCancel()).status,200);assert.equal(writes(h)[1].query,'?occurrence_id=rotated-id');assert.deepEqual(f.meeting.occurrences[0],f.initial.occurrences[1]);
});
for(const timing of ['before','after'])test(`provider success followed by DB ${timing==='before'?'publication failure':'lost commit response'} reconciles without second PATCH`,async t=>{
 const f=await setup(t),{h}=f;const db=h.deps.getDb();let fail=true;
 const wrapped={prepare:sql=>db.prepare(sql),batch:async entries=>{if(!entries.some(entry=>entry.sql.startsWith('UPDATE lesson_instances SET')))return db.batch(entries);if(fail&&timing==='before'){fail=false;throw new Error('Synthetic DB unavailable');}const result=await db.batch(entries);if(fail){fail=false;throw new Error('Synthetic lost commit response');}return result;}};
 const source=strip(await readFile(new URL('../lib/zoom-lifecycle-v3.ts',import.meta.url),'utf8'));
 const {executeZoomLifecycleV3}=compile(source,{...h.deps,...h.zoom,getDb:()=>wrapped,...await import('../lib/zoom-occurrence-v3.mjs')},'return {executeZoomLifecycleV3};');
 const options={kind:'EDIT',operationId:crypto.randomUUID(),lesson:f.source,target:{lesson_date:h.date,start_time:'15:00',end_time:'16:00'},actorId:'qa-admin',authorized:async()=>true};
 await assert.rejects(executeZoomLifecycleV3(options));assert.equal(writes(h).length,1);
 const recovered=await executeZoomLifecycleV3(timing==='before'?{...options,operationId:crypto.randomUUID()}:options);assert.equal(recovered.ok,true);assert.equal(writes(h).length,1);assert.equal((await row(h,f.source.id)).start_time,'15:00');
});
test('rolling materialization preserves a V3 Regular override and never recreates its source date',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.edit(f.source.id)).status,200);
 const source=strip(await readFile(new URL('../lib/regular-lesson-materialization.ts',import.meta.url),'utf8'));
 const {materializeFutureRegularLessons}=compile(source,{...h.deps,...h.zoom},'return {materializeFutureRegularLessons};');
 await materializeFutureRegularLessons(h.deps.getDb(),f.source.class_id,h.today,8);
 const saved=await row(h,f.source.id);assert.equal(saved.status,'ACTIVE');assert.equal(saved.start_time,'15:00');assert.equal(String(saved.lesson_date).slice(0,10),h.deps.addDays(h.date,1));
 const originals=await h.exec("SELECT id FROM lesson_instances WHERE class_id=? AND class_slot_id=? AND lesson_date=?",[f.source.class_id,f.source.class_slot_id,h.date]);assert.equal(originals.results.length,0);
});


test('confirmed edit refreshes without reload even when browser storage is unavailable',async()=>{
 const component=await readFile(new URL('../components/zoom-schedule.tsx',import.meta.url),'utf8');
 const code=component.slice(component.indexOf('  async function saveEdit('),component.indexOf('  async function restoreSelected('));
 const calls=[],draft={operationId:'stable-client-id',lesson:{id:'exact',class_id:'class',updated_at:'version'},lessonDate:'2026-11-01',startTime:'09:00',endTime:'10:00'};
 const saveEdit=compile(code,{editDraft:draft,mutationInFlight:{current:false},setBusy:value=>calls.push(['busy',value]),request:async(url,init)=>{calls.push(['request',url,JSON.parse(init.body)]);return{ok:true};},signalMutation:()=>{throw new Error('Storage denied');},setEditDraft:value=>calls.push(['draft',value]),setDrawer:value=>calls.push(['drawer',value]),notify:message=>calls.push(['notify',message]),load:async(...args)=>calls.push(['refresh',...args])},'return saveEdit;');
 await saveEdit({preventDefault(){}});
 const body=calls.find(call=>call[0]==='request')[2];assert.equal(body.operationId,draft.operationId);assert.deepEqual(body.expected,draft.lesson);assert.equal(body.occurrenceId,'exact');assert.ok(calls.some(call=>call[0]==='drawer'&&call[1]===false));assert.deepEqual(calls.find(call=>call[0]==='refresh'),['refresh',true,true]);
});


for(const postgres of [false,true])for(const v3 of [false,true])test(`Teacher PENDING → approval → cancel preserves recurring identity (Postgres=${postgres}, V3=${v3})`,async t=>{
 const f=await setup(t,postgres,v3),{h}=f;
 f.meeting.password='original-passcode';f.initial.password='original-passcode';
 const pending=await h.call('ngck','zoom-schedule',f.body);
 assert.equal(pending.status,201,JSON.stringify(pending));assert.equal(pending.body.status,'PENDING');
 assert.equal(writes(h).length,0);assert.deepEqual(f.meeting,f.initial);assert.equal((await row(h,f.source.id)).status,'ACTIVE');
 const approve={action:'approve',bookingId:f.body.bookingId,providerAccountKey:'ZOOM_ACCOUNT_1'};
 assert.equal((await h.call('ngck','zoom-schedule',approve)).status,403);
 const approved=await h.call('qa-admin','zoom-schedule',approve);
 assert.equal(approved.status,200,JSON.stringify(approved));assert.equal(approved.body.providerMeetingId,'5151');
 assert.equal((await row(h,f.source.id)).status,'REPLACED');
 const replacement=await row(h,approved.body.lessonId);assert.equal(replacement.replaces_lesson_id,f.source.id);
 assert.equal((await h.call('qa-admin','zoom-schedule',approve)).status,200);
 assert.deepEqual(writes(h).map(c=>c.method),['PATCH']);
 const schedule=await h.call('qa-admin','zoom-schedule');
 const item=schedule.body.items.find(r=>r.occurrence_id===replacement.id);
 assert.equal(item.zoom_meeting_id,'5151');assert.equal(item.zoom_join_url,f.initial.join_url);
 assert.equal(f.meeting.password,'original-passcode');assert.deepEqual(f.meeting.occurrences[1],f.initial.occurrences[1]);
 assert.equal((await f.cancel(replacement.id)).status,200);
 assert.equal((await f.cancel(replacement.id)).status,200);
 assert.equal((await row(h,f.source.id)).status,'ACTIVE');assert.equal((await row(h,replacement.id)).status,'CANCELLED');
 assert.deepEqual(f.meeting,f.initial);
 assert.deepEqual(writes(h).map(c=>c.method),['PATCH','PATCH']);
 assert.ok(writes(h).every(c=>c.query==='?occurrence_id=ZOOM_ACCOUNT_1-occ'));
 for(const call of writes(h))assert.deepEqual(Object.keys(call.body).sort(),['duration','start_time','timezone']);
});
test('Teacher Submit → Admin Approve → Cancel Replacement tolerates Postgres microsecond timestamps in frozen snapshots',async t=>{
 const f=await setup(t,true),{h}=f;
 const pending=await h.call('ngck','zoom-schedule',f.body);assert.equal(pending.status,201,JSON.stringify(pending));assert.equal(pending.body.status,'PENDING');
 // The JS driver truncates timestamptz to milliseconds; real Postgres stores microseconds.
 for(const table of ['accounts','teachers','classes','class_weekly_slots','class_slot_provider_mappings','zoom_class_mappings','lesson_instances','zoom_booking_requests','audit_logs'])
  for(const column of ['created_at','updated_at'])await h.exec(`UPDATE ${table} SET ${column}='2026-01-01T00:00:00.123456Z' WHERE ${column} IS NOT NULL`).catch(()=>undefined);
 const approve={action:'approve',bookingId:f.body.bookingId,providerAccountKey:'ZOOM_ACCOUNT_1'};
 const approved=await h.call('qa-admin','zoom-schedule',approve);assert.equal(approved.status,200,JSON.stringify(approved));
 assert.equal((await row(h,f.source.id)).status,'REPLACED');
 assert.equal((await f.cancel(approved.body.lessonId)).status,200);
 assert.equal((await row(h,f.source.id)).status,'ACTIVE');assert.equal((await row(h,approved.body.lessonId)).status,'CANCELLED');
 assert.deepEqual(writes(h).map(c=>c.method),['PATCH','PATCH']);assert.deepEqual(f.meeting,f.initial);
});
test('Class mapping change after a V3 edit blocks reuse of obsolete provider resources',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.edit(f.source.id)).status,200);
 await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='9999' WHERE slot_id='qa-fixed-slot'");
 const blocked=await f.cancel();assert.equal(blocked.status,409);assert.equal(writes(h).length,1);assert.equal((await row(h,f.source.id)).status,'ACTIVE');
});
test('Class Restore receipt supersedes a stale one-off projection without changing slot ownership guards',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.legacyCancel()).status,200);assert.equal((await f.restore()).status,200);
 const key=`zoom-restored-provider:${f.source.id}`,saved=(await h.exec('SELECT metadata FROM audit_logs WHERE id=?',[key])).results[0];
 const newer={...JSON.parse(saved.metadata),meetingId:'9998',joinUrl:'https://zoom.us/j/9998'};
 await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?',[JSON.stringify(newer),key]);
 await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='9999' WHERE slot_id='qa-fixed-slot'");
 await h.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='9999' WHERE class_slot_id='qa-fixed-slot'");
 const projection=await h.call('qa-admin','zoom-schedule');assert.equal(projection.body.items.find(r=>r.occurrence_id===f.source.id).zoom_meeting_id,'9998');
 const before=writes(h).length;assert.equal((await f.edit(f.source.id)).status,409);assert.equal(writes(h).length,before);
});


test('confirmed Regular edit publishes refresh scopes to the saved Class team',async t=>{
 const f=await setup(t),{h}=f;h.notices.length=0;
 const body={action:'edit_scheduled_lesson',classId:f.source.class_id,occurrenceId:f.source.id};
 const capture=await h.publication.captureUpdateRecipients(h.db,'/api/app',body,false,'qa-admin'),tasks=[];
 const response=await withDatabaseUpdates(time=>tasks.push(h.publication.publishCommittedUpdate(h.db,h.env,capture,body,{ok:true},time)),()=>f.edit(f.source.id));
 assert.equal(response.status,200);await Promise.all(tasks);
 assert.ok(h.notices.some(notice=>notice.account==='qa-ngck'&&notice.scopes.includes('zoom')&&notice.scopes.includes('app')));assert.ok(h.notices.some(notice=>notice.account==='qa-junwei'));assert.ok(!h.notices.some(notice=>notice.account==='qa-outsider'));
});

for(const action of ['approve','cancel_lesson'])test(`Replacement ${action} publishes immediate Class/Zoom/Timetable invalidation with V3 off`,async t=>{
 const f=await setup(t,false,false),{h}=f;
 await h.call('ngck','zoom-schedule',f.body);
 let body={action:'approve',bookingId:f.body.bookingId,providerAccountKey:'ZOOM_ACCOUNT_1'},path='/api/zoom-schedule';
 if(action==='cancel_lesson'){
  const approved=await h.call('qa-admin','zoom-schedule',body);assert.equal(approved.status,200);
  body={action,classId:f.source.class_id,occurrenceId:approved.body.lessonId,lessonDate:f.body.lessonDate};path='/api/app';
 }
 h.notices.length=0;
 const capture=await h.publication.captureUpdateRecipients(h.db,path,body,false,'qa-admin'),tasks=[];
 const response=await withDatabaseUpdates(time=>tasks.push(h.publication.publishCommittedUpdate(h.db,h.env,capture,body,{ok:true},time)),()=>h.call('qa-admin',path==='/api/app'?'app':'zoom-schedule',body));
 assert.equal(response.status,200,JSON.stringify(response));await Promise.all(tasks);
 assert.ok(h.notices.some(n=>n.account==='qa-ngck'&&n.scopes.includes('zoom')&&n.scopes.includes('app')));
 assert.ok(h.notices.some(n=>n.account==='qa-junwei'));assert.ok(!h.notices.some(n=>n.account==='qa-outsider'));
});

for(const postgres of [false,true])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])test(`approval switches back to source account and publishes exact account identity (${account}, ${postgres?'Postgres':'SQLite'})`,async t=>{
 const f=await setup(t,postgres,false),{h}=f;
 const other=account==='ZOOM_ACCOUNT_1'?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1';
 if(account==='ZOOM_ACCOUNT_2'){
  await h.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='6161' WHERE class_slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='6161' WHERE slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key=? WHERE class_slot_id='qa-fixed-slot'",[account]);
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key=? WHERE slot_id='qa-fixed-slot'",[account]);
  h.meetings.set(`${account}:5151`,structuredClone(f.meeting));
 }
 if(account==='ZOOM_ACCOUNT_2'){
  await h.exec("UPDATE zoom_class_mappings SET class_slot_id=NULL WHERE class_slot_id='qa-fixed-slot'");
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='zoom-series:5151:slot:qa-fixed-slot' WHERE slot_id='qa-fixed-slot'");
 }
 const mappings=await h.identity(),before=structuredClone(h.meetings.get(`${account}:5151`));
 const pending=await h.call('ngck','zoom-schedule',{...f.body,providerAccountKey:other,originalProviderAccountKey:account});
 assert.equal(pending.status,201,JSON.stringify(pending));assert.equal(pending.body.status,'PENDING');assert.deepEqual(writes(h),[]);
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:f.body.bookingId,providerAccountKey:account});
 assert.equal(approved.status,200,JSON.stringify(approved));
 const booking=(await h.exec('SELECT * FROM zoom_booking_requests WHERE id=?',[f.body.bookingId])).results[0];
 assert.equal(h.calls.filter(call=>call.method==='GET'&&call.path==='/v2/meetings/5151').length,3,'one resolution, pre-mutation verification and post-mutation verification');
 assert.equal(booking.provider_account_key,account);assert.equal(booking.provider_meeting_id,'5151');assert.equal(booking.status,'BOOKED');
 assert.equal(booking.provider_meeting_kind,'RECURRING');assert.equal((await row(h,f.source.id)).status,'REPLACED');
 const replacement=await row(h,approved.body.lessonId);assert.equal(replacement.replaces_lesson_id,f.source.id);assert.equal(replacement.class_slot_id,f.source.class_slot_id);
 assert.deepEqual(writes(h).map(call=>[call.account,call.method,call.query]),[[account,'PATCH','?occurrence_id=ZOOM_ACCOUNT_1-occ']]);
 const moved=h.meetings.get(`${account}:5151`);assert.deepEqual(moved.occurrences[1],before.occurrences[1]);assert.equal(moved.join_url,before.join_url);
 assert.ok(!moved.occurrences.some(occ=>Date.parse(occ.start_time)===Date.parse(before.occurrences[0].start_time)));
 const retried=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:f.body.bookingId,providerAccountKey:account});assert.equal(retried.status,200);assert.equal(writes(h).length,1);
 const projected=await h.call('qa-admin','zoom-schedule');const item=projected.body.items.find(item=>item.occurrence_id===replacement.id);assert.equal(item.provider_account_key,account);assert.equal(item.zoom_meeting_id,'5151');
 assert.deepEqual(await h.identity(),mappings);
});

test('uncertain same-account approval cannot fall through to cross-account creation on retry',async t=>{
 const f=await setup(t),{h}=f;
 assert.equal((await h.call('ngck','zoom-schedule',f.body)).body.status,'PENDING');
 let patched=false;h.hook(call=>{if(call.method==='PATCH')patched=true;});h.fail(call=>patched&&call.method==='GET');
 const uncertain=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:f.body.bookingId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(uncertain.status,409);assert.equal(writes(h).length,1);
 h.fail(null);h.hook(null);
 const switched=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:f.body.bookingId,providerAccountKey:'ZOOM_ACCOUNT_2'});
 assert.equal(switched.status,409,JSON.stringify(switched));assert.equal(switched.body.code,'ZOOM_V3_BLOCKED');
 assert.deepEqual(writes(h).map(call=>call.method),['PATCH']);
 assert.equal((await h.exec('SELECT status FROM zoom_booking_requests WHERE id=?',[f.body.bookingId])).results[0].status,'PENDING');
 const reconciled=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:f.body.bookingId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(reconciled.status,200,JSON.stringify(reconciled));assert.equal(writes(h).length,1);
});
// Edit Class changes the weekly series and Zoom gives the same lessons new occurrence IDs.
async function renumbered(t,postgres=false){
 const f=await setup(t,postgres),{h}=f;
 const booked=await h.call('qa-admin','zoom-schedule',f.body);assert.equal(booked.status,201,JSON.stringify(booked));
 const undone=await f.cancel(booked.body.lessonId);assert.equal(undone.status,200,JSON.stringify(undone));assert.equal((await row(h,f.source.id)).status,'ACTIVE');
 const pointer=async()=>JSON.parse((await h.exec('SELECT metadata FROM audit_logs WHERE id=?',[`zoom-v3-resource:${f.source.id}`])).results[0].metadata);
 assert.equal((await pointer()).resource.occurrenceId,'ZOOM_ACCOUNT_1-occ');
 f.meeting.occurrences=f.meeting.occurrences.map((item,index)=>({...item,occurrence_id:`new-${index}`}));
 h.calls.length=0;
 return {...f,pointer,regular:f.meeting.occurrences.find(item=>item.start_time.startsWith(h.date)||Date.parse(item.start_time)===Date.parse(`${h.date}T09:00:00+08:00`))};
}
for(const postgres of [false,true])test(`a Regular whose Zoom occurrence ID changed can be cancelled and restored (${postgres?'Postgres':'SQLite'})`,async t=>{
 const f=await renumbered(t,postgres),{h}=f;
 const cancelled=await f.cancel();assert.equal(cancelled.status,200,JSON.stringify(cancelled));assert.equal((await row(h,f.source.id)).status,'CANCELLED');
 assert.equal((await f.pointer()).resource.occurrenceId,f.regular.occurrence_id);
 f.regular.occurrence_id='newer';
 const restored=await f.restore();assert.equal(restored.status,200,JSON.stringify(restored));assert.equal((await row(h,f.source.id)).status,'ACTIVE');
 assert.equal((await f.pointer()).resource.occurrenceId,'newer');assert.deepEqual(writes(h),[]);
});
test('a Regular whose Zoom occurrence ID changed can be replaced and edited under its new ID',async t=>{
 const f=await renumbered(t),{h}=f,id=f.regular.occurrence_id,others=structuredClone(f.meeting.occurrences.filter(item=>item!==f.regular));
 const booked=await h.call('qa-admin','zoom-schedule',{...f.body,bookingId:crypto.randomUUID()});assert.equal(booked.status,201,JSON.stringify(booked));assert.equal(booked.body.providerMeetingId,'5151');
 assert.deepEqual(writes(h).map(call=>[call.method,call.query]),[['PATCH',`?occurrence_id=${id}`]]);
 assert.equal((await f.cancel(booked.body.lessonId)).status,200);assert.equal((await row(h,f.source.id)).status,'ACTIVE');
 f.regular.occurrence_id='newer';h.calls.length=0;
 const edited=await f.edit(f.source.id);assert.equal(edited.status,200,JSON.stringify(edited));
 assert.deepEqual(writes(h).map(call=>call.query),['?occurrence_id=newer']);assert.deepEqual(f.meeting.occurrences.filter(item=>item!==f.regular),others);
});
test('a Cancel that was blocked by the old occurrence ID succeeds when pressed again',async t=>{
 const f=await renumbered(t),{h}=f,time=f.regular.start_time;
 f.regular.start_time=`${h.deps.addDays(h.date,3)}T09:00:00+08:00`;
 assert.equal((await f.cancel()).status,409);assert.equal((await row(h,f.source.id)).status,'ACTIVE');
 f.regular.start_time=time;
 const cancelled=await f.cancel();assert.equal(cancelled.status,200,JSON.stringify(cancelled));assert.deepEqual(writes(h),[]);
});
for(const reason of ['two lessons at its time','no lesson at its time','another length','the old ID at another time','the old ID deleted'])test(`a changed occurrence ID is never guessed: ${reason}`,async t=>{
 const f=await renumbered(t),{h}=f;
 if(reason.startsWith('two'))f.meeting.occurrences.push({...f.regular,occurrence_id:'twin'});
 if(reason.startsWith('no '))f.meeting.occurrences=f.meeting.occurrences.filter(item=>item!==f.regular);
 if(reason==='another length')f.regular.duration=90;
 if(reason.startsWith('the old ID'))f.meeting.occurrences.push({...f.regular,occurrence_id:'ZOOM_ACCOUNT_1-occ',...(reason.endsWith('deleted')?{status:'deleted'}:{start_time:`${h.deps.addDays(h.date,3)}T09:00:00+08:00`})});
 const blocked=await f.cancel();assert.equal(blocked.status,409,JSON.stringify(blocked));assert.equal((await row(h,f.source.id)).status,'ACTIVE');
 const replaced=await h.call('qa-admin','zoom-schedule',{...f.body,bookingId:crypto.randomUUID()});assert.notEqual(replaced.body.status,'BOOKED');assert.equal((await row(h,f.source.id)).status,'ACTIVE');assert.deepEqual(writes(h),[]);
});
// Edit Class also changed the lesson's own time; its saved Zoom record still names the old one.
async function retimed(t,postgres=false){
 const f=await renumbered(t,postgres),{h}=f;
 await h.exec("UPDATE lesson_instances SET start_time='11:00',end_time='13:00' WHERE id=?",[f.source.id]);
 Object.assign(f.regular,{start_time:`${h.date}T11:00:00+08:00`,duration:120});
 assert.deepEqual((await f.pointer()).schedule,{startTime:`${h.date}T09:00:00+08:00`,duration:60});
 return f;
}
for(const postgres of [false,true])test(`a Regular that Edit Class moved to a new time can be replaced and comes back to that time (${postgres?'Postgres':'SQLite'})`,async t=>{
 const f=await retimed(t,postgres),{h}=f,id=f.regular.occurrence_id;
 const booked=await h.call('qa-admin','zoom-schedule',{...f.body,bookingId:crypto.randomUUID()});assert.equal(booked.status,201,JSON.stringify(booked));assert.equal(booked.body.providerMeetingId,'5151');
 assert.deepEqual(writes(h).map(call=>[call.method,call.query]),[['PATCH',`?occurrence_id=${id}`]]);
 const undone=await f.cancel(booked.body.lessonId);assert.equal(undone.status,200,JSON.stringify(undone));
 assert.equal(Date.parse(f.regular.start_time),Date.parse(`${h.date}T11:00:00+08:00`));assert.equal(f.regular.duration,120);
 const saved=await row(h,f.source.id);assert.deepEqual([saved.status,String(saved.start_time).slice(0,5)],['ACTIVE','11:00']);
});
test('a Regular that Edit Class moved to a new time can be cancelled and restored',async t=>{
 const f=await retimed(t),{h}=f;
 const cancelled=await f.cancel();assert.equal(cancelled.status,200,JSON.stringify(cancelled));
 assert.deepEqual((await f.pointer()).schedule,{startTime:`${h.date}T11:00:00+08:00`,duration:120});
 const restored=await f.restore();assert.equal(restored.status,200,JSON.stringify(restored));assert.equal((await row(h,f.source.id)).status,'ACTIVE');assert.deepEqual(writes(h),[]);
});
test('a Replacement approval that was blocked with the old time succeeds when approved again',async t=>{
 const f=await retimed(t),{h}=f,bookingId=crypto.randomUUID();
 const pending=await h.call('ngck','zoom-schedule',{...f.body,bookingId});assert.equal(pending.body.status,'PENDING',JSON.stringify(pending));
 const approve=()=>h.call('qa-admin','zoom-schedule',{action:'approve',bookingId});
 const start=f.regular.start_time;f.regular.start_time=`${h.date}T12:00:00+08:00`;
 assert.equal((await approve()).status,409,'Zoom does not show the lesson at its time');assert.deepEqual(writes(h),[]);
 const key=`zoom-v3:booking-${bookingId}`,receipt=JSON.parse((await h.exec('SELECT metadata FROM audit_logs WHERE id=?',[key])).results[0].metadata);
 assert.equal(receipt.phase,'PREPARED');
 await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?',[JSON.stringify({...receipt,before:{startTime:`${h.date}T09:00:00+08:00`,duration:60}}),key]);
 f.regular.start_time=start;
 const approved=await approve();assert.equal(approved.status,200,JSON.stringify(approved));assert.equal(writes(h).length,1);assert.equal((await row(h,f.source.id)).status,'REPLACED');
});
