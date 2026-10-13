import test from 'node:test';
import assert from 'node:assert/strict';
import {attendanceDateGrid,reportNameMatches,reportRangeLabel} from '../lib/monthly-attendance.mjs';
import {fixture} from './support/attendance-integrity-runtime.mjs';
import {pdfRoute} from './support/report-runtime.mjs';
import {makeReportPdf} from '../lib/report-pdf-renderer.mjs';
import {studentFixture,operation} from './support/student-removal-runtime.mjs';
import {newStudentBulkRun,runStudentBulk,retryStudentBulk} from '../lib/student-bulk-client.mjs';
const store=()=>{const data=new Map();return{getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)};};
const request=h=>async(path,init)=>{const r=await h.call(JSON.parse(init.body));if(r.status>=400)throw Object.assign(new Error(r.body.error),{status:r.status,body:r.body});return r.body;};
test('civil week across month/year uses full date identities, seven Mon–Sun columns and stable tied lessons',()=>{
 const row={class_id:'c',class_name:'Class',student_id:'s',student_name:'Student',start_time:'10:00',end_time:'11:00',status:'PRESENT',session_status:'CLOSED',lesson_status:'COMPLETED'};
 const rows=[{...row,session_id:'z',occurrence_id:'z',lesson_date:'2026-12-31'},{...row,session_id:'a',occurrence_id:'a',lesson_date:'2026-12-31',status:'ABSENT'},{...row,session_id:'j',lesson_date:'2027-01-01'},{...row,session_id:'future',lesson_date:'2027-01-02'}];
 const group=attendanceDateGrid(rows,'class','2026-12-28','2027-01-03','2027-01-01',[],[],true)[0];assert.deepEqual(group.days,['Mon 28','Tue 29','Wed 30','Thu 31','Fri 1','Sat 2','Sun 3']);assert.equal(group.rows[0].cells[3].marks.length,2);assert.equal(group.rows[0].cells[4].value,'P');assert.equal(group.rows[0].cells[5].value,'');assert.deepEqual(attendanceDateGrid(rows.toReversed(),'class','2026-12-28','2027-01-03','2027-01-01',[],[],true)[0],group);assert.equal(reportRangeLabel('2026-10-12','2026-10-18'),'12–18 Oct 2026');assert.equal(reportRangeLabel('2026-12-28','2027-01-03'),'28 Dec 2026 – 3 Jan 2027');
});
test('complete displayed name matching accepts mixed case, letters/digits/middle and literal punctuation',()=>{for(const q of ['qa','QA','01','61006 Student','Student 0'])assert.ok(reportNameMatches('QA E2E 20261006 Student 01',q));assert.ok(!reportNameMatches('QA E2E 20261006 Student 01','xyz'));assert.ok(reportNameMatches('[QA]','[qa]'));});
for(const type of ['class','student'])test(`${type}: actual weekly PDF/search filters only authorized entity blocks and preserves grid range`,async t=>{
 const h=fixture(t);h.sqlite.exec("UPDATE attendance_sessions SET status='CLOSED';UPDATE lesson_instances SET status='COMPLETED' WHERE id='qa-occurrence'");let rendered;const get=pdfRoute(h,h.teacher('bob'),(...args)=>{rendered=args;return makeReportPdf(...args);});
 const url=q=>new Request(`https://qa.test?type=${type}&id=all&start=2026-10-05&end=2026-10-11&layout=weekly&q=${encodeURIComponent(q)}`);
 let r=await get(url('qa'));assert.equal(r.status,200);assert.equal(rendered[2][0].headers.length,8);assert.deepEqual(rendered[2][0].headers.slice(1),['Mon 5','Tue 6','Wed 7','Thu 8','Fri 9','Sat 10','Sun 11']);assert.ok(rendered[2].some(section=>section.rows.length>0));
 r=await get(url(type==='class'?'Student':'Class'));assert.equal(r.status,200);assert.equal(rendered[2].length,0);
 r=await get(new Request(`https://qa.test?type=${type}&id=${type==='class'?'qa-class':'qa-student'}&start=2026-10-05&end=2026-10-11&layout=weekly`));assert.equal(r.status,200);
 const deny=pdfRoute(h,h.teacher('outsider'));assert.equal((await deny(new Request(`https://qa.test?type=${type}&id=${type==='class'?'qa-class':'qa-student'}&start=2026-10-05&end=2026-10-11&layout=weekly&q=QA`))).status,403);
 assert.equal((await get(new Request(`https://qa.test?type=${type}&start=2026-10-06&end=2026-10-12&layout=weekly`))).status,400);
});
for(const pg of [false,true])for(const mode of ['enrol','remove','archive','permanent'])test(`${pg?'PG':'SQLite'} ${mode}: absent new-protocol submission is authoritatively fenced; delayed original cannot write, new operation safely retries`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(5,mode!=='enrol'),run=newStudentBulkRun('qa-admin','qa',mode,ids,'qa-class'),b=run.batches[0],payload={operationId:b.operationId,studentIds:ids,mode,classId:'qa-class',compact:true,receiptVersion:1};
 const r=await h.call({...payload,action:mode==='permanent'?'student_removal_status':'student_bulk_status'});assert.equal(r.status,200);assert.ok(mode==='permanent'?r.body.outcome==='NOT_REMOVED':r.body.results.every(row=>row.status==='FAILED'));
 const late=await h.call({...payload,action:mode==='permanent'?'bulk_permanent_remove_students':'bulk_students'});assert.ok(mode==='permanent'?late.body.outcome==='NOT_REMOVED':late.body.results.every(row=>row.status==='FAILED'));
 assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,6);if(mode==='archive')assert.equal((await h.exec("SELECT COUNT(*) n FROM students WHERE status='ARCHIVED'")).results[0].n,0);
 const outcome=await runStudentBulk(request(h),newStudentBulkRun('qa-admin','qa',mode,ids,'qa-class'),{storage:store()});assert.equal(outcome.complete,true);
});
for(const pg of [false,true])test(`${pg?'PG':'SQLite'}: committed operation survives response loss and later reversal without replay or roster revival; mismatch and other actor denied`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(5),payload={action:'bulk_students',mode:'enrol',classId:'qa-class',studentIds:ids,operationId:operation(50),compact:true};
 assert.equal((await h.call(payload)).body.studentIds.length,5);await h.call({...payload,operationId:operation(51),mode:'remove'});
 const check=await h.call({...payload,action:'student_bulk_status'});assert.ok(check.body.results.every(row=>row.status==='SUCCEEDED'));assert.equal(check.body.supersededStudentIds.length,5);await h.call(payload);assert.equal((await h.exec("SELECT COUNT(*) n FROM enrolments WHERE status='ACTIVE'")).results[0].n,0);
 assert.equal((await h.call({...payload,studentIds:ids.slice(1)})).status,409);h.actor({id:'qa-teacher',role:'TEACHER',teacherId:'qa-teacher'});assert.equal((await h.call({...payload,action:'student_bulk_status'})).status,409);
});
for(const mode of ['enrol','remove','archive','permanent'])test(`${mode}: actual committed API result is resolved after more than three failed status rounds in the background, no duplicate mutation/confirmation`,async t=>{
 const h=await studentFixture(t),ids=await h.seed(5,mode!=='enrol'),api=request(h),storage=store();let writes=0,reads=0,notifications=0,resolve;const settled=new Promise(r=>resolve=r);
 const call=async(path,init)=>{const payload=JSON.parse(init.body);if(['bulk_students','bulk_permanent_remove_students'].includes(payload.action)){writes++;await api(path,init);throw new Error('Lost committed response');}reads++;if(reads<=6)throw new Error('Temporary status outage');return api(path,init);};
 let active=true;t.after(()=>active=false);const result=await runStudentBulk(call,newStudentBulkRun('qa-admin','qa',mode,ids,'qa-class'),{storage,background:true,backgroundDelay:10,active:()=>active,onConfirmed:r=>notifications+=r.studentIds.length,onSettled:r=>r.complete&&resolve(r)});assert.equal(result.complete,false);
 await Promise.race([settled,new Promise((_,reject)=>{const timeout=setTimeout(()=>reject(new Error('Background reconciliation did not complete')),4000);timeout.unref();})]);assert.equal(writes,1);assert.equal(notifications,5);assert.ok(reads>3);assert.equal(storage.getItem('brightpath:student-bulk-operation-v2:qa-admin'),null);assert.equal(retryStudentBulk(result.run).total,0);
});

