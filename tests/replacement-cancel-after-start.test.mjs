import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';

// Approved rule (2026-11-17): a Zoom Schedule Replacement stays cancellable after its scheduled start, while in
// progress, and after it ended without Attendance. If its original Regular is still ahead, Cancel restores it
// (existing PATCH-back). If the Regular already passed, Cancel keeps it REPLACED and changes nothing on Zoom.
// The Cancel dialog's Reschedule moves the same Replacement in place. Attendance and completed lessons stay protected.
const row=async(h,id)=>(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[id])).results[0];
const all=async(h,sql,args=[])=>(await h.exec(sql,args)).results;
const writes=h=>h.calls.filter(call=>['PATCH','POST','DELETE'].includes(call.method));
const day=value=>value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur'}).format(new Date());
const minutes=v=>Number(v.slice(0,2))*60+Number(v.slice(3,5));

// Book a same-account Replacement for the Regular, then place both lessons in time as the scenario needs
// (DB rows, V3 pointers, booking and the Zoom occurrence stay consistent).
async function scenario(t,{replacement,original,postgres=false}){
 const h=await zoomRepairFixture(t,postgres,true),source=await row(h,'qa-zoom-source');
 const body={action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:source.id,classSlotId:source.class_slot_id,originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',originalOccurrenceDate:h.date,providerAccountKey:'ZOOM_ACCOUNT_1',notes:'Post-start cancel',calendarSyncEnabled:false};
 const booked=await h.call('qa-admin','zoom-schedule',body);assert.equal(booked.status,201,JSON.stringify(booked));
 const R=booked.body.lessonId,meeting=h.meetings.get('ZOOM_ACCOUNT_1:5151');
 const move=async(id,{date,start,end})=>{
  const pointerId=`zoom-v3-resource:${id}`,pointer=JSON.parse((await all(h,'SELECT metadata FROM audit_logs WHERE id=?',[pointerId]))[0].metadata);
  pointer.schedule={startTime:`${date}T${start}:00+08:00`,duration:minutes(end)-minutes(start)};
  await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?',[JSON.stringify(pointer),pointerId]);
  await h.exec('UPDATE lesson_instances SET lesson_date=?,start_time=?,end_time=? WHERE id=?',[date,start,end,id]);
  return pointer.resource.occurrenceId;
 };
 const occurrenceId=await move(R,replacement);
 const occurrence=meeting.occurrences.find(r=>r.occurrence_id===occurrenceId);
 occurrence.start_time=`${replacement.date}T${replacement.start}:00+08:00`;occurrence.duration=minutes(replacement.end)-minutes(replacement.start);
 await h.exec('UPDATE zoom_booking_requests SET lesson_date=?,start_time=?,end_time=? WHERE approved_lesson_id=?',[replacement.date,replacement.start,replacement.end,R]);
 if(original)await move(source.id,original);
 const cancel=(actor='qa-admin')=>row(h,R).then(r=>h.call(actor,'app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:R,lessonDate:day(r.lesson_date)}));
 const reschedule=(target,actor='qa-admin',operationId='reschedule-op-0001')=>row(h,R).then(r=>h.call(actor,'app',{action:'reschedule_replacement',classId:'qa-fixed',occurrenceId:R,operationId,
  currentLessonDate:day(r.lesson_date),currentStartTime:r.start_time,currentEndTime:r.end_time,lessonDate:target.date,startTime:target.start,endTime:target.end}));
 return {h,source,body,R,meeting,occurrenceId,initial:structuredClone(meeting),cancel,reschedule};
}
const inProgress=()=>({date:today(),start:'00:00',end:'23:59'});

test('future Replacement cancellation still restores the original Regular',async t=>{
 const s=await scenario(t,{replacement:{date:'2099-01-05',start:'14:00',end:'15:00'}}),{h}=s;
 const result=await s.cancel();assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.body.originalRestoreStatus,'RESTORED');assert.equal((await row(h,s.R)).status,'CANCELLED');assert.equal((await row(h,s.source.id)).status,'ACTIVE');
});

for(const postgres of [false,true])test(`in-progress Replacement with a future original Regular: Cancel is allowed and restores the Regular (${postgres?'Postgres':'SQLite'})`,async t=>{
 const s=await scenario(t,{replacement:inProgress(),postgres}),{h}=s,before=writes(h).length;
 const sourceBefore=await row(h,s.source.id);
 const result=await s.cancel('ngck');assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.body.originalRestoreStatus,'RESTORED');
 const cancelled=await row(h,s.R);assert.equal(cancelled.status,'CANCELLED');assert.equal(cancelled.replaces_lesson_id,s.source.id,'exact linkage kept');
 assert.equal((await row(h,s.source.id)).status,'ACTIVE');assert.equal(day((await row(h,s.source.id)).lesson_date),day(sourceBefore.lesson_date));
 // Exact account/meeting/occurrence: one PATCH back to the Regular's time; previous occurrences were read.
 assert.deepEqual(writes(h).slice(before).map(c=>[c.method,c.account,c.path,c.query]),[['PATCH','ZOOM_ACCOUNT_1','/v2/meetings/5151',`?occurrence_id=${s.occurrenceId}`]]);
 assert.ok(h.calls.some(c=>c.method==='GET'&&c.query.includes('show_previous_occurrences=true')));
 assert.equal(s.meeting.join_url,s.initial.join_url);assert.equal(h.meetings.size,2);
 // A new Replacement can be scheduled for the restored Regular through the normal booking flow.
 const again=await h.call('qa-admin','zoom-schedule',{...s.body,bookingId:crypto.randomUUID()});assert.equal(again.status,201,JSON.stringify(again));
 assert.equal((await row(h,again.body.lessonId)).replaces_lesson_id,s.source.id);
 // Retry of the original cancel is idempotent.
 const writesNow=writes(h).length;const retry=await s.cancel();assert.equal(retry.status,200,JSON.stringify(retry));assert.equal(writes(h).length,writesNow);
});

for(const when of ['in progress','ended without Attendance'])test(`${when} Replacement whose original Regular already passed: Cancel keeps the Regular REPLACED and does not touch Zoom`,async t=>{
 const replacement=when==='in progress'?inProgress():{date:new Date(Date.parse(`${today()}T00:00:00Z`)-86400000).toISOString().slice(0,10),start:'14:00',end:'15:00'};
 const pastOriginal={date:new Date(Date.parse(`${today()}T00:00:00Z`)-3*86400000).toISOString().slice(0,10),start:'09:00',end:'10:00'};
 const s=await scenario(t,{replacement,original:pastOriginal}),{h}=s,before=writes(h).length,sourceBefore=await row(h,s.source.id),meetingBefore=structuredClone(s.meeting);
 const result=await s.cancel('ngck');assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.body.originalRestoreStatus,'NOT_RESTORED');assert.match(result.body.originalRestoreWarning,/already passed/);assert.equal(result.body.reactivatedOccurrence,undefined);
 assert.equal((await row(h,s.R)).status,'CANCELLED');assert.equal((await row(h,s.R)).replaces_lesson_id,s.source.id);
 assert.deepEqual(await row(h,s.source.id),sourceBefore,'original Regular untouched (REPLACED)');
 assert.equal(writes(h).length,before,'no Zoom write');assert.deepEqual(s.meeting,meetingBefore,'Zoom meeting unchanged');
 const booking=(await all(h,'SELECT status,provider_status,provider_meeting_id FROM zoom_booking_requests WHERE approved_lesson_id=?',[s.R]))[0];
 assert.equal(booking.status,'CANCELLED');assert.equal(booking.provider_meeting_id,'5151');
 assert.equal((await all(h,'SELECT 1 FROM attendance_sessions WHERE lesson_instance_id IN (?,?)',[s.R,s.source.id])).length,0,'no Attendance fabricated');
 const retry=await s.cancel();assert.equal(retry.status,200,JSON.stringify(retry));assert.equal(retry.body.originalRestoreStatus,'NOT_RESTORED');assert.equal(writes(h).length,before);
});

