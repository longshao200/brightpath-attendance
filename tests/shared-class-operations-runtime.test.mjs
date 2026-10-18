import { lessonCalendarState } from "../lib/lesson-calendar-state.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, route } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { malaysiaLessonTiming, malaysiaLessonWindow } from '../lib/lesson-time.ts';
import { attendanceSessionForOccurrence } from '../lib/attendance-occurrence.mjs';
import { lessonCalendarSyncRequested } from '../lib/lesson-calendar-preference.mjs';

function harness(t, overrides={}) {
  const h = fixture(t);h.sqlite.exec("ALTER TABLE zoom_booking_requests ADD COLUMN updated_at TEXT; CREATE TABLE teacher_calendar_connections(teacher_id TEXT,calendar_id TEXT,provider TEXT,calendar_sync_default_enabled INTEGER)"); let queue=Promise.resolve(); const batch=h.db.batch.bind(h.db); h.db.batch=statements=>{const result=queue.then(()=>batch(statements));queue=result.catch(()=>{});return result;}; let actor = h.teacher('bob'); const tasks=[];
  class QaDate extends Date { constructor(...args){super(...(args.length?args:[Date.parse("2026-10-08T12:30:00Z")]));} static now(){return Date.parse("2026-10-08T12:30:00Z");} }
  const deps={ Date:QaDate, lessonCalendarState, ...h.deps, requireUser:async()=>actor, randomToken:()=>crypto.randomUUID(), sha256:async value=>`hash:${value}`,
    malaysiaLessonTiming:(date,start,end)=>malaysiaLessonTiming(date,start,end,Date.parse('2026-10-08T12:30:00Z')), malaysiaLessonWindow,
    attendanceSessionForOccurrence, lessonCalendarSyncRequested, syncLessonToGoogle:async()=>({status:'SKIPPED'}),
    removeZoomClassOccurrence:async()=>({status:'SKIPPED'}),deleteOwnedFutureGoogleEvent:async()=>({status:'SKIPPED'}), waitUntil:task=>tasks.push(task), env:{},...overrides };
  const source=route.replace(/^import .*;\n/gm,'').replace(/^export /gm,'').replace(/function malaysiaNow\(\) \{[\s\S]*?\n\}/,'function malaysiaNow(){return {date:"2026-10-08",time:"20:30"};}');
  const post=compile(source,deps,'return POST;');
  return {...h,actor:user=>{actor=user;}, call:async body=>{const response=await post(new Request('https://fake.test/api/app',{method:'POST',body:JSON.stringify(body)}));return {status:response.status,body:await response.json()};},drain:async()=>Promise.all(tasks)};
}
const open={action:'start_session',classId:'qa-class',occurrenceId:'qa-occurrence',lessonDate:'2026-10-08'};
for(const mode of ['FIXED','TEAM']) test(`${mode}: cross-Teacher QR/Continue/Note/Attendance keeps scheduled teacher and one session`,async t=>{
 const h=harness(t);h.sqlite.exec(`DELETE FROM attendance_records;DELETE FROM attendance_sessions;UPDATE class_weekly_slots SET assignment_mode='${mode}' WHERE id='qa-slot';UPDATE lesson_instances SET teacher_id='alice',substitute_teacher_id='bob' WHERE id='qa-occurrence'`);
 const before=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-occurrence'").get();
 const [a,b]=await Promise.all([h.call(open),h.call(open)]);assert.equal(a.status,201);assert.equal(b.status,200,JSON.stringify(b.body));assert.equal(b.body.existing,true);
 const session=h.sqlite.prepare('SELECT * FROM attendance_sessions').get();assert.equal(session.teacher_id,'alice');assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM attendance_sessions').get().n,1);
 assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-occurrence'").get(),before);
 assert.equal((await h.call({action:'save_lesson_note',sessionId:session.id,lessonNote:'Bob operated'})).status,200);
 assert.equal((await h.call({action:'set_attendance',sessionId:session.id,studentId:'qa-student',status:'PRESENT'})).status,200);
 h.actor(h.teacher('alice'));assert.equal((await h.call(open)).body.session.id,session.id);
 const audit=h.sqlite.prepare("SELECT * FROM audit_logs WHERE action='ATTENDANCE_OPENED'").get();assert.equal(audit.account_id,'bob');assert.equal(JSON.parse(audit.metadata).scheduledTeacherId,'alice');
});
test('TEAM QR does not claim or rewrite the shared occurrence; records actual session operator',async t=>{
 const h=harness(t);h.sqlite.exec("DELETE FROM attendance_records;DELETE FROM attendance_sessions;UPDATE class_weekly_slots SET assignment_mode='TEAM';UPDATE lesson_instances SET teacher_id=NULL,substitute_teacher_id=NULL WHERE id='qa-occurrence'");
 const result=await h.call(open);assert.equal(result.status,201);assert.equal(result.body.session.teacher_id,'bob');assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='qa-occurrence'").get().teacher_id,null);
});
test('legacy Substitute is audit evidence and cannot grant access to an unrelated Class',async t=>{
 const h=harness(t);h.actor(h.teacher('outsider'));h.sqlite.exec("UPDATE lesson_instances SET substitute_teacher_id='outsider' WHERE id='qa-occurrence'");
 for(const body of [open,{action:'cancel_lesson',classId:'qa-class',occurrenceId:'qa-occurrence',lessonDate:'2026-10-08'},{action:'retry_calendar_sync',classId:'qa-class',occurrenceId:'qa-occurrence'}]) assert.equal((await h.call(body)).status,403);
 for(const action of ['assign_substitute','remove_substitute','claim_shared_occurrence']) assert.equal((await h.call({action})).status,400);
});
test('Extra requires explicit active saved team Teacher; A can schedule B and multiple extras',async t=>{
 const h=harness(t);h.actor(h.teacher('alice'));const body={action:'schedule_lesson',classId:'qa-class',type:'EXTRA',lessonDate:'2026-10-10',startTime:'10:00',endTime:'11:00'};
 assert.equal((await h.call(body)).status,400);assert.equal((await h.call({...body,teacherId:'outsider'})).status,400);
 h.sqlite.exec("UPDATE teachers SET status='DISABLED' WHERE id='bob'");assert.equal((await h.call({...body,teacherId:'bob'})).status,400);h.sqlite.exec("UPDATE teachers SET status='ACTIVE' WHERE id='bob'");
 assert.equal((await h.call({...body,teacherId:'bob'})).status,201);assert.equal((await h.call({...body,teacherId:'bob',startTime:'11:00',endTime:'12:00',allowSimilar:true})).status,201);
 assert.deepEqual(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE type='EXTRA'").all().map(row=>row.teacher_id),['bob','bob']);
 assert.equal((await h.call({...body,teacherId:'bob',allowSimilar:true})).status,409);
});
test('cross-Team cancellation is exact and rejects OPEN/CLOSED activity and provider failure',async t=>{
 const h=harness(t);const before=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get();
 const body={action:'cancel_lesson',classId:'qa-class',occurrenceId:'qa-occurrence',lessonDate:'2026-10-08'};
 assert.equal((await h.call(body)).status,409);h.sqlite.exec('DELETE FROM attendance_records;DELETE FROM attendance_sessions');
 const result=await h.call(body);assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,'CANCELLED');assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(),before);
});
test('completed legacy teacher snapshots and QR records are untouched by shared operations',async t=>{
 const h=harness(t);h.sqlite.exec("UPDATE attendance_sessions SET status='CLOSED';UPDATE lesson_instances SET status='COMPLETED' WHERE id='qa-occurrence'");
 const session=h.sqlite.prepare('SELECT * FROM attendance_sessions').get(),records=h.sqlite.prepare('SELECT * FROM attendance_records').all();
 assert.equal((await h.call({...open})).status,404);assert.equal((await h.call({action:'edit_scheduled_lesson',classId:'qa-class',occurrenceId:'qa-occurrence'})).status,409);
 assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_sessions').get(),session);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').all(),records);
});

