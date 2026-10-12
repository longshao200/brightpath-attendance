import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compile} from './support/route-runtime.mjs';
import {component,elements,hooks,primitives,text} from './support/component-runtime.mjs';
import {resolveStudentRemoval,applyStudentBulkRemoval,STUDENT_REMOVAL_PENDING_KEY} from '../lib/student-bulk-removal-client.mjs';
const page=readFileSync(new URL('../app/page.tsx',import.meta.url),'utf8');
const source=page.slice(page.indexOf('function BulkPermanentlyRemoveStudentsDialog'),page.indexOf('export default function Home'));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const flush=()=>new Promise(r=>setImmediate(r));
const response={ok:true,operationId:'qa-op',outcome:'COMPLETED',studentsPermanentlyRemoved:true,studentIds:['removed'],affectedClassIds:['shared'],rosters:[{class_id:'shared',student_id:'kept',enrolment_status:'ACTIVE',student_status:'ACTIVE'}],sessionCounts:[{id:'closed',class_id:'shared',total_count:1,present_count:1,roster_count:1}],activeStudentCount:1,attendanceRate:100};
const original=()=>({students:[{id:'removed',status:'ACTIVE'},{id:'kept',status:'ACTIVE'}],classes:[{id:'shared',student_count:2}],removedClasses:[],classStudents:[{class_id:'shared',student_id:'removed'},{class_id:'shared',student_id:'kept'}],historyRecords:[{student_id:'removed'},{student_id:'kept'}],sessions:[{id:'closed',roster:[{student_id:'removed'},{student_id:'kept'}]}],history:[{id:'closed',total_count:2,present_count:2}],attendanceLessons:[{session:{id:'closed',total_count:2}}],summary:{students:2,attendanceRate:50}});

test('actual Student confirmation synchronously guards repeated clicks, ends busy on failure and allows result checking',async()=>{
 const state=hooks(),wait=deferred();let calls=0,closed=0,checking=false;
 const render=component(source,{...primitives(source),...state},'BulkPermanentlyRemoveStudentsDialog');
 const draw=()=>{state.reset();return render({count:62,checking,submit:()=>{calls++;return wait.promise;},close:()=>closed++});};
 const button=()=>elements(draw()).find(x=>x.type==='Button');
 const click=button().props.onClick;click();click();assert.equal(calls,1);assert.equal(button().props.disabled,true);
 wait.reject(new Error('The transaction was rolled back; no Students were removed.'));await flush();assert.equal(button().props.disabled,false);assert.equal(closed,0);assert.match(text(draw()),/rolled back/);
 checking=true;assert.match(text(button()),/Check result/);assert.match(text(draw()),/does not send another deletion/);
});

test('timeout or lost response checks actual result before deciding; no mutation retry and no late-response override',async()=>{
 const late=deferred(),calls=[];
 const result=await resolveStudentRemoval(async(path,init)=>{const body=JSON.parse(init.body);calls.push(body.action);return body.action==='student_removal_status'?response:late.promise;},{action:'bulk_permanent_remove_students',operationId:'qa-op',studentIds:['removed']},{timeoutMs:5,statusTimeoutMs:20});
 assert.equal(result,response);assert.deepEqual(calls,['bulk_permanent_remove_students','student_removal_status']);late.resolve({outcome:'FAILED'});await flush();assert.equal(result.outcome,'COMPLETED');
});

test('unconfirmed status and failed reconciliation cannot trigger another deletion; known rollback displays definitive error',async()=>{
 const calls=[];const request=async(path,init)=>{const b=JSON.parse(init.body);calls.push(b.action);if(b.action==='bulk_permanent_remove_students')throw new Error('network');return{outcome:'UNCONFIRMED'};};
 await assert.rejects(resolveStudentRemoval(request,{action:'bulk_permanent_remove_students',studentIds:['removed'],operationId:'qa-op'}),error=>error.unconfirmed===true);
 await assert.rejects(resolveStudentRemoval(request,{studentIds:['removed'],operationId:'qa-op'},{checkOnly:true}),error=>error.unconfirmed===true);assert.deepEqual(calls,['bulk_permanent_remove_students','student_removal_status','student_removal_status']);
 const rollback=Object.assign(new Error('All changes rolled back'),{body:{outcome:'NOT_REMOVED'}});let count=0;
 await assert.rejects(resolveStudentRemoval(async()=>{count++;throw rollback;},{action:'bulk_permanent_remove_students'}),/rolled back/);assert.equal(count,1);
 await assert.rejects(resolveStudentRemoval(async()=>new Promise(()=>{}),{operationId:'qa-op'},{checkOnly:true,statusTimeoutMs:5}),error=>error.unconfirmed===true);
});

