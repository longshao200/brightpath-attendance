import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';

// Incident 2026-11-17: a same-account Zoom Replacement whose start had passed
// could not be cancelled, was never held, and the scheduled finalizer closed it
// as COMPLETED with FINALIZED Absent. The Main Admin repair reschedules the
// exact Replacement in place and removes only the auto-generated Attendance,
// keeping a full audit snapshot.
const row=async(h,id)=>(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[id])).results[0];
const all=async(h,sql,args=[])=>(await h.exec(sql,args)).results;
const writes=h=>h.calls.filter(call=>['PATCH','POST','DELETE'].includes(call.method));
const currentToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur'}).format(new Date());
const day=value=>value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);

async function incident(t,postgres=false,when={}){
 const h=await zoomRepairFixture(t,postgres,true),source=await row(h,'qa-zoom-source');
 const body={action:'submit',bookingId:crypto.randomUUID(),classId:source.class_id,teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:source.id,classSlotId:source.class_slot_id,originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',originalOccurrenceDate:h.date,providerAccountKey:'ZOOM_ACCOUNT_1',notes:'Incident regression',calendarSyncEnabled:false};
 const booked=await h.call('qa-admin','zoom-schedule',body);assert.equal(booked.status,201,JSON.stringify(booked));
 const replacementId=booked.body.lessonId,past=when.date??h.deps.addDays(h.today,-1),start=when.start??'14:00',end=when.end??'15:00';
 const minutes=v=>Number(v.slice(0,2))*60+Number(v.slice(3,5));
 // Let the Replacement's own start pass, as on 17 Nov (DB, V3 pointer, booking and Zoom agree).
 const pointerId=`zoom-v3-resource:${replacementId}`,pointer=JSON.parse((await all(h,'SELECT metadata FROM audit_logs WHERE id=?',[pointerId]))[0].metadata);
 const meeting=h.meetings.get('ZOOM_ACCOUNT_1:5151'),occurrence=meeting.occurrences.find(r=>r.occurrence_id===pointer.resource.occurrenceId);
 occurrence.start_time=`${past}T${start}:00+08:00`;occurrence.duration=minutes(end)-minutes(start);
 pointer.schedule={startTime:`${past}T${start}:00+08:00`,duration:minutes(end)-minutes(start)};
 await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?',[JSON.stringify(pointer),pointerId]);
 await h.exec('UPDATE lesson_instances SET lesson_date=?,start_time=?,end_time=? WHERE id=?',[past,start,end,replacementId]);
 await h.exec('UPDATE zoom_booking_requests SET lesson_date=?,start_time=?,end_time=? WHERE approved_lesson_id=?',[past,start,end,replacementId]);
 // Unrelated legitimate history that must survive untouched.
 await h.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)VALUES('legit-session','qa-fixed','qa-ngck','qa-zoom-sibling','CLOSED','legit-token','legit-code','2099-01-01T00:00:00Z','Held lesson')");
 await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method,check_in_time)VALUES('legit-present','legit-session','qa-student-1','qa-fixed','QA','PRESENT','QR','2026-01-01T01:00:00Z')");
 return {h,source,body,replacementId,past,meeting,occurrenceId:pointer.resource.occurrenceId};
}
// Mirror the scheduled finalizer's output: system session closed in the same instant, FINALIZED Absent only.
async function autoFinalize(f){
 await f.h.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,opened_at,closed_at)VALUES('auto-session','qa-fixed','qa-ngck',?,'CLOSED','auto-token','auto-code','2026-01-01T00:00:00Z','2026-01-01T00:00:43Z','2026-01-01T00:00:43Z')",[f.replacementId]);
 for(const n of [1,2])await f.h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES(?,'auto-session',?,'qa-fixed','QA','ABSENT','FINALIZED')",[`auto-absent-${n}`,`qa-student-${n}`]);
 await f.h.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?",[f.replacementId]);
}
const repair=(f,actor='qa-admin',extra={})=>f.h.call(actor,'app',{action:'repair_unheld_replacement',classId:'qa-fixed',occurrenceId:f.replacementId,sessionId:'auto-session',operationId:'incident-repair-0001',lessonDate:f.h.deps.addDays(f.h.today,3),startTime:'17:30',endTime:'19:30',...extra});

