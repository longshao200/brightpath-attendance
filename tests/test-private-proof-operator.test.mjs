import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {runPrivateProof,receiptFrom,RELEASE} from '../scripts/run-test-private-proof.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const env={ENVIRONMENT:'test',CLOUDFLARE_API_TOKEN:'synthetic-token'};
const valid=time=>({probe:'BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1',status:'PASS',releaseSha:RELEASE,observedAt:new Date(time).toISOString(),
  hyperdrive:'355b4c451fc6461084d681e1bbaec672',project:'gglcsbjuctkumorhlqsw',role:'brightpath_test_runtime',tls:true,signedSql:true,testAdminCount:1});
test('receipt pins release, time, tenant, runtime and signed admin proof and strips arbitrary fields',()=>{
  const time=Date.now();assert.equal(receiptFrom({...valid(time),releaseSha:'a'.repeat(40)},time,time),null);
  assert.equal(receiptFrom(valid(time-1),time,time),null);
  for(const change of [{tls:false},{signedSql:false},{testAdminCount:0},{project:'foreign'},{role:'postgres'},{status:'BLOCKED'}])assert.throws(()=>receiptFrom({...valid(time),...change},time,time));
  assert.equal(receiptFrom({...valid(time),secret:'private'},time,time).secret,undefined);
});
async function scenario({existing=false,failSecret=false,failCleanup=false}={}){
  let clock=Date.now(),present=existing;const started=clock,calls=[];let keyReads=0;
  const result=await runPrivateProof(env,{sourceRoot:root,dependencyRoot:root,now:()=>clock,sleep:async()=>{clock+=20000;},
    build:async()=>({outputFiles:[{text:'export default {scheduled(){}}'}]}),loadKey:async()=>{keyReads++;return 'a'.repeat(64);},
    send:async(url,init)=>{
      assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/0b2ea2ac2d92ca178fc2552f519af3ca/'));
      assert.doesNotMatch(url,/brightpath-attendance-test|teacher|production/);calls.push([init.method,url]);
      const reply=result=>Response.json({success:true,result});
      if(url.endsWith('/brightpath-test-release-preflight')&&init.method==='GET')return present?reply({}):new Response('',{status:404});
      if(init.method==='DELETE'){if(failCleanup)return new Response('',{status:403});present=false;return reply({});}
      if(init.body instanceof FormData){present=true;const metadata=JSON.parse(init.body.get('metadata'));assert.equal(metadata.bindings.length,3);assert.equal(metadata.bindings[0].id,valid(started).hyperdrive);return reply({});}
      if(url.endsWith('/subdomain'))return reply({enabled:false,previews_enabled:false});
      if(url.endsWith('/secrets')&&init.method==='GET')return reply([]);
      if(url.endsWith('/secrets')){assert.equal(JSON.parse(init.body).text,'a'.repeat(64));if(failSecret)return new Response('',{status:403});return reply({});}
      if(url.endsWith('/telemetry/query'))return reply({events:{events:[{source:{...valid(clock),secret:'must-not-escape'}}]}});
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
  const {result,calls,keyReads}=await scenario({existing:true});assert.equal(result.status,'BLOCKED');assert.equal(keyReads,0);assert.equal(calls.length,1);
});
test('secret binding denial cleans resources and does not trigger the schedule',async()=>{
  const {result,calls}=await scenario({failSecret:true});assert.equal(result.status,'BLOCKED');assert.equal(result.cleanup,'PASS');
  assert.equal(calls.filter(([method,url])=>method==='PUT'&&url.endsWith('/schedules')).length,1);
});
test('cleanup failure can never return a release-ready PASS',async()=>{
  const {result}=await scenario({failCleanup:true});assert.equal(result.status,'BLOCKED');assert.equal(result.cleanup,'BLOCKED');assert.equal(result.receipt,undefined);
});
