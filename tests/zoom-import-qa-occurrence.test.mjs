import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import * as importModel from '../lib/zoom-import.mjs';
import {mapWithConcurrency} from '../lib/bounded-concurrency.mjs';
import {ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, isZoomProviderAccountKey, zoomAccountRequiresHostIdentity, zoomProviderAccountLabel} from '../lib/zoom-provider-accounts.mjs';

const source=(await readFile(new URL('../app/api/zoom-import/route.ts',import.meta.url),'utf8')).replace(/\r\n/g,'\n').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const javascript=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const origin='https://brightpath-attendance-staging.shaolongho22214.workers.dev';
const now=Date.parse('2026-10-18T03:00:00Z');
class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
class ZoomApiError extends Error {constructor(status,zoomCode){super('DO_NOT_EXPOSE_PROVIDER_SECRET');this.status=status;this.zoomCode=zoomCode;}}
const admin={id:'qa-admin',role:'MAIN_ADMIN',actorRole:'MAIN_ADMIN',viewingAsTeacher:null};
const fixture=()=>({id:83465877569,host_id:'qa-host',topic:'BP-QA-PATCH-A1',type:8,timezone:'Asia/Kuala_Lumpur',duration:30,
  recurrence:{type:2,repeat_interval:1,weekly_days:'3',end_times:110,secret:'DO_NOT_EXPOSE_RECURRENCE'},
  join_url:'https://example.zoom.us/j/83465877569?pwd=DO_NOT_EXPOSE_JOIN_PASSWORD',
  password:'DO_NOT_EXPOSE_PASSWORD',start_url:'https://example.zoom.us/s/secret',access_token:'DO_NOT_EXPOSE_TOKEN',agenda:'DO_NOT_EXPOSE_AGENDA',
  occurrences:['2026-10-27','2026-11-03','2026-11-10'].map((date,i)=>({occurrence_id:`qa-occ-${i}`,start_time:`${date}T02:00:00Z`,duration:30,status:'available',secret:'DO_NOT_EXPOSE_OCCURRENCE'}))});

function harness(options={}){
  const calls=[],logs=[],meeting=fixture();options.mutate?.(meeting);
  const env={ENVIRONMENT:'staging',ZOOM_OCCURRENCE_QA_ENABLED:'true',ZOOM_OCCURRENCE_QA_EXPIRES_AT:'2026-10-18T04:00:00Z',...options.env};
  const deps={env,Date:Clock,...importModel,mapWithConcurrency,ZOOM_SELECTABLE_PROVIDER_ACCOUNTS,isZoomProviderAccountKey,zoomAccountRequiresHostIdentity,zoomProviderAccountLabel,ZoomApiError,ZOOM_ACCOUNT_1:'ZOOM_ACCOUNT_1',ZOOM_ACCOUNT_2:'ZOOM_ACCOUNT_2',
    console:{info:(...args)=>logs.push(args),error:(...args)=>logs.push(args)},
    requireUser:async()=>{calls.push('auth');if(options.authError)throw options.authError;return options.user??admin;},
    currentSessionHash:async()=>options.sessionHash===undefined?'synthetic-private-session-hash':options.sessionHash,
    getZoomAccessToken:async account=>{calls.push(['token',account]);if(options.tokenError)throw options.tokenError;return 'synthetic-private-token';},
    getZoomMeeting:async(account,token,id)=>{calls.push(['detail',account,id]);assert.equal(token,'synthetic-private-token');if(options.detailError)throw options.detailError;return{status:options.detailStatus??200,data:meeting};},
    listZoomUsers:async account=>{calls.push(['users',account]);return{data:{users:options.hosts??[{id:'qa-host',display_name:'Online Zoom Tuition',email:'DO_NOT_EXPOSE_HOST_EMAIL'}]}};},
    listZoomMeetings:async()=>{assert.fail('QA diagnostic must never enumerate meeting lists');},
    getDb:()=>{assert.fail('QA diagnostic must not import, save, or query business records');},
  };
  const route=new Function(...Object.keys(deps),javascript+'\nreturn {GET,POST};')(...Object.values(deps));
  const get=async(path='?qa=BP-QA-PATCH-A1',headers={})=>{
    const response=await route.GET(new Request((options.origin??origin)+'/api/zoom-import'+path,{headers}));
    return{status:response.status,headers:response.headers,body:await response.json()};
  };
  return{get,route,calls,logs,meeting,deps};
}
const providerCalls=h=>h.calls.filter(Array.isArray);

