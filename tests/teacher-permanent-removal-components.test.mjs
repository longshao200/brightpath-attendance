import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compile } from './support/route-runtime.mjs';
import { component, elements, hooks, primitives, text } from './support/component-runtime.mjs';
import { applyTeacherPermanentRemoval } from '../lib/teacher-removal-state.mjs';
const page=readFileSync(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
// Main Admin-only screens live in the Admin module (Phase 4 portal separation).
const adminModule=readFileSync(new URL('../components/admin/main-admin-workspace.tsx',import.meta.url),'utf8');
const source=adminModule.slice(adminModule.indexOf('function PermanentDeleteTeacherDialog('),adminModule.indexOf('function TeacherDetail('));
// TeacherPermanentRemovalMenu moved to the Main Admin UI module (Frontend Modularization Phase 1).
const menu=readFileSync(new URL('../components/admin/teacher-permanent-removal-menu.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const apiSource=page.slice(page.indexOf('class ApiError'),page.indexOf('function StatusPill'));
const preview={teacher:{id:'alice',english_name:'QA Alice'},impact:{sessions:2,notes:2,records:8},labels:{sessions:'Attendance sessions',notes:'Lesson Notes',records:'Attendance records'},blockers:[],previewToken:'reviewed-token'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function dialogHarness({result=preview,fetchFailure=false,submit=async()=>{}}={}){
 const state=hooks(),calls=[],closed=[];let mounted=false;
 const {api,ApiError}=compile(apiSource,{fetch:async(path,init)=>{calls.push({path,body:JSON.parse(init.body)});return fetchFailure?Response.json({error:'Impact unavailable'},{status:503}):Response.json({ok:true,preview:result});}},'return {api,ApiError};');
 const render=component(source,{...primitives(source),...state,useEffect:fn=>{if(!mounted){mounted=true;fn();}},api,ApiError},'PermanentDeleteTeacherDialog');
 return{state,calls,closed,ApiError,draw(){state.reset();return render({teacher:{id:'alice',english_name:'QA Alice'},submit,close:()=>closed.push(true)});},button(){return elements(this.draw()).find(node=>node.type==='Button'&&/Permanently Remove|Removing/.test(text(node)));},acknowledge(){elements(this.draw()).find(node=>node.type==='Checkbox').props.onCheckedChange(true);}};
}

test('actual archived Teacher menu offers Permanently Remove only to Main Admin',()=>{
 const selected=[];const render=component(menu,primitives(menu),'TeacherPermanentRemovalMenu');
 for(const role of ['MAIN_ADMIN','TEACHER'])for(const status of ['ACTIVE','PENDING_ACTIVATION','DISABLED']){
  const teacher={id:'alice',english_name:'QA Alice',status};const tree=render({teacher,role,onRemove:value=>selected.push(value)});
  if(role==='MAIN_ADMIN'&&status==='DISABLED'){assert.match(text(tree),/Permanently Remove/);elements(tree).find(node=>node.type==='DropdownMenuItem').props.onSelect();assert.equal(selected.at(-1),teacher);}else assert.equal(tree,null);
 }
});

test('actual Teacher picker drops permanently missing identities while keeping archived identity available for reassignment review',()=>{
 const source=page.slice(page.indexOf('function TeacherPicker('),page.indexOf('function WeeklyScheduleEditor('));
 const render=component(source,primitives(source),'TeacherPicker');const changes=[];
 const tree=render({label:'Team',selected:['alice'],teachers:[{id:'bob',english_name:'QA Bob',status:'ACTIVE'}],onChange:ids=>changes.push(ids)});
 assert.match(text(tree),/No Teachers selected yet/);assert.doesNotMatch(text(tree),/QA Alice/);elements(tree).find(node=>node.type==='Select').props.onValueChange('bob');assert.deepEqual(changes,[['bob']]);
 const archived=render({label:'Team',selected:['alice'],teachers:[{id:'alice',english_name:'QA Alice',status:'DISABLED'}],onChange(){}});assert.match(text(archived),/QA Alice/);
});

test('actual confirmation loads named impact, explains history/report/new identity/no Restore, and requires acknowledgement',async()=>{
 const requests=[];const h=dialogHarness({submit:async body=>requests.push(body)});let tree=h.draw();assert.equal(h.button().props.disabled,true);await flush();tree=h.draw();
 assert.deepEqual(h.calls,[{path:'/api/app',body:{action:'preview_permanent_delete_teacher',teacherId:'alice'}}]);
 for(const pattern of [/QA Alice/,/Attendance history/,/Lesson Notes/,/Reports data will decrease/,/new Teacher identity/,/cannot Restore/,/Attendance sessions/])assert.match(text(tree),pattern);
 assert.ok(elements(tree).some(node=>node.type==='dd'&&node.props.children===8));
 await h.button().props.onClick();assert.equal(requests.length,0);h.acknowledge();assert.equal(h.button().props.disabled,false);await h.button().props.onClick();assert.deepEqual(requests,[{action:'permanent_delete_teacher',teacherId:'alice',confirmed:true,previewToken:'reviewed-token'}]);assert.equal(h.closed.length,1);
});

test('blocked or unavailable preview cannot submit and exposes actionable dependency reason',async()=>{
 for(const args of [{result:{...preview,blockers:[{kind:'FIXED_SLOT',id:'slot',label:'Shared Math',reason:'Reassign this FIXED slot first.'}]}},{fetchFailure:true}]){
  let mutations=0;const h=dialogHarness({...args,submit:async()=>{mutations++;}});h.draw();await flush();const tree=h.draw();assert.equal(h.button().props.disabled,true);await h.button().props.onClick();assert.equal(mutations,0);assert.match(text(tree),args.fetchFailure?/Impact unavailable/:/Shared Math.*Reassign this FIXED slot first/);
 }
});

test('confirmation blocks duplicate clicks; rollback shows server reason and requires a fresh acknowledgement',async()=>{
 let resolve;const requests=[];const h=dialogHarness({submit:body=>{requests.push(body);return new Promise(yes=>{resolve=yes;});}});h.draw();await flush();h.acknowledge();const button=h.button();const a=button.props.onClick();const b=button.props.onClick();assert.equal(requests.length,1);assert.equal(h.button().props.disabled,true);resolve();await Promise.all([a,b]);assert.equal(h.closed.length,1);
 const failed=dialogHarness({submit:async()=>{throw new Error('Removal was rolled back: reassign the future lesson first.');}});failed.draw();await flush();failed.acknowledge();await failed.button().props.onClick();assert.match(text(failed.draw()),/rolled back: reassign/);assert.equal(failed.button().props.disabled,true);assert.equal(failed.closed.length,0);
});

test('actual Home mutation handler immediately removes identity and history before authoritative refresh',async()=>{
 const data={teachers:[{id:'alice'},{id:'bob'}],students:[{id:'student'}],classes:[{id:'shared',teacher_id:'bob',previous_teacher_id:'alice'}],removedClasses:[],classStudents:[{id:'enrol'}],classTeachers:[{class_id:'shared',teacher_id:'alice'},{class_id:'shared',teacher_id:'bob'}],slotTeachers:[{slot_id:'slot',teacher_id:'alice'},{slot_id:'slot',teacher_id:'bob'}],sessions:[],history:[{id:'alice-session',teacher_id:'alice'},{id:'bob-session',teacher_id:'bob'}],historyRecords:[{id:'alice-record',session_id:'alice-session',teacher_id:'alice'},{id:'bob-record',session_id:'bob-session',teacher_id:'bob'}],attendanceLessons:[],upcoming:[],substituteDuties:[],summary:{teachers:1,classes:1,students:1}};
 const response={ok:true,teacherPermanentlyDeleted:true,teacherId:'alice',removedSessionIds:['alice-session'],removedRecordIds:['alice-record'],removedLessonIds:['alice-lesson']};
 let current=data,refreshObserved=false;const notices=[];
 const postSource=page.slice(page.indexOf('  async function post(payload:'),page.indexOf('  async function openReportLesson('));
 const post=compile(postSource,{api:async()=>response,dataVersion:{current:0},localStorage:{setItem(){}},APP_MUTATION_SIGNAL:'qa',applyTeacherPermanentRemoval,showNotice:(...args)=>notices.push(args),setData:fn=>{current=fn(current);},setSelectedTeacher(){},setEditTeacher(){},setActiveSession(){},load:async()=>{assert.deepEqual(current.teachers,[{id:'bob'}]);refreshObserved=true;return current;}},'return post;');
 await post({action:'permanent_delete_teacher',teacherId:'alice',confirmed:true,previewToken:'reviewed-token'});
 assert.equal(refreshObserved,true);assert.deepEqual(current.teachers,[{id:'bob'}]);assert.deepEqual(current.history,[{id:'bob-session',teacher_id:'bob'}]);assert.deepEqual(current.historyRecords,[{id:'bob-record',session_id:'bob-session',teacher_id:'bob'}]);assert.deepEqual(current.students,data.students);assert.deepEqual(current.classStudents,data.classStudents);assert.equal(current.classes[0].teacher_id,'bob');assert.equal(current.classes[0].previous_teacher_id,null);assert.match(notices[0][0],/Attendance history and Lesson Notes were deleted/);
});