for(const pg of [false,true])test(`${pg?'PG':'SQLite'}: accepted durable intent resumes through server waitUntil after the original page has left`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(5),op=operation(99),intent={version:1,mode:'enrol',classId:'qa-class',studentIds:[...ids].sort(),role:'MAIN_ADMIN',teacherId:null,state:'REGISTERED'};
 await h.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)VALUES(?,'qa-admin','STUDENT_BULK_OPERATION','STUDENT_BATCH',?,?)",[`student-bulk:${op}`,op,JSON.stringify(intent)]);
 const payload={action:'student_bulk_status',mode:'enrol',classId:'qa-class',studentIds:ids,operationId:op,compact:true,receiptVersion:1};
 const pending=await h.call(payload);assert.ok(pending.body.results.every(row=>row.status==='UNCONFIRMED'));await Promise.all(h.backgroundTasks);const complete=await h.call(payload);assert.ok(complete.body.results.every(row=>row.status==='SUCCEEDED'));assert.equal((await h.exec("SELECT COUNT(*) n FROM enrolments WHERE status='ACTIVE'")).results[0].n,5);
});

test('a newer journal cancels old background verification and prevents an old result from replacing the new operation',async t=>{
 const h=await studentFixture(t),ids=await h.seed(5),api=request(h),storage=store(),original=newStudentBulkRun('qa-admin','qa','archive',ids);let writes=0,checks=0,notifications=0;
 const call=async(path,init)=>{const payload=JSON.parse(init.body);if(payload.action==='bulk_students'){writes++;await api(path,init);throw new Error('Lost response');}checks++;throw new Error('Read temporarily unavailable');};
 let active=true;t.after(()=>active=false);const outcome=await runStudentBulk(call,original,{storage,background:true,backgroundDelay:50,active:()=>active,onConfirmed:()=>notifications++});assert.equal(outcome.complete,false);
 const authoritative=await h.call({action:'student_bulk_status',mode:'archive',studentIds:ids,operationId:original.batches[0].operationId,receiptVersion:1});assert.ok(authoritative.body.results.every(row=>row.status==='SUCCEEDED'));
 const newer=newStudentBulkRun('qa-admin','qa','archive',['qa-retained']);storage.setItem('brightpath:student-bulk-operation-v2:qa-admin',JSON.stringify(newer));const oldChecks=checks;await new Promise(resolve=>setTimeout(resolve,120));assert.equal(checks,oldChecks);assert.equal(writes,1);assert.equal(notifications,0);assert.equal(JSON.parse(storage.getItem('brightpath:student-bulk-operation-v2:qa-admin')).runId,newer.runId);
 await assert.rejects(runStudentBulk(call,original,{storage,checkOnly:true}),error=>error.superseded===true);
});
test('legacy mixed outcomes retain frozen verification identities while retry counts/notifications deduplicate identities and exclude success',async()=>{
 const original=newStudentBulkRun('qa','qa','enrol',['a','b','c'],'class');delete original.receiptVersion;original.batches[0].state='unconfirmed';original.batches[0].results=[{studentId:'a',status:'SUCCEEDED',reason:''},{studentId:'b',status:'FAILED',reason:'Not completed'},{studentId:'c',status:'UNCONFIRMED',reason:'Pending'}];original.batches[0].notifiedStudentIds=['a'];
 const retry=retryStudentBulk(original);assert.equal(retry.total,2);assert.deepEqual(new Set(retry.targetStudentIds),new Set(['b','c']));assert.deepEqual(retry.batches[0].studentIds,['a','b','c']);const submitted=[],notifications=[],progress=[];
 const outcome=await runStudentBulk(async(path,init)=>{const payload=JSON.parse(init.body);if(payload.action==='bulk_students')submitted.push(payload.studentIds);return {results:payload.studentIds.map(studentId=>({studentId,status:'SUCCEEDED',reason:''})),studentIds:payload.studentIds};},retry,{onConfirmed:r=>notifications.push(...r.studentIds),onProgress:r=>progress.push(r)});
 assert.equal(outcome.complete,true);assert.equal(outcome.results.length,2);assert.deepEqual(submitted,[['b']]);assert.deepEqual(notifications.sort(),['b','c']);assert.ok(progress.every(row=>row.completed<=2));assert.equal(retryStudentBulk(outcome.run).total,0);
});
for(const pg of [false,true])for(const role of ['MAIN_ADMIN','TEACHER'])test(`${pg?'PG':'SQLite'} ${role}: homonymous Students remain distinct through all four operations; other identity/history remain`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(3,true);await h.exec("UPDATE students SET english_full_name='Shared Student name'");if(role==='TEACHER')h.actor({id:'qa-teacher',role:'TEACHER',teacherId:'qa-teacher'});
 const selected=ids.slice(0,2),account=role==='MAIN_ADMIN'?'qa-admin':'qa-teacher';
 for(const mode of ['remove','enrol','archive','permanent']){const outcome=await runStudentBulk(request(h),newStudentBulkRun(account,'qa',mode,selected,'qa-class'));assert.equal(outcome.complete,true);assert.equal(new Set(outcome.results.map(row=>row.studentId)).size,2);assert.equal(outcome.results.length,2);if(mode!=='permanent')assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,4);}
 assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,2);assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,2);assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,2);assert.equal((await h.exec('SELECT status FROM students WHERE id=?',[ids[2]])).results[0].status,'ACTIVE');
});

