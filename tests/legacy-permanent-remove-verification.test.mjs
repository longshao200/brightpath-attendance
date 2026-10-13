import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture,operation} from './support/student-removal-runtime.mjs';
import {runStudentBulk,newStudentBulkRun,savedPermanentRemovalRuns,savedPermanentRemovalRun,savedStudentBulkHistory,studentBulkVerificationBlocked,STUDENT_BULK_PENDING_KEY} from '../lib/student-bulk-client.mjs';
import {STUDENT_REMOVAL_PENDING_KEY} from '../lib/student-bulk-removal-client.mjs';
const storage=()=>{const rows=new Map();return {getItem:key=>rows.get(key)??null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};};
const legacy=(ids,op,accountId='qa-admin')=>({accountId,scope:'students:active',mode:'permanent',classId:'',total:ids.length,batches:[{studentIds:ids,operationId:op,state:'unconfirmed',results:ids.map(studentId=>({studentId,status:'UNCONFIRMED',reason:'Historical response not confirmed'}))}]});
const transport=(h,calls)=>async(_,init)=>{const payload=JSON.parse(init.body);calls.push(payload);const result=await h.call(payload);if(result.status>=400)throw Object.assign(new Error(result.body.error),{status:result.status,data:result.body});return result.body;};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

for(const pg of [false,true])for(const count of [63,25])test(`${pg?'PGlite':'SQLite'} ${count}: missing historical receipt pauses original operation without fencing, deleting or declaring failure`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(count,true),saved=storage(),run=legacy(ids,operation(count)),calls=[];
 const original=structuredClone(run);saved.setItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`,JSON.stringify(run));
 const r=await runStudentBulk(transport(h,calls),run,{storage:saved,checkOnly:true,background:true,backgroundDelay:5});
 assert.equal(r.complete,false);assert.equal(r.results.length,count);assert.ok(r.results.every(row=>row.status==='UNCONFIRMED'));assert.ok(r.results.every(row=>/No receipt.*historical/.test(row.reason)));assert.equal(studentBulkVerificationBlocked(r.run),true);
 assert.deepEqual(calls.map(p=>p.action),['student_removal_supersession_status','student_removal_status']);assert.ok(calls.every(p=>p.operationId===original.batches[0].operationId&&p.receiptVersion!==1));
 await wait(25);assert.equal(calls.length,2);assert.equal(savedPermanentRemovalRun(saved,'qa-admin'),null);assert.equal(savedStudentBulkHistory(saved,'qa-admin')[0].batches[0].operationId,original.batches[0].operationId);
 const reloaded=savedPermanentRemovalRuns(saved,'qa-admin')[0];assert.equal(studentBulkVerificationBlocked(reloaded),true);await runStudentBulk(transport(h,calls),reloaded,{storage:saved,checkOnly:true,automatic:true,background:true});assert.equal(calls.length,2);
 assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,count+1);assert.equal((await h.exec('SELECT COUNT(*) n FROM student_removal_operations')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM audit_logs')).results[0].n,0);assert.equal(h.stats().transaction_batches,0);
});

for(const pg of [false,true])test(`${pg?'PGlite':'SQLite'} completed historical receipt confirms SUCCESS after reload; no new deletion submission`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(25,true),saved=storage(),run=legacy(ids,operation(1025)),calls=[];
 await runStudentBulk(transport(h,calls),run,{storage:saved,checkOnly:true});assert.equal(studentBulkVerificationBlocked(run),true);
 // Synthetic fixture supplies authoritative completion after investigation.
 assert.equal((await h.remove(ids,operation(1025))).body.outcome,'COMPLETED');
 const reloaded=savedStudentBulkHistory(saved,'qa-admin')[0];const result=await runStudentBulk(transport(h,calls),reloaded,{storage:saved,checkOnly:true});assert.equal(result.complete,true);assert.ok(result.results.every(row=>row.status==='SUCCEEDED'));assert.equal(calls.filter(p=>p.action==='bulk_permanent_remove_students').length,0);
 const history=savedStudentBulkHistory(saved,'qa-admin')[0];assert.equal(history.batches[0].state,'done');const reads=calls.length;await runStudentBulk(transport(h,calls),run,{storage:saved,checkOnly:true});assert.equal(calls.length,reads);assert.equal(savedPermanentRemovalRun(saved,'qa-admin'),null);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,25);
});

test('two historical journals in the same account remain individually visible; unrelated new operations work, overlapping deletion remains blocked',async t=>{
 const h=await studentFixture(t),ids=await h.seed(89,true),saved=storage(),calls=[];
 const a=legacy(ids.slice(0,63),operation(2063)),b={accountId:'qa-admin',operationId:operation(2025),studentIds:ids.slice(63,88),retainedEvidence:'keep original journal'};
 saved.setItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`,JSON.stringify(a));saved.setItem(STUDENT_REMOVAL_PENDING_KEY,JSON.stringify(b));
 const runs=savedPermanentRemovalRuns(saved,'qa-admin');assert.deepEqual(runs.map(run=>run.total),[63,25]);for(const run of runs)await runStudentBulk(transport(h,calls),run,{storage:saved,checkOnly:true});
 assert.deepEqual(JSON.parse(saved.getItem(STUDENT_REMOVAL_PENDING_KEY)),b);assert.equal(savedStudentBulkHistory(saved,'qa-admin').length,2);
 const next=newStudentBulkRun('qa-admin','students:active','archive',[ids[88]]);assert.equal((await runStudentBulk(transport(h,calls),next,{storage:saved})).complete,true);
 const safe=newStudentBulkRun('qa-admin','students:active','permanent',['qa-retained']);assert.equal((await runStudentBulk(transport(h,calls),safe,{storage:saved})).complete,true);
 const writes=calls.filter(p=>p.action==='bulk_permanent_remove_students').length;
 for(const id of [ids[0],ids[63]])await assert.rejects(runStudentBulk(transport(h,calls),newStudentBulkRun('qa-admin','students:active','permanent',[id]),{storage:saved}),/unconfirmed historical/);
 assert.equal(calls.filter(p=>p.action==='bulk_permanent_remove_students').length,writes);assert.equal(writes,1);assert.deepEqual(JSON.parse(saved.getItem(STUDENT_REMOVAL_PENDING_KEY)),b);assert.deepEqual(savedStudentBulkHistory(saved,'qa-admin').map(run=>run.total).sort((a,b)=>a-b),[25,63]);assert.equal(savedStudentBulkHistory(saved,'qa-teacher').length,0);assert.equal(savedPermanentRemovalRuns(saved,'qa-teacher').length,0);
});

