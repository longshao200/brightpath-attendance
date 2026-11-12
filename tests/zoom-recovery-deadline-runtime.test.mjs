import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { compile } from './support/route-runtime.mjs';
import { reconcileLessonRequest } from '../lib/lesson-request-reconciliation.mjs';
import { ZoomTokenCache } from '../lib/zoom-token-cache.mjs';
const source=(await readFile(new URL('../lib/zoom-api.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
for(const kind of ['token-fetch','token-body','meeting-fetch','meeting-body','error-body']) test(`Zoom ${kind} deadline aborts and settles without credential disclosure`,async()=>{
 let deadline,signal;const logs=[];
 const api=compile(source,{env:{ZOOM_ACCOUNT_ID:'synthetic-account',ZOOM_CLIENT_ID:'synthetic-client',ZOOM_CLIENT_SECRET:'synthetic-secret'},ZoomTokenCache,
  console:{info:(...args)=>logs.push(args)},setTimeout:(fn,ms)=>{assert.equal(ms,8000);deadline=fn;return 1;},clearTimeout(){},
  fetch:async(url,init)=>{signal=init.signal;if(kind.endsWith('fetch'))return new Promise(()=>{});return{ok:kind!=='error-body',status:kind==='error-body'?403:200,json:()=>new Promise(()=>{})};}},'return {getZoomAccessToken,getZoomMeeting};');
 const pending=kind.startsWith('token')?api.getZoomAccessToken('ZOOM_ACCOUNT_1'):api.getZoomMeeting('ZOOM_ACCOUNT_2','synthetic-token',202);
 deadline();await assert.rejects(pending,error=>error.status===504&&error.message==='zoom_api_request_failed');assert.equal(signal.aborted,true);assert.equal(JSON.stringify(logs).includes('synthetic-secret'),false);
});
for(const scope of [undefined,'meeting:read:meeting:admin','meeting:read:meeting:admin meeting:update:status:admin']) test(`OAuth scope metadata ${scope??'not returned'} is account qualified and safe`,async()=>{
 const logs=[];let requests=0;const api=compile(source,{env:{ZOOM_ACCOUNT_2_ACCOUNT_ID:'synthetic-account',ZOOM_ACCOUNT_2_CLIENT_ID:'synthetic-client',ZOOM_ACCOUNT_2_CLIENT_SECRET:'synthetic-secret'},ZoomTokenCache,
 console:{info:(...args)=>logs.push(args)},fetch:async()=>{requests++;return Response.json({access_token:'synthetic-token',expires_in:3600,scope});}},'return {getZoomAccessToken};');
 assert.equal(await api.getZoomAccessToken('ZOOM_ACCOUNT_2'),'synthetic-token');assert.equal(await api.getZoomAccessToken('ZOOM_ACCOUNT_2'),'synthetic-token');assert.equal(requests,1);
 assert.deepEqual(logs[0][1],{providerAccountKey:'ZOOM_ACCOUNT_2',freshToken:true,recoverScopePresent:scope===undefined?null:scope.includes('meeting:update:status:admin')});
 assert.doesNotMatch(JSON.stringify(logs),/synthetic-token|synthetic-secret|synthetic-client|synthetic-account/);
});

for(const file of ['../components/workspace/brightpath-workspace.tsx','../components/zoom-schedule.tsx'])for(const phase of ['fetch','body'])test(`actual lifecycle client ${file}/${phase} times out with unconfirmed status and releases request`,async()=>{
 const text=await readFile(new URL(file,import.meta.url),'utf8');const name=file.includes('brightpath-workspace')?'api':'request';const start=text.indexOf(`async function ${name}(`),end=text.indexOf('\n}',start)+2;let deadline,signal;
 let checked=false;const request=compile(text.slice(start,end),{reconcileLessonRequest:async intent=>{checked=true;assert.equal(intent.action,'restore_lesson');assert.ok(intent.operationId);throw new Error('final status is unconfirmed');},window:undefined,beginUpdateMutation:()=>assert.fail('SSR has no client mutation'),fetch:async(url,init)=>{signal=init.signal;return phase==='fetch'?new Promise(()=>{}):{json:()=>new Promise(()=>{})};},setTimeout:(fn,ms)=>{assert.equal(ms,60000);deadline=fn;return 1;},clearTimeout(){}},`return ${name};`);
 const pending=request('/api/app',{method:'POST',body:JSON.stringify({action:'restore_lesson',occurrenceId:'exact'})});deadline();await assert.rejects(pending,/final status is unconfirmed/);assert.equal(signal.aborted,true);assert.equal(checked,true);
});

for(const status of ['CONFIRMED','UNCONFIRMED','SUPERSEDED'])test(`receipt reconciliation ${status} never replays a mutation`,async()=>{
 const calls=[],intent={action:'cancel_lesson',operationId:'synthetic-operation',classId:'class',occurrenceId:'exact'};
 const run=reconcileLessonRequest(intent,async(url,init)=>{calls.push(JSON.parse(init.body));assert.equal(url,'/api/zoom-schedule');return Response.json({status,result:{ok:true,cancelledOccurrence:{id:'exact'}}});},async()=>{});
 if(status==='CONFIRMED')assert.equal((await run).cancelledOccurrence.id,'exact');else await assert.rejects(run,/unconfirmed/);
 assert.equal(calls.length,status==='UNCONFIRMED'?3:1);assert.ok(calls.every(c=>c.action==='lifecycle_status'&&c.lessonAction==='cancel_lesson'&&c.operationId===intent.operationId));
});
for(const file of ['../components/workspace/brightpath-workspace.tsx','../components/zoom-schedule.tsx'])for(const failure of ['network','unreadable acknowledgement'])test(`actual lifecycle client reconciles ${file}/${failure} without replay`,async()=>{
 const source=await readFile(new URL(file,import.meta.url),'utf8'),name=file.includes('brightpath-workspace')?'api':'request',start=source.indexOf(`async function ${name}(`),end=source.indexOf('\n}',start)+2;
 let writes=0,reads=0;const receipt={ok:true,cancelledOccurrence:{id:'exact'}};
 const request=compile(source.slice(start,end),{window:undefined,reconcileLessonRequest:async intent=>{reads++;assert.equal(intent.operationId,'stable-operation');assert.equal(intent.occurrenceId,'exact');return receipt;},fetch:async()=>{writes++;if(failure==='network')throw new TypeError('response lost');return{ok:true,json:async()=>{throw new SyntaxError('partial response');}};}},`return ${name};`);
 const result=await request('/api/app',{method:'POST',body:JSON.stringify({action:'cancel_lesson',occurrenceId:'exact',operationId:'stable-operation'})});
 assert.deepEqual(result,receipt);assert.equal(writes,1);assert.equal(reads,1);
});