for(const postgres of [false,true])test(`Reschedule moves the same started Replacement in place on its exact Zoom occurrence (${postgres?'Postgres':'SQLite'})`,async t=>{
 const pastOriginal={date:new Date(Date.parse(`${today()}T00:00:00Z`)-3*86400000).toISOString().slice(0,10),start:'09:00',end:'10:00'};
 const s=await scenario(t,{replacement:inProgress(),original:pastOriginal,postgres}),{h}=s,before=writes(h).length;
 const slots=await all(h,'SELECT * FROM class_weekly_slots ORDER BY id'),identity=await h.identity(),sourceBefore=await row(h,s.source.id),count=(await all(h,'SELECT COUNT(*) AS n FROM lesson_instances'))[0].n;
 const target={date:h.deps.addDays(today(),4),start:'17:30',end:'19:30'};
 const result=await s.reschedule(target,'ngck');assert.equal(result.status,200,JSON.stringify(result));
 const moved=await row(h,s.R);
 assert.equal(moved.status,'ACTIVE');assert.equal(moved.type,'REPLACEMENT');assert.equal(day(moved.lesson_date),target.date);assert.equal(String(moved.start_time).slice(0,5),'17:30');assert.equal(String(moved.end_time).slice(0,5),'19:30');
 assert.equal(moved.replaces_lesson_id,s.source.id);assert.deepEqual(await row(h,s.source.id),sourceBefore);
 assert.equal((await all(h,'SELECT COUNT(*) AS n FROM lesson_instances'))[0].n,count,'no new lesson');
 assert.deepEqual(await all(h,'SELECT * FROM class_weekly_slots ORDER BY id'),slots);assert.deepEqual(await h.identity(),identity);
 assert.deepEqual(writes(h).slice(before).map(c=>[c.method,c.account,c.path,c.query]),[['PATCH','ZOOM_ACCOUNT_1','/v2/meetings/5151',`?occurrence_id=${s.occurrenceId}`]]);
 assert.equal(s.meeting.join_url,s.initial.join_url);assert.equal(h.meetings.size,2);
 assert.equal(day((await all(h,'SELECT lesson_date FROM zoom_booking_requests WHERE approved_lesson_id=?',[s.R]))[0].lesson_date),target.date);
 // Idempotent retry; no duplicate active Replacement can be booked for the same Regular.
 const retry=await s.reschedule(target,'qa-admin');assert.equal(retry.status,200,JSON.stringify(retry));assert.equal(retry.body.retried,true);assert.equal(writes(h).length,before+1);
 assert.equal((await all(h,"SELECT COUNT(*) AS n FROM lesson_instances WHERE replaces_lesson_id=? AND status!='CANCELLED'",[s.source.id]))[0].n,1);
 const duplicate=await h.call('qa-admin','zoom-schedule',{...s.body,bookingId:crypto.randomUUID(),lessonDate:h.deps.addDays(today(),6)});assert.notEqual(duplicate.status,201);
});

