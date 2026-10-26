import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestProviderExecutor } from '../lib/test-provider-executor.mjs';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import * as boundaries from '../lib/test-resource-boundaries.mjs';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const policy = { environment: 'test', project: TEST_RESOURCES.project, bucket: TEST_RESOURCES.bucket,
  origin: 'https://test.example.invalid', teacherOrigin: 'https://teacher.example.invalid', productionOrigin: 'https://prod.example.invalid',
  zoomAccount: 'synthetic-account', zoomHost: 'synthetic-host', zoomClient: 'synthetic-zoom-client',
  googleClient: 'synthetic-google-client', googleSubject: 'synthetic-subject', googleCalendar: 'synthetic@group.calendar.google.com',
  sender: 'sender@example.invalid', recipients: ['approved@example.invalid'], automaticCron: false,
  protectedIdentities: Object.fromEntries(['zoomAccount','zoomHost','zoomClient','googleClient','googleSubject','googleCalendar','sender'].map(k => [k,['synthetic-protected']])) };
const runtime = { ENVIRONMENT: 'test', TEST_ZOOM_ACCOUNT_ID: policy.zoomAccount, TEST_ZOOM_HOST_ID: policy.zoomHost,
  TEST_ZOOM_CLIENT_ID: policy.zoomClient, TEST_ZOOM_CLIENT_SECRET: 'synthetic-secret', TEST_GOOGLE_CLIENT_ID: policy.googleClient,
  TEST_GOOGLE_CLIENT_SECRET: 'synthetic-secret', TEST_GOOGLE_ACCOUNT_SUB: policy.googleSubject, TEST_GOOGLE_CALENDAR_ID: policy.googleCalendar,
  TEST_GOOGLE_REDIRECT_URI: `${policy.origin}/api/google-calendar/callback`, TEST_RESEND_API_KEY: 'synthetic-resend' };
