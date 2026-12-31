import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {constructZoomClassPrefill} from '../lib/zoom-import-prefill.mjs';
const posts=h=>h.calls.filter(c=>c.method==='POST');
const deletes=h=>h.calls.filter(c=>c.method==='DELETE');
const state=async(h,id)=>(await h.exec('SELECT * FROM zoom_booking_requests WHERE id=?',[id])).results[0];
const lesson=async(h,id)=>(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[id])).results[0];
async function setup(t,{account='ZOOM_ACCOUNT_1',source='created',postgres=false,team=false}={}){
 const h=await zoomRepairFixture(t,postgres);
 const dates=[h.date,h.deps.addDays(h.date,2)];
 let classId,slotId,originalId,meetingId;
 if(source==='imported'){
  meetingId='9191';const base=structuredClone(h.meetings.get("ZOOM_ACCOUNT_1:5151"));
  h.meetings.set(`${account}:${meetingId}`,{...base,id:9191,topic:'Shared · Math',start_time:`${dates[0]}T09:00:00+08:00`,duration:60,occurrences:[],recurrence:{type:2,repeat_interval:1,weekly_days:dates.map(d=>new Date(d+'T00:00:00Z').getUTCDay()+1).join(',')}});
  await h.zoom.updateZoomMeeting(account,await h.zoom.getZoomAccessToken(account),9191,{startTime:`${dates[0]}T09:00:00`,recurrence:{type:2,repeatInterval:1,weeklyDays:h.meetings.get(`${account}:9191`).recurrence.weekly_days,endTimes:50}});
  const draft=constructZoomClassPrefill({providerAccountKey:account,meetingId,hostId:'qa-host',topic:'Shared · Math',weeklySchedules:dates.map(startDate=>({startDate,startTime:'09:00',endTime:'10:00'}))},()=>crypto.randomUUID());
  draft.teacherIds=['qa-ngck','qa-junwei'];draft.weeklySlots.forEach(s=>{s.assignmentMode=team?'TEAM':'FIXED';s.teacherIds=team?[]:['qa-ngck'];});
  const saved=await h.call('qa-admin','app',{action:'add_class',...draft,subject:'Math',startDate:dates[0],calendarSyncEnabled:false});assert.equal(saved.status,201,JSON.stringify(saved));
  classId=saved.body.id;slotId=draft.weeklySlots[1].id;
  originalId=(await h.exec("SELECT id FROM lesson_instances WHERE class_id=? AND class_slot_id=? AND lesson_date=?",[classId,slotId,dates[1]])).results[0].id;
 }else{
  const slot={id:crypto.randomUUID(),startDate:dates[0],startTime:'09:00',endTime:'10:00',platformType:'ZOOM',providerAccountKey:account,assignmentMode:team?'TEAM':'FIXED',teacherIds:team?[]:['qa-ngck'],status:'ACTIVE'};
  const saved=await h.call('qa-admin','app',{action:'add_class',mutationId:crypto.randomUUID(),name:'Created cleanup',subject:'Math',teacherIds:['qa-ngck','qa-junwei'],startDate:dates[0],weeklySlots:[slot],calendarSyncEnabled:false});assert.equal(saved.status,201,JSON.stringify(saved));
  classId=saved.body.id;slotId=slot.id;originalId=(await h.exec('SELECT id FROM lesson_instances WHERE class_id=? AND lesson_date=?',[classId,dates[0]])).results[0].id;
  meetingId=(await h.exec('SELECT zoom_meeting_id FROM zoom_class_mappings WHERE class_id=?',[classId])).results[0].zoom_meeting_id;
 }
 const original=await lesson(h,originalId);original.lesson_date=String(original.lesson_date).slice(0,10);const targetAccount=account==='ZOOM_ACCOUNT_1'?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1';
 const body={action:'submit',bookingId:crypto.randomUUID(),classId,teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,4),startTime:'16:00',endTime:'17:00',providerAccountKey:targetAccount,originalLessonId:originalId,classSlotId:slotId,originalProviderAccountKey:account,originalMeetingId:meetingId};
 h.calls.length=0;return{h,body,account,meetingId,classId,slotId,originalId,original};
}
const book=async(f,approval=false)=>{
 if(approval){const pending=await f.h.call('ngck','zoom-schedule',f.body);assert.equal(pending.body.status,'PENDING');assert.equal(deletes(f.h).length,0);assert.equal(posts(f.h).length,0);return f.h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:f.body.bookingId});}
 return f.h.call('qa-admin','zoom-schedule',f.body);
};
const retry=(f,approval=false)=>f.h.call('qa-admin','zoom-schedule',approval?{action:'approve',bookingId:f.body.bookingId}:f.body);

