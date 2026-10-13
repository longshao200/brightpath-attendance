import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture} from './support/student-removal-runtime.mjs';
import {runStudentBulk,newStudentBulkRun,retryStudentBulk,savedStudentBulkHistory} from '../lib/student-bulk-client.mjs';
function storage(){const map=new Map();return{getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};}
function request(h){return async(path,init)=>{const response=await h.call(JSON.parse(init.body));if(response.status>=400)throw Object.assign(new Error(response.body.error),{body:response.body,status:response.status});return response.body;};}
for(const pg of [false,true]){
 const engine=pg?'PostgreSQL':'SQLite';
 test(`${engine}: set-based enrol/remove validates roles, Class membership and individual Students; retains other Class and CLOSED history`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(63,true);
  await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time) VALUES('other','Other','Math',NULL,1,'2026-10-01','10:00','11:00')");
  await h.exec("INSERT INTO enrolments(id,class_id,student_id,status) VALUES('other-enrol','other',?,'ACTIVE')",[ids[0]]);
  h.actor({id:'qa-teacher',role:'TEACHER',teacherId:'qa-teacher'});
  let r=await h.call({action:'bulk_students',mode:'remove',classId:'other',studentIds:ids});assert.equal(r.status,403);
  r=await h.call({action:'bulk_students',mode:'remove',classId:'qa-class',studentIds:[...ids,'missing'],compact:true});assert.equal(r.status,200);assert.equal(r.body.studentIds.length,63);assert.equal(r.body.results.find(r=>r.studentId==='missing').status,'FAILED');
  assert.equal((await h.exec("SELECT status FROM enrolments WHERE id='other-enrol'")).results[0].status,'ACTIVE');assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,64);
  for(let i=0;i<2;i++){r=await h.call({action:'bulk_students',mode:'enrol',classId:'qa-class',studentIds:ids,compact:true});assert.equal(r.body.studentIds.length,63);}
  assert.equal((await h.exec("SELECT COUNT(*) n FROM enrolments WHERE class_id='qa-class'")).results[0].n,64);
  h.actor({id:'qa-teacher',role:'STUDENT',teacherId:'qa-teacher'});assert.equal((await h.call({action:'bulk_students',mode:'archive',studentIds:ids})).status,403);
 });
 test(`${engine}: write-time account and Class revocation rejects each item without writes`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(2,true);h.actor({id:'qa-teacher',role:'TEACHER',teacherId:'qa-teacher'});
  h.before(()=>h.exec("UPDATE classes SET teacher_id=NULL WHERE id='qa-class'"));const r=await h.call({action:'bulk_students',mode:'remove',classId:'qa-class',studentIds:ids,compact:true});
  assert.equal(r.status,200);assert.ok(r.body.results.every(row=>row.status==='FAILED'));assert.equal((await h.exec("SELECT COUNT(*) n FROM enrolments WHERE status='ACTIVE'")).results[0].n,3);
  h.before(()=>h.exec("UPDATE accounts SET status='DISABLED' WHERE id='qa-teacher'"));const archive=await h.call({action:'bulk_students',mode:'archive',studentIds:ids,compact:true});assert.ok(archive.body.results.every(row=>row.status==='FAILED'));assert.equal((await h.exec("SELECT COUNT(*) n FROM students WHERE status='ARCHIVED'")).results[0].n,0);
 });
 test(`${engine}: all four actual 63-Student client operations produce confirmed progress and safe timeout reconciliation`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(63,true);const api=request(h),store=storage();
  for(const mode of ['remove','enrol','archive','permanent']){
   const progress=[],confirmed=[];let writes=0,lose=true;
   const result=await runStudentBulk(async(path,init)=>{const body=JSON.parse(init.body);if(['bulk_students','bulk_permanent_remove_students'].includes(body.action)){writes++;const r=await api(path,init);if(lose){lose=false;throw new Error('Lost committed response');}return r;}return api(path,init);},newStudentBulkRun('qa-admin','qa',mode,ids,'qa-class'),{storage:store,onProgress:p=>progress.push(p),onConfirmed:r=>confirmed.push(...r.studentIds)});
   assert.equal(result.complete,true,JSON.stringify(result.results));assert.equal(progress[0].completed,0);assert.equal(progress.at(-1).completed,63);assert.equal(confirmed.length,63);assert.equal(new Set(confirmed).size,63);assert.equal(writes,['permanent','archive'].includes(mode)?1:2);
   if(mode==='archive'){assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,64);}
  }
  assert.equal((await h.exec("SELECT COUNT(*) n FROM audit_logs WHERE action='STUDENT_PERMANENT_REMOVE'")).results[0].n,63);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,63);
 });
 test(`${engine}: dependency failure is isolated only after rollback; retry never repeats successful deletion`,async t=>{
  const h=await studentFixture(t,pg),ids=await h.seed(5,true);await h.exec('CREATE TABLE qa_bulk_dependency(student_id text REFERENCES students(id))');await h.exec('INSERT INTO qa_bulk_dependency VALUES(?)',[ids[2]]);
  const confirmed=[],store=storage(),run=newStudentBulkRun('qa-admin','qa','permanent',ids);
  const outcome=await runStudentBulk(request(h),run,{storage:store,onConfirmed:r=>confirmed.push(...r.studentIds)});
  assert.equal(outcome.complete,false);assert.equal(confirmed.length,4);assert.deepEqual(outcome.results.filter(r=>r.status==='FAILED').map(r=>r.studentId),[ids[2]]);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,4);
  await h.exec('DELETE FROM qa_bulk_dependency');const retry=retryStudentBulk(outcome.run);assert.equal(retry.total,1);assert.deepEqual(retry.batches.flatMap(b=>b.studentIds),[ids[2]]);
  assert.equal((await runStudentBulk(request(h),retry,{storage:store})).complete,true);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,5);
 });
}
test('bounded request timeout never accepts a late response; an uncertain deletion survives reload and forbids same-identity resubmission while unrelated operations work',async()=>{
 const store=storage(),run=newStudentBulkRun('qa','qa','permanent',['a']);let mutate=0;
 const api=async(path,init)=>{const b=JSON.parse(init.body);if(b.action==='bulk_permanent_remove_students'){mutate++;return new Promise(()=>{});}return{outcome:'UNCONFIRMED',presentStudentIds:['a']};};
 const outcome=await runStudentBulk(api,run,{storage:store,timeoutMs:2});assert.equal(outcome.results[0].status,'UNCONFIRMED');assert.equal(mutate,1);
 await assert.rejects(runStudentBulk(api,newStudentBulkRun('qa','other','permanent',['a']),{storage:store}),/unconfirmed/);
 const other=await runStudentBulk(async(_,init)=>{const p=JSON.parse(init.body);assert.equal(p.action,'bulk_students');return {studentIds:p.studentIds,results:p.studentIds.map(studentId=>({studentId,status:'SUCCEEDED',reason:''}))};},newStudentBulkRun('qa','other','archive',['b']),{storage:store});assert.equal(other.complete,true);
 const reloaded=savedStudentBulkHistory(store,'qa')[0];await runStudentBulk(api,reloaded,{storage:store,checkOnly:true,timeoutMs:2});assert.equal(mutate,1);
});
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: Archive atomically cleans only unmarked OPEN rows and preserves checked/CLOSED records; late cleanup failures roll back`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(2,true);
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES('qa-open-lesson','qa-class','qa-teacher','EXTRA','ACTIVE','2026-10-12','10:00','11:00')");
 await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,expires_at) VALUES('qa-open','qa-open-lesson','qa-class','qa-teacher','qa-open-token','qa-open-code','OPEN','2026-10-12T03:00:00Z')");
 await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method) VALUES('qa-unmarked','qa-open',?,'qa-class','Unmarked','PENDING',NULL),('qa-checked','qa-open',?,'qa-class','Checked','PRESENT','QR')",ids);
 if(pg){await h.exec("CREATE FUNCTION qa_archive_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.student_id='qa-student-1' THEN RAISE EXCEPTION 'QA archive constraint failure'; END IF; RETURN NEW; END; $$");await h.exec("CREATE TRIGGER qa_archive_failure BEFORE UPDATE ON enrolments FOR EACH ROW EXECUTE FUNCTION qa_archive_failure()");}
 else await h.exec("CREATE TRIGGER qa_archive_failure BEFORE UPDATE ON enrolments WHEN NEW.student_id='qa-student-1' BEGIN SELECT RAISE(ABORT,'QA archive constraint failure'); END");
 const failed=await h.call({action:'bulk_students',mode:'archive',studentIds:ids,compact:true});assert.ok(failed.body.results.every(r=>r.status==='FAILED'));assert.equal((await h.exec("SELECT COUNT(*) n FROM students WHERE status='ARCHIVED'")).results[0].n,0);assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE id='qa-unmarked'")).results[0].n,1);
 const store=storage(),run=newStudentBulkRun('qa-admin','qa','archive',ids);
 const partial=await runStudentBulk(request(h),run,{storage:store});assert.equal(partial.results.filter(r=>r.status==='SUCCEEDED').length,1);assert.equal((await h.exec("SELECT COUNT(*) n FROM students WHERE status='ARCHIVED'")).results[0].n,1);assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE id='qa-unmarked'")).results[0].n,0);assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE id='qa-checked'")).results[0].n,1);assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE attendance_session_id='qa-session'")).results[0].n,3);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);
 if(pg)await h.exec('DROP TRIGGER qa_archive_failure ON enrolments');else await h.exec('DROP TRIGGER qa_archive_failure');
 const retry=retryStudentBulk(partial.run);assert.deepEqual(retry.batches[0].studentIds,[ids[1]]);assert.equal((await runStudentBulk(request(h),retry,{storage:store})).complete,true);
});

test('completed removal replay preserves restored identities; persisted definitive failures remain retryable after reload; storage failure cannot dispatch',async()=>{
 const store=storage(),run=newStudentBulkRun('qa','qa','permanent',['restored']);let mutations=0,confirmed=0;
 const result=await runStudentBulk(async()=>{mutations++;return{operationId:run.batches[0].operationId,outcome:'COMPLETED',studentsPermanentlyRemoved:true,studentIds:[],restoredStudentIds:['restored']};},run,{storage:store,onConfirmed:()=>confirmed++});
 assert.equal(result.complete,true);assert.equal(mutations,1);assert.equal(confirmed,0);assert.equal(retryStudentBulk(result.run).total,0);
 const failed=newStudentBulkRun('qa','qa','permanent',['blocked']);failed.batches[0].state='failed';failed.batches[0].results=[{studentId:'blocked',status:'FAILED',reason:'Dependency blocked removal.'}];
 const resumed=await runStudentBulk(async()=>{throw new Error('No new request expected');},failed,{storage:store,checkOnly:true});assert.equal(resumed.results[0].status,'FAILED');assert.equal(retryStudentBulk(resumed.run).total,1);
 const unavailable={getItem:()=>null,setItem:()=>{throw new Error('Storage unavailable');},removeItem(){}};
 await assert.rejects(runStudentBulk(async()=>{throw new Error('Must not dispatch');},newStudentBulkRun('qa','qa','permanent',['a']),{storage:unavailable}),/Storage unavailable/);
});
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: Main Admin Teacher View keeps the actor identity and effective Class permission`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(1,true);
 await h.exec("INSERT INTO classes(id,name,subject,weekly_day,start_date,start_time,end_time) VALUES('qa-outside','Outside','Math',1,'2026-10-01','10:00','11:00')");
 h.actor({id:'qa-admin',role:'TEACHER',actorRole:'MAIN_ADMIN',teacherId:'qa-teacher'});
 assert.equal((await h.call({action:'bulk_students',mode:'enrol',classId:'qa-outside',studentIds:ids,compact:true})).status,403);
 for(const mode of ['remove','enrol','archive']){
  const result=await h.call({action:'bulk_students',mode,classId:'qa-class',studentIds:ids,compact:true});assert.equal(result.status,200);assert.equal(result.body.results[0].status,'SUCCEEDED');
 }
 const removed=await h.remove(ids);assert.equal(removed.status,200);assert.equal((await h.exec('SELECT deleted_by_role FROM recovery_snapshots')).results[0].deleted_by_role,'MAIN_ADMIN');
});
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: saved Teaching Team member manages FIXED/TEAM Class roster; membership revocation rejects the write`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(2,true);
 await h.exec("INSERT INTO teachers(id,english_name,email,status) VALUES('qa-team-teacher','QA Team Teacher','qa-team@example.test','ACTIVE')");
 await h.exec("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status,teacher_id) VALUES('qa-team-account','QA_TEAM_ACCOUNT','QA_TEAM_ACCOUNT','qa-hash','qa-salt','TEACHER','ACTIVE','qa-team-teacher')");
 await h.exec("INSERT INTO class_teachers(class_id,teacher_id) VALUES('qa-class','qa-team-teacher')");
 for(const mode of ['FIXED','TEAM'])await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type) VALUES(?,'qa-class',1,'2026-10-01','10:00','11:00',?,'OTHER')",[`qa-slot-${mode}`,mode]);
 h.actor({id:'qa-team-account',role:'TEACHER',actorRole:'TEACHER',teacherId:'qa-team-teacher'});
 const removed=await h.call({action:'bulk_students',mode:'remove',classId:'qa-class',studentIds:ids,compact:true});assert.equal(removed.body.studentIds.length,2);assert.equal((await h.exec("SELECT teacher_id FROM classes WHERE id='qa-class'")).results[0].teacher_id,'qa-teacher');assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records")).results[0].n,3);
 h.before(()=>h.exec("DELETE FROM class_teachers WHERE class_id='qa-class' AND teacher_id='qa-team-teacher'"));const revoked=await h.call({action:'bulk_students',mode:'enrol',classId:'qa-class',studentIds:ids,compact:true});assert.ok(revoked.body.results.every(r=>r.status==='FAILED'));assert.equal((await h.exec("SELECT COUNT(*) n FROM enrolments WHERE status='ACTIVE'")).results[0].n,1);
});
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: Teacher direct full-result API cannot expose an unauthorized Class roster or Attendance aggregates`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(1,true);
 await h.exec("INSERT INTO teachers(id,english_name,email,status) VALUES('qa-private-teacher','Private Teacher','qa-private@example.test','ACTIVE')");
 await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time) VALUES('qa-private-class','Private Class','Math','qa-private-teacher',1,'2026-10-01','10:00','11:00')");
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES('qa-private-lesson','qa-private-class','qa-private-teacher','EXTRA','COMPLETED','2026-10-01','10:00','11:00')");
 await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,expires_at) VALUES('qa-private-session','qa-private-lesson','qa-private-class','qa-private-teacher','qa-private-token','qa-private-code','CLOSED','2026-10-01T03:00:00Z')");
 for(const studentId of [...ids,'qa-retained']){
  await h.exec("INSERT INTO enrolments(id,class_id,student_id) VALUES(?,'qa-private-class',?)",[`private-${studentId}`,studentId]);
  await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method) VALUES(?,'qa-private-session',?,'qa-private-class','Private historical student','PRESENT','FINALIZED')",[`private-record-${studentId}`,studentId]);
 }
 h.actor({id:'qa-teacher',role:'TEACHER',actorRole:'TEACHER',teacherId:'qa-teacher'});
 const removed=await h.remove(ids);assert.equal(removed.status,200);assert.deepEqual(removed.body.affectedClassIds,['qa-class']);assert.ok(removed.body.rosters.every(row=>row.class_id==='qa-class'));assert.ok(removed.body.sessionCounts.every(row=>row.class_id==='qa-class'));
 const status=await h.status(ids);assert.equal(status.body.outcome,'COMPLETED');assert.ok(status.body.sessionCounts.every(row=>row.class_id==='qa-class'));assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE attendance_session_id='qa-private-session'")).results[0].n,1);
});