test('exact detailed Account 1 read exposes real selector metadata without import or shared normalization',async()=>{
  const h=harness(),r=await h.get();assert.equal(r.status,200);
  assert.deepEqual(providerCalls(h),[['token','ZOOM_ACCOUNT_1'],['detail','ZOOM_ACCOUNT_1',83465877569],['users','ZOOM_ACCOUNT_1']]);
  assert.equal(r.body.targetOccurrenceId,'qa-occ-1');assert.equal(r.body.hostId,'qa-host');assert.equal(r.body.hostMembershipVerified,true);
  assert.equal(r.body.recurrence.endTimes,110);assert.equal(r.body.occurrences.length,3);
  assert.deepEqual(r.body.occurrences[1],{occurrenceId:'qa-occ-1',startTime:'2026-11-03T02:00:00.000Z',duration:30,status:'available'});
  assert.equal(r.body.mutationReadiness,'NOT_EVALUATED');assert.equal(r.body.grantedScopes,'NOT_VERIFIED');
  assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal(r.headers.get('x-content-type-options'),'nosniff');
  assert.equal(r.headers.get('access-control-allow-origin'),null);
  assert.doesNotMatch(JSON.stringify([r.body,h.logs]),/DO_NOT_EXPOSE|synthetic-private/);
  assert.deepEqual(Object.keys(r.body.occurrences[0]).sort(),['duration','occurrenceId','startTime','status']);
});
test('join fingerprint compares only inside the same session and never publishes the link',async()=>{
  const a=(await harness().get()).body.joinLink;
  assert.match(a.fingerprint,/^[a-f0-9]{64}$/);assert.equal(a.comparisonScope,'CURRENT_ADMIN_SESSION');
  assert.equal((await harness().get()).body.joinLink.fingerprint,a.fingerprint);
  assert.notEqual((await harness({sessionHash:'different-session'}).get()).body.joinLink.fingerprint,a.fingerprint);
  assert.notEqual((await harness({mutate:m=>{m.join_url+='changed';}}).get()).body.joinLink.fingerprint,a.fingerprint);
});

for(const env of [
  {ENVIRONMENT:'production'},{ENVIRONMENT:undefined},{ZOOM_OCCURRENCE_QA_ENABLED:undefined},{ZOOM_OCCURRENCE_QA_ENABLED:'false'},
  {ZOOM_OCCURRENCE_QA_ENABLED:'TRUE'},{ZOOM_OCCURRENCE_QA_EXPIRES_AT:undefined},{ZOOM_OCCURRENCE_QA_EXPIRES_AT:''},
  {ZOOM_OCCURRENCE_QA_EXPIRES_AT:'2026-10-18T03:00:00Z'},{ZOOM_OCCURRENCE_QA_EXPIRES_AT:'2026-10-17T04:00:00Z'},
  {ZOOM_OCCURRENCE_QA_EXPIRES_AT:'2026-10-20T04:00:00Z'},{ZOOM_OCCURRENCE_QA_EXPIRES_AT:'tomorrow'},
  {ZOOM_OCCURRENCE_QA_EXPIRES_AT:'2026-10-18T04:00:00'},{ZOOM_OCCURRENCE_QA_EXPIRES_AT:'2026-02-30T04:00:00Z'},
])test(`disabled/expired/malformed staging gate: ${JSON.stringify(env)}`,async()=>{
  const h=harness({env});assert.equal((await h.get()).status,404);assert.deepEqual(h.calls,[]);
});
for(const value of ['https://example.test','http://brightpath-attendance-staging.shaolongho22214.workers.dev',origin+'.evil.test',origin+':444'])
test(`exact staging origin enforced: ${value}`,async()=>{const h=harness({origin:value});assert.equal((await h.get()).status,404);assert.deepEqual(h.calls,[]);});
for(const path of ['?qa=other','?qa=','?qa=BP-QA-PATCH-A1&meetingId=123','?qa=BP-QA-PATCH-A1&account=ZOOM_ACCOUNT_2','?qa=BP-QA-PATCH-A1&occurrence_id=123','?qa=BP-QA-PATCH-A1&qa=BP-QA-PATCH-A1'])
test(`arbitrary selectors rejected: ${path}`,async()=>{const h=harness();assert.equal((await h.get(path)).status,400);assert.deepEqual(h.calls,[]);});
for(const headers of [{origin:'https://evil.test'},{'sec-fetch-site':'cross-site'}])test('cross-site diagnostic rejected before provider access '+JSON.stringify(headers),async()=>{
  const h=harness();assert.equal((await h.get(undefined,headers)).status,403);assert.deepEqual(h.calls,[]);
});
for(const user of [{...admin,role:'TEACHER'},{...admin,actorRole:'TEACHER'},{...admin,viewingAsTeacher:{id:'teacher'}}])
test('Main Admin actor without Teacher View required '+JSON.stringify(user),async()=>{const h=harness({user});assert.equal((await h.get()).status,403);assert.deepEqual(providerCalls(h),[]);});
for(const options of [{authError:new Response('secret',{status:401})},{sessionHash:null}])test('missing/expired session is denied safely '+JSON.stringify(options),async()=>{
  const h=harness(options),r=await h.get();assert.equal(r.status,401);assert.deepEqual(providerCalls(h),[]);assert.doesNotMatch(JSON.stringify(r.body),/secret/);
});

