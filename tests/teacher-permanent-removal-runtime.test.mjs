import assert from 'node:assert/strict';
import test from 'node:test';
import { removalFixture, seedRemovalFixture } from './support/teacher-removal-runtime.mjs';

for(const pg of [false,true]){
 const label=pg?'PostgreSQL':'SQLite';
 test(`${label}: Main Admin removes archived Teacher/history in one transaction; shared Class, Student and other Teacher stay`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);
  const beforeGet=await h.get();assert.equal(beforeGet.status,200,JSON.stringify(beforeGet.body));assert.equal(beforeGet.body.history.length,2);assert.equal(beforeGet.body.historyRecords.length,2);
  const before={session:(await h.exec("SELECT * FROM attendance_sessions WHERE id='bob-session'")).results,record:(await h.exec("SELECT * FROM attendance_records WHERE id='bob-record'")).results,lesson:(await h.exec("SELECT * FROM lesson_instances WHERE id='bob-lesson'")).results,enrol:(await h.exec('SELECT * FROM enrolments')).results,slot:(await h.exec('SELECT * FROM class_weekly_slots')).results};
  const preview=await h.preview();assert.equal(preview.status,200,JSON.stringify(preview.body));assert.deepEqual(preview.body.preview.blockers,[]);assert.equal(preview.body.preview.impact.sessions,1);assert.equal(preview.body.preview.impact.records,1);assert.equal(preview.body.preview.impact.notes,1);
  const response=await h.remove(preview.body.preview.previewToken);assert.equal(response.status,200,JSON.stringify(response.body));assert.deepEqual(response.body.removedSessionIds,['alice-session']);
  for(const table of ['teachers','accounts','attendance_sessions','attendance_records','lesson_instances'])assert.equal((await h.exec(`SELECT COUNT(*) n FROM ${table} WHERE ${table==='accounts'?"teacher_id='alice'":table==='teachers'?"id='alice'":`id='alice-${table==='attendance_sessions'?'session':table==='attendance_records'?'record':'lesson'}'`}`)).results[0].n,0);
  assert.deepEqual((await h.exec("SELECT * FROM attendance_sessions WHERE id='bob-session'")).results,before.session);assert.deepEqual((await h.exec("SELECT * FROM attendance_records WHERE id='bob-record'")).results,before.record);assert.deepEqual((await h.exec("SELECT * FROM lesson_instances WHERE id='bob-lesson'")).results,before.lesson);assert.deepEqual((await h.exec('SELECT * FROM enrolments')).results,before.enrol);assert.deepEqual((await h.exec('SELECT * FROM class_weekly_slots')).results,before.slot);
  assert.equal((await h.exec('SELECT teacher_id,previous_teacher_id FROM classes')).results[0].teacher_id,'bob');assert.equal((await h.exec('SELECT previous_teacher_id FROM classes')).results[0].previous_teacher_id,null);
  assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,1);assert.equal((await h.exec('SELECT created_by_account_id FROM students')).results[0].created_by_account_id,null);
  assert.deepEqual((await h.exec('SELECT teacher_id FROM class_teachers')).results.map(row=>row.teacher_id),['bob']);assert.deepEqual((await h.exec('SELECT teacher_id FROM class_slot_teachers')).results.map(row=>row.teacher_id),['bob']);
  for(const table of ['activation_tokens','auth_sessions','teacher_calendar_connections','google_calendar_oauth_states'])assert.equal((await h.exec(`SELECT COUNT(*) n FROM ${table}`)).results[0].n,0);
  const audit=(await h.exec("SELECT * FROM audit_logs WHERE id='shared-audit'")).results[0];assert.equal(audit.account_id,null);assert.equal((typeof audit.metadata==='string'?JSON.parse(audit.metadata):audit.metadata).operatorTeacherId,null);assert.equal((await h.exec("SELECT COUNT(*) n FROM audit_logs WHERE id='alice-audit'")).results[0].n,0);
  if(pg){assert.equal((await h.exec('SELECT COUNT(*) n FROM password_reset_tokens')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM email_deliveries')).results[0].n,0);}else assert.deepEqual((await h.exec('PRAGMA foreign_key_check')).results,[]);
  const afterGet=await h.get();assert.equal(afterGet.status,200,JSON.stringify(afterGet.body));assert.deepEqual(afterGet.body.teachers.map(row=>row.id),['bob']);assert.deepEqual(afterGet.body.history.map(row=>row.id),['bob-session']);assert.equal(afterGet.body.historyRecords.length,1);assert.equal(Boolean(afterGet.body.historyRecords[0].manually_corrected),true);assert.ok(afterGet.body.classTeachers.every(row=>row.teacher_id==='bob'));assert.equal((await h.login()).status,401);
  assert.equal((await h.call({action:'restore_teacher',teacherId:'alice'})).status,404);
  await assert.rejects(h.exec("INSERT INTO teachers(id,english_name,email,status)VALUES('alice','Old identity','alice@example.test','ACTIVE')"),/permanently removed/);
  const second=await h.remove(preview.body.preview.previewToken);assert.equal(second.status,200);assert.equal(second.body.alreadyRemoved,true);
  const again=await h.call({action:'add_teacher',englishName:'New QA Alice',email:'alice@example.test'});assert.equal(again.status,201,JSON.stringify(again.body));assert.notEqual(again.body.teacherId,'alice');const reloaded=await h.get();assert.ok(reloaded.body.teachers.some(row=>row.id===again.body.teacherId));assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_sessions')).results[0].n,1);
 });

 test(`${label}: Teacher access and active identity/unchecked deletion are rejected`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);h.actor({id:'bob-account',role:'TEACHER',teacherId:'bob'});
  for(const action of ['preview_permanent_delete_teacher','permanent_delete_teacher'])assert.equal((await h.call({action,teacherId:'alice',confirmed:true,previewToken:'fake'})).status,403);
  h.actor({id:'admin-account',role:'MAIN_ADMIN'});assert.equal((await h.call({action:'permanent_delete_teacher',teacherId:'alice'})).status,428);
  await h.exec("UPDATE teachers SET status='ACTIVE' WHERE id='alice'");const p=await h.preview();assert.ok(p.body.preview.blockers.some(row=>row.kind==='ACTIVE_TEACHER'));assert.equal((await h.remove(p.body.preview.previewToken)).status,409);assert.equal((await h.exec("SELECT COUNT(*) n FROM teachers WHERE id='alice'")).results[0].n,1);
 });

 test(`${label}: V2 fixed assignments and future lessons block with concrete identities; provider mappings stay unchanged`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);
  await h.exec("UPDATE class_weekly_slots SET assignment_mode='FIXED' WHERE id='shared-slot'");await h.exec("INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id)VALUES('mapping','shared-slot','ZOOM','ZOOM_ACCOUNT_2','6202')");
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('future','shared','shared-slot','alice','EXTRA','ACTIVE','2026-10-13','10:00','11:00')");
  const p=await h.preview();assert.ok(p.body.preview.blockers.some(row=>row.kind==='FIXED_SLOT'&&row.id==='shared-slot'));assert.ok(p.body.preview.blockers.some(row=>row.kind==='FUTURE_LESSON'&&row.id==='future'));
  const r=await h.remove(p.body.preview.previewToken);assert.equal(r.status,409);assert.equal(r.body.code,'TEACHER_REMOVAL_BLOCKED');assert.match(JSON.stringify(r.body.preview.blockers),/Reassign/);assert.equal((await h.exec('SELECT external_resource_id FROM class_slot_provider_mappings')).results[0].external_resource_id,'6202');
 });

 test(`${label}: unsupported FK and live provider dependencies are listed without destructive I/O`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);await h.exec('CREATE TABLE unsafe_dependency(id text PRIMARY KEY,teacher_id text REFERENCES teachers(id))');await h.exec("INSERT INTO unsafe_dependency VALUES('extra','alice')");
  await h.exec("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id)VALUES('live-map','alice-lesson','alice','calendar','event-keep')");
  const p=await h.preview();assert.ok(p.body.preview.blockers.some(row=>row.kind==='UNSUPPORTED_DEPENDENCY'&&row.label==='unsafe_dependency.teacher_id'));assert.ok(p.body.preview.blockers.some(row=>row.kind==='CALENDAR_MAPPING'&&row.id==='live-map'));assert.equal((await h.remove(p.body.preview.previewToken)).status,409);assert.equal((await h.exec('SELECT google_event_id FROM lesson_calendar_links')).results[0].google_event_id,'event-keep');
 });

 test(`${label}: failure late in cleanup rolls back sessions, notes, memberships, accounts and receipt`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);const before=(await h.exec('SELECT * FROM attendance_sessions')).results;const p=await h.preview();h.failAt('DELETE FROM accounts');
  const r=await h.remove(p.body.preview.previewToken);assert.equal(r.status,409,JSON.stringify(r.body));assert.equal(r.body.code,'TEACHER_REMOVAL_ROLLED_BACK');assert.match(r.body.error,/rolled back/);assert.deepEqual((await h.exec('SELECT * FROM attendance_sessions')).results,before);assert.equal((await h.exec('SELECT COUNT(*) n FROM teacher_permanent_removals')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM class_teachers')).results[0].n,2);
 });

 test(`${label}: changed dependencies after preview or just before batch cannot delete partially; parallel submits converge`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);const p=await h.preview();
  h.beforeMutation(()=>h.exec("UPDATE class_weekly_slots SET assignment_mode='FIXED' WHERE id='shared-slot'"));let r=await h.remove(p.body.preview.previewToken);assert.equal(r.status,409);assert.equal(r.body.code,'TEACHER_REMOVAL_ROLLED_BACK');assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE id='alice-record'")).results[0].n,1);
  await h.exec("UPDATE class_weekly_slots SET assignment_mode='TEAM' WHERE id='shared-slot'");const current=await h.preview();const results=await Promise.all([h.remove(current.body.preview.previewToken),h.remove(current.body.preview.previewToken)]);assert.ok(results.every(row=>row.status===200),JSON.stringify(results));assert.equal((await h.exec('SELECT COUNT(*) n FROM teacher_permanent_removals')).results[0].n,1);
 });

 test(`${label}: deleting scheduled Teacher retains a lesson run by another Teacher and its exact history`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);await h.exec("UPDATE attendance_sessions SET teacher_id='bob' WHERE id='alice-session'");
  const original=(await h.exec("SELECT * FROM attendance_records WHERE id='alice-record'")).results;const p=await h.preview();assert.equal(p.body.preview.impact.sessions,0);const r=await h.remove(p.body.preview.previewToken);assert.equal(r.status,200,JSON.stringify(r.body));
  assert.deepEqual((await h.exec("SELECT * FROM attendance_records WHERE id='alice-record'")).results,original);assert.equal((await h.exec("SELECT teacher_id FROM lesson_instances WHERE id='alice-lesson'")).results[0].teacher_id,null);assert.equal((await h.exec("SELECT teacher_id,lesson_note FROM attendance_sessions WHERE id='alice-session'")).results[0].teacher_id,'bob');
 });

 test(`${label}: stale confirmation and new unknown FK between preview/batch cause complete rollback with dependency names`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);let p=await h.preview();
  await h.exec("INSERT INTO activation_tokens(id,teacher_id,token_hash,expires_at)VALUES('new-token','alice','qa-new-token','2026-10-20T00:00:00Z')");
  let r=await h.remove(p.body.preview.previewToken);assert.equal(r.status,409);assert.equal(r.body.code,'TEACHER_REMOVAL_CHANGED');assert.equal(r.body.preview.impact.activationTokens,2);
  await h.exec('CREATE TABLE new_dependency(id text PRIMARY KEY,account_id text REFERENCES accounts(id))');p=await h.preview();
  h.beforeMutation(()=>h.exec("INSERT INTO new_dependency VALUES('new-ref','alice-account')"));r=await h.remove(p.body.preview.previewToken);
  assert.equal(r.status,409);assert.equal(r.body.code,'TEACHER_REMOVAL_ROLLED_BACK');assert.ok(r.body.preview.blockers.some(row=>row.label==='new_dependency.account_id'));assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_sessions WHERE id='alice-session'")).results[0].n,1);assert.equal((await h.exec('SELECT COUNT(*) n FROM teacher_permanent_removals')).results[0].n,0);
 });

 test(`${label}: legacy NULL actual Teacher fallback is removed; unrelated actorless audit remains intact`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);await h.exec("UPDATE attendance_sessions SET teacher_id=NULL WHERE id='alice-session'");
  await h.exec("INSERT INTO audit_logs(id,account_id,action,metadata)VALUES('login-audit','alice-account','LOGIN',?),('unrelated-audit',NULL,'OTHER',?)",[JSON.stringify({accountId:'alice-account',username:'alice-account'}),JSON.stringify({meaning:'unchanged'})]);
  const original=(await h.exec("SELECT * FROM audit_logs WHERE id='unrelated-audit'")).results;const p=await h.preview();assert.equal(p.body.preview.impact.sessions,1);assert.equal((await h.remove(p.body.preview.previewToken)).status,200);
  assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_sessions WHERE id='alice-session'")).results[0].n,0);assert.deepEqual((await h.exec("SELECT * FROM audit_logs WHERE id='unrelated-audit'")).results,original);assert.equal((await h.exec("SELECT account_id FROM audit_logs WHERE id='login-audit'")).results[0].account_id,null);
 });

 test(`${label}: missing removal guard migration is visible and prevents mutation`,async t=>{
  const h=await removalFixture(t,pg);await seedRemovalFixture(h);await h.exec('DROP TABLE teacher_permanent_removals');const p=await h.preview();assert.equal(p.status,200);assert.equal(p.body.preview.previewToken,'');assert.ok(p.body.preview.blockers.some(row=>row.kind==='SCHEMA'&&row.id==='teacher_permanent_removals.teacher_id'));
  const r=await h.remove('unreviewed');assert.equal(r.status,409);assert.equal((await h.exec("SELECT COUNT(*) n FROM teachers WHERE id='alice'")).results[0].n,1);
 });
}