test('Reschedule refuses a past target and a busy Zoom time without provider writes',async t=>{
 const s=await scenario(t,{replacement:inProgress()}),{h}=s,before=writes(h).length;
 const past=await s.reschedule({date:'2020-01-01',start:'17:30',end:'19:30'});assert.equal(past.status,409);assert.match(past.body.error,/Historical or started/);
 const target=h.deps.addDays(today(),4);
 await h.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,provider_status,provider_account_key,lesson_date,start_time,end_time)VALUES('busy','qa-team','qa-ngck','EXTRA','BOOKED','BOOKED','ZOOM_ACCOUNT_1',?,'18:00','19:00')",[target]);
 const busy=await s.reschedule({date:target,start:'17:30',end:'19:30'});assert.equal(busy.status,409);assert.match(busy.body.error,/already booked/);
 assert.equal(writes(h).length,before);assert.equal((await row(h,s.R)).status,'ACTIVE');
});

test('OPEN Attendance with real check-ins blocks Cancel and Reschedule and is preserved',async t=>{
 const s=await scenario(t,{replacement:inProgress()}),{h}=s,before=writes(h).length;
 await h.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at)VALUES('open','qa-fixed','qa-ngck',?,'OPEN','open-hash','open-code','2099-01-01T00:00:00Z')",[s.R]);
 await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method,check_in_time)VALUES('present','open','qa-student-1','qa-fixed','QA','PRESENT','QR','2026-01-01T00:00:00Z')");
 const records=await all(h,'SELECT * FROM attendance_records ORDER BY id'),sessions=await all(h,'SELECT * FROM attendance_sessions ORDER BY id');
 const cancelled=await s.cancel();assert.equal(cancelled.status,409);assert.match(cancelled.body.error,/Attendance is already open/);
 const moved=await s.reschedule({date:h.deps.addDays(today(),4),start:'17:30',end:'19:30'});assert.equal(moved.status,409);assert.match(moved.body.error,/Attendance is already open/);
 assert.deepEqual(await all(h,'SELECT * FROM attendance_records ORDER BY id'),records);assert.deepEqual(await all(h,'SELECT * FROM attendance_sessions ORDER BY id'),sessions);
 assert.equal((await row(h,s.R)).status,'ACTIVE');assert.equal(writes(h).length,before);
});

