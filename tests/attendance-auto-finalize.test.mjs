import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness,read,compile} from './support/qr-workflow-runtime.mjs';

for(const pg of [false,true]) {
 const label=pg?'PostgreSQL':'SQLite';
 const saved=async h=>(await h.exec('SELECT * FROM attendance_sessions')).results[0];
 test(`${label}: only the first committed QR starts each configured duration; expiry finalizes Pending and retains provenance/Note`,async t=>{
  const h=await qrHarness(t,{pg});await h.settings(5);const qr=await h.issue();
  assert.equal((await h.get(qr.access_code)).status,200);assert.equal((await h.exec('SELECT first_check_in_at FROM lesson_qr_credentials')).results[0].first_check_in_at,null);
  assert.equal((await h.post({token:qr.access_code,englishFullName:'Invalid'})).status,409);
  assert.equal((await h.post({token:qr.access_code,englishFullName:'Other Person'})).status,201);
  const session=await saved(h);await h.app({action:'save_lesson_note',sessionId:session.id,lessonNote:'Keep this draft'});
  const present=(await h.exec("SELECT * FROM attendance_records WHERE student_id='other'")).results[0];
  h.clock('2026-10-19T10:04:59Z');assert.deepEqual(await h.auto(),{finalized:0});
  h.clock('2026-10-19T10:05:00Z');const notices=[];assert.deepEqual(await h.auto(classId=>{notices.push(classId);return Promise.resolve();}),{finalized:1});
  assert.deepEqual(notices,['class']);assert.equal((await saved(h)).status,'CLOSED');assert.equal((await saved(h)).lesson_note,'Keep this draft');
  const records=(await h.exec('SELECT * FROM attendance_records ORDER BY student_id')).results;assert.equal(records.length,3);assert.equal(records.filter(r=>r.status==='ABSENT').length,2);assert.deepEqual(records.find(r=>r.student_id==='other'),present);
  const history=await saved(h);assert.deepEqual(await h.auto(),{finalized:0});assert.deepEqual(await saved(h),history);assert.equal((await h.post({token:qr.access_code,englishFullName:'Other Person'})).status,410);
  if(!pg)await h.exec('CREATE TABLE recovery_snapshots(entity_type text,entity_id text,snapshot_version integer,restore_status text)');
  assert.equal((await h.app({action:'edit_closed_attendance',sessionId:session.id,records:[{studentId:'a',status:'PRESENT'}],lessonNote:'Added after Finalize'})).status,200);assert.equal((await saved(h)).closed_at,history.closed_at);
 });
 test(`${label}: zero scans on printed Replacement use actual end+15, reuse original QR and never finalize the original`,async t=>{
  const h=await qrHarness(t,{pg});const qr=await h.issue();await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='lesson'");
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id,original_occurrence_date) VALUES('replacement','class','alice','REPLACEMENT','2026-10-20','23:30','00:30','lesson','2026-10-19')");
  h.clock('2026-10-20T16:44:59Z');assert.deepEqual(await h.auto(),{finalized:0});assert.equal(await saved(h),undefined);
  h.clock('2026-10-20T16:45:00Z');assert.deepEqual(await h.auto(),{finalized:1});const session=await saved(h);assert.equal(session.lesson_instance_id,'replacement');assert.equal(session.status,'CLOSED');assert.equal(session.qr_access_code,qr.access_code);
  assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='lesson'")).results[0].status,'REPLACED');assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records WHERE status=\'ABSENT\'')).results[0].n,3);
  const q=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(q.first_check_in_at,null);assert.equal(q.lesson_instance_id,'lesson');assert.equal(q.active_lesson_instance_id,'replacement');
 });
 test(`${label}: final QR mark starts grace then closes exactly once; unknown/removed teachers cannot mark or finalize`,async t=>{
  const h=await qrHarness(t,{pg});const qr=await h.issue();const names=(await h.get(qr.access_code)).body.students;
  const writes=await Promise.all(names.map(n=>h.post({token:qr.access_code,selection:n.selection})));assert.ok(writes.every(r=>r.status===201),JSON.stringify(writes));assert.equal((await saved(h)).status,'OPEN');h.clock('2026-10-19T10:05:00Z');assert.deepEqual(await h.auto(),{finalized:1});assert.equal((await saved(h)).status,'CLOSED');
  assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,3);assert.equal((await h.get(qr.access_code)).status,410);
 });
 test(`${label}: teacher's last Present/Absent starts grace, permission revocation leaves original rows intact`,async t=>{
  const h=await qrHarness(t,{pg});const opened=await h.app({action:'start_session',classId:'class',occurrenceId:'lesson',lessonDate:'2026-10-19'});const id=opened.body.session.id;
  h.actor({role:'TEACHER',teacherId:'outside'});const denied=await h.app({action:'set_attendance',sessionId:id,studentIds:['a','b','other'],status:'PRESENT'});assert.equal(denied.status,404);assert.equal((await saved(h)).status,'OPEN');
  assert.equal((await h.app({action:'close_session',sessionId:id})).status,403);
  h.actor({id:'teacher-a-account',role:'TEACHER',teacherId:'bob'});assert.equal((await h.app({action:'set_attendance',sessionId:id,studentIds:['a','b'],status:'ABSENT'})).status,200);assert.equal((await saved(h)).status,'OPEN');
  const last=await h.app({action:'set_attendance',sessionId:id,studentId:'other',status:'PRESENT'});assert.equal(last.status,200);assert.equal(last.body.finalized,undefined);assert.equal((await saved(h)).status,'OPEN');h.clock('2026-10-19T10:05:00Z');assert.deepEqual(await h.auto(),{finalized:1});assert.equal((await saved(h)).status,'CLOSED');
 });
 test(`${label}: no-browser expiry is idempotent, rolls back atomically, and skips cancelled/archived/historical lessons`,async t=>{
  const h=await qrHarness(t,{pg});await h.issue();h.clock('2026-10-19T10:45:00Z');h.failAt(5);await assert.rejects(h.auto());assert.equal(await saved(h),undefined);assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,0);h.failAt(-1);
  assert.deepEqual((await Promise.all([h.auto(),h.auto()])).map(r=>r.finalized).sort(),[0,1]);assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_sessions')).results[0].n,1);
  const inactive=await qrHarness(t,{pg});await inactive.issue();inactive.clock('2026-10-19T10:45:00Z');
  await inactive.exec("UPDATE classes SET status='ARCHIVED'");assert.deepEqual(await inactive.auto(),{finalized:0});await inactive.exec("UPDATE classes SET status='ACTIVE'");await inactive.exec("UPDATE lesson_instances SET status='CANCELLED'");assert.deepEqual(await inactive.auto(),{finalized:0});
 });
}

