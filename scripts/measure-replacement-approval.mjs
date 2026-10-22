// Real approval handlers + isolated SQLite/fake Zoom. Synthetic per-scope/query
// delays model round-trip cost; these are NOT deployed/Hyperdrive timings.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {zoomRepairFixture} from '../tests/support/zoom-repair-runtime.mjs';
import {compile} from '../tests/support/route-runtime.mjs';
import {strip} from '../tests/support/cross-account-runtime.mjs';
import * as occurrence from '../lib/zoom-occurrence-v3.mjs';
import * as classLifecycle from '../lib/zoom-class-lifecycle.mjs';
const baseline=process.argv[2]??'1f56146472ba36ab5873bf5a754a9f2fd09316cb';
const scopeDelay=Number(process.env.ZOOM_SCOPE_DELAY_MS??10),queryDelay=Number(process.env.ZOOM_QUERY_DELAY_MS??5);
for(const account of ['same','cross'])for(const sample of [1,2,3])for(const variant of ['before','after'])test(`${account} ${sample} ${variant}`,async t=>{
 const h=await zoomRepairFixture(t,false,true);
 const source=path=>variant==='before'?execFileSync('git',['show',`${baseline}:${path}`],{encoding:'utf8',maxBuffer:2e6}):readFileSync(path,'utf8');
 const v3=compile(strip(source('lib/zoom-lifecycle-v3.ts')),{...h.routeDeps,...h.zoom,...occurrence,zoomV3LessonAction:()=>{}},'return {bookSameAccountZoomV3,withCrossAccountZoomV3};');
 const book=compile(strip(source('lib/zoom-replacement-booking-lifecycle.ts')),{...h.routeDeps,...h.zoom,...h.sync,...classLifecycle,...v3,zoomV3LessonAction:()=>{}},'return bookZoomReplacement;');
 const deps={...h.routeDeps,...h.zoom,...h.sync,bookZoomReplacement:book,notifyPendingZoomBooking:async()=>{}};delete deps.addDays;
 const route=compile(strip(source('app/api/zoom-schedule/route.ts')),deps,'return {POST};');
 const bookingId=crypto.randomUUID(),providerAccountKey=account==='same'?'ZOOM_ACCOUNT_1':'ZOOM_ACCOUNT_2';
 const pending=await h.call('ngck','zoom-schedule',{action:'submit',bookingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',providerAccountKey,calendarSyncEnabled:false});
 assert.equal(pending.status,201);await h.drain();
 let scopes=0,queries=0,depth=0;const prepare=h.db.prepare.bind(h.db),batch=h.db.batch.bind(h.db);
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 h.db.prepare=sql=>{const st=prepare(sql);for(const name of ['first','all','run']){const run=st[name].bind(st);st[name]=async(...args)=>{queries++;if(!depth){scopes++;await pause(scopeDelay);}await pause(queryDelay);return run(...args);};}return st;};
 h.db.batch=async entries=>{scopes++;await pause(scopeDelay);depth++;try{return await batch(entries);}finally{depth--;}};
 h.calls.length=0;const started=performance.now();
 const result=await route.POST(new Request('https://qa.local/api/zoom-schedule',{method:'POST',headers:{cookie:h.cookies['qa-admin'],'content-type':'application/json'},body:JSON.stringify({action:'approve',bookingId,providerAccountKey})}));
 const body=await result.json();assert.equal(result.status,200,JSON.stringify(body));
 console.log('MEASURE '+JSON.stringify({variant,account,sample,scopeDelay,queryDelay,total_ms:Math.round(performance.now()-started),connectionScopes:scopes,applicationQueries:queries,serverTiming:result.headers.get('Server-Timing'),providerCalls:h.calls.map(c=>({account:c.account,method:c.method,resource:c.path.startsWith('/v2/users')?'host':'meeting'}))}));
});
