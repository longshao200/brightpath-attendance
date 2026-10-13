import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture,operation} from './support/student-removal-runtime.mjs';
import {newStudentBulkRun,runStudentBulk,savedStudentBulkRun,savedPermanentRemovalRun,STUDENT_BULK_PENDING_KEY,STUDENT_REMOVAL_DIAGNOSIS_KEY} from '../lib/student-bulk-client.mjs';
const start='2026-10-13T04:00:00Z',later='2026-10-13T06:00:00Z';
const storage=()=>{const rows=new Map();return{getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};};
function pending(){const run=newStudentBulkRun('qa-admin','students:active','permanent',['synthetic-a','synthetic-b']);run.startedAt=start;run.batches[0].state='unconfirmed';run.batches[0].results=run.batches[0].studentIds.map(studentId=>({studentId,status:'UNCONFIRMED',reason:'Original response lost'}));return run;}
function response(run,extra={}){return{ok:true,operationId:run.batches[0].operationId,accountId:run.accountId,outcome:'SUPERSEDED',completedOperationId:operation(99),receiptCreatedAt:later,coveredStudentIds:[...run.batches[0].studentIds],...extra};}
for(const [name,extra] of [['exact coverage',{}],['partial overlap',{coveredStudentIds:['synthetic-a']}],['different account',{accountId:'qa-teacher'}],['newer failure',{outcome:'FAILED'}],['newer uncertainty',{outcome:'UNCONFIRMED'}],['duplicate coverage',{coveredStudentIds:['synthetic-a','synthetic-a']}],['unmatched identities',{coveredStudentIds:['synthetic-a','synthetic-c']}]])test(`client: ${name}`,async()=>{
 const run=pending(),original=structuredClone(run),saved=storage(),calls=[],confirmed=[];
 saved.setItem(`${STUDENT_BULK_PENDING_KEY}:${run.accountId}`,JSON.stringify(run));
 const request=async(_,init)=>{const body=JSON.parse(init.body);calls.push(body.action);assert.ok(!body.action.startsWith('bulk_'));return body.action==='student_removal_supersession_status'?response(run,extra):{ok:true,operationId:body.operationId,outcome:'UNCONFIRMED',presentStudentIds:[]};};
 const result=await runStudentBulk(request,run,{storage:saved,checkOnly:true,onConfirmed:r=>confirmed.push(r)});
 assert.deepEqual(confirmed,[]);assert.equal(result.complete,name==='exact coverage');
 if(result.complete){assert.deepEqual(calls,['student_removal_supersession_status']);assert.ok(result.results.every(r=>r.status==='SUPERSEDED'));assert.deepEqual(run.batches[0].results,original.batches[0].results);assert.equal(savedPermanentRemovalRun(saved,run.accountId),null);const archived=savedStudentBulkRun(saved,run.accountId,run.scope);assert.deepEqual(archived.diagnosticOriginalRun,original);assert.equal(archived.batches[0].state,'superseded');await runStudentBulk(request,archived,{storage:saved,checkOnly:true});assert.deepEqual(calls,['student_removal_supersession_status']);}
 else{assert.ok(result.results.every(r=>r.status==='UNCONFIRMED'));assert.ok(calls.includes('student_removal_status'));assert.equal(run.batches[0].state,'unconfirmed');assert.equal(saved.getItem(`${STUDENT_REMOVAL_DIAGNOSIS_KEY}:latest:${run.accountId}`),null);}
});
test('diagnostic storage failure keeps old verification pending',async()=>{
 const run=pending(),saved=storage(),set=saved.setItem;saved.setItem=(k,v)=>{if(k.startsWith(STUDENT_REMOVAL_DIAGNOSIS_KEY))throw new Error('quota');set(k,v);};
 const r=await runStudentBulk(async(_,init)=>JSON.parse(init.body).action==='student_removal_supersession_status'?response(run):{ok:true,outcome:'UNCONFIRMED',presentStudentIds:[]},{...run},{storage:saved,checkOnly:true});assert.equal(r.complete,false);assert.equal(r.run.batches[0].state,'unconfirmed');
});
for(const postgres of [false,true])test(`${postgres?'PGlite':'SQLite'}: real read-only API requires same actor, later completed receipt and full coverage`,async t=>{
 const h=await studentFixture(t,postgres),old=operation(80),ids=['synthetic-a','synthetic-b'];
 const query=()=>h.call({action:'student_removal_supersession_status',operationId:old,studentIds:ids,observedAt:start,receiptVersion:1});
 assert.equal((await query()).body.outcome,'UNCONFIRMED');
 const add=async(n,account,selection,completed,createdAt)=>h.exec('INSERT INTO student_removal_operations(id,requested_by_account_id,student_ids,student_count,validated_count,completed,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?)',[operation(n),account,JSON.stringify(selection),selection.length,selection.length,completed,'2027-01-01',createdAt]);
 await add(81,'qa-admin',[ids[0]],1,later);await add(82,'qa-teacher',ids,1,later);await add(83,'qa-admin',ids,0,later);await add(84,'qa-admin',ids,1,'2026-10-13T02:00:00Z');
 assert.equal((await query()).body.outcome,'UNCONFIRMED');await add(85,'qa-admin',ids,1,later);
 const before=await h.exec('SELECT id,student_ids,completed FROM student_removal_operations ORDER BY id'),audits=await h.exec('SELECT COUNT(*) n FROM audit_logs'),snapshots=await h.exec('SELECT COUNT(*) n FROM recovery_snapshots');
 const r=await query();assert.equal(r.status,200);assert.equal(r.body.outcome,'SUPERSEDED');assert.equal(r.body.accountId,'qa-admin');assert.equal(r.body.completedOperationId,operation(85));assert.deepEqual(r.body.coveredStudentIds,ids);
 assert.deepEqual(await h.exec('SELECT id,student_ids,completed FROM student_removal_operations ORDER BY id'),before);assert.deepEqual(await h.exec('SELECT COUNT(*) n FROM audit_logs'),audits);assert.deepEqual(await h.exec('SELECT COUNT(*) n FROM recovery_snapshots'),snapshots);
 assert.equal(h.stats().transaction_batches,0);
 assert.equal((await h.call({action:'student_removal_supersession_status',operationId:old,studentIds:ids})).body.outcome,'UNCONFIRMED');
 await add(80,'qa-teacher',ids,0,start);assert.equal((await query()).status,409);
 h.actor({id:'qa-teacher',role:'TEACHER',teacherId:'qa-teacher'});const ownTeacher=await query();assert.equal(ownTeacher.body.completedOperationId,operation(82));assert.equal(ownTeacher.body.accountId,'qa-teacher');h.actor({id:'qa-admin',role:'MAIN_ADMIN'});
 await h.exec('UPDATE student_removal_operations SET requested_by_account_id=?,created_at=? WHERE id=?',['qa-admin','2026-10-13T08:00:00Z',old]);assert.equal((await query()).body.outcome,'UNCONFIRMED');
});

