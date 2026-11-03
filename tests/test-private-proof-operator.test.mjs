import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {runPrivateProof,receiptFrom as readReceipt,verifyProofRelease,PROBE_BANNER,telemetryQuery} from '../scripts/run-test-private-proof.mjs';
import {build} from 'esbuild';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
const root=fileURLToPath(new URL('..',import.meta.url));
// Real git-show validation must not depend on history absent from depth-one CI checkouts.
const fixtureRoot=mkdtempSync(join(tmpdir(),'brightpath-proof-fixture-'));
after(()=>{
  assert.ok(resolve(fixtureRoot).startsWith(join(resolve(tmpdir()),'brightpath-proof-fixture-')));
  rmSync(fixtureRoot,{recursive:true,force:true});
});
const git=(...args)=>execFileSync('git',args,{cwd:fixtureRoot,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
git('init','--quiet');
for(const file of ['scripts/test-release-preflight-worker.mjs','lib/test-database-capability.mjs','lib/test-resource-boundaries.mjs']){
  mkdirSync(join(fixtureRoot,file.split('/')[0]),{recursive:true});
  copyFileSync(join(root,file),join(fixtureRoot,file));
}
git('add','.');
git('-c','user.name=Test Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','--quiet','-m','Synthetic proof release');
const RELEASE=git('rev-parse','HEAD');
const receiptFrom=(...args)=>readReceipt(...args,RELEASE);
const releaseMetadata=()=>({pr:{base:{repo:{full_name:'longshao200/brightpath-attendance'},ref:'main'},merged:true,merge_commit_sha:RELEASE,merged_by:{type:'User'},head:{sha:'a'.repeat(40)}},
  main:{object:{sha:RELEASE}},runs:{workflow_runs:[{name:'Validate BrightPath',head_sha:'a'.repeat(40),status:'completed',conclusion:'success'}]}});
const env={ENVIRONMENT:'test',CLOUDFLARE_API_TOKEN:'synthetic-token'};
const valid=time=>({probe:'BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1',status:'PASS',releaseSha:RELEASE,observedAt:new Date(time).toISOString(),
  hyperdrive:'355b4c451fc6461084d681e1bbaec672',project:'gglcsbjuctkumorhlqsw',role:'brightpath_test_runtime',tls:true,signedSql:true,testAdminCount:1});
test('receipt pins release, time, tenant, runtime and signed admin proof and strips arbitrary fields',()=>{
  const time=Date.now();assert.equal(receiptFrom({...valid(time),releaseSha:'a'.repeat(40)},time,time),null);
  assert.equal(receiptFrom(valid(time-1),time,time),null);
  for(const change of [{tls:false},{signedSql:false},{testAdminCount:0},{project:'foreign'},{role:'postgres'},{status:'BLOCKED'}])assert.throws(()=>receiptFrom({...valid(time),...change},time,time));
  assert.equal(receiptFrom({...valid(time),secret:'private'},time,time).secret,undefined);
});
async function scenario({existing=false,failSecret=false,failCleanup=false,createResponse,checkUploadOnly=false,checkTelemetryOnly=false,denyTelemetry=false}={}){
  let clock=Date.now(),present=existing;const started=clock,calls=[];let keyReads=0;
  const result=await runPrivateProof(env,{sourceRoot:root,dependencyRoot:fixtureRoot,releaseSha:RELEASE,pullRequest:303,checkUploadOnly,checkTelemetryOnly,now:()=>clock,sleep:async()=>{clock+=20000;},
    build:async()=>({outputFiles:[{text:'export default {scheduled(){}}'}]}),loadKey:async()=>{keyReads++;return 'a'.repeat(64);},
    send:async(url,init)=>{
      if(url.startsWith('https://api.github.com/repos/longshao200/brightpath-attendance/')){
        const metadata=releaseMetadata();return Response.json(url.includes('/pulls/')?metadata.pr:url.includes('/git/ref/')?metadata.main:metadata.runs);
      }
      assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/0b2ea2ac2d92ca178fc2552f519af3ca/'));
      assert.doesNotMatch(url,/brightpath-attendance-test|teacher|production/);calls.push([init.method,url]);
      const reply=result=>Response.json({success:true,result});
      if(url.endsWith('/brightpath-test-release-preflight')&&init.method==='GET')return present?reply({}):new Response('',{status:404});
      if(init.method==='DELETE'){if(failCleanup)return new Response('',{status:403});present=false;return reply({});}
      if(init.body instanceof FormData){
        const metadataPart=init.body.get('metadata');assert.equal(metadataPart.type,'application/json');
        const metadata=JSON.parse(await metadataPart.text());assert.equal(metadata.bindings.length,3);assert.equal(metadata.bindings[0].id,valid(started).hyperdrive);
        assert.equal(metadata.main_module,'worker.mjs');assert.deepEqual(metadata.compatibility_flags,['nodejs_compat']);
        assert.equal(init.body.get('worker.mjs').type,'application/javascript+module');
        assert.equal(init.headers['content-type'],undefined); // fetch must supply the boundary.
        if(createResponse)return createResponse();present=true;return reply({});}
      if(url.endsWith('/subdomain'))return reply({enabled:false,previews_enabled:false});
      if(url.endsWith('/secrets')&&init.method==='GET')return reply([]);
      if(url.endsWith('/secrets')){assert.equal(JSON.parse(init.body).text,'a'.repeat(64));if(failSecret)return new Response('',{status:403});return reply({});}
      if(url.endsWith('/telemetry/query')){
        const query=JSON.parse(init.body);assert.equal(init.method,'POST');assert.equal(query.dry,true);
        assert.ok(query.timeframe.from<query.timeframe.to);assert.deepEqual(query.parameters.filters,[{key:'$metadata.service',operation:'eq',type:'string',value:'brightpath-test-release-preflight'}]);
        if(denyTelemetry)return Response.json({success:false,errors:[{code:10000,message:'private-auth-error'}]},{status:403});
        return reply({events:{events:[{source:{...valid(clock),secret:'must-not-escape'}}]}});
      }
      return reply({});
    }});
  assert.doesNotMatch(JSON.stringify(result),/synthetic-token|aaaaaaaa|must-not-escape/);
  return {result,calls,keyReads};
}
test('private proof cleans schedules and worker before returning sanitized PASS',async()=>{
  const {result,calls}=await scenario();assert.equal(result.status,'PASS');assert.equal(result.cleanup,'PASS');
  assert.equal(calls.at(-2)[0],'DELETE');assert.equal(calls.at(-1)[0],'GET');
});
test('existing probe is never overwritten and key is not read',async()=>{
  const {result,calls,keyReads}=await scenario({existing:true});assert.equal(result.status,'BLOCKED');assert.equal(keyReads,0);assert.equal(calls.length,2);
});
test('secret binding denial cleans resources and does not trigger the schedule',async()=>{
  const {result,calls}=await scenario({failSecret:true});assert.equal(result.status,'BLOCKED');assert.equal(result.cleanup,'PASS');
  assert.equal(calls.filter(([method,url])=>method==='PUT'&&url.endsWith('/schedules')).length,1);
});
test('cleanup failure can never return a release-ready PASS',async()=>{
  const {result}=await scenario({failCleanup:true});assert.equal(result.status,'BLOCKED');assert.equal(result.cleanup,'BLOCKED');assert.equal(result.receipt,undefined);
});
test('upload diagnostics expose only HTTP status and bounded numeric Cloudflare codes',async()=>{
  for(const status of [400,403,500]){
    const {result,keyReads,calls}=await scenario({createResponse:()=>Response.json({success:false,errors:[{code:10021,message:'private-key-and-token'},
      {code:'private-string'},{code:10021},{code:-1}],result:{secret:'private-value'}},{status})});
    assert.deepEqual(result.diagnostic,{category:'CF_HTTP_REJECTED',httpStatus:status,cloudflareCodes:[10021]});
    assert.equal(result.stage,'temporary_worker_create');assert.equal(result.cleanup,'VERIFY_ABSENCE_REQUIRED');assert.equal(keyReads,0);
    assert.equal(calls.length,3);assert.doesNotMatch(JSON.stringify(result),/private-/);
  }
  const {result}=await scenario({createResponse:()=>new Response('private-html',{status:502})});
  assert.deepEqual(result.diagnostic,{category:'CF_HTTP_REJECTED',httpStatus:502,cloudflareCodes:[]});
  const rejected=await scenario({createResponse:()=>Response.json({success:false,errors:[{code:10000,message:'private-message'}]})});
  assert.deepEqual(rejected.result.diagnostic,{category:'CF_RESPONSE_REJECTED',httpStatus:200,cloudflareCodes:[10000]});
});
test('transport failures never echo error messages or credentials',async()=>{
  const {result}=await scenario({createResponse:()=>{const e=new Error('private-secret');e.cause={code:'ECONNRESET'};throw e;}});
  assert.deepEqual(result.diagnostic,{category:'CF_TRANSPORT_FAILED',transportCode:'ECONNRESET'});
  assert.doesNotMatch(JSON.stringify(result),/private-secret/);
});
test('upload-only check never reads signing material, binds secrets, schedules SQL or returns a runtime receipt',async()=>{
  const {result,keyReads,calls}=await scenario({checkUploadOnly:true});assert.equal(result.status,'PASS');assert.equal(result.uploadCheck,'PASS');
  assert.equal(result.cleanup,'PASS');assert.equal(result.signingMaterialRead,false);assert.equal(result.receipt,undefined);assert.equal(keyReads,0);
  assert.equal(calls.filter(([method,url])=>method==='PUT'&&url.endsWith('/secrets')).length,0);
  assert.equal(calls.filter(([,url])=>url.endsWith('/telemetry/query')).length,0);
  assert.equal(calls.filter(([method,url])=>method==='PUT'&&url.endsWith('/schedules')).length,1); // cleanup only
});
test('actual pg bundle evaluates only with the successful probe createRequire shim',async()=>{
  const options={entryPoints:[fileURLToPath(new URL('../scripts/test-release-preflight-worker.mjs',import.meta.url))],
    bundle:true,write:false,format:'esm',platform:'node',target:'es2022',conditions:['workerd'],logLevel:'silent'};
  const original=await build(options);
  const evaluate=source=>import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  await assert.rejects(evaluate(original.outputFiles[0].text),/Dynamic require of "events" is not supported/);
  const fixed=await build({...options,banner:{js:PROBE_BANNER}});
  const loaded=await evaluate(fixed.outputFiles[0].text);
  assert.equal(typeof loaded.default.scheduled,'function');assert.equal(loaded.default.fetch,undefined);
});
test('telemetry authorization is checked before resource creation, database access or key reads',async()=>{
  for(const checkTelemetryOnly of [true,false]){
    const {result,calls,keyReads}=await scenario({denyTelemetry:true,checkTelemetryOnly});
    assert.equal(result.status,'BLOCKED');assert.equal(result.stage,'telemetry_access');assert.equal(result.cleanup,'NOT_NEEDED');
    assert.deepEqual(result.diagnostic,{category:'CF_HTTP_REJECTED',httpStatus:403,cloudflareCodes:[10000]});
    assert.equal(keyReads,0);assert.equal(calls.length,1);assert.ok(calls[0][1].endsWith('/telemetry/query'));
  }
});
test('telemetry-only success proves API access without claiming a runtime proof or returning logs',async()=>{
  const {result,calls,keyReads}=await scenario({checkTelemetryOnly:true});assert.equal(result.status,'PASS');
  assert.equal(result.telemetryAccess,'PASS');assert.equal(result.runtimeProof,'NOT_RUN');assert.equal(result.signingMaterialRead,false);
  assert.equal(keyReads,0);assert.equal(calls.length,1);assert.equal(result.receipt,undefined);
  assert.deepEqual(telemetryQuery(1000,2000).timeframe,{from:1000,to:2000});assert.throws(()=>telemetryQuery(2000,1000));
});
test('release alignment rejects unmerged, nonhuman, stale main, other repo and wrong-head CI',()=>{
  const valid=releaseMetadata();assert.doesNotThrow(()=>verifyProofRelease(RELEASE,valid.pr,valid.main,valid.runs));
  for(const mutate of [m=>m.pr.merged=false,m=>m.pr.merged_by.type='Bot',m=>m.pr.merge_commit_sha='b'.repeat(40),
    m=>m.main.object.sha='b'.repeat(40),m=>m.pr.base.repo.full_name='foreign/repo',m=>m.pr.base.ref='teacher-staging',
    m=>m.runs.workflow_runs[0].head_sha='b'.repeat(40),m=>m.runs.workflow_runs[0].conclusion='failure']){
    const m=releaseMetadata();mutate(m);assert.throws(()=>verifyProofRelease(RELEASE,m.pr,m.main,m.runs));
  }
  assert.throws(()=>verifyProofRelease('main',valid.pr,valid.main,valid.runs));
  const time=Date.now();assert.equal(readReceipt(validReceipt(time),time,time,'b'.repeat(40)),null);
  function validReceipt(t){return {probe:'BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1',releaseSha:RELEASE,observedAt:new Date(t).toISOString()};}
  assert.equal(readReceipt(validReceipt(time),time-900000,time+900000,RELEASE),null);
});