test('a blocked Cancel of a started Replacement writes no Attendance and leaves the lesson ACTIVE',async t=>{
 // As on 17 Nov: same day, lesson already started.
 const f=await incident(t,false,{date:currentToday(),start:'00:00',end:'23:59'}),{h}=f,sessions=await all(h,'SELECT * FROM attendance_sessions ORDER BY id');
 const cancelled=await h.call('qa-admin','app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:f.replacementId,lessonDate:f.past});
 assert.equal(cancelled.status,409);assert.match(cancelled.body.error,/Historical or started lessons cannot be changed/);
 assert.equal((await row(h,f.replacementId)).status,'ACTIVE');
 assert.deepEqual(await all(h,'SELECT * FROM attendance_sessions ORDER BY id'),sessions);
 assert.equal(writes(h).filter(c=>c.method!=='POST').length,1,'only the original booking PATCH');
});

for(const postgres of [false,true])test(`unheld auto-finalized Replacement is rescheduled in place with audited Attendance removal (${postgres?'Postgres':'SQLite'})`,async t=>{
 const f=await incident(t,postgres),{h}=f;await autoFinalize(f);
 const sourceBefore=await row(h,f.source.id),slots=await all(h,'SELECT * FROM class_weekly_slots ORDER BY id'),identity=await h.identity();
 const others=await all(h,'SELECT * FROM lesson_instances WHERE id!=? ORDER BY id',[f.replacementId]),legit=await all(h,"SELECT * FROM attendance_records WHERE attendance_session_id='legit-session'");
 const lessonCount=(await all(h,'SELECT COUNT(*) AS n FROM lesson_instances'))[0].n,links=(await all(h,'SELECT COUNT(*) AS n FROM lesson_calendar_links'))[0].n;
 const meetingsBefore=h.meetings.size,joinUrl=f.meeting.join_url,writesBefore=writes(h).length;
 const result=await repair(f);assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.body.attendanceRepair.removedRecords,2);assert.equal(result.body.providerMeetingId,'5151');
 const moved=await row(h,f.replacementId),target=h.deps.addDays(h.today,3);
 assert.equal(moved.type,'REPLACEMENT');assert.equal(moved.status,'ACTIVE');assert.equal(day(moved.lesson_date),target);
 assert.equal(String(moved.start_time).slice(0,5),'17:30');assert.equal(String(moved.end_time).slice(0,5),'19:30');
 assert.equal(moved.replaces_lesson_id,f.source.id);assert.equal(day(moved.original_occurrence_date),h.date);assert.equal(moved.class_slot_id,f.source.class_slot_id);
 // Original Regular, unrelated lessons, slots and provider mappings are untouched; no lesson was created.
 assert.deepEqual(await row(h,f.source.id),sourceBefore);
 assert.deepEqual(await all(h,'SELECT * FROM lesson_instances WHERE id!=? ORDER BY id',[f.replacementId]),others);
 assert.equal((await all(h,'SELECT COUNT(*) AS n FROM lesson_instances'))[0].n,lessonCount);
 assert.equal((await all(h,"SELECT COUNT(*) AS n FROM lesson_instances WHERE replaces_lesson_id=? AND status!='CANCELLED'",[f.source.id]))[0].n,1);
 assert.deepEqual(await all(h,'SELECT * FROM class_weekly_slots ORDER BY id'),slots);assert.deepEqual(await h.identity(),identity);
 // Only the false Attendance is gone; legitimate Attendance stays; evidence is audited.
 assert.equal((await all(h,'SELECT COUNT(*) AS n FROM attendance_sessions WHERE lesson_instance_id=?',[f.replacementId]))[0].n,0);
 assert.deepEqual(await all(h,"SELECT * FROM attendance_records WHERE attendance_session_id='legit-session'"),legit);
 const audit=JSON.parse((await all(h,"SELECT metadata FROM audit_logs WHERE action='ATTENDANCE_UNHELD_REPLACEMENT_REPAIR'"))[0].metadata);
 assert.equal(audit.phase,'RESCHEDULED');assert.equal(audit.session.id,'auto-session');assert.equal(audit.records.length,2);
 assert.ok(audit.corrections.every(c=>c.from.status==='ABSENT'&&c.from.method==='FINALIZED'&&c.to==='REMOVED_NOT_HELD'));
 assert.equal((await all(h,"SELECT COUNT(*) AS n FROM audit_logs WHERE action='ATTENDANCE_RECORD_REMOVED_NOT_HELD'"))[0].n,2);
 assert.equal((await all(h,"SELECT COUNT(*) AS n FROM attendance_records WHERE status='PRESENT' AND attendance_session_id!='legit-session'"))[0].n,0,'no fabricated Present');
 // Same account + meeting + link; exactly one occurrence PATCH; no new meeting; previous occurrences read.
 const repairWrites=writes(h).slice(writesBefore);
 assert.deepEqual(repairWrites.map(c=>[c.method,c.account,c.path,c.query]),[['PATCH','ZOOM_ACCOUNT_1','/v2/meetings/5151',`?occurrence_id=${f.occurrenceId}`]]);
 assert.ok(h.calls.some(c=>c.method==='GET'&&c.query.includes('show_previous_occurrences=true')));
 assert.equal(h.meetings.size,meetingsBefore);assert.equal(f.meeting.join_url,joinUrl);
 assert.equal(Date.parse(f.meeting.occurrences.find(r=>r.occurrence_id===f.occurrenceId).start_time),Date.parse(`${target}T17:30:00+08:00`));
 const booking=(await all(h,'SELECT * FROM zoom_booking_requests WHERE approved_lesson_id=?',[f.replacementId]))[0];
 assert.equal(day(booking.lesson_date),target);assert.equal(booking.provider_meeting_id,'5151');assert.equal(booking.status,'BOOKED');
 assert.equal((await all(h,'SELECT COUNT(*) AS n FROM lesson_calendar_links'))[0].n,links,'no Calendar mapping duplicated');
 // Retry is idempotent: no second PATCH, no second audit.
 const retry=await repair(f);assert.equal(retry.status,200,JSON.stringify(retry));
 assert.equal(writes(h).length,writesBefore+1);assert.equal((await all(h,"SELECT COUNT(*) AS n FROM audit_logs WHERE action='ATTENDANCE_UNHELD_REPLACEMENT_REPAIR'"))[0].n,1);
});