for(const postgres of [false,true])for(const source of ['created','imported'])for(const account of ['ZOOM_ACCOUNT_1',source==='imported'?'ZOOM_ACCOUNT_4':'ZOOM_ACCOUNT_2'])for(const approval of [false,true])
test(`${postgres?'PostgreSQL':'SQLite'} ${source} ${account} ${approval?'approval':'direct'}: exact source removed, siblings retained, cancel Replacement restores one fresh Regular`,async t=>{
 const f=await setup(t,{postgres,source,account,team:approval}),{h}=f;
 const before=structuredClone(h.meetings.get(`${account}:${f.meetingId}`).occurrences),history=await h.exec('SELECT * FROM attendance_records ORDER BY id'),calendar=await h.exec('SELECT * FROM lesson_calendar_links ORDER BY id');
 const siblings=await h.exec('SELECT * FROM lesson_instances WHERE class_id=? AND id!=? ORDER BY id',[f.classId,f.originalId]);
 const r=await book(f,approval);assert.equal(r.body.status,'BOOKED',JSON.stringify(r));
 const parent=h.meetings.get(`${account}:${f.meetingId}`),after=parent.occurrences;
 const target=before.find(o=>o.start_time.slice(0,10)===f.original.lesson_date||(new Date(o.start_time).getTime()===Date.parse(`${f.original.lesson_date}T09:00:00+08:00`)));
 assert.ok(target);assert.deepEqual(after,before.filter(o=>o.occurrence_id!==target.occurrence_id));
 assert.equal(posts(h).length,1);assert.deepEqual(deletes(h).map(c=>[c.account,c.path,c.query]),[[account,`/v2/meetings/${f.meetingId}`,`?occurrence_id=${encodeURIComponent(target.occurrence_id)}`]]);
 assert.equal((await lesson(h,f.originalId)).status,'REPLACED');assert.equal((await state(h,f.body.bookingId)).status,'BOOKED');
 const again=await retry(f,approval);assert.equal(again.body.status,'BOOKED');assert.equal(again.body.lessonId,r.body.lessonId);assert.equal(posts(h).length,1);
 const cancelled=await h.call('qa-admin','app',{action:'cancel_lesson',classId:f.classId,occurrenceId:r.body.lessonId,lessonDate:f.body.lessonDate});
 assert.equal(cancelled.body.originalRestoreStatus,'RESTORED',JSON.stringify(cancelled));assert.equal(posts(h).length,2);
 assert.equal(h.meetings.has(`${f.body.providerAccountKey}:${r.body.providerMeetingId}`),false);
 const fresh=cancelled.body.reactivatedOccurrence;assert.equal(fresh.provider_account_key,account);assert.notEqual(fresh.zoom_meeting_id,String(f.meetingId));assert.ok(h.meetings.has(`${account}:${fresh.zoom_meeting_id}`));
 assert.deepEqual(parent.occurrences,after);assert.equal(parent.occurrences.some(o=>o.occurrence_id===target.occurrence_id),false);
 assert.equal((await lesson(h,f.originalId)).teacher_id,f.original.teacher_id);assert.equal((await lesson(h,f.originalId)).class_slot_id,f.slotId);assert.deepEqual(await h.exec('SELECT * FROM lesson_instances WHERE class_id=? AND id NOT IN (?,?) ORDER BY id',[f.classId,f.originalId,r.body.lessonId]),siblings);assert.equal((await lesson(h,f.originalId)).id,f.originalId);assert.equal((await lesson(h,r.body.lessonId)).replaces_lesson_id,f.originalId);assert.equal((await lesson(h,r.body.lessonId)).status,'CANCELLED');
 assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),history);assert.deepEqual(await h.exec('SELECT * FROM lesson_calendar_links ORDER BY id'),calendar);
});

for(const loss of ['POST','DELETE'])for(const approval of [false,true])test(`lost ${loss} ${approval?'approval':'direct'} resumes one Replacement POST and exact original DELETE`,async t=>{
 const f=await setup(t,{source:'imported'}),{h}=f;h.loseResponse(loss);
 const first=await book(f,approval);if(loss==='POST'){assert.equal(first.status,502);assert.equal((await lesson(h,f.originalId)).status,'ACTIVE');}
 const result=await retry(f,approval);assert.equal(result.body.status,'BOOKED',JSON.stringify(result));assert.equal(posts(h).length,1);assert.equal(deletes(h).length,1);
 assert.equal((await h.exec("SELECT COUNT(*) AS n FROM lesson_instances WHERE replaces_lesson_id=?",[f.originalId])).results[0].n,1);
});

