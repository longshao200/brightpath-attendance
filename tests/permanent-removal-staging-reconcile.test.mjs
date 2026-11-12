import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture,operation} from './support/student-removal-runtime.mjs';
import {newStudentBulkRun,runStudentBulk,retryStudentBulk,savedPermanentRemovalRun,studentBulkDisplayName,STUDENT_BULK_PENDING_KEY} from '../lib/student-bulk-client.mjs';
import {resolveStudentRemoval} from '../lib/student-bulk-removal-client.mjs';
const storage=()=>{const data=new Map();return{getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)};};
const api=h=>async(path,init)=>{const response=await h.call(JSON.parse(init.body));if(response.status>=400)throw Object.assign(new Error(response.body.error),{status:response.status,body:response.body});return response.body;};
for(const pg of [false,true])test(`${pg?'PGlite':'SQLite'} 25 Permanent Remove: committed response loss, prolonged 5xx, journal restart, original identity and exact Recovery/audit`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(25,true),run=newStudentBulkRun('qa-admin','students:active','permanent',ids),saved=storage(),base=api(h);let writes=0,checks=0;
 run.studentNames=Object.fromEntries(ids.map(id=>[id,'SYNTHETIC Shared Name']));
 const outage=async(path,init)=>{const payload=JSON.parse(init.body);if(payload.action==='bulk_permanent_remove_students'){writes++;await base(path,init);throw new Error('Synthetic committed response loss');}checks++;throw Object.assign(new Error('Synthetic outage'),{status:503,body:{code:'TEST_OUTAGE'}});};
 const pending=await runStudentBulk(outage,run,{storage:saved});assert.equal(pending.results.filter(r=>r.status==='UNCONFIRMED').length,25);assert.equal(writes,1);assert.equal(checks,4);
 const journal=savedPermanentRemovalRun(saved,'qa-admin');assert.equal(journal.batches[0].operationId,run.batches[0].operationId);assert.equal(journal.batches[0].verificationAttempts.length,5);assert.ok(journal.batches[0].verificationAttempts.slice(1).every(row=>row.httpStatus===503&&row.code==='TEST_OUTAGE'&&Number.isFinite(row.elapsedMs)));assert.ok(journal.batches[0].verificationAttempts.every(row=>!('studentIds' in row)&&!('error' in row)));
 assert.equal(studentBulkDisplayName(journal,ids[0],[]),'SYNTHETIC Shared Name');
 const resolved=await runStudentBulk(async(path,init)=>{assert.equal(JSON.parse(init.body).action,'student_removal_status');return base(path,init);},journal,{storage:saved,checkOnly:true});assert.equal(resolved.complete,true);assert.equal(writes,1);assert.equal(new Set(resolved.results.map(r=>r.studentId)).size,25);assert.equal(saved.getItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`),null);
 assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,25);assert.equal((await h.exec("SELECT COUNT(*) n FROM audit_logs WHERE action='STUDENT_PERMANENT_REMOVE'")).results[0].n,25);assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,1);
});
for(const pg of [false,true])test(`${pg?'PGlite':'SQLite'} 25 mixed outcomes: authoritative 10 success/5 fenced failure/10 pending, safe retry only five and outage recovery`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(25,true),base=api(h),saved=storage(),run=newStudentBulkRun('qa-admin','students:active','permanent',ids);
 run.batches=[ids.slice(0,10),ids.slice(10,15),ids.slice(15)].map((studentIds,i)=>({studentIds,operationId:operation(801+i),state:'unconfirmed',results:[]}));
 for(const batch of [run.batches[0],run.batches[2]])assert.equal((await h.call({action:'bulk_permanent_remove_students',...batch,compact:true})).body.outcome,'COMPLETED');
 let outage=true;const written=[];const request=async(path,init)=>{const payload=JSON.parse(init.body);if(payload.action==='bulk_permanent_remove_students')written.push(payload.studentIds);if(outage&&payload.operationId===operation(803))throw Object.assign(new Error('Temporary status failure'),{status:502,body:{code:'TEST_502'}});return base(path,init);};
 const mixed=await runStudentBulk(request,run,{storage:saved,checkOnly:true});assert.equal(mixed.results.filter(r=>r.status==='SUCCEEDED').length,10);assert.equal(mixed.results.filter(r=>r.status==='FAILED').length,5);assert.equal(mixed.results.filter(r=>r.status==='UNCONFIRMED').length,10);assert.deepEqual(written,[]);
 const retry=retryStudentBulk(mixed.run);assert.equal(retry.total,15);const incomplete=await runStudentBulk(request,retry,{storage:saved});assert.equal(incomplete.results.filter(r=>r.status==='SUCCEEDED').length,5);assert.equal(incomplete.results.filter(r=>r.status==='UNCONFIRMED').length,10);assert.deepEqual(written,[ids.slice(10,15)]);
 outage=false;assert.equal((await runStudentBulk(request,retry,{storage:saved,checkOnly:true})).complete,true);assert.equal(written.length,1);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,25);
});
test('status timeout is journaled and subsequent read confirms original committed operation, no mutation',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1),op=operation(900);await h.remove(ids,op);const attempts=[],payload={action:'bulk_permanent_remove_students',operationId:op,studentIds:ids,compact:true};
 await assert.rejects(resolveStudentRemoval(()=>new Promise(()=>{}),payload,{checkOnly:true,statusTimeoutMs:15,onAttempt:r=>attempts.push(r)}),e=>e.unconfirmed);
 assert.equal(attempts[0].httpStatus,null);assert.equal(attempts[0].code,'CLIENT_TIMEOUT');assert.ok(attempts[0].elapsedMs>=10);assert.equal((await resolveStudentRemoval(api(h),payload,{checkOnly:true})).outcome,'COMPLETED');
});
test('transient receipt database failures remain distinct from missing schema and unconfirmed, with correlated response',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1),original=h.db.prepare;
 h.db.prepare=sql=>{if(sql.includes('SELECT * FROM student_removal_operations'))throw new Error('Synthetic connection interrupted');return original(sql);};
 const r=await h.status(ids,operation(901));assert.equal(r.status,503);assert.equal(r.body.operationId,operation(901));assert.equal(r.body.outcome,'UNCONFIRMED');assert.equal(r.body.code,'STUDENT_REMOVAL_RECEIPT_UNAVAILABLE');assert.doesNotMatch(r.body.error,/schema/);
 h.db.prepare=sql=>{if(sql.includes('SELECT * FROM student_removal_operations'))throw new Error('relation student_removal_operations does not exist');return original(sql);};
 const missing=await h.status(ids,operation(901));assert.equal(missing.body.code,'STUDENT_REMOVAL_SCHEMA_NOT_READY');assert.equal(missing.body.outcome,'UNCONFIRMED');
});
test('permanent journal lookup is independent of list scope; reversible/foreign/settled journal does not start removal recovery',()=>{
 const s=storage(),run=newStudentBulkRun('qa-admin','students:archived','permanent',['same-1','same-2']);run.studentNames={'same-1':'Same Name','same-2':'Same Name'};s.setItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`,JSON.stringify(run));assert.equal(savedPermanentRemovalRun(s,'qa-admin').scope,'students:archived');assert.equal(savedPermanentRemovalRun(s,'other'),null);assert.equal(studentBulkDisplayName(run,'same-1'),'Same Name');assert.equal(studentBulkDisplayName(run,'same-2'),'Same Name');assert.equal(studentBulkDisplayName(run,'00000000-0000-4000-8000-000000000024'),'Student name unavailable');run.mode='archive';s.setItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`,JSON.stringify(run));assert.equal(savedPermanentRemovalRun(s,'qa-admin'),null);
});

test('actual Home ApiError.data: authoritative rollback is failed immediately, safe fresh retry only, no status outage masks proof',async t=>{
 const {readFile}=await import('node:fs/promises');const {compile}=await import('./support/route-runtime.mjs');const page=await readFile(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');const ApiError=compile(page.slice(page.indexOf('class ApiError'),page.indexOf('async function api(')),{},'return ApiError;');
 const h=await studentFixture(t),ids=await h.seed(25,true),saved=storage(),run=newStudentBulkRun('qa-admin','students:active','permanent',ids);let writes=0,checks=0;h.fail('INSERT INTO recovery_snapshots');
 const request=async(path,init)=>{const payload=JSON.parse(init.body);if(payload.action==='student_removal_status'){checks++;throw new ApiError('Synthetic temporary status outage',{code:'TEST_503'},503);}writes++;const r=await h.call(payload);if(r.status>=400)throw new ApiError(r.body.error,r.body,r.status);return r.body;};
 const rolledBack=await runStudentBulk(request,run,{storage:saved});assert.equal(rolledBack.results.filter(r=>r.status==='FAILED').length,25);assert.equal(checks,0);assert.equal(writes,1);assert.equal(run.batches[0].verificationAttempts[0].code,'STUDENT_REMOVAL_ROLLED_BACK');assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,26);
 const retry=retryStudentBulk(rolledBack.run);assert.notEqual(retry.batches[0].operationId,run.batches[0].operationId);h.fail('');assert.equal((await runStudentBulk(request,retry,{storage:saved})).complete,true);assert.equal(writes,2);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,25);
});

test('foreground status recovery of a server fence is FAILED at the first successful check, not four extra unknown rounds',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1),base=api(h),run=newStudentBulkRun('qa-admin','students:active','permanent',ids);let attempts=0;
 const call=async(path,init)=>{attempts++;if(attempts===1)throw new Error('Synthetic request never reached server');if(attempts===2)throw Object.assign(new Error('Transient status outage'),{status:503,data:{code:'TEST_STATUS_503'}});return base(path,init);};
 const result=await runStudentBulk(call,run,{storage:storage()});assert.equal(result.results[0].status,'FAILED');assert.equal(attempts,3);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);
});

test('legacy deletion journal recovers readable names from exact authorized Recovery projection without exposing full snapshots',async t=>{
 const h=await studentFixture(t),ids=await h.seed(2,true),run=newStudentBulkRun('qa-admin','students:active','permanent',ids);await h.exec("UPDATE students SET english_full_name='SYNTHETIC 同名 Name' WHERE id IN ('qa-student-0','qa-student-1')");
 const op=run.batches[0].operationId;await h.remove(ids,op);run.batches[0].state='unconfirmed';delete run.studentNames;
 const result=await runStudentBulk(api(h),run,{storage:storage(),checkOnly:true});assert.equal(result.complete,true);assert.deepEqual(Object.values(result.run.studentNames),['SYNTHETIC 同名 Name','SYNTHETIC 同名 Name']);const checked=await h.call({action:'student_removal_status',operationId:op,studentIds:ids,compact:true});assert.ok(!('snapshot_json' in checked.body));assert.ok(!('phone' in checked.body));h.actor({id:'qa-teacher',role:'TEACHER',teacherId:'qa-teacher'});assert.equal((await h.call({action:'student_removal_status',operationId:op,studentIds:ids,compact:true})).status,409);
});
