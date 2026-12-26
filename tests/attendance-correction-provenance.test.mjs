import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './support/attendance-integrity-runtime.mjs';
import { attendanceMethodLabel } from '../lib/attendance-occurrence.mjs';
import { qrHarness } from './support/qr-workflow-runtime.mjs';

const records=h=>h.sqlite.prepare('SELECT * FROM attendance_records ORDER BY id').all();
test('Live QR corrections retain original QR timestamp and counters, expose Teacher Update, and leave untouched QR unchanged',async(t)=>{
  const h=fixture(t),original=records(h);
  const result=await (await h.mark(h.teacher('bob'),{sessionId:'qa-session',studentIds:['qa-student'],status:'ABSENT'})).json();
  const changed=result.roster.find(r=>r.id==='qa-student'),untouched=result.roster.find(r=>r.id==='qa-untouched');
  assert.equal(changed.status,'ABSENT');assert.equal(changed.method,'QR');assert.equal(changed.check_in_time,original[0].check_in_time);
  assert.equal(attendanceMethodLabel(changed),'Teacher Update (QR check-in)');assert.equal(attendanceMethodLabel(untouched),'QR');
  assert.deepEqual(records(h)[1],original[1]);assert.equal(result.roster.filter(r=>r.method==='QR'&&r.check_in_time).length,2);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count,1);
  await h.mark(h.teacher('bob'),{sessionId:'qa-session',studentIds:['qa-student'],status:'ABSENT'});
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count,1,'An unchanged status is not a new correction');

});
test('Live Teacher Present on a QR check-in records one confirmation and keeps status, QR source and time',async(t)=>{
  const h=fixture(t),original=records(h);
  const audits=()=>h.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count;
  const present=async()=>(await h.mark(h.teacher('bob'),{sessionId:'qa-session',studentIds:['qa-student'],status:'PRESENT'})).json();
  const roster=(await present()).roster,confirmed=roster.find(r=>r.id==='qa-student');
  assert.equal(original.find(r=>r.student_id==='qa-student').status,'PRESENT');
  assert.equal(confirmed.status,'PRESENT');assert.equal(confirmed.method,'QR');
  assert.equal(confirmed.check_in_time,original.find(r=>r.student_id==='qa-student').check_in_time);
  assert.equal(attendanceMethodLabel(confirmed),'Teacher Update (QR check-in)');
  assert.equal(attendanceMethodLabel(roster.find(r=>r.id==='qa-untouched')),'QR');
  assert.equal(audits(),1);await present();assert.equal(audits(),1,'Repeat confirmations add no more records');
});
test('A denied Teacher cannot record a confirmation',async(t)=>{
  const h=fixture(t);
  assert.equal((await h.mark(h.teacher('outsider'),{sessionId:'qa-session',studentId:'qa-student',status:'PRESENT'})).status,404);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count,0);
});
test('History edits audit only changed QR rows, preserve note/status/source/time and label non-QR corrections',async(t)=>{
  const h=fixture(t);const completion=await (await h.finalize(h.teacher('bob'),{sessionId:'qa-session',lessonNote:'QA final note'})).json();
  const original=records(h);
  const edited=await h.correct(h.teacher('alice'),{sessionId:'qa-session',lessonNote:'QA corrected note',records:[
    {studentId:'qa-student',status:'ABSENT'},{studentId:'qa-untouched',status:'PRESENT'},{studentId:'qa-pending',status:'PRESENT'},
  ]});assert.equal(edited.status,200);const response=await edited.json();
  assert.equal(response.session.lesson_instance_id,'qa-occurrence');assert.equal(response.session.lesson_note,'QA corrected note');
  assert.equal(attendanceMethodLabel(response.records.find(r=>r.student_id==='qa-student')),'Teacher Update (QR check-in)');
  assert.equal(attendanceMethodLabel(response.records.find(r=>r.student_id==='qa-untouched')),'QR');
  const saved=records(h),qr=saved.find(r=>r.student_id==='qa-student'),prior=original.find(r=>r.student_id==='qa-student');assert.equal(qr.method,'QR');assert.equal(qr.check_in_time,prior.check_in_time);
  assert.deepEqual(saved.find(r=>r.student_id==='qa-untouched'),original.find(r=>r.student_id==='qa-untouched')); assert.equal(saved.find(r=>r.student_id==='qa-pending').method,'MANUAL_CORRECTION');
  assert.equal(h.sqlite.prepare('SELECT status FROM attendance_sessions').get().status,'CLOSED');
  assert.equal(h.sqlite.prepare('SELECT account_id,entity_id FROM audit_logs').get().account_id,'alice');
  assert.equal(completion.records.filter(r=>r.method==='QR').length,2);
});
test('denied Live/History updates do not change attendance or record correction provenance',async(t)=>{
  const h=fixture(t),original=records(h);
  assert.equal((await h.mark(h.teacher('outsider'),{sessionId:'qa-session',studentId:'qa-student',status:'ABSENT'})).status,404);
  assert.deepEqual(records(h),original);assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count,0);
  await h.finalize(h.teacher('bob'),{sessionId:'qa-session',lessonNote:'QA final note'});const closed=records(h);
  await assert.rejects(h.correct(h.teacher('outsider'),{sessionId:'qa-session',records:[{studentId:'qa-student',status:'ABSENT'}]}),e=>e instanceof Response&&e.status===403);
  assert.deepEqual(records(h),closed);
});
test('Finalize returns authoritative session and roster snapshot; database failure rolls back and remains retryable',async(t)=>{
  const h=fixture(t),original=records(h),batch=h.db.batch;
  h.db.batch=async statements=>batch([...statements,h.db.prepare('INSERT INTO missing_qa_table VALUES (1)')]);
  await assert.rejects(h.finalize(h.teacher('bob'),{sessionId:'qa-session',lessonNote:'QA failed note'}),/missing_qa_table/);
  assert.deepEqual(records(h),original);assert.equal(h.sqlite.prepare('SELECT status FROM attendance_sessions').get().status,'OPEN');
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,'ACTIVE');
  h.db.batch=batch;
  const result=await (await h.finalize(h.teacher('bob'),{sessionId:'qa-session',lessonNote:'QA retry note'})).json();
  assert.equal(result.session.status,'CLOSED');assert.equal(result.session.lesson_instance_id,'qa-occurrence');assert.equal(result.session.class_slot_id,'qa-slot');
  assert.equal(result.session.teacher_id,'bob');assert.equal(result.session.total_count,3);assert.equal(result.records.length,3);
  assert.equal(result.records.find(r=>r.student_id==='qa-pending').status,'ABSENT');assert.equal(result.records[0].teacher_id,'bob');
});