function homeHarness(api){
 let current=original(),selected=['removed'],active=current.sessions[0],history=current.history[0],selectedClass=current.classes[0],selectedStudent=current.students[0],editStudent=current.students[0],refreshCalls=0;
 const dataVersion={current:0},loadSequence={current:0},loadRequests={current:new Map()},notices=[];
 const deps={api,resolveStudentRemoval,applyStudentBulkRemoval,dataVersion,loadSequence,loadRequests,dashboardWeekStart:'2026-10-12',useCallback:fn=>fn,hasAuthenticated:{current:true},localStorage:{setItem(){}},APP_MUTATION_SIGNAL:'qa',
  showNotice:(...args)=>notices.push(args),setData:fn=>{current=typeof fn==='function'?fn(current):fn;},setSelectedStudentIds:fn=>{selected=typeof fn==='function'?fn(selected):fn;},setSelectedStudent:fn=>{selectedStudent=fn(selectedStudent);},setEditStudent:fn=>{editStudent=fn(editStudent);},setSelectedClass:fn=>{selectedClass=fn(selectedClass);},setActiveSession:fn=>{active=fn(active);},setHistorySession:fn=>{history=fn(history);},setSelectedTeacher(){},setUser(){},setSignInError(){},setBootstrapUnavailable(){},setLoading(){},ApiError:class extends Error{}};
 const loadSource=page.slice(page.indexOf('  const load = useCallback(async (version'),page.indexOf('  useEffect(',page.indexOf('  const load = useCallback(async (version')));
 const load=compile(loadSource,deps,'return load;');
 const postSource=page.slice(page.indexOf('  async function post(payload:'),page.indexOf('  async function openReportLesson('));
 const post=compile(postSource,{...deps,load:(...args)=>{refreshCalls++;return load(...args);}},'return post;');
 return{post,load,deps,state:()=>({current,selected,active,history,selectedClass,selectedStudent,editStudent,refreshCalls,notices})};
}
test('actual Home updates Student, selection, Class roster/count and History/Reports before blocked authoritative refresh; old GET cannot resurrect rows',async()=>{
 const old=deferred(),refresh=deferred();let gets=0;
 const h=homeHarness(async(path,init)=>init?.method==='POST'?response:++gets===1?old.promise:refresh.promise);
 const stale=h.load();const start=performance.now();await h.post({action:'bulk_permanent_remove_students',operationId:'qa-op',studentIds:['removed']});
 let state=h.state();assert.deepEqual(state.current.students.map(row=>row.id),['kept']);assert.deepEqual(state.selected,[]);assert.equal(state.selectedClass.student_count,1);assert.equal(state.current.classStudents.length,1);assert.equal(state.current.classStudents[0].enrolment_status,'ACTIVE');assert.equal(state.current.classStudents[0].student_status,'ACTIVE');assert.equal(state.history.total_count,1);assert.equal(state.active.roster.length,1);assert.equal(state.current.historyRecords.length,1);assert.equal(state.current.attendanceLessons[0].session.total_count,1);assert.equal(state.selectedStudent,null);assert.equal(state.editStudent,null);assert.equal(state.refreshCalls,1);
 old.resolve({...original(),user:{id:'qa'},teachers:[]});await stale;assert.equal(h.state().current.students.length,1);
 const refreshed={...applyStudentBulkRemoval(original(),response),user:{id:'qa'},teachers:[]};refresh.resolve(refreshed);await flush();assert.equal(h.state().current,refreshed);
 console.info('local_component_refresh_timing',{request_and_immediate_update_ms:Math.round(performance.now()-start),refresh_ms:'controlled deferred response; not staging'});
});