test('original confirmed rollback displays FAILED; status outage does not erase proof',async t=>{
 const h=await studentFixture(t),ids=await h.seed(25,true),saved=storage(),calls=[];h.fail('INSERT INTO recovery_snapshots');
 const result=await runStudentBulk(transport(h,calls),newStudentBulkRun('qa-admin','students:active','permanent',ids),{storage:saved});assert.ok(result.results.every(row=>row.status==='FAILED'));assert.ok(calls.every(p=>p.action!=='student_removal_status'));assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,26);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,0);
});

test('prolonged unavailable database pauses after bounded checks and preserves UNCONFIRMED across reload; manual checks can resolve original receipt',async()=>{
 const saved=storage(),run=legacy(['historical'],operation(4000)),calls=[];
 const outage=async(_,init)=>{const p=JSON.parse(init.body);calls.push(p.action);throw Object.assign(new Error('Receipt database temporarily unavailable'),{status:503,data:{code:'STUDENT_REMOVAL_RECEIPT_UNAVAILABLE'}});};
 run.batches[0].verificationRounds=4;
 const result=await runStudentBulk(outage,run,{storage:saved,checkOnly:true,background:true,backgroundDelay:5});assert.equal(result.results[0].status,'UNCONFIRMED');assert.equal(studentBulkVerificationBlocked(run),true);const count=calls.length;await wait(25);assert.equal(calls.length,count);
 const reloaded=savedStudentBulkHistory(saved,'qa-admin')[0];await runStudentBulk(outage,reloaded,{storage:saved,checkOnly:true,automatic:true,background:true});assert.equal(calls.length,count);
 const confirmed=await runStudentBulk(async(_,init)=>{const p=JSON.parse(init.body);assert.ok(!p.action.startsWith('bulk_'));return {ok:true,operationId:p.operationId,outcome:'COMPLETED',studentsPermanentlyRemoved:true,studentIds:p.studentIds};},reloaded,{storage:saved,checkOnly:true});assert.equal(confirmed.complete,true);
});

test('schema/access failure pauses but cannot classify the original deletion as FAILED',async()=>{
 for(const [status,code] of [[503,'STUDENT_REMOVAL_SCHEMA_NOT_READY'],[403,'REMOVAL_FORBIDDEN']]){
  const run=legacy(['history'],operation(status)),saved=storage(),calls=[];
  const r=await runStudentBulk(async(_,init)=>{calls.push(JSON.parse(init.body));throw Object.assign(new Error('Receipt access requires investigation'),{status,data:{code,outcome:'UNCONFIRMED'}});},run,{storage:saved,checkOnly:true,background:true});assert.equal(r.results[0].status,'UNCONFIRMED');assert.equal(studentBulkVerificationBlocked(run),true);assert.equal(calls.filter(p=>p.action==='student_removal_status').length,1);
 }
});