for(const mode of ['enrol','remove','archive','permanent'])test(`${mode}: leaving the authenticated context never turns its committed outcome into a failed retry; original context resumes read-only`,async t=>{
 const h=await studentFixture(t),ids=await h.seed(1,mode!=='enrol'),api=request(h),storage=store(),run=newStudentBulkRun('qa-admin','qa',mode,ids,'qa-class');let active=true,writes=0,checks=0,notifications=0;
 const changing=async(path,init)=>{const payload=JSON.parse(init.body);if(['bulk_students','bulk_permanent_remove_students'].includes(payload.action))writes++;else checks++;const result=await api(path,init);active=false;h.actor({id:'qa-teacher',role:'TEACHER',teacherId:'qa-teacher'});return result;};
 await assert.rejects(runStudentBulk(changing,run,{storage,active:()=>active,onConfirmed:()=>notifications++}),error=>error.superseded===true);assert.equal(writes,1);assert.equal(checks,0);assert.equal(notifications,0);const saved=JSON.parse(storage.getItem('brightpath:student-bulk-operation-v2:qa-admin'));assert.equal(saved.batches[0].state,'running');assert.equal(saved.batches[0].results.length,0);
 active=true;h.actor({id:'qa-admin',role:'MAIN_ADMIN',teacherId:null});const resolved=await runStudentBulk(api,saved,{storage,active:()=>active,checkOnly:true,onConfirmed:()=>notifications++});assert.equal(resolved.complete,true);assert.equal(notifications,1);assert.equal(writes,1);
});