test('different team members race QR and converge on one session without changing planned teacher',async t=>{
 const h=harness(t);h.sqlite.exec("DELETE FROM attendance_records;DELETE FROM attendance_sessions;UPDATE lesson_instances SET teacher_id='alice' WHERE id='qa-occurrence'");
 h.actor(h.teacher('bob'));const bob=h.call(open);h.actor(h.teacher('alice'));const alice=h.call(open);const results=await Promise.all([bob,alice]);assert.deepEqual(results.map(row=>row.status).sort(),[200,201]);assert.equal(results[0].body.session.id,results[1].body.session.id);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM attendance_sessions').get().n,1);assert.equal(h.sqlite.prepare('SELECT teacher_id FROM attendance_sessions').get().teacher_id,'alice');
});
for(const change of ['membership','responsibleTeacher'])test(`QR revalidates ${change} changing after initial authorization`,async t=>{
 const h=harness(t);h.sqlite.exec('DELETE FROM attendance_records;DELETE FROM attendance_sessions');const prepare=h.db.prepare.bind(h.db);let changed=false;
 h.db.prepare=sql=>{if(!changed&&sql.includes('INSERT INTO attendance_sessions')){changed=true;h.sqlite.exec(change==='membership'?"DELETE FROM class_teachers WHERE teacher_id='bob'":"UPDATE lesson_instances SET teacher_id='outsider' WHERE id='qa-occurrence'");}return prepare(sql);};
 const result=await h.call(open);assert.ok([403,409].includes(result.status),JSON.stringify(result));assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM attendance_sessions').get().n,0);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get().n,0);
});
for(const provider of ['Calendar','Zoom'])test(`${provider} cancellation failure keeps exact lesson ACTIVE and succeeds only on retry`,async t=>{
 let fail=true;const calls=[];const h=harness(t,provider==='Calendar'?{deleteOwnedFutureGoogleEvent:async id=>{calls.push(id);return {status:fail?'FAILED':'SYNCED',errorCode:fail?'MOCK_FAILURE':undefined};}}:{removeZoomClassOccurrence:async(...args)=>{calls.push(args);return {status:fail?'FAILED':'REMOVED'};}});
 h.sqlite.exec('DELETE FROM attendance_records;DELETE FROM attendance_sessions');const before=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get();const body={action:'cancel_lesson',classId:'qa-class',occurrenceId:'qa-occurrence',lessonDate:'2026-10-08'};
 assert.equal((await h.call(body)).status,502);assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,'ACTIVE');assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='LESSON_CANCELLED'").get().n,0);
 fail=false;assert.equal((await h.call(body)).status,200);assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,'CANCELLED');assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(),before);assert.equal(calls.length,2);
});
for(const platform of ['OTHER','ZOOM'])test(`${platform}: Replacement retains exact source; missing Zoom identity blocks cancellation while non-Zoom recovery is preserved`,async t=>{
 const h=harness(t);h.sqlite.exec('DELETE FROM attendance_records;DELETE FROM attendance_sessions;ALTER TABLE zoom_booking_requests ADD COLUMN approved_lesson_id TEXT');
 const body={action:'schedule_lesson',classId:'qa-class',type:'REPLACEMENT',teacherId:'alice',originalOccurrenceId:'qa-occurrence',originalOccurrenceDate:'2026-10-08',lessonDate:'2026-10-10',startTime:'10:00',endTime:'11:00',allowSimilar:true};
 assert.equal((await h.call(body)).status,201);assert.equal((await h.call({...body,startTime:'12:00',endTime:'13:00'})).status,409);
 const replacement=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE type='REPLACEMENT'").get();assert.equal(replacement.replaces_lesson_id,'qa-occurrence');assert.equal(replacement.teacher_id,'alice');assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='qa-occurrence'").get().teacher_id,'bob');
 h.sqlite.prepare("UPDATE class_weekly_slots SET platform_type=? WHERE id='qa-slot'").run(platform);
 const cancelled=await h.call({action:'cancel_lesson',classId:'qa-class',occurrenceId:replacement.id,lessonDate:replacement.lesson_date});assert.equal(cancelled.status,platform==='ZOOM'?502:200,JSON.stringify(cancelled.body));
 if(platform==='ZOOM'){assert.equal(cancelled.body.originalRestoreStatus,'NOT_STARTED');assert.equal(h.sqlite.prepare('SELECT status FROM lesson_instances WHERE id=?').get(replacement.id).status,'ACTIVE');}
 assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,platform==='ZOOM'?'REPLACED':'ACTIVE');assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-sibling'").get().status,'ACTIVE');assert.equal(h.sqlite.prepare('SELECT replaces_lesson_id FROM lesson_instances WHERE id=?').get(replacement.id).replaces_lesson_id,'qa-occurrence');
});
test('concurrent Extra and Replacement creation preserve duplicate and exact original constraints',async t=>{
 const h=harness(t);h.sqlite.exec('DELETE FROM attendance_records;DELETE FROM attendance_sessions');const extra={action:'schedule_lesson',classId:'qa-class',type:'EXTRA',teacherId:'alice',lessonDate:'2026-10-10',startTime:'10:00',endTime:'11:00',allowSimilar:true};
 const extras=await Promise.all([h.call(extra),h.call(extra)]);assert.deepEqual(extras.map(row=>row.status).sort(),[201,409]);assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM lesson_instances WHERE type='EXTRA'").get().n,1);
 const replacement={...extra,type:'REPLACEMENT',originalOccurrenceId:'qa-occurrence',originalOccurrenceDate:'2026-10-08',startTime:'12:00',endTime:'13:00'};
 const replacements=await Promise.all([h.call(replacement),h.call({...replacement,startTime:'14:00',endTime:'15:00'})]);assert.deepEqual(replacements.map(row=>row.status).sort(),[201,409]);assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM lesson_instances WHERE type='REPLACEMENT'").get().n,1);
});
test('crafted Add Schedule and Create Anyway never bypass Zoom booking and exact source enforcement',async t=>{
 const h=harness(t);h.sqlite.exec("UPDATE class_weekly_slots SET platform_type='ZOOM' WHERE id='qa-slot'");const replacement={action:'schedule_lesson',classId:'qa-class',type:'REPLACEMENT',teacherId:'alice',originalOccurrenceId:'qa-occurrence',originalOccurrenceDate:'2026-10-08',lessonDate:'2026-10-10',startTime:'10:00',endTime:'11:00',allowSimilar:true};
 assert.equal((await h.call(replacement)).body.code,'ZOOM_BOOKING_REQUIRED');h.sqlite.exec("UPDATE classes SET platform_type='ZOOM'");assert.equal((await h.call({...replacement,type:'EXTRA'})).body.code,'ZOOM_BOOKING_REQUIRED');assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM lesson_instances WHERE type!='REGULAR'").get().n,0);
});

