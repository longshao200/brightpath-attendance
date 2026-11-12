import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compile } from './support/route-runtime.mjs';
const page=readFileSync(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
const start=page.indexOf('  const load = useCallback(async (version');
const source=page.slice(start,page.indexOf('  useEffect(',start));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const data=label=>({user:{id:label},classes:[],removedClasses:[],students:[],teachers:[]});
function harness(api) {
  const state={data:null,user:null,loading:true,unavailable:false,loadingChanges:[]};
  class ApiError extends Error{constructor(message,status){super(message);this.status=status;}}
  const deps={studentAuthorityVersion:{current:0},api,ApiError,useCallback:fn=>fn,dataVersion:{current:0},loadSequence:{current:0},loadRequests:{current:new Map()},hasAuthenticated:{current:true},
    setData:value=>{state.data=value;},setUser:value=>{state.user=value;},setSignInError(){},setSelectedClass(){},setSelectedStudent(){},setSelectedTeacher(){},setSharedSessionsUnavailable(){},setBootstrapUnavailable:value=>{state.unavailable=value;},setLoading:value=>{state.loading=value;state.loadingChanges.push(value);}};
  return{state,deps,ApiError,load:week=>compile(source,{...deps,dashboardWeekStart:week},'return load;')};
}
test('actual Home shares overlapping focus/manual refresh for the same version and week; never caches a completed read',async()=>{
  const pending=deferred();let calls=0;const h=harness(()=>{calls++;return pending.promise;}),load=h.load('2026-10-05');
  const a=load(),b=load();assert.equal(calls,1);assert.equal(h.state.loading,true);assert.equal(h.state.data,null);
  const confirmed=data('confirmed');pending.resolve(confirmed);assert.deepEqual(await Promise.all([a,b]),[confirmed,confirmed]);
  assert.equal(h.state.data,confirmed);assert.deepEqual(h.state.loadingChanges,[true,false]);assert.equal(h.deps.loadRequests.current.size,0);
  await load();assert.equal(calls,2,'a later authoritative refresh must still hit the API');
});
test('actual Home duplicate refresh failure stays visible, releases the flight and allows a fresh retry',async()=>{
  const pending=deferred();let calls=0;const h=harness(()=>++calls===1?pending.promise:Promise.resolve(data('retry'))),load=h.load('2026-10-05');
  const a=load(),b=load();pending.reject(new Error('QA network failure'));assert.deepEqual(await Promise.all([a,b]),[false,false]);assert.equal(h.state.unavailable,true);assert.equal(h.state.data,null);
  assert.equal((await load()).user.id,'retry');assert.equal(calls,2);assert.equal(h.state.unavailable,false);
});
test('actual Home post-save version cannot reuse a pre-mutation flight or accept its stale 401/finally',async()=>{
  const old=deferred(),fresh=deferred();let calls=0;const h=harness(()=>++calls===1?old.promise:fresh.promise),load=h.load('2026-10-05');
  const before=load();h.deps.dataVersion.current++;const after=load();assert.equal(calls,2);
  old.reject(new h.ApiError('stale unauthorised response',401));await before;assert.equal(h.state.loading,true);assert.equal(h.state.data,null);
  fresh.resolve(data('saved'));await after;assert.equal(h.state.user.id,'saved');assert.equal(h.state.loading,false);assert.equal(h.deps.loadRequests.current.size,0);
  await load(0);assert.equal(calls,2,'outdated caller cannot send another request');
});
test('actual Home a new week makes its own request and retains only the newest week result',async()=>{
  const first=deferred(),next=deferred(),urls=[];const h=harness(url=>{urls.push(url);return urls.length===1?first.promise:next.promise;});
  const a=h.load('2026-10-05')(),b=h.load('2026-10-12')();assert.equal(urls.length,2);assert.match(urls[1],/2026-10-12/);
  next.resolve(data('next-week'));await b;first.resolve(data('old-week'));await a;assert.equal(h.state.user.id,'next-week');assert.equal(h.deps.loadRequests.current.size,0);
});

test('background refresh keeps the authenticated page while pending but an authoritative 401 clears it',async()=>{
 const pending=deferred();let calls=0;const confirmed=data('confirmed'),h=harness(()=>++calls===1?Promise.resolve(confirmed):pending.promise),load=h.load('2026-10-05');
 await load();const refreshing=load();assert.equal(h.state.loading,true);assert.equal(h.state.data,confirmed);assert.equal(h.state.user.id,'confirmed');
 pending.reject(new h.ApiError('Expired',401));await refreshing;assert.equal(h.state.data,null);assert.equal(h.state.user,null);assert.equal(h.state.loading,false);
});