const invalidMeetings={
  'wrong meeting':m=>{m.id=111;},'wrong topic':m=>{m.topic='real teaching meeting';},'wrong type':m=>{m.type=2;},
  'wrong timezone':m=>{m.timezone='UTC';},'wrong duration':m=>{m.duration=60;},'wrong host':m=>{m.host_id='other-host';},
  'missing host':m=>{delete m.host_id;},'missing recurrence':m=>{delete m.recurrence;},'daily recurrence':m=>{m.recurrence.type=1;},
  'wrong interval':m=>{m.recurrence.repeat_interval=2;},'wrong weekday':m=>{m.recurrence.weekly_days='2';},
  'unsafe recurrence end':m=>{m.recurrence.end_date_time='DO_NOT_EXPOSE';},'invalid recurrence count':m=>{m.recurrence.end_times=-1;},
  'missing occurrences':m=>{delete m.occurrences;},'empty occurrences':m=>{m.occurrences=[];},
  'missing target':m=>{m.occurrences.splice(1,1);},'deleted target':m=>{m.occurrences[1].status='deleted';},
  'duplicate target':m=>{m.occurrences.push({...m.occurrences[1],occurrence_id:'another'});},
  'duplicate occurrence ID':m=>{m.occurrences[2].occurrence_id=m.occurrences[0].occurrence_id;},
  'missing occurrence ID':m=>{delete m.occurrences[0].occurrence_id;},'unsafe occurrence ID':m=>{m.occurrences[0].occurrence_id='<secret>';},
  'invalid occurrence time':m=>{m.occurrences[0].start_time='invalid';},'ambiguous occurrence timezone':m=>{m.occurrences[0].start_time='2026-10-27T02:00:00';},
  'wrong target duration':m=>{m.occurrences[1].duration=60;},'invalid occurrence status':m=>{m.occurrences[0].status='secret';},
  'invalid occurrence duration':m=>{m.occurrences[0].duration=0;},
  'missing join link':m=>{delete m.join_url;},'foreign join link':m=>{m.join_url='https://evil.test/secret';},
  'non-HTTPS join link':m=>{m.join_url='http://zoom.us/j/83465877569';},'credential-bearing join link':m=>{m.join_url='https://secret@zoom.us/j/1';},
};
for(const [name,mutate] of Object.entries(invalidMeetings))test(`provider metadata fails closed: ${name}`,async()=>{
  const h=harness({mutate}),r=await h.get();assert.equal(r.status,502);assert.equal(r.body.code,'QA_METADATA_UNVERIFIED');assert.doesNotMatch(JSON.stringify([r.body,h.logs]),/DO_NOT_EXPOSE|real teaching|evil.test/);
});
test('host display name alone is not ownership; account-qualified membership required',async()=>{
  const h=harness({hosts:[{id:'other-host',display_name:'Online Zoom Tuition'}]});assert.equal((await h.get()).status,502);
});
test('saved host ID with an unexpected name is rejected',async()=>{
  const h=harness({hosts:[{id:'qa-host',display_name:'Unexpected host'}]});assert.equal((await h.get()).status,502);
});
for(const error of [new ZoomApiError(403,4711),new ZoomApiError(404,3001),new Error('DO_NOT_EXPOSE_TOKEN')])
test('detailed GET failure never falls back to meeting-list data '+error.name,async()=>{
  const h=harness({detailError:error}),r=await h.get();assert.equal(r.status,502);assert.equal(r.body.code,'QA_PROVIDER_READ_FAILED');
  assert.deepEqual(providerCalls(h),[['token','ZOOM_ACCOUNT_1'],['detail','ZOOM_ACCOUNT_1',83465877569]]);
  assert.doesNotMatch(JSON.stringify([r.body,h.logs]),/DO_NOT_EXPOSE/);
  if(error instanceof ZoomApiError){assert.equal(r.body.providerStatus,error.status);assert.equal(r.body.providerCode,error.zoomCode);}
});
test('OAuth error is sanitized and no meeting is read',async()=>{const h=harness({tokenError:new Error('DO_NOT_EXPOSE_CLIENT_SECRET')});assert.equal((await h.get()).status,502);assert.equal(providerCalls(h).length,1);assert.deepEqual(h.logs,[]);});
test('non-200 detail response is not a verified snapshot',async()=>{assert.equal((await harness({detailStatus:206}).get()).status,502);});

