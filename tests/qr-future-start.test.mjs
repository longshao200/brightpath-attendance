import { appRouteSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {attendanceSessionForOccurrence} from '../lib/attendance-occurrence.mjs';
import {qrHarness,read,compile} from './support/qr-workflow-runtime.mjs';
const query=async(h,sql)=>(await h.exec(sql)).results;
for(const pg of [false,true]){
 const label=pg?'Postgres':'SQLite';
 test(`${label}: next 30 are projected chronologically across slots; only selected occurrence persists`,async t=>{
  const h=await qrHarness(t,{pg});
  await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type)VALUES('a','class',1,'2026-10-19','18:00','18:30','FIXED','OTHER'),('b','class',3,'2026-10-19','19:00','20:00','FIXED','OTHER')");
  await h.exec("INSERT INTO class_slot_teachers(slot_id,teacher_id)VALUES('a','alice'),('b','bob')");
  await h.exec("UPDATE lesson_instances SET class_slot_id='a' WHERE id='lesson'");
  const list=await h.list();assert.equal(list.status,200);assert.equal(list.body.occurrences.length,30);
  const rows=list.body.occurrences;assert.equal(rows.filter(r=>r.canStart).length,30);assert.equal(rows[1].start_time.slice(0,5),'19:00');
  assert.equal((await query(h,'SELECT COUNT(*) n FROM lesson_instances'))[0].n,1);
  const target=rows[29];const download=await h.download([target.id]);assert.equal(download.status,200,JSON.stringify(download));
  assert.equal((await query(h,'SELECT COUNT(*) n FROM lesson_instances'))[0].n,2);assert.equal((await query(h,'SELECT COUNT(*) n FROM attendance_sessions'))[0].n,0);
  assert.equal((await h.start(target.id)).status,200); // existing Class-team operational rights
  const alice=rows[28];assert.equal((await h.start(alice.id)).status,200);
  assert.ok((await query(h,`SELECT lesson_instance_id FROM attendance_sessions`)).some(row=>row.lesson_instance_id===alice.id));
 });
 test(`${label}: future Start opens immediately, retains identity, first-success timer and repeated clicks never reset`,async t=>{
  const h=await qrHarness(t,{pg});await h.exec("UPDATE lesson_instances SET lesson_date='2026-11-02' WHERE id='lesson'");
  await h.settings(10);const qr=await h.issue();assert.equal((await h.get(qr.access_code)).status,410);
  const results=await Promise.all([h.start('lesson'),h.start('lesson')]);assert.ok(results.every(r=>r.status===200),JSON.stringify(results));
  assert.equal(new Set(results.map(r=>r.body.sessionId)).size,1);
  let row=(await query(h,'SELECT * FROM lesson_qr_credentials'))[0];assert.equal(row.first_check_in_at,null);assert.equal(row.manual_cutoff_at,'2026-11-02T10:45:00.000Z');
  const audit=await query(h,"SELECT * FROM audit_logs WHERE action='QR_MANUALLY_ACTIVATED'");assert.equal(audit.length,1);assert.equal(JSON.parse(audit[0].metadata).operatorTeacherId,'alice');
  const names=(await h.get(qr.access_code)).body.students;h.clock('2026-10-19T10:01:00Z');
  assert.equal((await h.post({token:qr.access_code,selection:names[0].selection})).status,201);
  assert.equal((await h.post({token:qr.access_code,selection:names[0].selection})).body.alreadyRecorded,true);
  row=(await query(h,'SELECT * FROM lesson_qr_credentials'))[0];assert.equal(row.qr_expires_at,'2026-10-19T10:11:00.000Z');
  h.clock('2026-10-19T10:02:00Z');assert.equal((await h.start('lesson')).status,200);assert.equal((await query(h,'SELECT qr_expires_at FROM lesson_qr_credentials'))[0].qr_expires_at,row.qr_expires_at);
  assert.equal((await query(h,'SELECT COUNT(*) n FROM attendance_records'))[0].n,1);
  h.clock('2026-10-19T10:11:00Z');assert.equal((await h.get(qr.access_code)).status,410);assert.deepEqual(await h.auto(),{finalized:1});
  assert.equal((await query(h,'SELECT status FROM attendance_sessions'))[0].status,'CLOSED');assert.equal((await query(h,"SELECT COUNT(*) n FROM attendance_records WHERE status='ABSENT'"))[0].n,2);
  assert.equal((await query(h,'SELECT lesson_date FROM lesson_instances'))[0].lesson_date,'2026-11-02');assert.equal((await h.start('lesson')).status,409);
 });
 test(`${label}: no scans and no-limit early activation retain the scheduled cutoff, with no premature finalize`,async t=>{
  const h=await qrHarness(t,{pg});await h.exec("UPDATE lesson_instances SET lesson_date='2027-01-04' WHERE id='lesson'");
  await h.settings(0);assert.equal((await h.start('lesson')).status,200);
  h.clock('2026-10-19T10:45:00Z');assert.deepEqual(await h.auto(),{finalized:0});
  h.clock('2027-01-04T10:44:59.999Z');assert.deepEqual(await h.auto(),{finalized:0});
  h.clock('2027-01-04T10:45:00Z');assert.deepEqual(await h.auto(),{finalized:1});assert.deepEqual(await h.auto(),{finalized:0});
 });
 test(`${label}: today direct Start, Extra and Replacement reuse authoritative credentials; legacy Substitute is denied`,async t=>{
  const h=await qrHarness(t,{pg});h.clock('2026-10-19T09:00:00Z');
  assert.equal((await h.start('lesson')).status,200);assert.equal((await query(h,'SELECT status FROM attendance_sessions'))[0].status,'OPEN');
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,substitute_teacher_id,type,lesson_date,start_time,end_time)VALUES('extra','class','alice','sub','EXTRA','2026-10-21','18:00','18:30'),('original','class','alice',NULL,'REGULAR','2026-10-26','18:00','18:30')");
  const original=await h.issue('original');await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='original'");
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,substitute_teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id)VALUES('replacement','class','alice','sub','REPLACEMENT','2026-10-28','19:00','20:00','original')");
  h.actor({id:'teacher-a-account',role:'TEACHER',teacherId:'sub'});
  assert.equal((await h.list()).status,403);for(const id of ['extra','replacement','lesson'])assert.equal((await h.start(id)).status,403);
  h.actor({id:'teacher-a-account',role:'TEACHER',teacherId:'bob'});
  const listed=(await h.list()).body.occurrences.map(r=>r.id);for(const id of ['extra','replacement'])assert.ok(listed.includes(id));
  assert.equal((await h.start('extra')).status,200);assert.equal((await h.start('replacement')).status,200);
  assert.equal((await h.get(original.access_code)).status,200);
  assert.equal((await query(h,"SELECT lesson_instance_id FROM attendance_sessions WHERE qr_access_code='"+original.access_code+"'"))[0].lesson_instance_id,'replacement');
 });
}
test('Class Detail uses authoritative future OPEN then finalized CLOSED without modifying scheduled date',async()=>{
 const state=compile(await read('lib/class-detail-attendance.ts'),{useEffect(){},useState(){},qrWindow(){}},'return classDetailAttendanceState;');
 const row={lesson_date:'2027-01-04',attendance_state:'UPCOMING',session:{status:'OPEN'}};assert.equal(state(row,Date.now()),'OPEN');row.session.status='CLOSED';assert.equal(state(row,Date.now()),'CLOSED');assert.equal(row.lesson_date,'2027-01-04');
});
for(const pg of [false,true]){
 const label=pg?'Postgres':'SQLite';
 test(`${label}: rolling maintenance retains only eight per slot plus explicitly issued future lessons`,async t=>{
  const h=await qrHarness(t,{pg});
  const rows=(await h.list()).body.occurrences;const last=rows.at(-1);assert.equal((await h.download([last.id])).status,200);
  const materialize=compile(await read('lib/regular-lesson-materialization.ts'),{...h.deps,zoomLifecycleV3Enabled:()=>false},'return materializeFutureRegularLessons;');
  await materialize(h.db,'class','2026-10-19',8);
  assert.equal((await query(h,"SELECT status FROM lesson_instances WHERE id='"+last.id+"'"))[0].status,'ACTIVE');
  assert.equal((await query(h,"SELECT COUNT(*) n FROM lesson_instances WHERE status='ACTIVE'"))[0].n,9);
  assert.equal((await h.get((await h.issue(last.id)).access_code)).status,410); // still scheduled, never manually opened
  await h.exec("UPDATE classes SET weekly_day=2 WHERE id='class'");
  await materialize(h.db,'class','2026-10-19',8);
  assert.equal((await query(h,"SELECT status FROM lesson_instances WHERE id='"+last.id+"'"))[0].status,'CANCELLED');
 });
 test(`${label}: stale projection, cancelled lesson, revoked permissions and transaction failure cannot activate`,async t=>{
  const h=await qrHarness(t,{pg});const target=(await h.list()).body.occurrences.at(-1);
  await h.exec("UPDATE classes SET start_time='20:00',end_time='20:30' WHERE id='class'");
  // Same deterministic occurrence reflects the current authoritative schedule.
  const started=await h.start(target.id);assert.equal(started.status,200);
  assert.equal((await query(h,"SELECT start_time FROM lesson_instances WHERE id='"+target.id+"'"))[0].start_time.slice(0,5),'20:00');
  await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='lesson'");assert.equal((await h.start('lesson')).status,409);
  await h.exec("DELETE FROM class_teachers WHERE teacher_id='alice'");await h.exec("UPDATE classes SET teacher_id='bob' WHERE id='class'");assert.equal((await h.start(target.id)).status,403);
  h.actor({id:'teacher-a-account',role:'MAIN_ADMIN',teacherId:null});
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time)VALUES('rollback','class','bob','EXTRA','2026-11-03','18:00','18:30')");
  h.failAt(4);assert.equal((await h.start('rollback')).status,500);h.failAt(-1);
  assert.equal((await query(h,"SELECT COUNT(*) n FROM attendance_sessions WHERE lesson_instance_id='rollback'"))[0].n,0);
  assert.equal((await query(h,"SELECT manual_activated_at FROM lesson_qr_credentials WHERE active_lesson_instance_id='rollback'"))[0].manual_activated_at,null);
 });
}

