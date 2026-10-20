import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture,operation} from './support/student-removal-runtime.mjs';
for(const pg of [false,true]){
 const dialect=pg?'PostgreSQL':'SQLite';
 for(const n of [1,62,200])test(`${dialect}: real bulk API atomically removes ${n} Students with current recovery scope and confirmed projections`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(n,true),start=performance.now();
  await h.exec("UPDATE students SET father_phone=?,mother_phone=?,guardian_contact=? WHERE id=?",["011-father","012-mother","legacy-unknown",ids[0]]);
  const r=await h.remove(ids);const requestMs=Math.round(performance.now()-start);assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.outcome,'COMPLETED');assert.equal(r.body.studentIds.length,n);
  assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,1);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,n);
  const snapshots=(await h.exec('SELECT * FROM recovery_snapshots')).results;for(const row of snapshots){const snapshot=typeof row.snapshot_json==='string'?JSON.parse(row.snapshot_json):row.snapshot_json;assert.equal(snapshot.entity.id,row.entity_id);if(row.entity_id===ids[0])assert.deepEqual([snapshot.entity.father_phone,snapshot.entity.mother_phone,snapshot.entity.guardian_contact],["011-father","012-mother","legacy-unknown"]);assert.equal(snapshot.enrolments.length,1);assert.equal(snapshot.historicalAttendanceReferences.length,1);assert.equal(row.restore_status,'AVAILABLE');assert.ok(Math.abs(Date.parse(row.expires_at)-Date.now()-90*86400000)<10000);}
  assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,1);assert.equal((await h.exec('SELECT COUNT(*) n FROM enrolments')).results[0].n,1);
  assert.equal((await h.exec('SELECT COUNT(*) n FROM classes')).results[0].n,1);assert.equal((await h.exec('SELECT COUNT(*) n FROM lesson_instances')).results[0].n,1);assert.equal((await h.exec('SELECT lesson_note FROM attendance_sessions')).results[0].lesson_note,'Keep this shared note');
  assert.equal(r.body.rosters.length,1);assert.equal(r.body.rosters[0].enrolment_status,'ACTIVE');assert.equal(r.body.rosters[0].student_status,'ACTIVE');assert.equal(r.body.sessionCounts[0].total_count,1);assert.equal(r.body.activeStudentCount,1);
  const refreshStart=performance.now();const refreshed=await h.get();const refreshMs=Math.round(performance.now()-refreshStart);assert.equal(refreshed.status,200,JSON.stringify(refreshed.body));assert.equal(refreshed.body.students.length,1);assert.equal(refreshed.body.historyRecords.length,1);
  t.diagnostic(JSON.stringify({environment:`local ${dialect}; no network/staging`,students:n,snapshot_ms:r.body.timing.snapshot_ms,database_ms:r.body.timing.database_ms,request_ms:requestMs,authoritative_refresh_ms:refreshMs,...h.stats()}));
 });
 test(`${dialect}: duplicate and concurrent same operation returns one deletion and one snapshot per Student`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(62);const r=await Promise.all([h.remove(ids),h.remove(ids)]);assert.ok(r.every(x=>x.status===200),JSON.stringify(r));assert.equal((await h.remove(ids)).status,200);
  assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,62);assert.equal((await h.exec('SELECT COUNT(*) n FROM student_removal_operations')).results[0].n,1);
  assert.equal((await h.remove(['qa-retained'])).status,409);assert.equal((await h.remove(ids,operation(2))).status,503);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,62);
 });
 test(`${dialect}: overlapping concurrent operations cannot create duplicate snapshots or half deletion`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(3);const r=await Promise.all([h.remove(ids.slice(0,2)),h.remove(ids.slice(1),operation(2))]);assert.equal(r.filter(x=>x.status===200).length,1);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,2);assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,2);
 });
 test(`${dialect}: snapshot and late database failures roll back receipt, snapshots and all dependencies`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(62,true);
  for(const stage of ['INSERT INTO recovery_snapshots','DELETE FROM students']){h.fail(stage);const r=await h.remove(ids);assert.equal(r.status,503);assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,63);assert.equal((await h.exec('SELECT COUNT(*) n FROM enrolments')).results[0].n,63);assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,63);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM student_removal_operations')).results[0].n,0);}
  h.fail('');assert.equal((await h.remove(ids)).status,200);
 });
 test(`${dialect}: permission and exact IDs revalidated at transaction time`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(1);
  for(const studentIds of [[],[null],[''],Array(201).fill('x')])assert.equal((await h.call({action:'bulk_permanent_remove_students',operationId:operation(1),studentIds})).status,400);
  h.actor({id:'qa-admin',role:'STUDENT'});assert.equal((await h.remove(ids)).status,403);
  h.actor({id:'qa-admin',role:'MAIN_ADMIN'});h.before(()=>h.exec("UPDATE accounts SET status='DISABLED' WHERE id='qa-admin'"));assert.equal((await h.remove(ids)).status,503);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);
  h.actor({id:'qa-teacher',role:'TEACHER',teacherId:'qa-teacher'});assert.equal((await h.remove(ids,operation(2))).status,200,'Teacher access stays role-based per current Student rules');
 });
 test(`${dialect}: lost response is resolved from durable receipt; absent result stays unconfirmed`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(1,true);assert.equal((await h.status(ids)).body.outcome,'UNCONFIRMED');await h.remove(ids);
  const r=await h.status(ids);assert.equal(r.body.outcome,'COMPLETED');assert.equal(r.body.rosters.length,1);assert.equal((await h.status(['qa-retained'])).status,409);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,1);
 });
 test(`${dialect}: unknown foreign-key dependencies safely roll back and failed snapshot insert cannot silently delete`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(1,true);await h.exec('CREATE TABLE qa_dependency(id text PRIMARY KEY,student_id text REFERENCES students(id))');await h.exec("INSERT INTO qa_dependency VALUES('qa-dep',?)",ids);
  const r=await h.remove(ids);assert.equal(r.status,503);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,2);
 });
}

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: the same bulk toolbar Enrol, Remove and Archive supports 200 IDs, retains completed history and confirmed rosters`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(200,true);
 for(const mode of ['remove','enrol','archive']){
  const r=await h.call({action:'bulk_students',mode,classId:'qa-class',studentIds:ids});assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.studentIds.length,200);
  if(mode!=='archive')assert.equal(r.body.rosterCount,mode==='remove'?1:201);
 }
 assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,201);assert.equal((await h.exec("SELECT COUNT(*) n FROM students WHERE status='ARCHIVED'")).results[0].n,200);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);
});

test('SQLite: a trigger silently ignoring a recovery snapshot causes completeness guard rollback',async t=>{
 const h=await studentFixture(t),ids=await h.seed(62,true);await h.exec("CREATE TRIGGER qa_ignore_snapshot BEFORE INSERT ON recovery_snapshots WHEN NEW.entity_id='qa-student-1' BEGIN SELECT RAISE(IGNORE); END");
 const r=await h.remove(ids);assert.equal(r.status,503);assert.equal(r.body.outcome,'NOT_REMOVED');assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,63);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM student_removal_operations')).results[0].n,0);
});

test('SQLite: snapshot reads include write-time profile, enrolment and attendance changes before the transaction',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1,true);h.before(async()=>{await h.exec("UPDATE students SET level='F5' WHERE id=?",ids);await h.exec("UPDATE attendance_records SET status='LEAVE' WHERE student_id=?",ids);});
 assert.equal((await h.remove(ids)).status,200);const snapshot=JSON.parse((await h.exec('SELECT snapshot_json FROM recovery_snapshots')).results[0].snapshot_json);assert.equal(snapshot.entity.level,'F5');assert.equal(snapshot.historicalAttendanceReferences[0].status,'LEAVE');
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: replay after Student recovery never removes the recovered identity or creates another snapshot`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(1,true);assert.equal((await h.remove(ids)).status,200);
 await h.exec("INSERT INTO students(id,english_full_name,normalized_english_name)VALUES(?,'QA Recovered','qa recovered')",ids);
 const result=await h.remove(ids);assert.equal(result.status,200);assert.deepEqual(result.body.studentIds,[]);assert.deepEqual(result.body.restoredStudentIds,ids);assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,2);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,1);
});

test('SQLite: missing operation schema blocks a new deletion and cannot falsely confirm a previous request',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1);await h.exec('DROP TABLE student_removal_operations');
 const r=await h.remove(ids);assert.equal(r.status,503);assert.equal(r.body.outcome,'NOT_REMOVED');assert.match(r.body.error,/schema is not ready/);assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,2);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);
 const status=await h.status(ids);assert.equal(status.status,503);assert.equal(status.body.outcome,'UNCONFIRMED');assert.match(status.body.error,/cannot be checked/);
});
