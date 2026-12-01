import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness} from './support/qr-workflow-runtime.mjs';
const session=async h=>(await h.exec('SELECT * FROM attendance_sessions')).results[0];
const mark=(h,id,studentIds,status)=>h.app({action:'set_attendance',sessionId:id,studentIds,status});
for(const pg of [false,true]){
 const label=pg?'Postgres':'SQLite';
 test(`${label}: mixed Teacher/QR ALL MARKED remains OPEN five minutes, immutable across repeat updates and notes`,async t=>{
  const h=await qrHarness(t,{pg});await h.settings(15);const q=await h.issue();
  assert.equal((await h.post({token:q.access_code,englishFullName:'Other Person'})).status,201);const id=(await session(h)).id;
  assert.equal((await mark(h,id,['a'],'ABSENT')).status,200);assert.equal((await session(h)).all_marked_at,null);
  h.clock('2026-10-19T10:01:00Z');assert.equal((await mark(h,id,['b'],'PRESENT')).status,200);
  const started=await session(h);assert.equal(started.status,'OPEN');assert.equal(started.all_marked_at,'2026-10-19T10:01:00.000Z');
  const qrBefore=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];
  h.clock('2026-10-19T10:02:00Z');await Promise.all([mark(h,id,['b'],'PRESENT'),mark(h,id,['a'],'PRESENT')]);
  await h.app({action:'save_lesson_note',sessionId:id,lessonNote:'Saved during grace'});
  assert.equal((await session(h)).all_marked_at,started.all_marked_at);assert.deepEqual((await h.exec('SELECT * FROM lesson_qr_credentials')).results[0],qrBefore);
  h.clock('2026-10-19T10:05:59.999Z');assert.deepEqual(await h.auto(),{finalized:0});
  h.clock('2026-10-19T10:06:00Z');assert.deepEqual(await h.auto(),{finalized:1});assert.equal((await session(h)).status,'CLOSED');assert.equal((await session(h)).lesson_note,'Saved during grace');
  const closed=await session(h);assert.deepEqual(await h.auto(),{finalized:0});assert.deepEqual(await session(h),closed);
 });
 test(`${label}: concurrent QR last marks start one grace, duplicate check-in never restarts either timer`,async t=>{
  const h=await qrHarness(t,{pg});await h.settings(15);const q=await h.issue();const names=(await h.get(q.access_code)).body.students;
  const responses=await Promise.all(names.map(n=>h.post({token:q.access_code,selection:n.selection})));assert.ok(responses.every(r=>r.status===201),JSON.stringify(responses));
  assert.equal((await session(h)).status,'OPEN');const timestamp=(await session(h)).all_marked_at;assert.equal(timestamp,'2026-10-19T10:00:00.000Z');
  const qBefore=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];h.clock('2026-10-19T10:04:00Z');
  const duplicate=await h.post({token:q.access_code,selection:names[0].selection});assert.equal(duplicate.body.alreadyRecorded,true);assert.equal((await session(h)).all_marked_at,timestamp);
  assert.deepEqual({...((await h.exec('SELECT * FROM lesson_qr_credentials')).results[0])},{...qBefore,lock_version:qBefore.lock_version+1});
  h.clock('2026-10-19T10:05:00Z');assert.deepEqual(await h.auto(),{finalized:1});assert.equal((await h.get(q.access_code)).status,410);assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,3);
 });
 test(`${label}: PENDING uses existing first-success expiry; earlier QR deadline wins over ALL MARKED grace`,async t=>{
  const h=await qrHarness(t,{pg});await h.settings(5);const q=await h.issue();await h.post({token:q.access_code,englishFullName:'Other Person'});
  assert.equal((await session(h)).all_marked_at,null);h.clock('2026-10-19T10:04:59Z');assert.deepEqual(await h.auto(),{finalized:0});
  h.clock('2026-10-19T10:05:00Z');assert.deepEqual(await h.auto(),{finalized:1});assert.equal((await session(h)).all_marked_at,null);assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE status='ABSENT'")).results[0].n,2);
  const early=await qrHarness(t,{pg});await early.settings(5);const code=await early.issue();await early.post({token:code.access_code,englishFullName:'Other Person'});
  early.clock('2026-10-19T10:04:00Z');await mark(early,(await session(early)).id,['a','b'],'ABSENT');assert.equal((await session(early)).status,'OPEN');
  assert.equal((await early.exec('SELECT qr_expires_at FROM lesson_qr_credentials')).results[0].qr_expires_at,'2026-10-19T10:05:00.000Z');
  early.clock('2026-10-19T10:05:00Z');assert.deepEqual(await early.auto(),{finalized:1});
 });
 test(`${label}: manual Finalize is immediate within grace; history corrections and note keep original identity`,async t=>{
  const h=await qrHarness(t,{pg});const start=await h.start('lesson');const id=start.body.sessionId;await mark(h,id,['a','b','other'],'PRESENT');assert.equal((await session(h)).status,'OPEN');
  const closed=await h.app({action:'close_session',sessionId:id,lessonNote:'Manual close in grace'});assert.equal(closed.status,200,JSON.stringify(closed));assert.equal(closed.body.session.status,'CLOSED');assert.equal(closed.body.session.id,id);
  if(!pg)await h.exec('CREATE TABLE recovery_snapshots(entity_type text,entity_id text,snapshot_version integer,restore_status text)');
  const edit=await h.app({action:'edit_closed_attendance',sessionId:id,records:[{studentId:'a',status:'ABSENT'}],lessonNote:'Historical note'});assert.equal(edit.status,200);assert.equal((await session(h)).id,id);assert.equal((await session(h)).status,'CLOSED');
 });
 test(`${label}: a newly PENDING active enrolment prevents grace closure without resetting the first timestamp`,async t=>{
  const h=await qrHarness(t,{pg});const start=await h.start('lesson');const id=start.body.sessionId;await mark(h,id,['a','b','other'],'ABSENT');const first=(await session(h)).all_marked_at;
  await h.exec("INSERT INTO enrolments(id,class_id,student_id)VALUES('new','class','unenrolled')");h.clock('2026-10-19T10:05:00Z');assert.deepEqual(await h.auto(),{finalized:0});assert.equal((await session(h)).status,'OPEN');
  h.clock('2026-10-19T10:06:00Z');assert.equal((await mark(h,id,['unenrolled'],'PRESENT')).status,200);assert.equal((await session(h)).all_marked_at,first);assert.equal((await session(h)).status,'CLOSED');
 });
 test(`${label}: denied marks cannot arm grace; inactive students are excluded and empty roster does not qualify`,async t=>{
  const h=await qrHarness(t,{pg});const start=await h.start('lesson');const id=start.body.sessionId;h.actor({role:'TEACHER',teacherId:'outside'});assert.equal((await mark(h,id,['a','b','other'],'PRESENT')).status,404);assert.equal((await session(h)).all_marked_at,null);
  h.actor({id:'teacher-a-account',role:'TEACHER',teacherId:'alice'});await h.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='other'");await mark(h,id,['a','b'],'ABSENT');assert.ok((await session(h)).all_marked_at);
  const empty=await qrHarness(t,{pg});const opened=await empty.start('lesson');await empty.exec("UPDATE enrolments SET status='INACTIVE'");await mark(empty,opened.body.sessionId,['a'],'PRESENT');assert.equal((await session(empty)).all_marked_at,null);
 });
}
for(const pg of [false,true]){
 const label=pg?'Postgres':'SQLite';
 test(`${label}: future Extra/Replacement early activation preserves five-minute ALL MARKED grace`,async t=>{
  const h=await qrHarness(t,{pg});await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='lesson'");
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id)VALUES('replacement','class','alice','REPLACEMENT','2026-11-02','18:00','18:01','lesson'),('extra','class','alice','EXTRA','2026-11-03','18:00','18:01',NULL)");
  for(const occurrence of ['extra','replacement']){
   h.clock('2026-10-19T10:00:00Z');const start=await h.start(occurrence);assert.equal(start.status,200);h.clock('2026-10-19T10:14:00Z');await mark(h,start.body.sessionId,['a','b','other'],'ABSENT');
  }
  h.clock('2026-10-19T10:16:00Z');assert.deepEqual(await h.auto(),{finalized:0});
  h.clock('2026-10-19T10:18:59.999Z');assert.deepEqual(await h.auto(),{finalized:0});
  h.clock('2026-10-19T10:19:00Z');assert.deepEqual(await h.auto(),{finalized:2});assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='lesson'")).results[0].status,'REPLACED');
 });
 test(`${label}: late database failure rolls back last mark and ALL MARKED timestamp together`,async t=>{
  const h=await qrHarness(t,{pg});const start=await h.start('lesson');const id=start.body.sessionId;await mark(h,id,['a','b'],'ABSENT');h.failAt(14);
  assert.equal((await mark(h,id,['other'],'PRESENT')).status,400);h.failAt(-1);assert.equal((await session(h)).all_marked_at,null);assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,2);
  assert.equal((await mark(h,id,['other'],'PRESENT')).status,200);assert.equal((await session(h)).status,'OPEN');assert.ok((await session(h)).all_marked_at);
 });
}