test('failed manual correction rolls back both status and provenance; retry produces one truthful correction',async(t)=>{
  const h=fixture(t),original=records(h),batch=h.db.batch;
  h.db.batch=async statements=>batch([...statements,h.db.prepare('INSERT INTO missing_qa_table VALUES (1)')]);
  await assert.rejects(h.mark(h.teacher('bob'),{sessionId:'qa-session',studentId:'qa-student',status:'ABSENT'}),/missing_qa_table/);
  assert.deepEqual(records(h),original);assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count,0);
  h.db.batch=batch;
  const saved=await (await h.mark(h.teacher('bob'),{sessionId:'qa-session',studentId:'qa-student',status:'ABSENT'})).json();
  assert.equal(attendanceMethodLabel(saved.roster.find(r=>r.id==='qa-student')),'Teacher Update (QR check-in)');
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count,1);
});
for(const pg of [false,true])test(`${pg?'Postgres':'SQLite'}: a real QR check-in then Teacher Present shows Teacher Update without changing source, time or grace`,async t=>{
  const h=await qrHarness(t,{pg});await h.settings(15);const q=await h.issue();
  assert.equal((await h.post({token:q.access_code,englishFullName:'Other Person'})).status,201);
  const sessionId=(await h.exec('SELECT id FROM attendance_sessions')).results[0].id;
  const record=async()=>(await h.exec("SELECT status,method,check_in_time FROM attendance_records WHERE student_id='other'")).results[0];
  const audits=async()=>Number((await h.exec("SELECT COUNT(*) n FROM audit_logs WHERE action='ATTENDANCE_MANUAL_CORRECTION'")).results[0].n);
  const before=await record();assert.equal(before.method,'QR');assert.equal(await audits(),0);
  const mark=()=>h.app({action:'set_attendance',sessionId,studentIds:['other'],status:'PRESENT'});
  const saved=await mark();assert.equal(saved.status,200,JSON.stringify(saved));
  assert.equal(attendanceMethodLabel(saved.body.roster.find(r=>r.id==='other')),'Teacher Update (QR check-in)');
  assert.deepEqual(await record(),before);assert.equal(await audits(),1);
  await mark();assert.equal(await audits(),1);
  assert.equal((await h.exec('SELECT all_marked_at FROM attendance_sessions')).results[0].all_marked_at,null);
});