test('25 identities are superseded once, background polling stops and a reload only shows the preserved diagnosis',async()=>{
 const run=pending(),saved=storage(),actions=[];run.batches[0].studentIds=Array.from({length:25},(_,i)=>`synthetic-${i}`);run.targetStudentIds=[...run.batches[0].studentIds];run.total=25;run.batches[0].results=run.batches[0].studentIds.map(studentId=>({studentId,status:'UNCONFIRMED',reason:'Pending'}));
 run.studentNames=Object.fromEntries(run.targetStudentIds.map(id=>[id,'Same synthetic name']));
 const request=async(_,init)=>{const p=JSON.parse(init.body);actions.push(p.action);return response(run);};
 const result=await runStudentBulk(request,run,{storage:saved,checkOnly:true,background:true,backgroundDelay:5});assert.equal(result.complete,true);await new Promise(resolve=>setTimeout(resolve,25));assert.deepEqual(actions,['student_removal_supersession_status']);
 const reload=savedStudentBulkRun(saved,run.accountId,run.scope);assert.equal(reload.total,25);assert.ok(reload.diagnosticOriginalRun.batches[0].results.every(row=>row.status==='UNCONFIRMED'));await runStudentBulk(request,reload,{storage:saved,checkOnly:true,background:true,backgroundDelay:5});assert.deepEqual(actions,['student_removal_supersession_status']);
});
