import {compareStudentsByEnglishName} from "../lib/student-order.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dismissHistoricalRemovalNotice,historicalRemovalNoticeDismissed} from '../lib/historical-removal-notice.mjs';
import {component,elements,hooks,primitives,text} from './support/component-runtime.mjs';
import {studentBulkVerificationBlocked,savedStudentBulkHistory,studentBulkRunResults,studentBulkDisplayName,newStudentBulkRun,retryStudentBulk,savedStudentBulkRun,runStudentBulk,applyStudentBatch,STUDENT_BULK_PENDING_KEY} from '../lib/student-bulk-client.mjs';
const source=readFileSync(new URL('../components/student-bulk-list.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const flush=()=>new Promise(r=>setImmediate(r));
const profiles=Array.from({length:63},(_,i)=>({id:`student-${i}`,english_full_name:`Student ${i}`,status:'ACTIVE'}));
function harness(execute,scope='qa',options={}){
 const state=hooks(),render=component(source,{...primitives(source),...state,compareStudentsByEnglishName,localStorage:options.storage,dismissHistoricalRemovalNotice,historicalRemovalNoticeDismissed,studentBulkVerificationBlocked,savedStudentBulkHistory,studentBulkRunResults,studentBulkDisplayName,newStudentBulkRun,retryStudentBulk,savedStudentBulkRun,STUDENT_BULK_PENDING_KEY},'StudentBulkList');
 const draw=()=>{state.reset();return render({students:profiles,accountId:'qa',scope,classes:[{id:'class',name:'QA Class'}],onExecute:execute,...options});};
 const find=(type,match)=>elements(draw()).find(row=>row.type===type&&match(row.props));
 return{draw,find,state};
}
test('actual list selects across pages, unselects only current page, clears filters, hides empty toolbar and resets Class selection',()=>{
 const h=harness(async()=>{});
 assert.equal(elements(h.draw()).filter(r=>r.props.role==='toolbar').length,0);
 h.find('Checkbox',p=>p['aria-label']==='Select Students on this page').props.onCheckedChange(true);
 h.find('Button',p=>text({props:p})==='Next').props.onClick();
 h.find('Checkbox',p=>p['aria-label']==='Select Students on this page').props.onCheckedChange(true);
 assert.equal(h.state.values[2].length,50);
 h.find('Checkbox',p=>p['aria-label']==='Select Students on this page').props.onCheckedChange(false);assert.equal(h.state.values[2].length,25);
 h.find('Input',()=>true).props.onChange({target:{value:'Student 5'}});assert.deepEqual(h.state.values[2],[]);assert.equal(elements(h.draw()).filter(r=>r.props.role==='toolbar').length,0);
 const newClass=harness(async()=>{},'class:other');assert.deepEqual(newClass.state.values[2]??[],[]);
});
test('actual four confirmations paint busy immediately, guard duplicate click, display confirmed progress and close automatically without result UI',async()=>{
 for(const mode of ['enrol','remove','archive','permanent']){
  const wait=deferred();let calls=0,options,submittedRun;
  const h=harness(async(run,callbacks)=>{calls++;options=callbacks;submittedRun=run;return wait.promise;});
  h.find('Checkbox',p=>p['aria-label']==='Select Students on this page').props.onCheckedChange(true);
  const label={enrol:'Enrol to Class',remove:'Remove from Class',archive:'Archive',permanent:'Permanent Remove'}[mode];
  h.find('Button',p=>text({props:p})===label).props.onClick();
  if(['enrol','remove'].includes(mode))h.find('Select',()=>true).props.onValueChange('class');
  const button=elements(h.draw()).filter(r=>r.type==='Button'&&text(r)===label).at(-1);const start=performance.now();button.props.onClick();button.props.onClick();
  assert.equal(calls,1);assert.ok(elements(h.draw()).some(r=>r.props.role==='status'&&text(r).includes('Processing')));assert.ok(performance.now()-start<100);
  options.onProgress({completed:12,total:25,results:[]});assert.ok(elements(h.draw()).some(r=>r.props.role==='status'&&r.props.children.includes(12)));
  options.onConfirmed({studentIds:profiles.slice(0,25).map(s=>s.id)},{});wait.resolve({complete:true,results:[],run:submittedRun});await flush();
  assert.equal(elements(h.draw()).filter(r=>r.type==='AlertDialog').length,0);assert.equal(elements(h.draw()).filter(r=>r.props.role==='toolbar').length,0);assert.doesNotMatch(text(h.draw()),/Check result|previous result|previous request/);
 }
});
test('two controlled workers report real batch progress; partial failure retry selection excludes confirmed Students',async()=>{
 const pending=[],confirmed=[],progress=[];let active=0,max=0;
 const run=newStudentBulkRun('qa','qa','enrol',profiles.map(s=>s.id),'class');
 const promise=runStudentBulk(async(path,init)=>{const body=JSON.parse(init.body),wait=deferred();pending.push({body,wait});max=Math.max(max,++active);try{return await wait.promise;}finally{active--;}},run,{onProgress:p=>progress.push(p.completed),onConfirmed:r=>confirmed.push(...r.studentIds)});
 await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,2);assert.equal(max,2);
 pending[0].wait.resolve({results:pending[0].body.studentIds.map(studentId=>({studentId,status:'SUCCEEDED',reason:''})),studentIds:pending[0].body.studentIds});await flush();assert.ok(progress.includes(32));
 pending[1].wait.resolve({results:pending[1].body.studentIds.map((studentId,i)=>({studentId,status:i===0?'FAILED':'SUCCEEDED',reason:i===0?'Archived':''})),studentIds:pending[1].body.studentIds.slice(1)});
 const outcome=await promise;assert.equal(confirmed.length,62);assert.equal(outcome.complete,false);const retry=retryStudentBulk(run);assert.equal(retry.total,1);assert.deepEqual(retry.batches[0].studentIds,[pending[1].body.studentIds[0]]);
});
test('Archive preserves CLOSED Attendance; Remove affects exact Class; confirmed permanent patch cannot revive students or duplicate counts',()=>{
 const data={students:[{id:'a',status:'ACTIVE',active_enrolment_count:2},{id:'b',status:'ACTIVE'}],classes:[{id:'one',name:'One'},{id:'two',name:'Two'}],removedClasses:[],classStudents:[{student_id:'a',class_id:'one',enrolment_status:'ACTIVE',student_status:'ACTIVE'},{student_id:'a',class_id:'two',enrolment_status:'ACTIVE',student_status:'ACTIVE'},{student_id:'b',class_id:'one',enrolment_status:'ACTIVE',student_status:'ACTIVE'}],historyRecords:[{student_id:'a',session_id:'closed',status:'PRESENT'}],history:[{id:'closed',class_id:'one',status:'CLOSED',total_count:1,present_count:1,roster:[{student_id:'a'}]}],sessions:[],attendanceLessons:[],summary:{students:2}};
 const remove=applyStudentBatch(data,{studentIds:['a']},{mode:'remove',classId:'one'});assert.equal(remove.classStudents.length,2);assert.equal(remove.historyRecords.length,1);assert.equal(remove.students.length,2);
 const archive=applyStudentBatch(data,{studentIds:['a']},{mode:'archive'});assert.equal(archive.students[0].status,'ARCHIVED');assert.equal(archive.classStudents.length,1);assert.equal(archive.history[0].roster.length,1);
 const deleted=applyStudentBatch(data,{studentIds:['a']},{mode:'permanent'});assert.equal(deleted.students.length,1);assert.equal(deleted.history[0].total_count,0);assert.equal(deleted.historyRecords.length,0);assert.equal(applyStudentBatch(deleted,{studentIds:['a']},{mode:'permanent'}).summary.students,1);
});
test('a delayed Enrol reply cannot revive a Student after a newer authoritative Archive',async()=>{
 const {studentBulkAuthorityRequest}=await import('../lib/student-bulk-client.mjs');
 let version=0;const old=deferred(),actions=[],confirmed=[];
 const request=studentBulkAuthorityRequest(async(path,init)=>{
  const body=JSON.parse(init.body);actions.push(body.action);
  if(body.action==='bulk_students')return old.promise;
  return{results:[{studentId:'a',status:'FAILED',reason:'Student is archived.'}],studentIds:[]};
 },()=>version);
 const run=newStudentBulkRun('qa','qa','enrol',['a'],'class');const resultPromise=runStudentBulk(request,run,{onConfirmed:r=>confirmed.push(r)});
 await new Promise(r=>setTimeout(r,5));version++;
 old.resolve({studentIds:['a'],results:[{studentId:'a',status:'SUCCEEDED',reason:''}]});
 const result=await resultPromise;assert.equal(result.complete,true);assert.deepEqual(confirmed,[]);assert.deepEqual(actions,['bulk_students','student_bulk_status']);assert.match(result.results[0].reason,/newer Student change/);assert.equal(retryStudentBulk(result.run).total,0);
});
test('a delayed permanent reply is reconciled with a newer Restore instead of hiding/deleting the recovered identity',async()=>{
 const {studentBulkAuthorityRequest}=await import('../lib/student-bulk-client.mjs');
 let version=0;const old=deferred(),actions=[],confirmed=[];const run=newStudentBulkRun('qa','qa','permanent',['a']);
 const request=studentBulkAuthorityRequest(async(path,init)=>{
  const body=JSON.parse(init.body);actions.push(body.action);
  if(body.action==='bulk_permanent_remove_students')return old.promise;
  return{operationId:run.batches[0].operationId,outcome:'COMPLETED',studentsPermanentlyRemoved:true,studentIds:[],restoredStudentIds:['a']};
 },()=>version);
 const resultPromise=runStudentBulk(request,run,{onConfirmed:r=>confirmed.push(r)});await new Promise(r=>setTimeout(r,5));version++;
 old.resolve({operationId:run.batches[0].operationId,outcome:'COMPLETED',studentsPermanentlyRemoved:true,studentIds:['a']});
 const result=await resultPromise;assert.equal(result.complete,true);assert.deepEqual(confirmed,[]);assert.deepEqual(actions,['bulk_permanent_remove_students','student_removal_status']);assert.match(result.results[0].reason,/recovered/i);assert.equal(retryStudentBulk(result.run).total,0);
});

test('partial retry summary uses unique authoritative outcome counts instead of full older verification selections',async()=>{
 const run={accountId:'qa',scope:'qa',mode:'archive',classId:'',total:2,targetStudentIds:['student-0','student-1'],batches:[{state:'failed',studentIds:['student-0','student-1','old-success'],results:[{studentId:'old-success',status:'SUCCEEDED',reason:''},{studentId:'student-1',status:'SUCCEEDED',reason:''},{studentId:'student-0',status:'FAILED',reason:'Blocked'}]},{state:'failed',studentIds:['student-0'],results:[{studentId:'student-0',status:'FAILED',reason:'Blocked'}]}]};
 const h=harness(async()=>({run,complete:false,results:[{studentId:'student-1',status:'SUCCEEDED',reason:''},{studentId:'student-0',status:'FAILED',reason:'Blocked'}]}));h.find('Checkbox',p=>p['aria-label']==='Select Students on this page').props.onCheckedChange(true);h.find('Button',p=>text({props:p})==='Archive').props.onClick();elements(h.draw()).filter(row=>row.type==='Button'&&text(row)==='Archive').at(-1).props.onClick();await flush();const alert=elements(h.draw()).find(row=>row.props.role==='alert'&&row.type==='div');assert.deepEqual(elements(alert).find(row=>row.type==='p').props.children.filter(value=>typeof value==='number'),[1,1,0]);assert.equal(elements(alert).filter(row=>row.type==='details').length,1);assert.equal(elements(alert).filter(row=>row.type==='li').length,1);
});

test('actual pending reason UI uses journal names across roster disappearance; legacy missing name never renders internal identity',()=>{
 const id='00000000-0000-4000-8000-000000000024',run=newStudentBulkRun('qa','qa','permanent',[id,'other']);run.studentNames={[id]:'SYNTHETIC Readable Student'};run.batches[0].state='unconfirmed';
 const h=harness(async()=>{},'qa',{students:[]});h.draw();h.state.values[8]=[{studentId:id,status:'UNCONFIRMED',reason:'Pending'},{studentId:'other',status:'UNCONFIRMED',reason:'Pending'}];h.state.values[10]=run;
 const rendered=text(h.draw());assert.match(rendered,/SYNTHETIC Readable Student/);assert.match(rendered,/Student name unavailable/);assert.ok(!rendered.includes(id));assert.ok(!rendered.includes('other:'));
});

test('actual notice replaces pending counts with superseded feedback without claiming original success',async()=>{
 const wait=deferred();let callbacks,run;
 const h=harness(async(r,c)=>{run=r;callbacks=c;return wait.promise;});
 h.find('Checkbox',p=>p['aria-label']==='Select Students on this page').props.onCheckedChange(true);
 h.find('Button',p=>text({props:p})==='Permanent Remove').props.onClick();
 elements(h.draw()).filter(row=>row.type==='Button'&&text(row)==='Permanent Remove').at(-1).props.onClick();
 const pending=run.batches[0].studentIds.map(studentId=>({studentId,status:'UNCONFIRMED',reason:'Pending'}));run.batches[0].state='unconfirmed';run.batches[0].results=pending;
 callbacks.onSettled({run,results:pending,complete:false});assert.match(text(h.draw()),/pending verification/);
 run.batches[0].state='superseded';const results=pending.map(row=>({...row,status:'SUPERSEDED'}));
 const outcome={run,results,complete:true};callbacks.onSettled(outcome);wait.resolve(outcome);await flush();
 const rendered=text(h.draw());assert.match(rendered,/superseded by a newer completed Permanent Remove/);assert.match(rendered,/original outcome remains unconfirmed/);assert.doesNotMatch(rendered,/pending verification\.|Automatic verification continues|Retry incomplete/);assert.equal(elements(h.draw()).filter(row=>row.props.role==='alert').length,0);
});

test('actual historical 63/25 notices show blocked UNCONFIRMED separately; new toolbar is enabled and Check result uses the original operations',async()=>{
 const checks=[];const h=harness(async(run,options)=>{checks.push({run,options});return {run,complete:false,results:studentBulkRunResults(run)};});
 h.draw();const history=[63,25].map((total,i)=>{const run=newStudentBulkRun('qa','qa','permanent',Array.from({length:total},(_,n)=>`history-${i}-${n}`));run.journalHistory=true;run.batches[0].state='unconfirmed';run.batches[0].verificationBlocked={code:'LEGACY_RECEIPT_MISSING',reason:'No receipt was found; investigation is required.'};run.batches[0].results=run.batches[0].studentIds.map(studentId=>({studentId,status:'UNCONFIRMED',reason:'No receipt'}));return run;});
 h.state.values[12]=history;let tree=h.draw();assert.match(text(tree),/Historical Permanent Remove/);assert.match(text(tree),/Verification is paused/);assert.match(text(tree),/UNCONFIRMED/);assert.doesNotMatch(text(tree),/Automatic verification continues/);
 const counts=elements(tree).filter(n=>n.type==='p'&&text(n).includes('pending verification')).map(n=>n.props.children.filter(v=>typeof v==='number'));assert.deepEqual(counts,[[0,0,63],[0,0,25]]);
 h.find('Checkbox',p=>p['aria-label']==='Select Students on this page').props.onCheckedChange(true);tree=h.draw();assert.equal(elements(tree).find(n=>n.type==='Button'&&text(n)==='Archive').props.disabled,false);
 const check=elements(tree).filter(n=>n.type==='Button'&&text(n)==='Check result');check[0].props.onClick();check[0].props.onClick();await flush();assert.equal(checks.length,1);assert.equal(checks[0].options.checkOnly,true);assert.equal(checks[0].run.batches[0].operationId,history[0].batches[0].operationId);assert.equal(h.state.values[12].length,2);
});

test('actual historical notice is filtered by account even if a stale component state survives an account change',()=>{
 const props={accountId:'qa'};const h=harness(async()=>{},'qa',props);h.draw();const run=newStudentBulkRun('qa','qa','permanent',['private-student']);run.journalHistory=true;run.batches[0].state='unconfirmed';run.batches[0].results=[{studentId:'private-student',status:'UNCONFIRMED',reason:'Private pending'}];h.state.values[12]=[run];assert.match(text(h.draw()),/Historical Permanent Remove/);props.accountId='other-account';assert.doesNotMatch(text(h.draw()),/Historical Permanent Remove|Private pending/);
});

test('actual × immediately dismisses one historical notice, persists after remount/login, and leaves Check result/new operations intact',async()=>{
 const entries=new Map(),storage={getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v)},options={storage},checks=[];
 const notices=['first','second'].map(operationId=>({accountId:'qa',scope:'qa',mode:'permanent',classId:'',total:1,journalHistory:true,batches:[{operationId,studentIds:[operationId],state:'unconfirmed',verificationBlocked:{code:'MISSING',reason:'Unknown'},results:[{studentId:operationId,status:'UNCONFIRMED',reason:'Unknown'}]}]}));
 const make=()=>{const h=harness(async(run,callbacks)=>{checks.push(callbacks.checkOnly);return {run,results:studentBulkRunResults(run),complete:false};},'qa',options);h.draw();h.state.values[12]=structuredClone(notices);return h;};
 const h=make();let tree=h.draw();const close=elements(tree).filter(n=>n.type==='Button'&&n.props['aria-label']==='Dismiss notification');assert.equal(close.length,2);assert.equal(close[0].props.title,'Dismiss notification');assert.equal(text(close[0]),'×');close[0].props.onClick();tree=h.draw();assert.equal(elements(tree).filter(n=>n.props['aria-label']==='Dismiss notification').length,1);assert.equal(checks.length,0);assert.equal(elements(tree).filter(n=>n.type==='AlertDialog').length,0);assert.equal(h.state.values[12][0].batches[0].results[0].status,'UNCONFIRMED');
 const reload=make();tree=reload.draw();assert.equal(elements(tree).filter(n=>n.props['aria-label']==='Dismiss notification').length,1);await elements(tree).find(n=>n.type==='Button'&&text(n)==='Check result').props.onClick();await flush();assert.deepEqual(checks,[true]);
 options.accountId='other-account';const foreign=make();assert.equal(elements(foreign.draw()).filter(n=>n.props['aria-label']==='Dismiss notification').length,0);options.accountId='qa';const login=make();assert.equal(elements(login.draw()).filter(n=>n.props['aria-label']==='Dismiss notification').length,1);
 const updated=structuredClone(notices[0]);updated.batches[0].state='done';updated.batches[0].results[0].status='SUCCEEDED';login.state.values[12]=[updated,notices[1]];assert.equal(elements(login.draw()).filter(n=>n.props['aria-label']==='Dismiss notification').length,2);
 const newOperation=structuredClone(notices[0]);newOperation.batches[0].operationId='new-operation';login.state.values[12]=[notices[0],newOperation];assert.equal(elements(login.draw()).filter(n=>n.props['aria-label']==='Dismiss notification').length,1);
});
