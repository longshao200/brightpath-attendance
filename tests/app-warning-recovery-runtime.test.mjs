import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compile} from './support/route-runtime.mjs';
import {createUpdateRefresh} from '../lib/teacher-update-client.mjs';
import {applySharedSessions} from '../lib/shared-session-state.mjs';
const page=homePageSource();
const loadStart=page.indexOf('  const load = useCallback(async (version');
const effectStart=page.indexOf('  useEffect(',loadStart);
const loadSource=page.slice(loadStart,effectStart);
const effectSource=page.slice(effectStart,page.indexOf('  useEffect(',effectStart+3));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const snapshot=(role='TEACHER',label='initial')=>({user:{id:role,role,zoomSchedulingEnabled:true},classes:[],removedClasses:[],teachers:[],students:[],sessions:[{id:'session',status:label}],history:[],historyRecords:[],attendanceLessons:[],upcoming:[{id:label}]});
class ApiError extends Error {constructor(message,status){super(message);this.status=status;}}
function harness(api,role='TEACHER'){
 const state={data:snapshot(role),appError:false,attendanceError:false,notice:'Zoom provider write failed',active:null,history:null,signIn:''};
 const timers=[];let listener,cleanup;
 const setter=key=>value=>{state[key]=typeof value==='function'?value(state[key]):value;};
 const deps={api,ApiError,performance,console:{info(){}},useCallback:fn=>fn,useEffect:fn=>{cleanup=fn();},user:state.data.user,
  studentAuthorityVersion:{current:0},dataVersion:{current:0},loadSequence:{current:0},loadRequests:{current:new Map()},hasAuthenticated:{current:true},
  updateContext:{current:{data:state.data,activeSession:null}},applySharedSessions,
  setData:setter('data'),setUser(){},setLoading(){},setSignInError:setter('signIn'),setBootstrapUnavailable:setter('appError'),setSharedSessionsUnavailable:setter('attendanceError'),
  setSelectedClass(){},setSelectedStudent(){},setSelectedTeacher(){},setZoomContext(){},setView(){},setActiveSession:setter('active'),setHistorySession:setter('history'),showNotice:setter('notice'),
  createUpdateRefresh:(read,options)=>createUpdateRefresh(read,{...options,setTimer:fn=>{timers.push(fn);return fn;},clearTimer:fn=>{const i=timers.indexOf(fn);if(i>=0)timers.splice(i,1);}}),
  subscribeTeacherUpdates:fn=>{listener=fn;return()=>{};},
 };
 const load=week=>compile(loadSource,{...deps,dashboardWeekStart:week},'return load;');
 compile(effectSource,{...deps,load:load('2026-10-19')});
 return{state,deps,load:load('2026-10-19'),week:load,notify:(scopes=['app'],reason='notification')=>listener({type:'invalidate',scopes,reason}),drain:async()=>{assert.ok(timers.length);await timers.shift()();},dispose:()=>cleanup()};
}
for(const role of ['TEACHER','MAIN_ADMIN'])test(`${role}: automatic failure then accepted peer update clears only read warning`,async()=>{
 const failure=new TypeError('offline');let fail=true;
 const h=harness(async()=>{if(fail)throw failure;return snapshot(role,'peer-pending');},role);
 h.notify();await h.drain();assert.equal(h.state.appError,true);assert.equal(h.state.data.upcoming[0].id,'initial');assert.equal(h.state.notice,'Zoom provider write failed');
 fail=false;await h.drain();assert.equal(h.state.appError,false);assert.equal(h.state.data.upcoming[0].id,'peer-pending');assert.equal(h.state.notice,'Zoom provider write failed');h.dispose();
});
test('overlapping weeks: discarded success cannot clear a newer failure or replace cached data',async()=>{
 const old=deferred(),current=deferred();let calls=0;const h=harness(()=>++calls===1?old.promise:current.promise);
 const a=h.load(),b=h.week('2026-10-26')();current.reject(new TypeError('offline'));await b;
 old.resolve(snapshot('TEACHER','old-week'));await a;assert.equal(h.state.appError,true);assert.equal(h.state.data.upcoming[0].id,'initial');h.dispose();
});
test('manual and live coalesced failure preserves original status for retry, including 401',async()=>{
 for(const status of [503,401]){
 const pending=deferred(),h=harness(()=>pending.promise),manual=h.load();const signal=new AbortController().signal;const live=h.load(0,signal);const error=new ApiError('original failure',status);
 const rejected=assert.rejects(live,value=>value===error);pending.reject(error);assert.equal(await manual,false);await rejected;
 assert.equal(h.state.appError,status!==401);if(status===401)assert.match(h.state.signIn,/expired/);h.dispose();
 }
});
test('aborted success/failure and disposed subscription do not set or clear stale-data state',async()=>{
 for(const succeed of [true,false]){
 const pending=deferred(),h=harness(()=>pending.promise),controller=new AbortController();h.state.appError=true;
 const read=h.load(0,controller.signal);controller.abort();if(succeed)pending.resolve(snapshot('TEACHER','aborted'));else pending.reject(new Error('aborted'));
 await read;assert.equal(h.state.appError,true);assert.equal(h.state.data.upcoming[0].id,'initial');h.dispose();
 }
 const pending=deferred(),h=harness(()=>pending.promise);h.notify();const read=h.drain();h.dispose();pending.reject(new Error('disposed'));await read;assert.equal(h.state.appError,false);
});
test('partial Attendance recovery does not hide failed full-app data; full read reconciles both',async()=>{
 let fail=true;const h=harness(async(_url,init)=>{if(fail)throw new Error('offline');return init?.method==='POST'?{sessions:[{id:'session',status:'OPEN',peerUpdated:true}]}:snapshot('TEACHER','full-recovery');});
 await h.load();h.notify(['attendance']);await h.drain();assert.equal(h.state.appError,true);assert.equal(h.state.attendanceError,true);
 fail=false;await h.drain();assert.equal(h.state.appError,true);assert.equal(h.state.attendanceError,false);assert.equal(h.state.data.sessions[0].peerUpdated,true);
 await h.load();assert.equal(h.state.appError,false);assert.equal(h.state.attendanceError,false);assert.equal(h.state.notice,'Zoom provider write failed');h.dispose();
});
test('peer notification during a running read discards it and applies the next authoritative projection',async()=>{
 const first=deferred(),next=deferred();let calls=0;const h=harness(()=>++calls===1?first.promise:next.promise);
 h.notify();const initial=h.drain();h.notify();first.resolve(snapshot('TEACHER','superseded'));await initial;assert.equal(h.state.data.upcoming[0].id,'initial');
 const latest=h.drain();next.resolve(snapshot('TEACHER','peer-current'));await latest;assert.equal(h.state.data.upcoming[0].id,'peer-current');assert.equal(h.state.appError,false);h.dispose();
});
test('Home displays one truthful read warning with Retry, independently of global action notices',()=>{
 assert.match(page,/\(bootstrapUnavailable\|\|sharedSessionsUnavailable\)&&data&&<div role="alert"/);
 assert.match(page,/Unable to refresh\. Showing the last loaded page\./);
 assert.doesNotMatch(effectSource,/showNotice\(/);
});
test('schedule-only success leaves failed app data visible; later app success leaves schedule error alone',async()=>{
 const zoom=readFileSync(new URL('../components/zoom-schedule.tsx',import.meta.url),'utf8');
 const start=zoom.indexOf('  const load = useCallback('),end=zoom.indexOf('  }, [weekStart, permissions.canRequest]);',start)+'  }, [weekStart, permissions.canRequest]);'.length;
 let appFails=true,scheduleFails=false,scheduleError='previous schedule read failure';
 const h=harness(async()=>{if(appFails)throw new Error('offline app');return snapshot();});
 const load=compile(zoom.slice(start,end),{useCallback:fn=>fn,permissions:{canRequest:true},scheduleRead:{current:null},latestLoad:{current:null},loadVersion:{current:0},weekStart:'2026-10-19',setLoading(){},setData(){},setSelected(){},setError:value=>{scheduleError=value;},loadSchedule:async()=>{if(scheduleFails)throw new Error('offline schedule');return{items:[]};}},'return load;');
 await h.load();await load(true);assert.equal(scheduleError,'');assert.equal(h.state.appError,true);
 scheduleFails=true;await load(true);assert.equal(scheduleError,'offline schedule');appFails=false;await h.load();assert.equal(h.state.appError,false);assert.equal(scheduleError,'offline schedule');h.dispose();
});
test('Teacher A, Teacher B and Admin apply peer Pending/lesson snapshots after recovery without replacing action errors',async()=>{
 let current='offline';const clients=['Teacher A','Teacher B','MAIN_ADMIN'].map(name=>harness(async()=>{if(current==='offline')throw new TypeError('offline');return{...snapshot(name==='MAIN_ADMIN'?'MAIN_ADMIN':'TEACHER',current),pendingBookings:[{id:'peer-pending'}]};},name==='MAIN_ADMIN'?'MAIN_ADMIN':'TEACHER'));
 for(const h of clients){h.notify();await h.drain();}
 current='peer-lesson';for(const h of clients){await h.drain();assert.equal(h.state.data.pendingBookings[0].id,'peer-pending');assert.equal(h.state.data.upcoming[0].id,'peer-lesson');assert.equal(h.state.appError,false);assert.equal(h.state.notice,'Zoom provider write failed');h.dispose();}
});
