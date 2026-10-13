import test from 'node:test';
import assert from 'node:assert/strict';
import {dismissHistoricalRemovalNotice,historicalRemovalNoticeDismissed,HISTORICAL_REMOVAL_DISMISSAL_KEY} from '../lib/historical-removal-notice.mjs';
import {studentFixture,operation} from './support/student-removal-runtime.mjs';
const store=()=>{const entries=new Map();return {entries,getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v)};};
const run=(op='old-operation',accountId='qa-admin')=>({accountId,batches:[{operationId:op,studentIds:['a','b'],state:'unconfirmed',results:['a','b'].map(studentId=>({studentId,status:'UNCONFIRMED',reason:'Receipt missing'}))}]});

test('dismissal persists in separate presentation storage through refresh/logout/login and is isolated by account/exact operation',()=>{
 const storage=store(),original=run(),snapshot=structuredClone(original);storage.setItem('brightpath:pending-student-removal','original journal bytes');
 assert.equal(historicalRemovalNoticeDismissed(storage,original),false);dismissHistoricalRemovalNotice(storage,original);
 assert.equal(historicalRemovalNoticeDismissed(storage,structuredClone(original)),true);assert.equal(historicalRemovalNoticeDismissed(storage,run('old-operation','another-account')),false);assert.equal(historicalRemovalNoticeDismissed(storage,run('second-operation')),false);assert.equal(historicalRemovalNoticeDismissed(storage,run('new-operation')),false);
 assert.equal(historicalRemovalNoticeDismissed(storage,original),true);assert.deepEqual(original,snapshot);assert.equal(storage.getItem('brightpath:pending-student-removal'),'original journal bytes');assert.equal(storage.entries.size,2);assert.ok([...storage.entries.keys()].some(key=>key.startsWith(HISTORICAL_REMOVAL_DISMISSAL_KEY)));
});

for(const status of ['SUCCEEDED','FAILED','SUPERSEDED'])test(`new authoritative ${status} resurfaces a dismissed notification without clearing journals or changing outcomes`,()=>{
 const storage=store(),original=run();dismissHistoricalRemovalNotice(storage,original);const update=structuredClone(original);update.batches[0].results[1].status=status;
 assert.equal(historicalRemovalNoticeDismissed(storage,update),false);assert.equal(historicalRemovalNoticeDismissed(storage,original),true);dismissHistoricalRemovalNotice(storage,update);assert.equal(historicalRemovalNoticeDismissed(storage,update),true);
});

test('polling, reason/timing changes and row ordering do not reopen an unchanged outcome; supersession receipt change does',()=>{
 const storage=store(),original=run();dismissHistoricalRemovalNotice(storage,original);const polled=structuredClone(original);polled.batches[0].state='running';polled.batches[0].results.reverse();polled.batches[0].results[0].reason='Temporary status outage';polled.batches[0].verificationAttempts=[{at:'2099-01-01'}];assert.equal(historicalRemovalNoticeDismissed(storage,polled),true);
 polled.batches[0].supersession={operationId:'new-confirmed-receipt'};assert.equal(historicalRemovalNoticeDismissed(storage,polled),false);
});

test('grouped notice dismisses only its exact operation IDs; an additional operation remains visible',()=>{
 const storage=store(),group=run('first');group.batches.push(run('second').batches[0]);dismissHistoricalRemovalNotice(storage,group);assert.equal(historicalRemovalNoticeDismissed(storage,run('first')),true);assert.equal(historicalRemovalNoticeDismissed(storage,run('second')),true);group.batches.push(run('third').batches[0]);assert.equal(historicalRemovalNoticeDismissed(storage,group),false);
});

test('immediate in-memory dismissal remains presentation-only when browser storage is unavailable',()=>{
 const original=run();const memory=dismissHistoricalRemovalNotice({setItem(){throw new Error('Storage unavailable');}},original);assert.equal(historicalRemovalNoticeDismissed(undefined,original,memory),true);assert.equal(original.batches[0].results[0].status,'UNCONFIRMED');
});

for(const pg of [false,true])test(`${pg?'PGlite':'SQLite'} dismissal preserves Student/receipt/Recovery/audit records and local operation journals`,async t=>{
 const h=await studentFixture(t,pg),ids=await h.seed(2,true),op=operation(9000);await h.remove([ids[0]],op);
 const tables=['students','student_removal_operations','recovery_snapshots','audit_logs'];const before=await Promise.all(tables.map(table=>h.exec(`SELECT * FROM ${table} ORDER BY id`)));const batches=h.stats().transaction_batches;
 const notice={accountId:'qa-admin',batches:[{operationId:operation(9001),studentIds:[ids[1]],state:'unconfirmed',results:[{studentId:ids[1],status:'UNCONFIRMED',reason:'Unknown'}]}]},storage=store(),journal=JSON.stringify(notice);storage.setItem('brightpath:student-bulk-operation-v2:qa-admin',journal);
 dismissHistoricalRemovalNotice(storage,notice);assert.equal(historicalRemovalNoticeDismissed(storage,notice),true);assert.equal(storage.getItem('brightpath:student-bulk-operation-v2:qa-admin'),journal);assert.equal(h.stats().transaction_batches,batches);assert.deepEqual(await Promise.all(tables.map(table=>h.exec(`SELECT * FROM ${table} ORDER BY id`))),before);
});
