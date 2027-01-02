import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';

// Owner rule: a cancelled Regular is restored into the Class's own Zoom meeting, never a new one,
// also when it was cancelled before the Class used Zoom and so has no saved Zoom record.
const id='qa-zoom-source';
const writes=h=>h.calls.filter(c=>['POST','PATCH','DELETE'].includes(c.method));
async function setup(t,postgres=false){
 const h=await zoomRepairFixture(t,postgres,false);
 const row=async()=>(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[id])).results[0];
 const source=await row(),meeting=h.meetings.get('ZOOM_ACCOUNT_1:5151');
 meeting.occurrences.push({occurrence_id:'sibling',start_time:`${h.deps.addDays(h.date,7)}T09:00:00+08:00`,duration:60,status:'available'});
 await h.exec('UPDATE class_weekly_slots SET weekday=? WHERE id=?',[new Date(h.date+'T00:00:00Z').getUTCDay(),source.class_slot_id]);
 await h.exec("UPDATE lesson_instances SET status='CANCELLED',reason='Cancelled by Teacher' WHERE id=?",[id]);
 const call=(action,actor='qa-admin')=>h.call(actor,'app',{action,classId:source.class_id,occurrenceId:id,lessonDate:h.date,reason:'Test'});
 const receipt=phase=>h.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_RESTORE_PROVIDER','LESSON_INSTANCE',?,?)",
  [`zoom-restored-provider:${id}`,'qa-admin',id,JSON.stringify({phase,operationId:'old-operation',providerAccountKey:'ZOOM_ACCOUNT_1',classId:source.class_id,oldMeetingId:'5151',hostId:meeting.host_id,meetingId:'7777',
   input:{topic:'Old',startTime:`${h.date}T${String(source.start_time).slice(0,5)}:00`,duration:60,timezone:'Asia/Kuala_Lumpur'}})]);
 const shown=async()=>(await h.call('qa-admin','zoom-schedule')).body.items.find(item=>item.occurrence_id===id);
 return {h,row,source,meeting,call,receipt,shown,initial:structuredClone(meeting)};
}

for(const postgres of [false,true])test(`no saved Zoom record: Restore uses the Class meeting and Zoom is not changed (${postgres?'Postgres':'SQLite'})`,async t=>{
 const f=await setup(t,postgres),{h}=f,slots=await h.identity(),history=await h.exec('SELECT * FROM attendance_records ORDER BY id'),revision=(await f.row()).qr_revision;
 const restored=await f.call('restore_lesson');
 assert.equal(restored.status,200,JSON.stringify(restored));assert.equal(restored.body.providerMeetingId,'5151');assert.equal(restored.body.reactivatedOccurrence.zoom_join_url,f.initial.join_url);
 const saved=await f.row();assert.equal(saved.status,'ACTIVE');assert.equal(saved.reason,null);assert.equal(saved.qr_revision,revision);
 const item=await f.shown();assert.equal(item.zoom_meeting_id,'5151');
 assert.equal((await f.call('restore_lesson')).status,200);
 assert.equal((await f.call('cancel_lesson')).status,200);assert.equal((await f.call('restore_lesson')).body.providerMeetingId,'5151');
 assert.deepEqual(writes(h),[]);assert.deepEqual(f.meeting,f.initial);assert.deepEqual(await h.identity(),slots);assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),history);
});

for(const reason of ['date','length','deleted','host','unreachable'])test(`Restore stays cancelled and creates nothing when the Class meeting has the wrong ${reason}`,async t=>{
 const f=await setup(t),{h}=f;
 if(reason==='date')f.meeting.occurrences.shift();
 if(reason==='length')f.meeting.occurrences[0].duration=90;
 if(reason==='deleted')f.meeting.occurrences[0].status='deleted';
 if(reason==='host')f.meeting.host_id='other-host';
 if(reason==='unreachable')h.meetings.delete('ZOOM_ACCOUNT_1:5151');
 const result=await f.call('restore_lesson');
 assert.equal(result.status,reason==='unreachable'?502:409,JSON.stringify(result));assert.equal((await f.row()).status,'CANCELLED');assert.deepEqual(writes(h),[]);
 if(['date','length','deleted'].includes(reason))assert.match(result.body.error,/has no lesson on .* stays cancelled and no new Zoom meeting was created/);
});

test('Restore is refused while the same Zoom account time is booked, for outsiders, and off the Weekly Schedule',async t=>{
 const f=await setup(t),{h}=f,time=value=>String(value).slice(0,5);
 assert.equal((await f.call('restore_lesson','qa-outsider')).status,403);
 const bookingId=crypto.randomUUID();
 const booking=await h.call('ngck','zoom-schedule',{action:'submit',bookingId,classId:f.source.class_id,teacherId:'qa-ngck',type:'EXTRA',classSlotId:f.source.class_slot_id,lessonDate:h.date,startTime:time(f.source.start_time),endTime:time(f.source.end_time),providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});
 assert.equal(booking.status,201,JSON.stringify(booking));
 const busy=await f.call('restore_lesson');assert.equal(busy.status,409);assert.match(busy.body.error,/now booked/);
 assert.equal((await h.call('ngck','zoom-schedule',{action:'cancel',bookingId})).status,200);
 await h.exec('UPDATE class_weekly_slots SET weekday=? WHERE id=?',[(new Date(h.date+'T00:00:00Z').getUTCDay()+1)%7,f.source.class_slot_id]);
 assert.equal((await f.call('restore_lesson')).body.code,'ZOOM_RESTORE_SCHEDULE_MISMATCH');
 assert.equal((await f.row()).status,'CANCELLED');assert.deepEqual(writes(h),[]);
});

for(const phase of ['READY','CANCELLED'])test(`an old ${phase} Restore receipt owns no meeting: the lesson goes back to the Class meeting and shows its ID`,async t=>{
 const f=await setup(t);await f.receipt(phase);
 const restored=await f.call('restore_lesson');assert.equal(restored.status,200,JSON.stringify(restored));assert.equal(restored.body.providerMeetingId,'5151');
 const item=await f.shown();assert.equal(item.zoom_meeting_id,'5151');assert.deepEqual(writes(f.h),[]);
});

test('an unfinished creation is reconciled as recorded and never posted again',async t=>{
 const f=await setup(t);await f.receipt('CREATING');
 assert.notEqual((await f.call('restore_lesson')).status,200);assert.equal((await f.row()).status,'CANCELLED');assert.deepEqual(writes(f.h),[]);
});

test('an already ACTIVE Regular without a Zoom record is left unchanged',async t=>{
 const f=await setup(t);await f.h.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id=?",[id]);
 const result=await f.call('restore_lesson');assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.body.unchanged,true);assert.deepEqual(writes(f.h),[]);
});