test('Permanent Remove status authorization failure cannot be treated as proof that the original committed removal failed',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1,true),api=request(h),storage=store(),run=newStudentBulkRun('qa-admin','qa','permanent',ids);let mutations=0;
 const call=async(path,init)=>{const payload=JSON.parse(init.body);if(payload.action==='bulk_permanent_remove_students'){mutations++;await api(path,init);h.actor({id:'qa-admin',role:'SECOND_ADMIN'});throw new Error('Lost committed response while authority changed');}return api(path,init);};
 const unknown=await runStudentBulk(call,run,{storage});assert.equal(unknown.results[0].status,'UNCONFIRMED');assert.equal(mutations,1);assert.equal(retryStudentBulk(unknown.run).batches[0].operationId,run.batches[0].operationId);assert.ok(!unknown.results.some(row=>row.status==='FAILED'));
 h.actor({id:'qa-admin',role:'MAIN_ADMIN',teacherId:null});assert.equal((await runStudentBulk(call,run,{storage,checkOnly:true})).complete,true);assert.equal(mutations,1);assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,1);
});

test('older Enrol failure flags and a later Archive do not prove original failure or authorize replay without a receipt',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1);await h.call({action:'bulk_students',mode:'enrol',classId:'qa-class',studentIds:ids});await h.call({action:'bulk_students',mode:'archive',studentIds:ids});
 const legacy=newStudentBulkRun('qa-admin','qa','enrol',ids,'qa-class');delete legacy.receiptVersion;legacy.batches[0].state='failed';legacy.batches[0].results=ids.map(studentId=>({studentId,status:'FAILED',reason:'Old verification error'}));const storage=store();storage.setItem('brightpath:student-bulk-operation-v2:qa-admin',JSON.stringify(legacy));
 let mutations=0;const api=request(h);const outcome=await runStudentBulk(async(path,init)=>{if(JSON.parse(init.body).action==='bulk_students')mutations++;return api(path,init);},legacy,{storage,checkOnly:true});assert.equal(outcome.results[0].status,'UNCONFIRMED');assert.equal(mutations,0);const retry=retryStudentBulk(outcome.run);assert.equal(retry.batches.length,1);assert.equal(retry.batches[0].operationId,legacy.batches[0].operationId);assert.equal(retry.batches[0].receiptVersion,0);assert.equal((await h.exec('SELECT status FROM students WHERE id=?',ids)).results[0].status,'ARCHIVED');
});