test('repair refuses held or touched Attendance and changes nothing',async t=>{
 const f=await incident(t),{h}=f;await autoFinalize(f);
 await h.exec("UPDATE attendance_records SET status='PRESENT',method='QR',check_in_time='2026-01-01T00:01:00Z' WHERE id='auto-absent-1'");
 const sessions=await all(h,'SELECT * FROM attendance_sessions ORDER BY id'),records=await all(h,'SELECT * FROM attendance_records ORDER BY id'),before=writes(h).length;
 const result=await repair(f);assert.equal(result.status,409);
 assert.deepEqual(await all(h,'SELECT * FROM attendance_sessions ORDER BY id'),sessions);assert.deepEqual(await all(h,'SELECT * FROM attendance_records ORDER BY id'),records);
 assert.equal((await row(h,f.replacementId)).status,'COMPLETED');assert.equal(writes(h).length,before);
});

test('repair is Main Admin only, needs a future target and a free Zoom slot',async t=>{
 const f=await incident(t),{h}=f;await autoFinalize(f);const before=writes(h).length;
 assert.equal((await repair(f,'ngck')).status,403);
 const pastTarget=await repair(f,'qa-admin',{lessonDate:h.deps.addDays(h.today,-2)});assert.equal(pastTarget.status,409);assert.match(pastTarget.body.error,/future/);
 await h.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,provider_status,provider_account_key,lesson_date,start_time,end_time)VALUES('busy','qa-team','qa-ngck','EXTRA','BOOKED','BOOKED','ZOOM_ACCOUNT_1',?,'18:00','19:00')",[h.deps.addDays(h.today,3)]);
 const busy=await repair(f);assert.equal(busy.status,409);assert.match(busy.body.error,/already booked/);
 assert.equal((await all(h,'SELECT COUNT(*) AS n FROM attendance_records WHERE attendance_session_id=?',['auto-session']))[0].n,2);
 assert.equal((await row(h,f.replacementId)).status,'COMPLETED');assert.equal(writes(h).length,before);
});

test('a missing Zoom occurrence blocks the repair before any Attendance change or provider write',async t=>{
 const f=await incident(t),{h}=f;await autoFinalize(f);
 f.meeting.occurrences=f.meeting.occurrences.filter(r=>r.occurrence_id!==f.occurrenceId);
 const records=await all(h,'SELECT * FROM attendance_records ORDER BY id'),before=writes(h).length,meetings=h.meetings.size;
 const result=await repair(f);assert.equal(result.status,409);assert.match(result.body.error,/occurrence/);
 assert.deepEqual(await all(h,'SELECT * FROM attendance_records ORDER BY id'),records);
 assert.equal((await all(h,"SELECT COUNT(*) AS n FROM audit_logs WHERE action='ATTENDANCE_UNHELD_REPLACEMENT_REPAIR'"))[0].n,0);
 assert.equal((await row(h,f.replacementId)).status,'COMPLETED');assert.equal(writes(h).length,before);assert.equal(h.meetings.size,meetings);
});