test('a genuinely completed Replacement stays protected (no time-guard bypass)',async t=>{
 const s=await scenario(t,{replacement:{date:new Date(Date.parse(`${today()}T00:00:00Z`)-86400000).toISOString().slice(0,10),start:'14:00',end:'15:00'}}),{h}=s,before=writes(h).length;
 await h.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at)VALUES('closed','qa-fixed','qa-ngck',?,'CLOSED','closed-hash','closed-code','2026-01-01T00:00:00Z')",[s.R]);
 await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method,check_in_time)VALUES('held','closed','qa-student-1','qa-fixed','QA','PRESENT','QR','2026-01-01T00:00:00Z')");
 await h.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?",[s.R]);
 const snapshot=[await row(h,s.R),await all(h,'SELECT * FROM attendance_records ORDER BY id')];
 assert.equal((await s.cancel()).status,409);
 assert.equal((await s.reschedule({date:h.deps.addDays(today(),4),start:'17:30',end:'19:30'})).status,409);
 assert.deepEqual([await row(h,s.R),await all(h,'SELECT * FROM attendance_records ORDER BY id')],snapshot);assert.equal(writes(h).length,before);
});

test('Zoom PATCH failure on a started Replacement is not reported as success and is never repeated',async t=>{
 const s=await scenario(t,{replacement:inProgress()}),{h}=s;
 h.fail(c=>c.method==='PATCH');const before=writes(h).length;
 const failed=await s.cancel();assert.equal(failed.status,409);assert.notEqual(failed.body.ok,true);
 assert.equal((await row(h,s.R)).status,'ACTIVE');assert.equal((await row(h,s.source.id)).status,'REPLACED');
 h.fail(null);assert.equal((await s.cancel()).status,409);assert.equal(writes(h).length,before+1,'single PATCH attempt, no blind retry');
 assert.equal((await row(h,s.source.id)).status,'REPLACED');
});

