import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compile} from './support/route-runtime.mjs';
import {component,elements,hooks,primitives,text} from './support/component-runtime.mjs';
import {classRestoreFailureMessage} from '../lib/class-lifecycle-feedback.mjs';
import {calendarLifecycleNotice} from '../lib/calendar-lifecycle-feedback.mjs';
import {resolveClassLifecycle,applyClassLifecycle} from '../lib/class-lifecycle-client.mjs';
const page=readFileSync(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const flush=()=>new Promise(r=>setImmediate(r));
function storage(){const values=new Map();return{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};}
const original=()=>({user:{id:'qa'},teachers:[],students:[{id:'student',classes:'QA Class, Other',active_enrolment_count:2}],classes:[{id:'class',name:'QA Class',status:'ACTIVE'},{id:'other',name:'Other',status:'ACTIVE'}],removedClasses:[],classStudents:[{class_id:'class',student_id:'student'},{class_id:'other',student_id:'student'}],weeklySlots:[{id:'slot',class_id:'class'}],slotTeachers:[{slot_id:'slot'}],slotProviderMappings:[{slot_id:'slot'}],legacyZoomMappings:[{class_id:'class'}],classTeachers:[{class_id:'class'}],upcoming:[{class_id:'class'},{class_id:'other'}],attendanceLessons:[{class_id:'class'}],substituteDuties:[{class_id:'class'}],sessions:[{id:'open',class_id:'class'}],history:[{id:'closed',class_id:'class'}],historyRecords:[{class_id:'class'}],summary:{classes:2,students:1}});
const success={ok:true,permanentlyDeleted:true,classId:'class',studentMemberships:[{id:'student',classes:'Other',active_enrolment_count:1}],calendarCleanupWarning:'Calendar cleanup is incomplete.'};
function homeHarness(api,initial=original()){
 let current=initial,selectedClass=[...current.classes,...current.removedClasses][0],editClass=selectedClass,selectedStudent=current.students[0],schedule={classRow:selectedClass},active=current.sessions[0],cleanup='',refreshCalls=0;
 const notices=[],dataVersion={current:0},deps={studentAuthorityVersion:{current:0},api,calendarLifecycleNotice,resolveClassLifecycle,applyClassLifecycle,user:{id:crypto.randomUUID()},sessionStorage:storage(),localStorage:{setItem(){throw new Error('storage denied');}},APP_MUTATION_SIGNAL:'qa',dataVersion,loadSequence:{current:0},loadRequests:{current:new Map()},dashboardWeekStart:'2026-10-12',useCallback:fn=>fn,hasAuthenticated:{current:true},
  setData:fn=>{current=typeof fn==='function'?fn(current):fn;},setSelectedClass:fn=>{selectedClass=fn(selectedClass);},setSelectedStudent:fn=>{selectedStudent=fn(selectedStudent);},setSelectedTeacher(){},setUser(){},setSignInError(){},setSharedSessionsUnavailable(){},setBootstrapUnavailable(){},setLoading(){},setZoomContext(){},setView(){},
  setEditClass:fn=>{editClass=fn(editClass);},setScheduleLessonTarget:fn=>{schedule=fn(schedule);},setActiveSession:fn=>{active=fn(active);},setClassCleanupWarning:v=>cleanup=v,showNotice:(...v)=>notices.push(v),ApiError:class extends Error{}};
 const start=page.indexOf('  const load = useCallback(async (version'),load=compile(page.slice(start,page.indexOf('  useEffect(',start)),deps,'return load;');
 const post=compile(page.slice(page.indexOf('  async function post(payload:'),page.indexOf('  async function openReportLesson(')),{...deps,load:(...args)=>{refreshCalls++;return load(...args);}},'return post;');
 return{post,load,state:()=>({current,selectedClass,selectedStudent,editClass,schedule,active,cleanup,notices,refreshCalls})};
}
for(const [name,,flag]of [['PermanentDeleteClassDialog','permanent_delete_class','permanentlyDeleted'],['RestoreClassDialog','restore_class','restored'],['RemoveClassDialog','remove_class','removed']]){
 test(`actual ${name}: repeated click is guarded, busy ends on blocked/uncertain result; subsequent click only checks`,async()=>{
  const start=page.indexOf(`function ${name}(`),source=page.slice(start,page.indexOf('\nfunction ',start+10)),state=hooks(),wait=deferred();let calls=0,closed=0,payloads=[];
  const render=component(source,{...primitives(source),...state,classRestoreFailureMessage},name),draw=()=>{state.reset();return render({classRow:{id:'class',name:'QA Class',status:'ARCHIVED'},submit:p=>{calls++;payloads.push(p);return wait.promise;},close:()=>closed++});};
  const button=()=>elements(draw()).find(x=>x.type==='Button'),click=button().props.onClick;click();click();assert.equal(calls,1);assert.equal(button().props.disabled,true);
  elements(draw()).find(x=>x.type==='AlertDialog').props.onOpenChange(false);assert.equal(closed,0);
  wait.reject(Object.assign(new Error('Result is not confirmed'),{unconfirmed:true}));await flush();assert.equal(button().props.disabled,false);assert.equal(closed,0);assert.match(text(button()),/Check result/);
  button().props.onClick();await flush();assert.equal(payloads.at(-1).checkOnly,true);assert.equal(button().props.disabled,false);
  assert.ok(text(draw()).includes('QA Class'));
 });
 test(`actual ${name}: confirmed success closes without waiting for deferred refresh`,async()=>{
  const start=page.indexOf(`function ${name}(`),source=page.slice(start,page.indexOf('\nfunction ',start+10)),state=hooks();let closed=0;
  const render=component(source,{...primitives(source),...state,classRestoreFailureMessage},name),draw=()=>{state.reset();return render({classRow:{id:crypto.randomUUID(),name:'QA Class'},submit:async()=>({ok:true,[flag]:true}),close:()=>closed++});};
  await elements(draw()).find(x=>x.type==='Button').props.onClick();assert.equal(closed,1);assert.equal(elements(draw()).find(x=>x.type==='Button').props.disabled,false);
 });
}
test('actual Home removes Class/details immediately, separates cleanup warning and protects against stale GET despite storage failure',async()=>{
 const old=deferred(),fresh=deferred();let gets=0;
 const h=homeHarness(async(path,init)=>init?.method==='POST'?success:++gets===1?old.promise:fresh.promise),stale=h.load();
 await h.post({action:'permanent_delete_class',classId:'class'});let s=h.state();assert.deepEqual(s.current.classes.map(c=>c.id),['other']);assert.equal(s.selectedClass,null);assert.equal(s.editClass,null);assert.equal(s.schedule,null);assert.equal(s.active,null);assert.equal(s.selectedStudent.classes,'Other');assert.equal(s.current.students[0].active_enrolment_count,1);
 assert.equal(s.current.upcoming.length,1);assert.equal(s.current.slotProviderMappings.length,0);assert.equal(s.current.history.length,1);assert.equal(s.current.historyRecords.length,1);assert.equal(s.current.sessions.length,1);assert.equal(s.cleanup,success.calendarCleanupWarning);assert.ok(s.notices.some(([n,k])=>/permanently deleted/.test(n)&&!k));assert.ok(!s.notices.some(([n])=>n===s.cleanup));
 old.resolve(original());await stale;assert.deepEqual(h.state().current.classes.map(c=>c.id),['other']);fresh.resolve(applyClassLifecycle(original(),success,'permanent_delete_class'));await flush();assert.deepEqual(h.state().current.classes.map(c=>c.id),['other']);
});
test('actual Home only moves an Archived Class to ACTIVE after verified success; failed restore leaves state untouched',async()=>{
 const initial=original();initial.removedClasses=[{...initial.classes.shift(),status:'ARCHIVED'}];const fresh=deferred();let fail=true;
 const h=homeHarness(async(path,init)=>{if(!init)return fresh.promise;if(fail)throw Object.assign(new Error('Zoom permission missing; remains archived'),{status:502,data:{classMutationCommitted:false}});return{ok:true,restored:true};},initial);
 await assert.rejects(h.post({action:'restore_class',classId:'class'}),/permission/);assert.equal(h.state().current.removedClasses[0].status,'ARCHIVED');fail=false;await h.post({action:'restore_class',classId:'class'});assert.equal(h.state().current.removedClasses.length,0);assert.equal(h.state().current.classes.find(c=>c.id==='class').status,'ACTIVE');fresh.resolve(h.state().current);await flush();
});
test('timeout/lost response reconciles committed delete or Restore; pending survives reopening, never resends mutation or accepts a late failure',async()=>{
 for(const action of ['permanent_delete_class','restore_class']){
  const late=deferred(),calls=[],id=crypto.randomUUID(),result={ok:true,[action==='restore_class'?'restored':'permanentlyDeleted']:true};
  const r=await resolveClassLifecycle(async(path,init)=>{const p=JSON.parse(init.body);calls.push(p.action);return p.action==='class_lifecycle_status'?result:late.promise;},{action,classId:id},{timeoutMs:5,statusTimeoutMs:15});assert.equal(r.ok,true);assert.deepEqual(calls,[action,'class_lifecycle_status']);late.reject(new Error('late transport failure'));await flush();
 }
 const saved=storage(),id=crypto.randomUUID(),calls=[],request=async(path,init)=>{const p=JSON.parse(init.body);calls.push(p.action);if(p.action==='permanent_delete_class')throw new Error('connection lost');return new Promise(()=>{});};
 await assert.rejects(resolveClassLifecycle(request,{action:'permanent_delete_class',classId:id},{storage:saved,statusTimeoutMs:5}),e=>e.unconfirmed);
 await assert.rejects(resolveClassLifecycle(request,{action:'permanent_delete_class',classId:id},{storage:saved,statusTimeoutMs:5}),e=>e.unconfirmed);assert.deepEqual(calls,['permanent_delete_class','class_lifecycle_status','class_lifecycle_status']);
});
test('a real API rejection ends pending and permits a deliberate retry; invalid success cannot pretend to commit',async()=>{
 const id=crypto.randomUUID(),payload={action:'permanent_delete_class',classId:id};let count=0;
 const request=async()=>{count++;throw Object.assign(new Error('Snapshot failed; not deleted'),{status:503,data:{classMutationCommitted:false}});};
 await assert.rejects(resolveClassLifecycle(request,payload),/Snapshot/);await assert.rejects(resolveClassLifecycle(request,payload),/Snapshot/);assert.equal(count,2);
 const calls=[];await assert.rejects(resolveClassLifecycle(async(path,init)=>{calls.push(JSON.parse(init.body).action);return{ok:true};},{action:'permanent_delete_class',classId:crypto.randomUUID()}),e=>e.unconfirmed);assert.deepEqual(calls,['permanent_delete_class','class_lifecycle_status']);
});

test('actual Student Restore/Archive confirmation guards duplicate clicks and ends busy on real API failure',async()=>{
 const start=page.indexOf('function ConfirmationDialog('),source=page.slice(start,page.indexOf('\nfunction ',start+10)),state=hooks(),wait=deferred();let calls=0,closed=0;
 const render=component(source,{...primitives(source),...state},'ConfirmationDialog'),draw=()=>{state.reset();return render({title:'Restore Student?',description:'QA Student — enrolments are not restored.',confirmLabel:'Restore',workingLabel:'Restoring…',icon:'RotateCcw',tone:'success',onConfirm:()=>{calls++;return wait.promise;},close:()=>closed++});};
 const click=elements(draw()).find(e=>e.type==='Button').props.onClick;click();click();assert.equal(calls,1);assert.equal(elements(draw()).find(e=>e.type==='Button').props.disabled,true);
 wait.reject(new Error('Student cannot be restored'));await flush();assert.equal(closed,0);assert.equal(elements(draw()).find(e=>e.type==='Button').props.disabled,false);assert.match(text(draw()),/cannot be restored/);
});
test('actual Restore dialog keeps provider failure concise and expands account details only when needed',async()=>{
 const start=page.indexOf('function RestoreClassDialog('),source=page.slice(start,page.indexOf('\nfunction ',start+10)),state=hooks();let closed=0;
 const failures=[{providerAccountKey:'ZOOM_ACCOUNT_1',reason:'ORIGINAL_MEETING_MISSING'},{providerAccountKey:'ZOOM_ACCOUNT_2',reason:'PROVIDER_PERMISSION_REQUIRED'}];
 const render=component(source,{...primitives(source),...state,classRestoreFailureMessage},'RestoreClassDialog'),draw=()=>{state.reset();return render({classRow:{id:'class',name:'QA Class'},submit:async()=>{throw Object.assign(new Error(classRestoreFailureMessage(failures.slice(0,1))),{data:{zoomFailures:failures}});},close:()=>closed++});};
 await elements(draw()).find(e=>e.type==='Button').props.onClick();assert.equal(closed,0);assert.equal(elements(draw()).find(e=>e.type==='Button').props.disabled,false);assert.match(text(elements(draw()).find(e=>e.type==='details')),/Account 1.*could not be confirmed.*Account 2.*permission/);assert.equal(elements(draw()).find(e=>e.type==='details').props.open,undefined);assert.equal(text(elements(draw()).find(e=>e.type==='Button')).trim(),'Restore');
});
test('actual Home rejects a stale GET that started while deletion was in flight',async()=>{
 const mutation=deferred(),stale=deferred(),fresh=deferred();let gets=0;
 const h=homeHarness(async(path,init)=>init?.method==='POST'?mutation.promise:++gets===1?stale.promise:fresh.promise);
 const writing=h.post({action:'permanent_delete_class',classId:'class'}),reading=h.load();mutation.resolve(success);await writing;
 stale.resolve(original());await reading;assert.deepEqual(h.state().current.classes.map(c=>c.id),['other']);fresh.resolve(applyClassLifecycle(original(),success,'permanent_delete_class'));await flush();
});
test('actual api helper structured rejection reaches the lifecycle resolver without being mislabeled uncertain',async()=>{
 const start=page.indexOf('class ApiError extends Error'),source=page.slice(start,page.indexOf('function StatusPill(',start));let calls=0;
 const api=compile(source,{fetch:async()=>{calls++;return Response.json({error:'Recovery snapshot creation failed. The Class was not deleted.',classMutationCommitted:false},{status:503});}},'return api;');
 await assert.rejects(resolveClassLifecycle(api,{action:'permanent_delete_class',classId:crypto.randomUUID()}),e=>e.status===503&&e.data.classMutationCommitted===false&&!e.unconfirmed);assert.equal(calls,1);
});