test('future persisted sessions enter the authoritative Class Detail projection outside the selected week',async t=>{
 const h=await qrHarness(t);await h.exec("UPDATE lesson_instances SET lesson_date='2027-01-04' WHERE id='lesson'");assert.equal((await h.start('lesson')).status,200);
 const time=compile(await read('lib/lesson-time.ts'),{},'return {malaysiaLessonTiming,addIsoDays};');
 const api=await appRouteSource();const project=compile(api.slice(api.indexOf('function buildAttendanceLessons'),api.indexOf('export async function GET')),{...h.deps,...time,addDays:time.addIsoDays,attendanceSessionForOccurrence},'return buildAttendanceLessons;');
 const rows=await query(h,'SELECT * FROM lesson_instances');const sessions=await query(h,'SELECT * FROM attendance_sessions');
 let result=project(rows,'2026-10-19',Date.parse('2026-10-19T10:00:00Z'),sessions,[],'2026-10-19','2026-10-25');
 assert.equal(result.length,1);assert.equal(result[0].attendance_state,'OPEN');assert.equal(result[0].session_id,sessions[0].id);assert.equal(result[0].lesson_date,'2027-01-04');
 h.clock('2026-10-19T10:45:00Z');assert.deepEqual(await h.auto(),{finalized:0});
 assert.equal((await h.app({action:'close_session',sessionId:sessions[0].id})).status,200);const closed=await query(h,'SELECT * FROM attendance_sessions');
 result=project(await query(h,'SELECT * FROM lesson_instances'),'2026-10-19',Date.parse('2026-10-19T10:45:00Z'),[],closed,'2026-10-19','2026-10-25');assert.equal(result[0].attendance_state,'CLOSED');assert.equal(result[0].session_id,sessions[0].id);
});
for(const pg of [false,true])test(`${pg?'Postgres':'SQLite'}: credential rotation on the same early session cannot discard or extend activation bounds`,async t=>{
 const h=await qrHarness(t,{pg});await h.exec("UPDATE lesson_instances SET lesson_date='2027-01-04' WHERE id='lesson'");assert.equal((await h.start('lesson')).status,200);
 const before=(await query(h,'SELECT * FROM lesson_qr_credentials'))[0];await h.exec('UPDATE lesson_qr_credentials SET revoked=1');h.clock('2026-10-19T10:05:00Z');
 const rotated=await h.issue();assert.notEqual(rotated.access_code,before.access_code);assert.equal(rotated.manual_activated_at,before.manual_activated_at);assert.equal(rotated.manual_cutoff_at,before.manual_cutoff_at);assert.equal((await h.get(before.access_code)).status,404);assert.equal((await h.get(rotated.access_code)).status,200);
 h.clock('2026-10-19T10:45:00Z');assert.equal((await h.get(rotated.access_code)).status,200);assert.deepEqual(await h.auto(),{finalized:0});
 h.clock('2027-01-04T10:45:00Z');assert.equal((await h.get(rotated.access_code)).status,410);assert.deepEqual(await h.auto(),{finalized:1});
});
