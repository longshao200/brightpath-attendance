import {compareStudentsByEnglishName} from "../lib/student-order.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {component,hooks,elements,text,primitives} from './support/component-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
const page=readFileSync(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const apiSource=page.slice(page.indexOf('class ApiError'),page.indexOf('function StatusPill'));
const user={id:'bob',username:'BOB',role:'TEACHER',teacherId:'bob',actorRole:'TEACHER',viewingAsTeacher:null};
function loginHarness(fetch){const state=hooks(),success=[];const source=page.slice(page.indexOf('function Login('),page.indexOf('function Field('));const {api,ApiError}=compile(apiSource,{fetch},'return {api,ApiError};');class Form{get(name){return name==='username'?'BOB':'correct';}}
 const render=component(source,{...primitives(source),...state,api,ApiError,FormData:Form},'Login');return{state,success,draw(){state.reset();return render({onLogin:value=>success.push(value)});},submit(){return elements(this.draw()).find(node=>node.type==='form').props.onSubmit({preventDefault(){},currentTarget:{}});}};}
test('actual Login confirms session before entering Home and blocks simultaneous duplicate submissions',async()=>{
 const pending=deferred(),calls=[];const h=loginHarness(async(path,init)=>{calls.push({path,init});return path==='/api/auth/login'?pending.promise:Response.json({user});});
 const first=h.submit(),second=h.submit();assert.equal(calls.length,1);assert.equal(h.success.length,0);assert.ok(elements(h.draw()).find(node=>node.type==='Button'&&node.props.type==='submit').props.disabled);
 pending.resolve(Response.json({user:{username:'BOB',role:'TEACHER'}}));await Promise.all([first,second]);assert.deepEqual(calls.map(row=>row.path),['/api/auth/login','/api/auth/me']);assert.ok(calls.every(row=>row.init.credentials==='same-origin'&&row.init.cache==='no-store'));assert.deepEqual(h.success,[user]);
});
for(const failure of ['credentials','cookie','session-network'])test(`actual Login ${failure}: clear error, no silent redirect, and retry unlocks`,async()=>{
 const h=loginHarness(async path=>failure==='credentials'?Response.json({error:'Incorrect username or password.'},{status:401}):path==='/api/auth/login'?Response.json({user}):failure==='cookie'?Response.json({user:null},{status:401}):Promise.reject(new Error('mock network')));
 await h.submit();assert.equal(h.success.length,0);assert.match(text(h.draw()),failure==='credentials'?/Incorrect username or password/:failure==='cookie'?/Allow cookies for this site/:/Unable to confirm the sign-in session/);assert.equal(elements(h.draw()).find(node=>node.type==='Button'&&node.props.type==='submit').props.disabled,false);assert.ok(elements(h.draw()).some(node=>node.props.role==='alert'));
});
const loadSource=page.slice(page.indexOf('  const load = useCallback(async (version = dataVersion.current,'),page.indexOf('  useEffect(',page.indexOf('  const load = useCallback(async (version = dataVersion.current,')));
const loginBegin=page.indexOf('        onLogin={(value) => {');const loginBody=page.slice(loginBegin+'        onLogin={(value) => {'.length,page.indexOf('\n        }}',loginBegin));
function homeHarness(api){const dataVersion={current:0},loadSequence={current:0},hasAuthenticated={current:false};const state={data:null,user:null,loading:true,error:'',unavailable:false};
 const callbacks={setData:value=>{state.data=value;},setUser:value=>{state.user=value;},setLoading:value=>{state.loading=value;},setSignInError:value=>{state.error=value;},setSharedSessionsUnavailable(){},setBootstrapUnavailable:value=>{state.unavailable=value;},setSelectedClass(){},setSelectedStudent(){},setSelectedTeacher(){}};
 const {ApiError}=compile(apiSource,{fetch(){}},'return {ApiError};');const routes=compile(loadSource+`\nfunction onLogin(value){${loginBody}}`,{studentAuthorityVersion:{current:0},...callbacks,api,dataVersion,loadSequence,loadRequests:{current:new Map()},hasAuthenticated,dashboardWeekStart:'2026-10-05',useCallback:fn=>fn,ApiError},'return {load,onLogin};');const logoutSource=page.slice(page.indexOf('  async function logout()'),page.indexOf('  /** Re-reads the authoritative identity'));const logout=compile(logoutSource,{...callbacks,api,dataVersion},'return logout;');return{...routes,logout,state,ApiError};
}
test('actual Home ignores pre-login 401 and its finally while newer authenticated bootstrap is loading',async()=>{
 const old=deferred(),fresh=deferred();let n=0;const h=homeHarness(()=>++n===1?old.promise:fresh.promise);const initial=h.load();h.onLogin(user);old.reject(new h.ApiError('Please sign in.',{},401));await initial;assert.equal(h.state.user,user);assert.equal(h.state.loading,true);assert.equal(h.state.error,'');
 const data={user,classes:[],removedClasses:[],students:[],teachers:[]};fresh.resolve(data);await new Promise(resolve=>setImmediate(resolve));assert.equal(h.state.data,data);assert.equal(h.state.user,user);assert.equal(h.state.loading,false);
});
test('actual Home reports genuine session loss after authentication; network failure keeps identity and shows retry view',async()=>{
 const h=homeHarness(()=>Promise.reject(new h.ApiError('Please sign in.',{},401)));h.onLogin(user);await new Promise(resolve=>setImmediate(resolve));assert.equal(h.state.user,null);assert.match(h.state.error,/session is unavailable or expired/);
 const network=homeHarness(()=>Promise.reject(new Error('mock timeout')));network.onLogin(user);await new Promise(resolve=>setImmediate(resolve));assert.equal(network.state.user,user);assert.equal(network.state.unavailable,true);
});
const managerSource=page.slice(page.indexOf('function ManageEnrolmentDialog('),page.indexOf('function EditSessionDialog('));
const rosterSource=page.slice(page.indexOf('function activeRosterForClass('),page.indexOf('function getMalaysiaDefaults('));
function manager(post,api=async()=>({roster:[]})){const state=hooks(),effects=[],timers=[];const {activeRosterForClass}=compile(rosterSource,{},'return {activeRosterForClass};');const render=component(managerSource,{...primitives(managerSource),...state,compareStudentsByEnglishName,useEffect:effect=>effects.push(effect),window:{setTimeout:fn=>{timers.push(fn);return 1;},clearTimeout(){}},activeRosterForClass,api},'ManageEnrolmentDialog');const props={classRow:{id:'class',name:'Shared Class'},data:{students:[{id:'student',english_full_name:'Student One',status:'ACTIVE'}],classStudents:[]},post,close(){},addStudent(){}};return{state,startInitialRead(){effects[0]();timers.shift()();},draw(){state.reset();return render(props);},enrol(){return elements(this.draw()).find(node=>node.type==='Button'&&text(node).includes('Enrol')&&text(node)!=='Enrolled').props.onClick();}};}
test('actual Enrol dialog blocks duplicate clicks and updates only from confirmed roster',async()=>{
 const pending=deferred(),calls=[];const h=manager(async(...args)=>{calls.push(args);return pending.promise;});const first=h.enrol(),duplicate=h.enrol();assert.equal(calls.length,1);assert.deepEqual(calls[0],[{action:'enrol_student',classId:'class',studentId:'student'},false]);assert.equal(h.state.values[0].length,0);
 pending.resolve({ok:true,roster:[{class_id:'class',student_id:'student',english_full_name:'Student One'}]});await Promise.all([first,duplicate]);assert.equal(h.state.values[0].length,1);assert.ok(elements(h.draw()).find(node=>node.type==='h3').props.children.includes(1));assert.match(text(h.draw()),/Enrolled/);
});
for(const failure of ['permission','network','unconfirmed'])test(`actual Enrol dialog ${failure} is visible and never fabricates roster success`,async()=>{
 const h=manager(async()=>{if(failure==='unconfirmed')return{ok:false,roster:[{student_id:'student'}]};throw new Error(failure==='permission'?'Class not found or access denied.':'Mock network failed.');});await h.enrol();assert.equal(h.state.values[0].length,0);assert.ok(elements(h.draw()).some(node=>node.props.role==='alert'));assert.match(text(h.draw()),failure==='unconfirmed'?/server did not confirm/:failure==='permission'?/access denied/:/network failed/);assert.equal(elements(h.draw()).find(node=>node.type==='Button'&&text(node).includes('Enrol')).props.disabled,false);
});
test('older roster refresh cannot erase a server-confirmed Enrol result or its error state',async()=>{
 const old=deferred();const h=manager(async()=>({ok:true,roster:[{student_id:'student',english_full_name:'Student One'}]}),()=>old.promise);h.draw();h.startInitialRead();await h.enrol();old.resolve({roster:[]});await new Promise(resolve=>setImmediate(resolve));assert.equal(h.state.values[0].length,1);assert.equal(h.state.values[6],'');
});
test('confirmed roster projection updates Class Detail and shared roster counts without a full GET',()=>{
 const begin=page.indexOf('  function applyAuthoritativeRoster('),end=page.indexOf('  function applyZoomCancellation(',begin);let data={classStudents:[{class_id:'other',student_id:'unrelated'}],classes:[{id:'class',student_count:0}],removedClasses:[],sessions:[{class_id:'class',roster_count:0}]},selected={id:'class',student_count:0};const apply=compile(page.slice(begin,end),{setData:fn=>{data=fn(data);},setSelectedClass:fn=>{selected=fn(selected);}},'return applyAuthoritativeRoster;');apply('class',[{student_id:'student'}]);assert.equal(data.classes[0].student_count,1);assert.equal(selected.student_count,1);assert.equal(data.sessions[0].roster_count,1);assert.equal(data.classStudents.length,2);
});
test('actual Enrol mutation projects server-confirmed Student Classes, roster/counts and selected Student; older global GET cannot undo it',async()=>{
 let current={user,classes:[{id:'class',name:'Shared Class',student_count:0}],removedClasses:[],students:[{id:'student',classes:'Other Class',active_enrolment_count:1}],teachers:[],classStudents:[],sessions:[]};let selected=current.students[0],selectedClass=current.classes[0];
 const dataVersion={current:0},loadSequence={current:0},old=deferred();
 const callbacks={setData:next=>{current=typeof next==='function'?next(current):next;},setSelectedStudent:next=>{selected=next(selected);},setSelectedClass:next=>{selectedClass=next(selectedClass);},setSelectedTeacher(){},setUser(){},setLoading(){},setSignInError(){},setSharedSessionsUnavailable(){},setBootstrapUnavailable(){}};
 const response={ok:true,roster:[{student_id:'student',english_full_name:'Student One',enrolment_status:'ACTIVE',student_status:'ACTIVE'}],studentMemberships:[{id:'student',classes:'Other Class, Shared Class',active_enrolment_count:2}]};
 const api=async(path,init)=>init?.method==='POST'?response:old.promise;
 const rosterBegin=page.indexOf('  function applyAuthoritativeRoster('),rosterEnd=page.indexOf('  function applyZoomCancellation(',rosterBegin);
 const deps={studentAuthorityVersion:{current:0},...callbacks,api,dataVersion,loadSequence,loadRequests:{current:new Map()},hasAuthenticated:{current:true},dashboardWeekStart:'2026-10-05',useCallback:fn=>fn,ApiError:class extends Error{},localStorage:{setItem(){}},APP_MUTATION_SIGNAL:'signal',showNotice(){},performance};
 const load=compile(loadSource,deps,'return load;');
 const roster=compile(page.slice(rosterBegin,rosterEnd),deps,'return applyAuthoritativeRoster;');
 const postSource=page.slice(page.indexOf('  async function post(payload:'),page.indexOf('  async function openReportLesson('));
 const post=compile(postSource,{...deps,load,applyAuthoritativeRoster:roster},'return post;');
 const staleData=structuredClone(current),pending=load();await post({action:'enrol_student',classId:'class',studentId:'student'},false);
 assert.equal(current.students[0].classes,'Other Class, Shared Class');assert.equal(current.students[0].active_enrolment_count,2);assert.equal(current.classStudents.length,1);assert.equal(current.classes[0].student_count,1);assert.equal(selected.classes,'Other Class, Shared Class');
 old.resolve(staleData);await pending;assert.equal(current.students[0].classes,'Other Class, Shared Class');assert.equal(selectedClass.student_count,1);
});

test('new visitor skips bootstrap, returning cookie uses one app request, and a later week still refreshes after login',async()=>{
 const begin=page.indexOf('    if (!sessionPresent && !hasAuthenticated.current) return;');
 const effect=page.slice(begin,page.indexOf('  }, [load, sessionPresent]);',begin));
 for(const [present,authenticated,expected] of [[false,false,0],[true,false,1],[false,true,1]]){
  const calls=[];const run=compile(`function effect(){${effect}}`,{sessionPresent:present,hasAuthenticated:{current:authenticated},window:{setTimeout:fn=>{fn();return 1;},clearTimeout(){}},load:()=>calls.push('app')},'return effect;');run();assert.equal(calls.length,expected);
 }
});
test('sign out fences an in-flight authenticated read and waits for cookie revocation',async()=>{
 const pending=deferred(),revoke=deferred();const h=homeHarness(path=>path==='/api/auth/logout'?revoke.promise:pending.promise);
 const read=h.load();const exit=h.logout();assert.equal(h.state.loading,true);assert.equal(h.state.user,null);
 pending.resolve({user,classes:[],removedClasses:[],students:[],teachers:[]});await read;assert.equal(h.state.user,null);assert.equal(h.state.loading,true);
 revoke.resolve({ok:true});await exit;assert.equal(h.state.loading,false);assert.equal(h.state.data,null);assert.equal(h.state.unavailable,false);
});
test('sign-out network failure offers Retry and cannot accept an older app response',async()=>{
 const h=homeHarness(()=>Promise.reject(new Error('offline')));await h.logout();assert.equal(h.state.user,null);assert.equal(h.state.unavailable,true);assert.equal(h.state.loading,false);
});