test('legacy Zoom cancellation recovery requires both exact lesson and provider receipts; never mutates evidence',async t=>{
 const h=harness(t);h.sqlite.exec("ALTER TABLE zoom_booking_requests ADD COLUMN approved_lesson_id TEXT;INSERT INTO zoom_booking_requests(id,class_id,approved_lesson_id,status,provider_status) VALUES('booking','qa-class','qa-occurrence','CANCELLED','FAILED');UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");
 const body={action:'lesson_cancellation_state',classId:'qa-class',occurrenceId:'qa-occurrence',bookingId:'booking'};
 const before=h.sqlite.prepare('SELECT * FROM lesson_instances').all();assert.equal((await h.call(body)).body.cancellationConfirmed,false);
 h.sqlite.exec("UPDATE zoom_booking_requests SET provider_status='CANCELLED'");assert.equal((await h.call(body)).body.cancellationConfirmed,true);
 assert.equal((await h.call({...body,bookingId:'unrelated'})).body.cancellationConfirmed,false);h.actor(h.teacher('outsider'));assert.equal((await h.call(body)).status,403);assert.deepEqual(h.sqlite.prepare('SELECT * FROM lesson_instances').all(),before);
});

test('cross-Teacher empty-session retarget retains the target occurrence responsible teacher and operator audit',async t=>{
 const h=harness(t);h.sqlite.exec("DELETE FROM attendance_records;UPDATE attendance_sessions SET expires_at='2099-10-08T13:00:00Z';INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES('extra-b','qa-class','bob','EXTRA','ACTIVE','2026-10-08','20:30','21:30')");h.actor(h.teacher('alice'));
 const result=await h.call({action:'edit_session',sessionId:'qa-session',targetOccurrenceId:'extra-b',targetClassId:'qa-class',targetLessonDate:'2026-10-08'});assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(h.sqlite.prepare("SELECT teacher_id FROM attendance_sessions WHERE id='qa-session'").get().teacher_id,'bob');assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='extra-b'").get().teacher_id,'bob');assert.equal(h.sqlite.prepare("SELECT account_id FROM audit_logs WHERE action='ATTENDANCE_RETARGETED'").get().account_id,'alice');
});