test('account switch during a delayed read cannot mutate a foreign account journal; return/reload retains the original identity',async()=>{
 const saved=storage(),old=legacy(['old-account-student'],operation(5000)),foreign=newStudentBulkRun('qa-teacher','students:active','archive',['foreign-student']);
 saved.setItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`,JSON.stringify(old));saved.setItem(`${STUDENT_BULK_PENDING_KEY}:qa-teacher`,JSON.stringify(foreign));const originalForeign=saved.getItem(`${STUDENT_BULK_PENDING_KEY}:qa-teacher`);
 let active=true,release;const waitForReply=new Promise(resolve=>{release=resolve;});
 const pending=runStudentBulk(async()=>waitForReply,old,{storage:saved,checkOnly:true,active:()=>active});await wait(5);active=false;release({ok:true,outcome:'UNCONFIRMED'});await assert.rejects(pending,error=>error.superseded===true);
 assert.equal(saved.getItem(`${STUDENT_BULK_PENDING_KEY}:qa-teacher`),originalForeign);assert.equal(savedPermanentRemovalRuns(saved,'qa-admin')[0].batches[0].operationId,operation(5000));assert.equal(savedPermanentRemovalRuns(saved,'qa-teacher').length,0);
});

test('diagnostic storage failure refuses displacement of historical journals before any new mutation',async()=>{
 const saved=storage(),old=legacy(['old'],operation(6000));saved.setItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`,JSON.stringify(old));const original=saved.getItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`),write=saved.setItem;saved.setItem=(key,value)=>{if(key.includes('student-removal-diagnosis'))throw new Error('quota');write(key,value);};let calls=0;
 await assert.rejects(runStudentBulk(async()=>{calls++;},newStudentBulkRun('qa-admin','students:active','archive',['new']),{storage:saved}),/quota/);assert.equal(calls,0);assert.equal(saved.getItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`),original);
});

test('single deletion guard uses unresolved exact identities and current account; paused does not authorize resubmission',async()=>{
 const {assertStudentRemovalUnreserved}=await import('../lib/student-bulk-client.mjs');const saved=storage(),old=legacy(['same'],operation(7000));saved.setItem(`${STUDENT_BULK_PENDING_KEY}:qa-admin`,JSON.stringify(old));assert.throws(()=>assertStudentRemovalUnreserved(saved,'qa-admin',['same']),/unconfirmed historical/);assert.doesNotThrow(()=>assertStudentRemovalUnreserved(saved,'qa-admin',['unrelated']));assert.doesNotThrow(()=>assertStudentRemovalUnreserved(saved,'qa-teacher',['same']));
});

test('the original completed receipt wins over a newer covering receipt; historical result is SUCCESS rather than SUPERSEDED',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1,true),op=operation(8000),run=legacy(ids,op),calls=[];
 assert.equal((await h.remove(ids,op)).body.outcome,'COMPLETED');
 await h.exec('INSERT INTO student_removal_operations(id,requested_by_account_id,student_ids,student_count,validated_count,completed,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?)',[operation(8001),'qa-admin',JSON.stringify(ids),1,1,1,'2099-01-01','2098-01-01']);
 const result=await runStudentBulk(transport(h,calls),run,{storage:storage(),checkOnly:true});assert.equal(result.complete,true);assert.equal(result.results[0].status,'SUCCEEDED');assert.equal(run.batches[0].state,'done');assert.equal(calls.filter(p=>p.action==='bulk_permanent_remove_students').length,0);
});

test('rehydrated historical journal preserves protocol identity but checks without creating a NOT_ACCEPTED fence',async t=>{
 const h=await studentFixture(t),ids=await h.seed(25),saved=storage(),calls=[],run=newStudentBulkRun('qa-admin','students:active','permanent',ids);run.batches[0].state='unconfirmed';run.journalHistory=true;
 const result=await runStudentBulk(transport(h,calls),run,{storage:saved,checkOnly:true});assert.equal(result.results.filter(row=>row.status==='UNCONFIRMED').length,25);assert.equal(run.receiptVersion,1);assert.equal(calls.find(p=>p.action==='student_removal_status').receiptVersion,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM audit_logs')).results[0].n,0);assert.equal(h.stats().transaction_batches,0);await assert.rejects(runStudentBulk(transport(h,calls),newStudentBulkRun('qa-admin','students:active','permanent',ids),{storage:saved}),/unconfirmed historical/);
});