test('unrelated lifecycles keep their guards: an ended Regular and a past Extra are not cancellable',async t=>{
 const s=await scenario(t,{replacement:{date:'2099-01-05',start:'14:00',end:'15:00'}}),{h}=s;
 const past=new Date(Date.parse(`${today()}T00:00:00Z`)-86400000).toISOString().slice(0,10);
 await h.exec("UPDATE lesson_instances SET lesson_date=? WHERE id='qa-zoom-sibling'",[past]);
 const regular=await h.call('qa-admin','app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:'qa-zoom-sibling',lessonDate:past});assert.equal(regular.status,409);
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('qa-extra','qa-fixed','qa-ngck','EXTRA','ACTIVE',?,'09:00','10:00')",[past]);
 const extra=await h.call('qa-admin','app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:'qa-extra',lessonDate:past});assert.equal(extra.status,409);
 assert.equal((await row(h,'qa-zoom-sibling')).status,'ACTIVE');assert.equal((await row(h,'qa-extra')).status,'ACTIVE');
});

test('Teachers outside the class team cannot cancel or reschedule the Replacement',async t=>{
 const s=await scenario(t,{replacement:inProgress()}),{h}=s,before=writes(h).length;
 assert.ok([403,404].includes((await s.cancel('qa-outsider')).status));
 assert.ok([403,404].includes((await s.reschedule({date:h.deps.addDays(today(),4),start:'17:30',end:'19:30'},'qa-outsider')).status));
 assert.equal((await row(h,s.R)).status,'ACTIVE');assert.equal(writes(h).length,before);
});

// Approved rule (2026-12-24): a Replacement may replace a Regular that already started or ended, because that
// Regular was not taught. Zoom still moves the exact original occurrence; only the new time must be in the future.
for(const [when,start,end] of [['in progress','00:00','23:59'],['ended earlier today','00:00','00:01']])
 for(const postgres of [false,true])test(`Zoom Replacement for a Regular ${when} is approved and moves its exact occurrence (${postgres?'Postgres':'SQLite'})`,async t=>{
  const h=await zoomRepairFixture(t,postgres,true),meeting=h.meetings.get('ZOOM_ACCOUNT_1:5151');
  await h.exec("UPDATE lesson_instances SET lesson_date=?,start_time=?,end_time=? WHERE id='qa-zoom-source'",[today(),start,end]);
  const occurrence=meeting.occurrences.find(r=>r.occurrence_id==='ZOOM_ACCOUNT_1-occ');
  Object.assign(occurrence,{start_time:`${today()}T${start}:00+08:00`,duration:minutes(end)-minutes(start)});
  const target=h.deps.addDays(today(),2),before=writes(h).length;
  const body={action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:target,startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',originalOccurrenceDate:today(),providerAccountKey:'ZOOM_ACCOUNT_1',notes:'Regular not taught'};
  const booked=await h.call('qa-admin','zoom-schedule',body);assert.equal(booked.status,201,JSON.stringify(booked));
  assert.equal((await row(h,'qa-zoom-source')).status,'REPLACED');
  const replacement=await row(h,booked.body.lessonId);
  assert.equal(replacement.replaces_lesson_id,'qa-zoom-source');assert.equal(day(replacement.lesson_date),target);
  assert.deepEqual(writes(h).slice(before).map(c=>[c.method,c.account,c.path,c.query]),[['PATCH','ZOOM_ACCOUNT_1','/v2/meetings/5151','?occurrence_id=ZOOM_ACCOUNT_1-occ']]);
  assert.equal(Date.parse(occurrence.start_time),Date.parse(`${target}T14:00:00+08:00`));assert.equal(h.meetings.size,2,'no new meeting');
 });

test('a Replacement whose new time already passed is still refused',async t=>{
 const h=await zoomRepairFixture(t,false,true),before=writes(h).length;
 const yesterday=h.deps.addDays(today(),-1);
 const body={action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:yesterday,startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',originalOccurrenceDate:h.date,providerAccountKey:'ZOOM_ACCOUNT_1',notes:'Past target'};
 const result=await h.call('qa-admin','zoom-schedule',body);assert.notEqual(result.status,201,JSON.stringify(result));
 assert.equal((await row(h,'qa-zoom-source')).status,'ACTIVE');assert.equal(writes(h).length,before,'no Zoom write');
});

test('non-Zoom Replacement for a Zoom Regular that ended earlier today is created without touching Zoom',async t=>{
 const h=await zoomRepairFixture(t,false,true),meeting=h.meetings.get('ZOOM_ACCOUNT_1:5151');
 await h.exec("UPDATE lesson_instances SET lesson_date=?,start_time='00:00',end_time='00:01' WHERE id='qa-zoom-source'",[today()]);
 Object.assign(meeting.occurrences.find(r=>r.occurrence_id==='ZOOM_ACCOUNT_1-occ'),{start_time:`${today()}T00:00:00+08:00`,duration:1});
 const before=writes(h).length,target=h.deps.addDays(today(),2);
 const created=await h.call('qa-admin','app',{action:'schedule_lesson',classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',originalOccurrenceId:'qa-zoom-source',originalOccurrenceDate:today(),lessonDate:target,startTime:'14:00',endTime:'15:00',platformType:'GOOGLE_MEET',calendarSyncEnabled:false,allowSimilar:true});
 assert.equal(created.status,201,JSON.stringify(created));assert.equal(created.body.zoomProviderMutation,'NONE');
 assert.equal((await row(h,'qa-zoom-source')).status,'REPLACED');
 const replacement=(await all(h,"SELECT * FROM lesson_instances WHERE replaces_lesson_id='qa-zoom-source' AND type='REPLACEMENT'"))[0];
 assert.equal(replacement.platform_type,'GOOGLE_MEET');assert.equal(day(replacement.lesson_date),target);
 assert.equal(writes(h).length,before,'no Zoom write');
});