const auth = { authorization: 'Bearer synthetic-token' };
const calendar = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(policy.googleCalendar)}/events`;
function fixture(overrides = {}) {
  const calls = [];
  const transport = async (url, init = {}) => {
    calls.push({ url, init });
    const target = new URL(url);
    assert.equal(init.redirect, 'error');
    if (overrides.transport) return overrides.transport(url, init);
    if (target.pathname === `/v2/users/${policy.zoomHost}`) return Response.json({ id: policy.zoomHost, account_id: policy.zoomAccount, ...overrides.host });
    if (target.pathname === '/tokeninfo') return Response.json({ aud: policy.googleClient, expires_in: 300, scope: 'https://www.googleapis.com/auth/calendar.events', ...overrides.token });
    if (target.pathname === '/v1/userinfo') return Response.json({ sub: policy.googleSubject, ...overrides.identity });
    if (target.pathname === '/v2/meetings/123' && (init.method ?? 'GET') === 'GET') return overrides.missing ? new Response(null,{status:404}) : Response.json({ id:123, host_id:policy.zoomHost, occurrences:[{occurrence_id:'occ-1'}], ...overrides.meeting });
    if (target.pathname.endsWith('/events/abc123') && (init.method ?? 'GET') === 'GET') return Response.json({ id:'abc123',extendedProperties:{private:{brightpathTestProject:TEST_RESOURCES.project}}, ...overrides.event });
    if (target.pathname.endsWith('/meetings') && init.method === 'POST') return Response.json({ id:456,host_id:policy.zoomHost });
    if (target.pathname === '/token' || target.pathname === '/oauth/token') return Response.json({ access_token:'synthetic-new-token',expires_in:300 });
    if (target.pathname === '/emails') return Response.json({ id:'synthetic-message' });
    return new Response(null,{status:204});
  };
  return { calls, api:createTestProviderExecutor(runtime,policy,transport), mutations:() => calls.filter(x=>['POST','PATCH','DELETE'].includes(x.init.method) && !x.url.includes('/token')) };
}
test('missing real policy or credentials cannot start any network request', () => {
  const tripwire = () => { throw new Error('NETWORK'); };
  assert.throws(()=>createTestProviderExecutor(runtime,null,tripwire),/TEST_ENVIRONMENT_REQUIRED/);
  assert.throws(()=>createTestProviderExecutor({...runtime,TEST_ZOOM_CLIENT_SECRET:''},policy,tripwire),/TEST_CREDENTIAL/);
});
for (const method of ['GET','PATCH','DELETE']) test(`Zoom ${method} verifies the actual provider host/account and resource`,async()=>{
  const f=fixture();
  const response=await f.api.zoom('https://api.zoom.us/v2/meetings/123',{method,headers:auth,...(method==='PATCH'?{body:JSON.stringify({duration:30})}:{})});
  assert.ok(response.ok);
  assert.equal(f.mutations().length,method==='GET'?0:1);
  assert.equal(f.calls[0].url,`https://api.zoom.us/v2/users/${policy.zoomHost}`);
});
for(const change of [{host:{account_id:'protected'}},{host:{id:'protected'}},{meeting:{host_id:'protected'}},{meeting:{id:999}}]) test(`Zoom foreign provider identity cannot be mutated: ${JSON.stringify(change)}`,async()=>{
  const f=fixture(change);
  await assert.rejects(f.api.zoom('https://api.zoom.us/v2/meetings/123',{method:'DELETE',headers:auth}),/TEST_ZOOM/);
  assert.equal(f.mutations().length,0);
});
test('Zoom creation preserves existing lifecycle payload and pins the configured host',async()=>{
  const f=fixture(); const body=JSON.stringify({topic:'Synthetic lifecycle',agenda:'existing-operation-marker',type:8,recurrence:{weekly_days:'2'}});
  await f.api.zoom(`https://api.zoom.us/v2/users/${policy.zoomHost}/meetings`,{method:'POST',headers:auth,body});
  assert.equal(f.mutations()[0].init.body,body);
  await assert.rejects(f.api.zoom('https://api.zoom.us/v2/users/protected/meetings',{method:'POST',headers:auth,body}),/ENDPOINT_REJECTED/);
});
test('Zoom exact occurrence requires fresh observed membership; missing deletion does not mutate',async()=>{
  const f=fixture();
  await assert.rejects(f.api.zoom('https://api.zoom.us/v2/meetings/123?occurrence_id=wrong',{method:'DELETE',headers:auth}),/OCCURRENCE_REJECTED/);
  assert.equal(f.mutations().length,0);
  const m=fixture({missing:true});
  assert.equal((await m.api.zoom('https://api.zoom.us/v2/meetings/123',{method:'DELETE',headers:auth})).status,404);
  assert.equal(m.mutations().length,0);
});
test('Zoom token exchange pins client/account and validates token host before returning it',async()=>{
  const f=fixture();
  const options={method:'POST',headers:{authorization:`Basic ${btoa(`${runtime.TEST_ZOOM_CLIENT_ID}:${runtime.TEST_ZOOM_CLIENT_SECRET}`)}`},body:new URLSearchParams({grant_type:'account_credentials',account_id:policy.zoomAccount})};
  assert.ok((await f.api.zoomToken('https://zoom.us/oauth/token',options)).ok);
  assert.ok(f.calls.some(x=>x.url.includes(`/users/${policy.zoomHost}`)));
  await assert.rejects(f.api.zoomToken('https://zoom.us/oauth/token',{...options,body:new URLSearchParams({grant_type:'account_credentials',account_id:'protected'})}),/OAUTH_REJECTED/);
});
for(const change of [{token:{aud:'protected'}},{token:{expires_in:0}},{token:{expires_in:undefined}},{token:{scope:'openid'}},{identity:{sub:'protected'}}]) test(`Google wrong client/expiry/scope/subject is rejected: ${JSON.stringify(change)}`,async()=>{
  const f=fixture(change);
  await assert.rejects(f.api.google(`${calendar}/abc123`,{method:'DELETE',headers:auth}),/TEST_GOOGLE/);
  assert.equal(f.mutations().length,0);
});
for(const method of ['GET','PATCH','DELETE']) test(`Google ${method} requires a Test-marked event and preserves exact calendar`,async()=>{
  const f=fixture();
  await f.api.google(`${calendar}/abc123`,{method,headers:auth,...(method==='PATCH'?{body:'{"summary":"Synthetic"}'}:{})});
  assert.equal(f.mutations().length,method==='GET'?0:1);
  if(method!=='GET')assert.match(f.mutations()[0].url,/sendUpdates=none$/);
});
test('Google rejects an unmarked existing event, primary calendar, arbitrary endpoint and unapproved attendees',async()=>{
  const f=fixture({event:{extendedProperties:{}}});
  await assert.rejects(f.api.google(`${calendar}/abc123`,{method:'DELETE',headers:auth}),/RESOURCE_REJECTED/);
  assert.equal(f.mutations().length,0);
  for(const url of ['https://www.googleapis.com/calendar/v3/calendars/primary/events','https://protected.invalid/events'])
    await assert.rejects(f.api.google(url,{method:'POST',headers:auth,body:'{}'}),/ENDPOINT_REJECTED/);
  await assert.rejects(f.api.google(calendar,{method:'POST',headers:auth,body:JSON.stringify({attendees:[{email:'student@example.invalid'}]})}),/RECIPIENT_REJECTED/);
});
test('Google creation adds Test provenance without changing existing event IDs or duplicate-prevention fields',async()=>{
  const f=fixture();
  await f.api.google(calendar,{method:'POST',headers:auth,body:JSON.stringify({id:'abc456',summary:'Synthetic',extendedProperties:{private:{lessonInstanceId:'synthetic-lesson'}}})});
  const body=JSON.parse(f.mutations()[0].init.body);
  assert.equal(body.id,'abc456'); assert.equal(body.extendedProperties.private.lessonInstanceId,'synthetic-lesson');
  assert.equal(body.extendedProperties.private.brightpathTestProject,TEST_RESOURCES.project);
});
test('Google refresh/exchange rejects wrong client/callback before sending and verifies returned token identity',async()=>{
  const f=fixture();
  const form=new URLSearchParams({client_id:runtime.TEST_GOOGLE_CLIENT_ID,client_secret:runtime.TEST_GOOGLE_CLIENT_SECRET,grant_type:'refresh_token',refresh_token:'synthetic-refresh'});
  assert.ok((await f.api.google('https://oauth2.googleapis.com/token',{method:'POST',body:form})).ok);
  form.set('client_id','protected');
  const before=f.calls.length;
  await assert.rejects(f.api.google('https://oauth2.googleapis.com/token',{method:'POST',body:form}),/OAUTH_REJECTED/);
  assert.equal(f.calls.length,before);
});
test('email requires one approved recipient and uses stable idempotency keys; never retries automatically',async()=>{
  const f=fixture();
  const options={method:'POST',headers:{authorization:`Bearer ${runtime.TEST_RESEND_API_KEY}`},body:JSON.stringify({from:policy.sender,to:['approved@example.invalid'],subject:'Synthetic',text:'Check'})};
  await f.api.email('https://api.resend.com/emails',options);
  await f.api.email('https://api.resend.com/emails',options);
  assert.equal(new Headers(f.calls[0].init.headers).get('Idempotency-Key'),new Headers(f.calls[1].init.headers).get('Idempotency-Key'));
  for(const body of [{from:policy.sender,to:['unknown@example.invalid']},{from:policy.sender,to:policy.recipients,cc:['other@example.invalid']},{from:'protected@example.invalid',to:policy.recipients}])
    await assert.rejects(f.api.email('https://api.resend.com/emails',{...options,body:JSON.stringify(body)}),/TEST_EMAIL/);
  assert.equal(f.calls.length,2);
});
test('network failures and redirects produce sparse errors and no retries',async()=>{
  const f=fixture({transport:async()=>{throw new Error('secret provider detail');}});
  await assert.rejects(f.api.zoom('https://api.zoom.us/v2/meetings/123',{headers:auth}),/^Error: TEST_PROVIDER_TRANSPORT_UNCONFIRMED$/);
  assert.equal(f.calls.length,1);
});

