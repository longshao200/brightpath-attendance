import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compile} from './support/route-runtime.mjs';
const page=readFileSync(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
const markSource=page.slice(page.indexOf('  async function mark(status:'),page.indexOf('  async function finish()'));
const finishSource=page.slice(page.indexOf('  async function finish()'),page.indexOf('\n  return (',page.indexOf('  async function finish()')));
test('actual Live Manual handler cannot overwrite a newer peer roster with an older mutation response',async()=>{
 let resolve;const pending=new Promise(r=>resolve=r),requests={current:0},applied={current:0},lock={current:false};let roster=[{id:'student',status:'PENDING'}];
 const mark=compile(markSource,{isOpen:true,selected:['student'],attendanceMutationLock:lock,requestVersion:requests,appliedVersion:applied,session:{id:'session'},setBusy(){},setError(){},setSelected(){},setRoster:next=>{roster=next;},post:()=>pending},'return mark;');
 const write=mark('PRESENT');applied.current=++requests.current;roster=[{id:'student',status:'ABSENT'}];resolve({roster:[{id:'student',status:'PRESENT'}]});await write;
 assert.equal(roster[0].status,'ABSENT');assert.equal(applied.current,2);assert.equal(lock.current,false);
});
test('actual Live Manual and Finalize handlers become read-only immediately for a peer-finalized session',async()=>{
 let calls=0;const deps={isOpen:false,selected:['student'],attendanceMutationLock:{current:false},post:()=>{calls++;},draft:{current:{save:()=>{calls++;}}}};
 const mark=compile(markSource,deps,'return mark;'),finish=compile(finishSource,deps,'return finish;');await mark('PRESENT');await finish();assert.equal(calls,0);assert.equal(deps.attendanceMutationLock.current,false);
});
