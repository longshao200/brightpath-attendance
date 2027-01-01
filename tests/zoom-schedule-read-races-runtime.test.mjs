import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compile} from './support/route-runtime.mjs';
const source=readFileSync(new URL('../components/zoom-schedule.tsx',import.meta.url),'utf8');
const start=source.indexOf('  const load = useCallback(');
const end=source.indexOf('  }, [weekStart, permissions.canRequest]);',start)+'  }, [weekStart, permissions.canRequest]);'.length;
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function harness(){
 const flights=[],state={data:{items:[{id:'cached'}]},error:'cached read failed',selected:null},version={current:0};
 const setter=key=>value=>{state[key]=typeof value==='function'?value(state[key]):value;};
 const load=compile(source.slice(start,end),{useCallback:fn=>fn,permissions:{canRequest:true},weekStart:'2026-10-19',scheduleRead:{current:null},latestLoad:{current:null},loadVersion:version,
  setLoading(){},setData:setter('data'),setError:setter('error'),setSelected:setter('selected'),loadSchedule:()=>{const flight=deferred();flights.push(flight);return flight.promise;}},'return load;');
 return {load,flights,state,version};
}
test('aborted successful schedule read cannot replace cached rows or clear their warning',async()=>{
 const h=harness(),controller=new AbortController();const read=h.load(true,false,controller.signal);controller.abort();h.flights[0].resolve({items:[{id:'aborted'}]});await read;
 assert.equal(h.state.data.items[0].id,'cached');assert.equal(h.state.error,'cached read failed');
});
test('superseded failure cannot re-raise warning after newer authoritative schedule succeeds',async()=>{
 const h=harness(),controller=new AbortController();const older=h.load(true,false,controller.signal).catch(()=>{h.state.error='Unable to read the latest schedule. Reconnecting will reconcile it.';});
 const newer=h.load(true,true);h.flights[1].resolve({items:[{id:'current'}]});await newer;h.flights[0].reject(new Error('old failure'));await older;
 assert.equal(h.state.data.items[0].id,'current');assert.equal(h.state.error,'');
});
test('current genuine read error remains visible and rejects to automatic retry; recovery clears it',async()=>{
 const h=harness(),controller=new AbortController(),failure=new Error('real backend failure');const read=h.load(true,false,controller.signal);const rejected=assert.rejects(read,e=>e===failure);h.flights[0].reject(failure);await rejected;
 assert.equal(h.state.error,'real backend failure');assert.equal(h.state.data.items[0].id,'cached');
 const recovered=h.load(true);h.flights[1].resolve({items:[{id:'recovered'}]});await recovered;assert.equal(h.state.error,'');assert.equal(h.state.data.items[0].id,'recovered');
});
// Approve on week 1, switch to week 2, then the action finishes: its callback still holds the load of week 1.
function weeks(){
 const flights=[],state={data:null},shared={scheduleRead:{current:null},latestLoad:{current:null},loadVersion:{current:0}};
 const effect=source.match(/  useEffect\(\(\) => \{ latestLoad\.current = .*\n/)?.[0]??'';
 const view=weekStart=>compile(source.slice(start,end)+'\n'+effect,{useCallback:fn=>fn,useEffect:fn=>{fn();},permissions:{canRequest:true},weekStart,...shared,
  setLoading(){},setError(){},setSelected(){},setData:value=>{state.data=value;},loadSchedule:url=>{const flight=deferred();flights.push({...flight,week:url.split('weekStart=')[1]});return flight.promise;}},'return load;');
 return {view,flights,state};
}
for(const afterSwitchLoaded of [true,false])test(`an action that finishes after a week switch refreshes the week on screen, not the old one (${afterSwitchLoaded?'new week loaded':'new week still loading'})`,async()=>{
 const h=weeks(),first=h.view('2027-01-04'),second=h.view('2027-01-11');
 const opened=second();
 const answer=flight=>flight.resolve({weekStart:flight.week});
 if(afterSwitchLoaded){answer(h.flights[0]);await opened;}
 const finished=first(true,true);
 h.flights.forEach(answer);await Promise.all([opened,finished]);
 assert.deepEqual(h.flights.map(flight=>flight.week),['2027-01-11','2027-01-11']);
 assert.equal(h.state.data.weekStart,'2027-01-11');
});
test('an action that finishes on the same week refreshes that week',async()=>{
 const h=weeks(),load=h.view('2027-01-04'),done=load(true,true);
 h.flights[0].resolve({weekStart:h.flights[0].week});await done;
 assert.deepEqual(h.flights.map(flight=>flight.week),['2027-01-04']);assert.equal(h.state.data.weekStart,'2027-01-04');
});