test('ordinary Import GET keeps the same meeting ID separate across the three selectable accounts and never exposes diagnostic fields',async()=>{
  const h=harness({env:{ZOOM_OCCURRENCE_QA_ENABLED:'false'}});
  h.deps.getDb=()=>({prepare:()=>({bind(){return this;},all:async()=>({results:[]})})});
  h.deps.resolveZoomMeetingHost=async(account,token)=>{
    assert.ok(ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.some(row=>row.key===account));
    assert.equal(token,'synthetic-private-token');
    return{host:{id:'qa-host',display_name:'Online Zoom Tuition'}};
  };
  h.deps.listZoomMeetings=async()=>({data:{meetings:[fixture()]}});
  const route=new Function(...Object.keys(h.deps),javascript+'\nreturn {GET};')(...Object.values(h.deps));
  const response=await route.GET(new Request(origin+'/api/zoom-import')),body=await response.json();
  assert.equal(response.status,200);assert.deepEqual(body.accounts.map(row=>row.providerAccountKey), ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_4','ZOOM_ACCOUNT_3']);
  assert.deepEqual(body.meetings.map(row=>[row.providerAccountKey,row.meetingId,row.hostId]), body.accounts.map(row=>[row.providerAccountKey,'83465877569','qa-host']));
  assert.deepEqual(Object.keys(body.meetings[0].occurrences[0]).sort(),['duration','startTime','status']);
  assert.equal(body.meetings[0].targetOccurrenceId,undefined);assert.equal(body.meetings[0].joinLink,undefined);
  const validToken = h.deps.getZoomAccessToken;
  h.deps.getZoomAccessToken = async account => {
    if (account === 'ZOOM_ACCOUNT_3') throw new ZoomApiError(401, 124);
    return validToken(account);
  };
  const partialRoute=new Function(...Object.keys(h.deps),javascript+'\nreturn {GET};')(...Object.values(h.deps));
  const partial=await (await partialRoute.GET(new Request(origin+'/api/zoom-import'))).json();
  assert.equal(partial.partial,true);
  assert.deepEqual(partial.accounts.map(row=>row.status), ['LOADED','LOADED','ERROR']);
  assert.deepEqual(partial.meetings.map(row=>row.providerAccountKey), ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_4']);
  assert.doesNotMatch(JSON.stringify(partial), /DO_NOT_EXPOSE/);
});
test('staging configuration ships disabled without an active expiry',async()=>{
  const config=await readFile(new URL('../wrangler.staging.jsonc',import.meta.url),'utf8');
  assert.match(config,/"ZOOM_OCCURRENCE_QA_ENABLED": "false"/);assert.match(config,/"ZOOM_OCCURRENCE_QA_EXPIRES_AT": ""/);
});
test('QA query cannot enter the existing POST/ignore mutation handler',async()=>{
  const h=harness();const response=await h.route.POST(new Request(origin+'/api/zoom-import?qa=BP-QA-PATCH-A1',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'ignore',providerAccountKey:'ZOOM_ACCOUNT_1',meetingId:'83465877569'})}));
  assert.equal(response.status,405);assert.equal(response.headers.get('allow'),'GET');assert.deepEqual(h.calls,[]);
});
