import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from './support/route-runtime.mjs';
import { applyAttendanceFinalization } from '../lib/attendance-occurrence.mjs';

const page=await readFile(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
const postSource=page.slice(page.indexOf('  async function post('),page.indexOf('  async function openReportLesson('));
const loadSource=page.slice(page.indexOf('  const load = useCallback(async (version'),page.indexOf('  useEffect(() => {',page.indexOf('  const load = useCallback(async (version')));
const defer=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function initial() {
  const exact={occurrence_id:'qa-occurrence',occurrence_key:'instance:qa-occurrence',class_id:'qa-class',class_slot_id:'qa-slot',attendance_state:'OPEN',session_id:'qa-session'};
  const sibling={...exact,occurrence_id:'qa-sibling',class_slot_id:'qa-sibling-slot',session_id:'qa-other-session'};
  return {user:{id:'qa-teacher'},classes:[{id:'qa-class'}],removedClasses:[],students:[],teachers:[],sessions:[{id:'qa-session',lesson_instance_id:'qa-occurrence',status:'OPEN',class_name:'QA Class',teacher_id:'qa-actual'}],
    history:[],historyRecords:[],attendanceLessons:[exact,sibling],upcoming:[exact,sibling],substituteDuties:[{...exact,status:'ACTIVE'}]};
}
const completion={session:{id:'qa-session',lesson_instance_id:'qa-occurrence',class_id:'qa-class',status:'CLOSED',lesson_note:'QA completed note',total_count:1},records:[{id:'qa-record',session_id:'qa-session',status:'PRESENT'}]};
function harness(api) {
  let data=initial();const notices=[],availability=[];const dataVersion={current:0},loadSequence={current:0};
  const load=compile(loadSource,{studentAuthorityVersion:{current:0},api,useCallback:fn=>fn,dashboardWeekStart:'2026-10-05',dataVersion,loadSequence,loadRequests:{current:new Map()},hasAuthenticated:{current:true},setSignInError(){},
    setData:value=>{data=typeof value==='function'?value(data):value;},setUser(){},setSelectedClass(){},setSelectedStudent(){},setSelectedTeacher(){},setSharedSessionsUnavailable(){},setBootstrapUnavailable:value=>availability.push(value),setLoading(){},
    ApiError:class extends Error {},
  },'return load;');
  const post=compile(postSource,{api,dataVersion,performance,localStorage:{setItem(){}},APP_MUTATION_SIGNAL:'qa-signal',showNotice:message=>notices.push(message),
    setData:update=>{data=update(data);},applyAttendanceFinalization,load,
  },'return post;');
  return {post,load,data:()=>data,notices,availability,dataVersion};
}

test('Finalize success updates the exact session, completed History, roster and duty immediately, retaining same-date sibling state',async()=>{
  const h=harness(async()=>completion),original=h.data(),sibling=original.attendanceLessons[1];
  await h.post({action:'close_session',sessionId:'qa-session',lessonNote:'QA completed note'},false);
  assert.equal(h.data().sessions.length,0);assert.equal(h.data().history[0].id,'qa-session');assert.equal(h.data().history[0].teacher_id,'qa-actual');
  assert.equal(h.data().history[0].class_name,'QA Class');assert.equal(h.data().history[0].lesson_note,'QA completed note');
  assert.deepEqual(h.data().historyRecords,completion.records);assert.equal(h.data().attendanceLessons[0].attendance_state,'CLOSED');
  assert.equal(h.data().upcoming[0].occurrence_status,'COMPLETED');assert.equal(h.data().substituteDuties[0].attendance_status,'CLOSED');
  assert.equal(h.data().attendanceLessons[1],sibling);assert.equal(h.data().upcoming[1],sibling);
});
test('a refresh started during Finalize cannot restore OPEN after the server succeeds',async()=>{
  const write=defer(),stale=defer();const h=harness((url,options)=>options?.method==='POST'?write.promise:stale.promise);
  const original=h.data(),mutation=h.post({action:'close_session',sessionId:'qa-session'},false);
  const refresh=h.load();write.resolve(completion);await mutation;stale.resolve(original);await refresh;
  assert.equal(h.data().attendanceLessons[0].attendance_state,'CLOSED');assert.equal(h.data().history.length,1);assert.equal(h.data().sessions.length,0);
});
test('Finalize resolves a generated occurrence to the persisted identity while preserving sibling Slots and next-week rows',()=>{
  for(const slot of [null,'qa-slot']) {
    const exact={class_id:'qa-class',class_slot_id:slot,type:'REGULAR',lesson_date:'2026-10-08',start_time:'20:00',end_time:'21:00',attendance_state:'AVAILABLE'};
    const sibling={...exact,class_slot_id:'qa-sibling-slot'},nextWeek={...exact,lesson_date:'2026-10-15'};
    const data={...initial(),attendanceLessons:[exact,sibling,nextWeek],upcoming:[exact,sibling,nextWeek]};
    const result=applyAttendanceFinalization(data,{...completion,session:{...completion.session,...exact,status:'CLOSED'}});
    assert.equal(result.attendanceLessons[0].occurrence_id,'qa-occurrence');assert.equal(result.attendanceLessons[0].attendance_state,'CLOSED');
    assert.equal(result.attendanceLessons[1],sibling);assert.equal(result.attendanceLessons[2],nextWeek);assert.equal(result.upcoming[0].session_id,'qa-session');
  }
});
test('Finalize reconciles authoritative data; delayed older responses and errors cannot replace the latest refresh',async()=>{
  const stale=defer(),latest=defer();let reads=0;const h=harness((url,options)=>options?.method==='POST'?Promise.resolve(completion):(++reads===1?stale.promise:latest.promise));
  const old=h.load();await h.post({action:'close_session',sessionId:'qa-session'});
  const authoritative=applyAttendanceFinalization(initial(),completion);authoritative.history[0].teacher_name='QA authoritative Teacher';
  latest.resolve(authoritative);await Promise.resolve();await Promise.resolve();
  stale.reject(new Error('QA old refresh failed'));await old;
  assert.equal(h.data().history[0].teacher_name,'QA authoritative Teacher');assert.deepEqual(h.availability,[false]);
});
test('failed reconciliation keeps confirmed completion and exposes Refresh retry feedback',async()=>{
  const h=harness(async(url,options)=>{if(options?.method==='POST')return completion;throw new Error('QA refresh failed');});
  await h.post({action:'close_session',sessionId:'qa-session'});await Promise.resolve();await Promise.resolve();
  assert.equal(h.data().history[0].status,'CLOSED');assert.equal(h.data().attendanceLessons[0].attendance_state,'CLOSED');
  assert.match(h.notices.at(-1),/Attendance saved.*Retry Refresh/);
});
test('History corrections immediately replace the exact closed session and record projection even when refresh fails',async()=>{
  const h=harness(async(url,options)=>{if(options?.method==='POST')return completion;throw new Error('QA refresh failed');});
  await h.post({action:'close_session',sessionId:'qa-session'},false);
  await h.post({action:'edit_closed_attendance',sessionId:'qa-session'});await Promise.resolve();await Promise.resolve();
  assert.equal(h.data().history.length,1);assert.equal(h.data().sessions.length,0);assert.deepEqual(h.data().historyRecords,completion.records);
  assert.equal(h.data().attendanceLessons[1].attendance_state,'OPEN');
});
test('Finalize failure preserves retryable OPEN state, dialog note and error; success alone closes the dialog',async()=>{
  let failing=true;const requests=[];const h=harness(async(url,options)=>{
    if(!options?.method)return applyAttendanceFinalization(initial(),completion);
    requests.push(JSON.parse(options.body));if(failing)throw new Error('QA server rejected Finalize');return completion;
  });
  const original=h.data(),errors=[],busy=[];let closes=0;
  const source=page.slice(page.indexOf('  async function finish()'),page.indexOf('\n  return (',page.indexOf('  async function finish()')));
  const finish=compile(source,{isOpen:true,draft:{current:{save:async()=>{},state:()=>({value:'QA retryable note'})}},attendanceMutationLock:{current:false},post:h.post,session:{id:'qa-session'},note:'QA retryable note',setBusy:v=>busy.push(v),setError:v=>errors.push(v),close:()=>closes++},'return finish;');
  await finish();assert.equal(h.data(),original);assert.equal(closes,0);assert.match(errors.at(-1),/QA server rejected Finalize/);assert.deepEqual(busy,[true,false]);
  failing=false;await finish();assert.equal(closes,1);assert.equal(h.data().history[0].status,'CLOSED');
  assert.deepEqual(requests.map(r=>r.lessonNote),['QA retryable note','QA retryable note']);
});

test('actual Home LiveSession consumer routes Finalize through authoritative state projection before reopening Class Detail',async()=>{
 const {component,primitives}=await import('./support/component-runtime.mjs');
 const start=page.indexOf('        <LiveSession\n'),end=page.indexOf('\n      )}',start);
 const source=`function consumer(){ return (${page.slice(start,end)}); }`;
 const delayed=defer();let reads=0,restoredData;
 const h=harness(async(url,options)=>options?.method==='POST'?completion:(reads++,delayed.promise));
 const render=component(source,{...primitives(source),acceptPeerSessionProjection(){},setHistorySession(){},activeSession:initial().sessions[0],post:h.post,api:()=>assert.fail('Finalize must not bypass Home mutation state'),setActiveSession(){},load:h.load,restoreClassContext(){restoredData=h.data();}},'consumer');
 const tree=render();await tree.props.post({action:'close_session',sessionId:'qa-session',lessonNote:'QA completed note'});tree.props.close();
 assert.equal(restoredData.sessions.length,0);assert.equal(restoredData.history[0].status,'CLOSED');assert.equal(restoredData.attendanceLessons[0].attendance_state,'CLOSED');
 assert.equal(reads,1);delayed.resolve(applyAttendanceFinalization(initial(),completion));await Promise.resolve();
});