for(const approval of [false,true])test(`provider rejects source DELETE ${approval?'approval':'direct'}: no false publication; same meeting retained on retry`,async t=>{
 const f=await setup(t),{h}=f;h.fail(c=>c.method==='DELETE');
 const first=await book(f,approval);assert.equal(first.status,502);assert.equal(first.body.bookingSaved,true);assert.equal((await state(h,f.body.bookingId)).status,'PENDING');assert.equal((await lesson(h,f.originalId)).status,'ACTIVE');
 const id=(await state(h,f.body.bookingId)).provider_meeting_id;assert.ok(id);assert.equal(posts(h).length,1);
 h.fail(null);assert.equal((await retry(f,approval)).body.status,'BOOKED');assert.equal((await state(h,f.body.bookingId)).provider_meeting_id,id);assert.equal(posts(h).length,1);
});

test('concurrent approvals publish one replacement row and perform one meeting POST / source DELETE',async t=>{
 const f=await setup(t,{source:'imported'}),{h}=f;assert.equal((await h.call('ngck','zoom-schedule',f.body)).body.status,'PENDING');
 h.hook(async()=>{await new Promise(r=>setTimeout(r,2));});
 await Promise.all([retry(f,true),retry(f,true),retry(f,true)]);h.hook(null);
 assert.equal((await retry(f,true)).body.status,'BOOKED');assert.equal(posts(h).length,1);assert.equal(deletes(h).length,1);assert.equal((await h.exec('SELECT COUNT(*) AS n FROM lesson_instances WHERE replaces_lesson_id=?',[f.originalId])).results[0].n,1);
});

for(const change of ['mapping','Attendance','slot','source'])test(`${change} changes during creation: retained receipts, no source DELETE or successful publication`,async t=>{
 const f=await setup(t),{h}=f;let changed=false;
 h.hook(async c=>{if(c.method==='POST'&&!changed){changed=true;if(change==='mapping')await h.exec('UPDATE zoom_class_mappings SET zoom_host_id=? WHERE class_id=?',['changed-host',f.classId]);if(change==='Attendance')await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status,qr_token_hash,qr_access_code,expires_at)VALUES('protect',?,?,?,'OPEN','protect-hash','protect-code','2099-01-01T00:00:00Z')",[f.originalId,f.classId,'qa-ngck']);if(change==='slot')await h.exec("UPDATE class_weekly_slots SET start_time='10:00' WHERE id=?",[f.slotId]);if(change==='source')await h.exec("UPDATE lesson_instances SET start_time='10:00' WHERE id=?",[f.originalId]);}});
 const first=await book(f);assert.equal(first.status,502);assert.equal((await state(h,f.body.bookingId)).status,'PENDING');assert.equal(deletes(h).length,0);assert.equal(posts(h).length,1);
 const saved=await state(h,f.body.bookingId);assert.ok(saved.provider_meeting_id);assert.ok(h.meetings.has(`${f.body.providerAccountKey}:${saved.provider_meeting_id}`),'known standby meeting remains durably owned by this booking');
 h.hook(null);await retry(f);assert.equal(posts(h).length,1);assert.equal(deletes(h).length,0);
});

for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_4'])for(const approval of [false,true])test(`${account} ${approval?'approval':'direct'} replaces an owned restored one-off without touching the series`,async t=>{
 const f=await setup(t,{account,source:'imported'}),{h}=f;
 assert.equal((await h.legacyCancel(f.originalId)).status,200);
 const restored=await h.call('qa-admin','app',{action:'restore_lesson',classId:f.classId,occurrenceId:f.originalId});assert.equal(restored.status,200,JSON.stringify(restored));
 const oneOffId=restored.body.reactivatedOccurrence.zoom_meeting_id,parent=structuredClone(h.meetings.get(`${account}:${f.meetingId}`));
 h.calls.length=0;const booked=await book(f,approval);assert.equal(booked.body.status,'BOOKED',JSON.stringify(booked));assert.equal(posts(h).length,1);
 assert.deepEqual(deletes(h).map(c=>[c.account,c.path,c.query]),[[account,`/v2/meetings/${oneOffId}`,'']]);assert.equal(h.meetings.has(`${account}:${oneOffId}`),false);assert.deepEqual(h.meetings.get(`${account}:${f.meetingId}`),parent);
 const cancelled=await h.call('qa-admin','app',{action:'cancel_lesson',classId:f.classId,occurrenceId:booked.body.lessonId,lessonDate:f.body.lessonDate});assert.equal(cancelled.body.originalRestoreStatus,'RESTORED',JSON.stringify(cancelled));assert.equal(posts(h).length,2);assert.notEqual(cancelled.body.reactivatedOccurrence.zoom_meeting_id,oneOffId);assert.deepEqual(h.meetings.get(`${account}:${f.meetingId}`),parent);
});