test('Manual Finalize opens the existing confirmation; cancel has no writes and accept invokes close_session',async()=>{
 const {component,hooks,primitives,elements,text}=await import('./support/component-runtime.mjs');
 const {createLiveNoteDraft}=await import('../lib/live-note-draft.mjs');
 const page=await homePageSource();const source=page.slice(page.indexOf('function LiveSession('),page.indexOf('function HistoryDetail('));const state=hooks(),calls=[];
 const session={id:'session',status:'OPEN',roster:[]};
 const drawComponent=component(source,{...primitives(source),...state,window:{location:{origin:'https://qa.test'}},formatLessonDate:()=>'',formatMalaysiaDate:()=>'',createLiveNoteDraft,CheckCircle2:'icon'},'LiveSession');
 const draw=()=>{state.reset();return drawComponent({session,post:async payload=>calls.push(payload),close:()=>calls.push('closed')});};
 const button=()=>elements(draw()).find(n=>n.type==='Button'&&text(n)==='Close Session & Finalize');
 button().props.onClick();assert.equal(calls.length,0);let confirmation=elements(draw()).find(n=>n.type==='ConfirmationDialog');assert.ok(confirmation);confirmation.props.close();assert.equal(calls.length,0);
 button().props.onClick();confirmation=elements(draw()).find(n=>n.type==='ConfirmationDialog');await confirmation.props.onConfirm();assert.equal(calls[0].action,'close_session');assert.equal(calls.at(-1),'closed');
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'D1'} actual scheduled Worker finalizes with no browser or mail configuration and publishes existing refresh scopes`,async t=>{
 const h=await qrHarness(t,{pg});await h.issue();h.clock('2026-10-19T10:45:00Z');const background=[],notices=[];
 const finalizeDueQrAttendance=compile(await read('lib/attendance-auto-finalize.ts'),h.deps,'return finalizeDueQrAttendance;');
 const worker=compile((await read('worker/index.ts')).replace('export default worker;',''),{...h.deps,finalizeDueQrAttendance,PostgresD1Database:class{constructor(){return h.db;}},captureUpdateRecipients:async(db,path,body)=>{assert.equal(path,'/api/app');assert.equal(body.action,'close_session');return{changed:['app','attendance']};},publishCommittedUpdate:async(db,env,capture,body,result)=>notices.push({changed:capture.changed,classId:body.classId,ok:result.ok})},'return worker;');
 await worker.scheduled({}, {ENVIRONMENT:'production',BRIGHTPATH_DATABASE:pg?'postgres':'d1',...(pg?{HYPERDRIVE:{connectionString:'fixture'}}:{DB:h.db})}, {waitUntil:task=>background.push(task)});
 await Promise.all(background);assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'CLOSED');assert.deepEqual(notices,[{changed:['app','attendance'],classId:'class',ok:true}]);
});

test('last public QR commit publishes through the existing private teacher update path without exposing the QR token',async t=>{
 const h=await qrHarness(t);await h.issue();await h.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id IN ('a','b')");const q=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];const notices=[],tasks=[];
 const worker=compile((await read('worker/index.ts')).replace('export default worker;',''),{...h.deps,handler:{fetch:async request=>{const response=await h.post(await request.json());return Response.json(response.body,{status:response.status});}},captureUpdateRecipients:async(db,path,body)=>{assert.deepEqual(body,{action:'set_attendance',classId:'class'});return{changed:['app','attendance']};},publishCommittedUpdate:async(db,env,capture,body,result)=>{assert.deepEqual(body,{action:'set_attendance',classId:'class'});notices.push(result.ok);},withDatabaseUpdates:async(onCommit,run)=>{const result=await run();if(result.status===201)onCommit(Date.now());return result;}},'return worker;');
 const response=await worker.fetch(new Request('https://qa.test/api/qr',{method:'POST',body:JSON.stringify({token:q.access_code,englishFullName:'Other Person'})}),{TEACHER_UPDATES:{},BRIGHTPATH_DATABASE:'d1'}, {waitUntil:task=>tasks.push(task)});await Promise.all(tasks);
 assert.equal(response.status,201);assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'OPEN');assert.ok((await h.exec('SELECT all_marked_at FROM attendance_sessions')).results[0].all_marked_at);assert.deepEqual(notices,[true]);
});

test('minute scheduler retains staging reminder and materialization gates and their five-minute cadence',async()=>{
 const source=(await read('worker/index.ts')).replace('export default worker;','');const calls=[];let minute=46;
 class Clock extends Date {getUTCMinutes(){return minute;}}
 const worker=compile(source,{Date:Clock,PostgresD1Database:class{},finalizeDueQrAttendance:async()=>calls.push('attendance'),processDueReminders:async()=>calls.push('reminders'),stagingEmailConfiguration:()=>({}),maintainRegularLessonWindow:async()=>calls.push('materialization'),currentMalaysiaDate:()=>'',createSystemRecoveryPoint:async()=>calls.push('backup')},'return worker;');
 const run=async env=>{const tasks=[];await worker.scheduled({},env,{waitUntil:task=>tasks.push(task)});await Promise.all(tasks);};const env={ENVIRONMENT:'staging',BRIGHTPATH_DATABASE:'postgres',HYPERDRIVE:{connectionString:'fixture'},SYSTEM_BACKUPS:{}};
 await run(env);assert.deepEqual(calls,['attendance']);calls.length=0;minute=45;await run(env);assert.deepEqual(calls.sort(),['attendance','materialization','reminders']);calls.length=0;await run({...env,ENVIRONMENT:'production'});assert.deepEqual(calls,['attendance']);
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} expiry revalidates an exact schedule changed after the cron read`,async t=>{
 const h=await qrHarness(t,{pg});await h.app({action:'start_session',classId:'class',occurrenceId:'lesson',lessonDate:'2026-10-19'});h.clock('2026-10-19T10:45:00Z');const batch=h.db.batch;let changed=false;
 h.db.batch=async statements=>{if(!changed){changed=true;await h.exec("UPDATE lesson_instances SET end_time='20:00' WHERE id='lesson'");}return batch(statements);};
 assert.deepEqual(await h.auto(),{finalized:0});assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'OPEN');assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,0);assert.deepEqual(await h.auto(),{finalized:0});
});