test('actual Home bulk handlers guard clicks before React render, persist pending before dispatch and clear busy on errors',async()=>{
 const source=page.slice(page.indexOf('  async function applyBulkStudents('),page.indexOf('  function clearHistoryFilters('));
 for(const mode of ['archive','enrol','remove','permanent']){
  const wait=deferred(),events=[];let requests=0,busy=false,pending=null,selection=['removed'];
  const deps={bulkStudentLock:{current:false},pendingStudentRemoval:null,selectedStudentIds:selection,user:{id:'qa'},crypto,STUDENT_REMOVAL_PENDING_KEY,
   sessionStorage:{setItem(key,value){events.push(['persist',JSON.parse(value)]);},removeItem(){events.push(['clear']);}},post:async payload=>{requests++;events.push(['dispatch',payload]);return wait.promise;},setBulkStudentBusy:v=>{busy=v;},setPendingStudentRemoval:v=>{pending=v;},setSelectedStudentIds:v=>{selection=v;},showNotice(){}};
  const handlers=compile(source,deps,'return {applyBulkStudents,permanentlyRemoveSelectedStudents};');
  const run=()=>mode==='permanent'?handlers.permanentlyRemoveSelectedStudents():handlers.applyBulkStudents(mode,'shared');
  const a=run(),b=run();assert.equal(requests,1);assert.equal(busy,true);if(mode==='permanent'){assert.equal(events[0][0],'persist');assert.equal(events[1][0],'dispatch');}
  wait.reject(Object.assign(new Error('Unknown result'),mode==='permanent'?{unconfirmed:true}:{}));await Promise.allSettled([a,b]);assert.equal(busy,false);assert.equal(deps.bulkStudentLock.current,false);if(mode==='permanent')assert.equal(pending.studentIds[0],'removed');assert.deepEqual(selection,['removed']);
 }
});

test('reload recovery effect offers checking the saved operation without submitting a deletion',async()=>{
 const start=page.indexOf('  useEffect(() => {\n    const accountId = user?.id;',page.indexOf('  function showNotice(')-1100);const source=page.slice(start,page.indexOf('  function showNotice(',start));
 const restored=[],pending={accountId:'qa',operationId:'qa-op',studentIds:['removed']};let timer;
 compile(source,{user:{id:'qa'},useEffect:fn=>fn(),window:{setTimeout:fn=>{timer=fn;return 1;},clearTimeout(){}},sessionStorage:{getItem:()=>JSON.stringify(pending)},STUDENT_REMOVAL_PENDING_KEY,setPendingStudentRemoval:v=>restored.push(v),setSelectedStudentIds:v=>restored.push(v),setBulkPermanentRemoveOpen:v=>restored.push(v),showNotice(){}},'');timer();assert.deepEqual(restored,[pending,['removed'],true]);
});

test('actual Enrol/Remove dialog does not close from a second click before the first request finishes',async()=>{
 const start=page.indexOf('function BulkStudentsDialog('),source=page.slice(start,page.indexOf('function BulkPermanentlyRemoveStudentsDialog',start));
 for(const mode of ['enrol','remove']){
  const state=hooks(),wait=deferred();let calls=0,closed=0;
  const render=component(source,{...primitives(source),...state},'BulkStudentsDialog');const draw=()=>{state.reset();return render({mode,count:62,classes:[{id:'shared',name:'Shared'}],submit:()=>{calls++;return wait.promise;},close:()=>closed++});};
  elements(draw()).find(row=>row.type==='Select').props.onValueChange('shared');const click=elements(draw()).find(row=>row.type==='Button'&&row.props.variant!=='outline').props.onClick;click();click();assert.equal(calls,1);assert.equal(closed,0);wait.resolve();await flush();assert.equal(closed,1);
 }
});

test('a stale POST operation response or incomplete success body is reconciled rather than presented as success',async()=>{
 for(const oldResponse of [{...response,operationId:'old-op'},{ok:true}]){
  const actions=[];const result=await resolveStudentRemoval(async(path,init)=>{const action=JSON.parse(init.body).action;actions.push(action);return action==='student_removal_status'?response:oldResponse;},{action:'bulk_permanent_remove_students',operationId:'qa-op',studentIds:['removed']});assert.equal(result,response);assert.deepEqual(actions,['bulk_permanent_remove_students','student_removal_status']);
 }
});