test('source mapping changes inside the cancellation GET: guard stops DELETE after verification',async t=>{
 const f=await setup(t),{h}=f;let reads=0;
 h.hook(async c=>{if(c.method==='GET'&&c.account===f.account&&c.path===`/v2/meetings/${f.meetingId}`&&++reads===2)await h.exec("UPDATE class_slot_provider_mappings SET status='DISABLED' WHERE slot_id=?",[f.slotId]);});
 assert.equal((await book(f)).status,502);assert.equal(deletes(h).length,0);assert.equal(posts(h).length,1);assert.equal((await lesson(h,f.originalId)).status,'ACTIVE');
});

test('lost source DELETE response plus failed verification preserves uncertain receipt; retry only reads absence',async t=>{
 const f=await setup(t),{h}=f;h.loseResponse('DELETE');let deletion=false;
 h.hook(c=>{if(c.method==='DELETE')deletion=true;});h.fail(c=>deletion&&c.method==='GET'&&c.path===`/v2/meetings/${f.meetingId}`);
 assert.equal((await book(f)).status,502);assert.equal((await lesson(h,f.originalId)).status,'ACTIVE');assert.equal((await state(h,f.body.bookingId)).status,'PENDING');
 h.hook(null);h.fail(null);assert.equal((await retry(f)).body.status,'BOOKED');assert.equal(deletes(h).length,1);assert.equal(posts(h).length,1);
});

for(const late of ['rollback','Attendance','COMMIT-loss'])test(`late ${late}: original and Replacement publish atomically and reuse verified resources`,async t=>{
 const f=await setup(t),{h}=f,batch=h.db.batch.bind(h.db);let injected=false;
 h.db.batch=async statements=>{
  if(!injected&&statements.some(s=>s.sql?.includes("UPDATE lesson_instances SET status='REPLACED'"))){
   injected=true;
   if(late==='Attendance')await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status,qr_token_hash,qr_access_code,expires_at)VALUES('late-protected',?,?,?,'CLOSED','late-hash','late-code','2099-01-01T00:00:00Z')",[f.originalId,f.classId,'qa-ngck']);
   if(late==='rollback')throw new Error('Synthetic database rollback');
   if(late==='COMMIT-loss'){await batch(statements);throw new Error('Synthetic lost COMMIT response');}
  }
  return batch(statements);
 };
 const first=await book(f);
 // SQL text is exposed by the real fixture statement adapter.
 assert.equal(injected,true);
 if(late==='COMMIT-loss')assert.equal(first.body.status,'BOOKED');else{assert.equal(first.status,502);assert.equal((await lesson(h,f.originalId)).status,'ACTIVE');assert.equal((await state(h,f.body.bookingId)).status,'PENDING');}
 if(late!=='Attendance')assert.equal((await retry(f)).body.status,'BOOKED');else{const repeated=await retry(f);assert.equal(repeated.status,502,JSON.stringify({repeated,attendance:(await h.exec("SELECT lesson_instance_id,status FROM attendance_sessions WHERE id='late-protected'")).results}));}
 assert.equal(posts(h).length,1);assert.equal(deletes(h).length,1);
});

test('missing recurring occurrence evidence never counts as authoritative absence',async t=>{
 const f=await setup(t),{h}=f;delete h.meetings.get(`${f.account}:${f.meetingId}`).occurrences;
 assert.equal((await book(f)).status,502);assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);assert.equal((await lesson(h,f.originalId)).status,'ACTIVE');
});

test('unknown POST outcome freezes target account and reconciles its marker without a second POST',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await h.call('ngck','zoom-schedule',f.body)).body.status,'PENDING');h.loseResponse('POST');assert.equal((await retry(f,true)).status,502);
 assert.equal((await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:f.body.bookingId,providerAccountKey:f.account})).status,502);
 assert.equal((await retry(f,true)).body.status,'BOOKED');assert.equal(posts(h).length,1);assert.equal(posts(h)[0].account,f.body.providerAccountKey);
});