test('one failed expiry transaction does not block another lesson; retry preserves the completed lesson',async t=>{
 const h=await qrHarness(t);await h.issue();await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time)VALUES('extra','class','alice','EXTRA','2026-10-19','18:30','18:40')");await h.issue('extra');h.clock('2026-10-19T11:00:00Z');const batch=h.db.batch;let failed=false;
 h.db.batch=async statements=>{if(!failed){failed=true;throw new Error('isolated transaction unavailable');}return batch(statements);};
 await assert.rejects(h.auto(),/needs retry for 1/);const completed=(await h.exec("SELECT * FROM attendance_sessions WHERE lesson_instance_id='extra'")).results[0];assert.equal(completed.status,'CLOSED');assert.deepEqual(await h.auto(),{finalized:1});assert.deepEqual((await h.exec("SELECT * FROM attendance_sessions WHERE lesson_instance_id='extra'")).results[0],completed);
});

test('Manual Finalize cannot report success when authority is revoked between lookup and the atomic transition',async t=>{
 const h=await qrHarness(t);const opened=await h.app({action:'start_session',classId:'class',occurrenceId:'lesson',lessonDate:'2026-10-19'});const batch=h.db.batch;let changed=false;
 h.db.batch=async statements=>{if(!changed){changed=true;await h.exec("UPDATE classes SET teacher_id='outside' WHERE id='class'");await h.exec("DELETE FROM class_teachers WHERE class_id='class'");}return batch(statements);};
 const result=await h.app({action:'close_session',sessionId:opened.body.session.id});assert.equal(result.status,409);assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'OPEN');assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,0);
});
