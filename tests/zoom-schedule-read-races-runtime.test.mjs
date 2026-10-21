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
 const load=compile(source.slice(start,end),{useCallback:fn=>fn,permissions:{canRequest:true},weekStart:'2026-10-19',scheduleRead:{current:null},loadVersion:version,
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