test('SQLite: unreadable shared audit metadata returns an explicit dependency instead of dropping another Teacher audit',async t=>{
 const h=await removalFixture(t);await seedRemovalFixture(h);await h.exec("UPDATE audit_logs SET metadata='not-json' WHERE id='shared-audit'");const p=await h.preview();assert.ok(p.body.preview.blockers.some(row=>row.kind==='AUDIT_METADATA'&&row.id==='shared-audit'));assert.equal((await h.remove(p.body.preview.previewToken)).status,409);
});

test('SQLite: an actual database trigger failure after history cleanup rolls everything back and names the protected field',async t=>{
 const h=await removalFixture(t);await seedRemovalFixture(h);await h.exec(`CREATE TRIGGER protected_student_creator BEFORE UPDATE OF created_by_account_id ON students WHEN NEW.created_by_account_id IS NULL BEGIN SELECT RAISE(ABORT,'students.created_by_account_id requires review'); END;`);
 const p=await h.preview();assert.deepEqual(p.body.preview.blockers,[]);const r=await h.remove(p.body.preview.previewToken);assert.equal(r.status,409);assert.equal(r.body.code,'TEACHER_REMOVAL_ROLLED_BACK');assert.ok(r.body.preview.blockers.some(row=>row.label==='students.created_by_account_id'));
 assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE id='alice-record'")).results[0].n,1);assert.equal((await h.exec("SELECT created_by_account_id FROM students WHERE id='student'")).results[0].created_by_account_id,'alice-account');assert.equal((await h.exec('SELECT COUNT(*) n FROM teacher_permanent_removals')).results[0].n,0);
});

test('PostgreSQL: required Student attribution is a named blocker; Student and enrolment cannot be deleted to bypass it',async t=>{
 const h=await removalFixture(t,true);await seedRemovalFixture(h);await h.exec('ALTER TABLE students ALTER COLUMN created_by_account_id SET NOT NULL');const p=await h.preview();assert.ok(p.body.preview.blockers.some(row=>row.kind==='REQUIRED_REFERENCE'&&row.label==='students.created_by_account_id'));assert.equal((await h.remove(p.body.preview.previewToken)).status,409);assert.equal((await h.exec('SELECT COUNT(*) n FROM enrolments')).results[0].n,1);
});