test('a stale pending browser snapshot queries the accepted server intent instead of declaring an in-flight batch unsubmitted',async t=>{
 const h=await studentFixture(t),ids=await h.seed(5),run=newStudentBulkRun('qa-admin','qa','enrol',ids,'qa-class'),batch=run.batches[0],storage=store();storage.setItem('brightpath:student-bulk-operation-v2:qa-admin',JSON.stringify(run));let release,entered;const waiting=new Promise(r=>release=r),started=new Promise(r=>entered=r);h.before(async()=>{entered();await waiting;});
 const original=h.call({action:'bulk_students',mode:'enrol',classId:'qa-class',studentIds:ids,operationId:batch.operationId,receiptVersion:1,compact:true});await started;
 let writes=0,checks=0;const api=request(h);const outcome=await runStudentBulk(async(path,init)=>{if(JSON.parse(init.body).action==='bulk_students')writes++;else checks++;return api(path,init);},run,{storage,checkOnly:true});assert.equal(outcome.complete,true);assert.equal(writes,0);assert.ok(checks>0);release();assert.equal((await original).body.results[0].status,'SUCCEEDED');await Promise.all(h.backgroundTasks);assert.equal((await h.exec('SELECT COUNT(*) n FROM enrolments')).results[0].n,5);assert.equal((await h.exec("SELECT COUNT(*) n FROM audit_logs WHERE action='STUDENT_BULK_OPERATION'")).results[0].n,1);
});
test('an actually unaccepted pending batch is failed only by the server fence, never just by a browser flag',async t=>{
 const h=await studentFixture(t),ids=await h.seed(1),run=newStudentBulkRun('qa-admin','qa','archive',ids),storage=store();storage.setItem('brightpath:student-bulk-operation-v2:qa-admin',JSON.stringify(run));const actions=[],api=request(h);const result=await runStudentBulk(async(path,init)=>{actions.push(JSON.parse(init.body).action);return api(path,init);},run,{storage,checkOnly:true});assert.deepEqual(actions,['student_bulk_status']);assert.equal(result.results[0].status,'FAILED');assert.match(result.results[0].reason,/safely fenced/);assert.equal((await h.exec('SELECT status FROM students WHERE id=?',ids)).results[0].status,'ACTIVE');
});
