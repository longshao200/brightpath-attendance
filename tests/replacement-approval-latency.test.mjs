import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compile} from './support/route-runtime.mjs';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {timeDatabaseOperation,withDatabaseTimings,withoutDatabaseTimings} from '../lib/database-operation-timing.ts';

const component=readFileSync('components/zoom-schedule.tsx','utf8');
const requestSource=component.slice(component.indexOf('async function request('),component.indexOf('const SCHEDULE_LOAD_LIMIT_MS'));
for(const mode of ['network','unreadable','deadline'])for(const status of ['BOOKED','UNCONFIRMED'])test(`approval ${mode} response reconciles read-only to ${status}`,async()=>{
 const calls=[],timers=new Map();let timerId=0;
 const request=compile(requestSource,{
  window:{},beginUpdateMutation:()=>({id:'stable-mutation',done(){}}),
  setTimeout:(fn,ms)=>{const id=++timerId;timers.set(id,fn);if(mode==='deadline'&&ms===60000)queueMicrotask(fn);return id;},clearTimeout:id=>timers.delete(id),
  fetch:async(_url,init)=>{
   const body=JSON.parse(init.body);calls.push(body);
   if(body.action==='booking_status')return Response.json({ok:status==='BOOKED',status,lessonId:status==='BOOKED'?'exact-lesson':undefined});
   if(mode==='deadline')return new Promise(()=>{});
   if(mode==='network')throw new TypeError('connection lost after commit');
   return new Response('{broken',{status:200});
  },
 },'return request;');
 const run=request('/api/zoom-schedule',{method:'POST',body:JSON.stringify({action:'approve',bookingId:'exact-booking'})});
 if(status==='BOOKED')assert.equal((await run).lessonId,'exact-lesson');else await assert.rejects(run,/unconfirmed/);
 assert.deepEqual(calls,[{action:'approve',bookingId:'exact-booking'},{action:'booking_status',bookingId:'exact-booking'}]);
 assert.equal(timers.size,0);
});

for(const postgres of [false,true])test(`saved approval status requires current Main Admin and exact active published lesson (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await zoomRepairFixture(t,postgres),bookingId=crypto.randomUUID();
 const body={action:'submit',bookingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false};
 assert.equal((await h.call('ngck','zoom-schedule',body)).status,201);
 const check=actor=>h.call(actor,'zoom-schedule',{action:'booking_status',bookingId});
 assert.equal((await check('ngck')).status,403);assert.equal((await check('qa-admin')).body.status,'UNCONFIRMED');
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId,providerAccountKey:'ZOOM_ACCOUNT_1'});assert.equal(approved.status,200,JSON.stringify(approved));
 const before=h.calls.length;const saved=await check('qa-admin');assert.equal(saved.body.status,'BOOKED');assert.equal(saved.body.lessonId,approved.body.lessonId);assert.equal(h.calls.length,before);
 await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?",[approved.body.lessonId]);
 assert.equal((await check('qa-admin')).body.status,'UNCONFIRMED');assert.equal(h.calls.length,before);
});

test('approval database instrumentation separates phases, overlapping requests, failed queries and deferred Calendar without exposing SQL',async()=>{
 const logs=[],info=console.info;console.info=(name,value)=>logs.push({name,...value});
 try{
  const responses=await Promise.all([1,2].map(async count=>withDatabaseTimings(async()=>{
   for(let i=0;i<count;i++)await timeDatabaseOperation('connect',async()=>{});
   await assert.rejects(timeDatabaseOperation('query',async()=>{throw new Error('private-SQL-value');}));
   await withoutDatabaseTimings(()=>timeDatabaseOperation('query',async()=>{}));
   return Response.json({ok:true});
  })));
  assert.match(responses[0].headers.get('Server-Timing'),/db_connect.*1 calls/);assert.match(responses[1].headers.get('Server-Timing'),/db_connect.*2 calls/);
  assert.ok(logs.every(log=>log.query_calls===1));assert.doesNotMatch(JSON.stringify(logs),/private|SQL|token/);
 }finally{console.info=info;}
});

test('confirmed/reconciled approval refreshes once even when browser storage fails; duplicate clicks share the mutation guard',async()=>{
 const source=component.slice(component.indexOf('  async function review('),component.indexOf('  async function beginEdit('));
 const calls=[],mutationInFlight={current:false};let finish;
 const review=compile(source,{selected:{booking_id:'exact'},followExtra:()=>{},mutationInFlight,approvalAccountKey:'ZOOM_ACCOUNT_2',setBusy:v=>calls.push(['busy',v]),request:async()=>{calls.push(['approve']);await new Promise(resolve=>{finish=resolve;});return{ok:true,status:'BOOKED'};},signalMutation:()=>{throw new Error('storage denied');},setDrawer:v=>calls.push(['drawer',v]),notify:(...v)=>calls.push(['notice',...v]),load:async(...v)=>calls.push(['load',...v])},'return review;');
 const first=review('approve');await review('approve');finish();await first;
 assert.equal(calls.filter(c=>c[0]==='approve').length,1);assert.deepEqual(calls.find(c=>c[0]==='load'),['load',false,true]);assert.ok(calls.some(c=>c[0]==='drawer'&&c[1]===false));assert.equal(mutationInFlight.current,false);
});

test('new same-account approval stays within database round-trip budget and keeps provider pre/post verification',async t=>{
 const h=await zoomRepairFixture(t),bookingId=crypto.randomUUID();
 assert.equal((await h.call('ngck','zoom-schedule',{action:'submit',bookingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false})).status,201);
 await h.drain();
 let scopes=0,queries=0,depth=0;const prepare=h.db.prepare.bind(h.db),batch=h.db.batch.bind(h.db);
 h.db.prepare=sql=>{const st=prepare(sql);for(const method of ['first','all','run']){const run=st[method].bind(st);st[method]=(...args)=>{queries++;if(!depth)scopes++;return run(...args);};}return st;};
 h.db.batch=async entries=>{scopes++;depth++;try{return await batch(entries);}finally{depth--;}};
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(approved.status,200,JSON.stringify(approved));assert.ok(scopes<=28,`connection scopes: ${scopes}`);assert.ok(queries<=68,`application queries: ${queries}`);
 assert.deepEqual(h.calls.map(c=>c.method),['GET','GET','PATCH','GET']);
});