test('a verified standby Replacement deleted externally blocks source cancellation on retry',async t=>{
 const f=await setup(t),{h}=f;h.fail(c=>c.method==='DELETE');assert.equal((await book(f)).status,502);h.fail(null);
 const booking=await state(h,f.body.bookingId);h.meetings.delete(`${booking.provider_account_key}:${booking.provider_meeting_id}`);const before=deletes(h).length;
 assert.equal((await retry(f)).status,502);assert.equal(deletes(h).length,before);assert.equal(posts(h).length,1);assert.equal((await lesson(h,f.originalId)).status,'ACTIVE');
});

for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_4'])test(`${account}: Replacement can use the same account while preserving the recurring parent`,async t=>{
 const f=await setup(t,{account,source:'imported'}),{h}=f;f.body.providerAccountKey=account;
 const parent=h.meetings.get(`${account}:${f.meetingId}`),before=structuredClone(parent);
 const booked=await book(f);assert.equal(booked.body.status,'BOOKED',JSON.stringify(booked));
 assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);assert.equal(booked.body.providerMeetingId,String(f.meetingId));
 const patches=h.calls.filter(c=>c.method==='PATCH');assert.equal(patches.length,1);assert.equal(patches[0].account,account);assert.ok(patches[0].query.startsWith('?occurrence_id='));
 const cancelled=await h.call('qa-admin','app',{action:'cancel_lesson',classId:f.classId,occurrenceId:booked.body.lessonId,lessonDate:f.body.lessonDate});
 assert.equal(cancelled.status,200,JSON.stringify(cancelled));const normalized=m=>({...m,occurrences:m.occurrences.map(o=>({...o,start_time:Date.parse(o.start_time)}))});assert.deepEqual(normalized(parent),normalized(before));assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);
});

test('concurrent Admin direct submissions resume the one registered operation',async t=>{
 const f=await setup(t),{h}=f;h.hook(async()=>{await new Promise(r=>setTimeout(r,2));});
 await Promise.all([book(f),book(f),book(f)]);h.hook(null);
 assert.equal((await retry(f)).body.status,'BOOKED');assert.equal(posts(h).length,1);assert.equal(deletes(h).length,1);assert.equal((await h.exec('SELECT COUNT(*) AS n FROM lesson_instances WHERE replaces_lesson_id=?',[f.originalId])).results[0].n,1);
});

// Host-verified accounts keep a one-off booking's host in the booking receipt and a
// recurring Replacement's host in its saved lesson pointer. The link must read the right one.
const link=(h,f,lessonId,user='ngck')=>h.call(user,'zoom-schedule',{action:'meeting_link',type:'REPLACEMENT',classId:f.classId,classSlotId:f.slotId,bookingId:f.body.bookingId,occurrenceId:lessonId,lessonDate:f.body.lessonDate});
for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} approved recurring Replacement on a host-verified account opens its Class meeting and still refuses another host`,async t=>{
 const f=await setup(t,{postgres,source:'imported',account:'ZOOM_ACCOUNT_4'}),{h}=f;f.body.providerAccountKey=f.account;
 const r=await book(f,true);assert.equal(r.body.status,'BOOKED',JSON.stringify(r));
 const saved=await state(h,f.body.bookingId);assert.equal(saved.provider_meeting_kind,'RECURRING');assert.equal(String(saved.provider_meeting_id),f.meetingId);
 const meeting=h.meetings.get(`${f.account}:${f.meetingId}`);h.calls.length=0;
 for(const user of ['ngck','qa-admin'])assert.deepEqual(await link(h,f,r.body.lessonId,user),{status:200,body:{meetingUrl:meeting.join_url,status:'AVAILABLE'}});
 assert.equal((await link(h,f,r.body.lessonId,'qa-outsider')).status,404);
 assert.ok(h.calls.length&&h.calls.every(c=>c.method==='GET'));
 meeting.host_id='another-host';assert.deepEqual((await link(h,f,r.body.lessonId)).body,{meetingUrl:null,status:'UNAVAILABLE'});
});
test('approved one-off Replacement on a host-verified account keeps using its booking receipt',async t=>{
 const f=await setup(t),{h}=f;f.body.providerAccountKey='ZOOM_ACCOUNT_4';
 const r=await book(f,true);assert.equal(r.body.status,'BOOKED',JSON.stringify(r));
 const saved=await state(h,f.body.bookingId),meeting=h.meetings.get(`ZOOM_ACCOUNT_4:${saved.provider_meeting_id}`);assert.notEqual(saved.provider_meeting_kind,'RECURRING');
 assert.deepEqual((await link(h,f,r.body.lessonId)).body,{meetingUrl:meeting.join_url,status:'AVAILABLE'});
 meeting.host_id='another-host';assert.deepEqual((await link(h,f,r.body.lessonId)).body,{meetingUrl:null,status:'UNAVAILABLE'});
});