function networkConfiguration(reviewed){
  const source=readFileSync(new URL('../lib/test-provider-network.ts',import.meta.url),'utf8');
  const output=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const context={exports:{},URL,fetch,require:name=>name==='cloudflare:workers'?{env:runtime}:name.includes('test-provider-policy')?{reviewedTestProviderPolicy:reviewed}:name.includes('test-resource-boundaries')?boundaries:{createTestProviderExecutor}};
  vm.runInNewContext(output,context);return context.exports.testProviderConfiguration;
}
test('optional second Test Zoom account requires separate credentials and source-pinned identities',()=>{
  const configured={...policy,secondZoomAccount:{account:'synthetic-second-account',host:'synthetic-second-host',client:'synthetic-second-client'}};
  const second={...runtime,TEST_ZOOM_ACCOUNT_2_ACCOUNT_ID:configured.secondZoomAccount.account,TEST_ZOOM_ACCOUNT_2_HOST_ID:configured.secondZoomAccount.host,
    TEST_ZOOM_ACCOUNT_2_CLIENT_ID:configured.secondZoomAccount.client,TEST_ZOOM_ACCOUNT_2_CLIENT_SECRET:'synthetic-second-secret'};
  const result=networkConfiguration(configured)(second,'ZOOM_ACCOUNT_2');
  assert.equal(result.runtime.TEST_ZOOM_ACCOUNT_ID,configured.secondZoomAccount.account);
  assert.equal(result.runtime.TEST_ZOOM_CLIENT_SECRET,'synthetic-second-secret');
  assert.throws(()=>networkConfiguration(policy)(second,'ZOOM_ACCOUNT_2'),/SECOND_ACCOUNT_NOT_CONFIGURED/);
  assert.throws(()=>networkConfiguration(configured)(runtime,'ZOOM_ACCOUNT_2'),/TEST_CREDENTIAL/);
});
test('second Test account cannot reuse Account1 or protected identities',()=>{
  const configured={...policy,secondZoomAccount:{account:policy.zoomAccount,host:policy.zoomHost,client:policy.zoomClient}};
  const second={...runtime,TEST_ZOOM_ACCOUNT_2_ACCOUNT_ID:policy.zoomAccount,TEST_ZOOM_ACCOUNT_2_HOST_ID:policy.zoomHost,
    TEST_ZOOM_ACCOUNT_2_CLIENT_ID:policy.zoomClient,TEST_ZOOM_ACCOUNT_2_CLIENT_SECRET:'synthetic-second-secret'};
  assert.throws(()=>networkConfiguration(configured)(second,'ZOOM_ACCOUNT_2'),/TEST_PROTECTED_IDENTITY_REJECTED/);
});
