import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { installExistingTestSigningKey } from '../scripts/install-test-signing-key.mjs';
import { completeTestAdminSetup } from '../scripts/complete-test-admin-setup.mjs';
import { inspectTestCloudflareReadOnly,summarizeLockfile,inspectLocalLockfile } from '../scripts/diagnose-test-admin-setup.mjs';
import { SafeTestSetupError,safeSetupError } from '../scripts/test-setup-errors.mjs';
import { TEST_ACCOUNT } from '../scripts/test-release-preflight.mjs';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
const privateValue='synthetic-sensitive-value';
const env={ENVIRONMENT:'test',CLOUDFLARE_ACCOUNT_ID:TEST_ACCOUNT,CLOUDFLARE_API_TOKEN:privateValue,
  TEST_BOOTSTRAP_PASSWORD:privateValue,TEST_INITIAL_ADMIN_PASSWORD:'abcdefgh',
  TEST_SIGNING_KEY_INSTALL_DATABASE_URL:`postgres://postgres:synthetic@${TEST_RESOURCES.host}:5432/postgres`};
const placeholder='--abc\r\nContent-Disposition: form-data; name="worker.js"\r\n\r\nexport default {async fetch(request,env,ctx){console.info({message:\'Hello World Worker received a request!\'});return new Response(\'Hello World!\');}};\r\n--abc--\r\n';
const baseSend=async(url)=>url.endsWith('/subdomain')?Response.json({success:true,result:{enabled:false,previews_enabled:false}}):url.endsWith('/secrets')?Response.json({success:true,result:[]}):new Response(placeholder);
test('HTTP failures identify exact permission endpoint without response or token leakage',async()=>{
  for(const endpoint of ['/subdomain','/secrets','/brightpath-attendance-test']){
    await assert.rejects(installExistingTestSigningKey(env,async()=>assert.fail('No DB connection allowed'),async(url,init)=>{
      assert.equal(init.method??'GET','GET');
      return url.endsWith(endpoint)?new Response(privateValue,{status:403}):baseSend(url);
    }),error=>{
      const d=error.diagnostic();assert.equal(d.code,'CF_ACCESS_DENIED');assert.equal(d.httpStatus,403);
      assert.equal(d.stage,endpoint==='/subdomain'?'cf_worker_access':endpoint==='/secrets'?'cf_secret_inventory':'cf_worker_content');
      assert.doesNotMatch(JSON.stringify(d),new RegExp(privateValue));assert.equal(error.secretWriteAttempted,false);return true;
    });
  }
});
test('existing secret and placeholder mismatch remain fail-closed before database access',async()=>{
  for(const existing of [true,false]){
    await assert.rejects(installExistingTestSigningKey(env,async()=>assert.fail('No DB connection allowed'),async url=>existing&&url.endsWith('/secrets')?Response.json({success:true,result:[{name:privateValue}]}):!existing&&url.endsWith('/brightpath-attendance-test')?new Response(privateValue):baseSend(url)),error=>{
      assert.equal(error.message,existing?'EXISTING_SECRET':'PLACEHOLDER_MISMATCH');assert.doesNotMatch(JSON.stringify(error.diagnostic()),new RegExp(privateValue));return true;
    });
  }
});
test('database network, certificate, authentication and privilege errors are distinguishable without raw messages',async()=>{
  for(const [code,expected] of [['ENETUNREACH','DB_CONNECT_FAILED'],['UNABLE_TO_VERIFY_LEAF_SIGNATURE','DB_TLS_FAILED'],['28P01','DB_AUTH_FAILED'],['42501','DB_QUERY_FAILED']]){
    await assert.rejects(installExistingTestSigningKey(env,async()=>({connect:async()=>{if(code!=='42501')throw Object.assign(Error(privateValue),{code});},query:async()=>{throw Object.assign(Error(privateValue),{code});},end:async()=>{}}),baseSend),error=>{
      assert.equal(error.message,expected);assert.doesNotMatch(JSON.stringify(error.diagnostic()),new RegExp(privateValue));return true;
    });
  }
  assert.deepEqual(safeSetupError(Object.assign(Error(privateValue),{code:privateValue}),'db_connect').diagnostic(),{code:'DB_CONNECT_FAILED',stage:'db_connect'});
});
test('outer setup preserves safe cause and uncertain/partial secret-write state',async()=>{
  const failure=new SafeTestSetupError('CF_ACCESS_DENIED','cf_secret_verify',{httpStatus:403});
  failure.secretInstalled=true;failure.secretWriteAttempted=true;
  await assert.rejects(completeTestAdminSetup(env,{createClient:async()=>assert.fail('No connection'),verify:async()=>({status:'PASS'}),install:async()=>{throw failure;}}),error=>{
    assert.equal(error.phase,'secret_install');assert.equal(error.secretInstalled,true);assert.equal(error.secretWriteAttempted,true);
    assert.deepEqual(error.diagnostic,{code:'CF_ACCESS_DENIED',stage:'cf_secret_verify',httpStatus:403});return true;
  });
});
test('read-only diagnosis never prompts, mutates or reads signing material and does not assume write permission',async()=>{
  const requests=[];
  const result=await inspectTestCloudflareReadOnly(env,async(url,init)=>{
    requests.push(url);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.body,undefined);
    if(url.endsWith('/tokens/verify'))return new Response(privateValue,{status:403});
    return baseSend(url);
  });
  assert.equal(result.placeholder.matchesExpected,true);assert.equal(result.secrets.firstInstallGuardPass,true);
  assert.equal(result.writePermission,'UNVERIFIED_READ_ONLY');assert.doesNotMatch(JSON.stringify(result),new RegExp(privateValue));
  assert.equal(requests.length,4);
  const missing=await inspectTestCloudflareReadOnly({},async()=>assert.fail('No credential must not prompt or call API'));
  assert.equal(missing.code,'OPERATOR_TOKEN_NOT_AVAILABLE');
});
test('operator read-only permissions failure is explicit and not confused with connector permissions',async()=>{
  const result=await inspectTestCloudflareReadOnly(env,async()=>new Response(privateValue,{status:401}));
  assert.equal(result.access.diagnostic.httpStatus,401);assert.equal(result.secrets.diagnostic.code,'CF_ACCESS_DENIED');
  assert.equal(result.placeholder.diagnostic.stage,'cf_worker_content');assert.doesNotMatch(JSON.stringify(result),new RegExp(privateValue));
});
test('lockfile comparison preserves changes and prints counts without resolved URLs or credentials',()=>{
  const before={lockfileVersion:3,packages:{'':{dependencies:{pg:'8.23.0'}},'node_modules/pg':{version:'8.23.0',resolved:'https://example.invalid/pg',integrity:'same'}}};
  const after=structuredClone(before);after.packages['node_modules/pg'].license='MIT';
  assert.equal(summarizeLockfile(before,after).metadataOnly,true);
  after.packages['node_modules/pg'].version='8.24.0';after.packages['node_modules/pg'].resolved='https://'+privateValue+'@registry.invalid/pg';
  const summary=summarizeLockfile(before,after);assert.equal(summary.preserve,true);assert.equal(summary.versionChanges,1);assert.equal(summary.resolutionChanges,1);
  assert.equal(summary.metadataOnly,false);assert.doesNotMatch(JSON.stringify(summary),new RegExp(privateValue));
});
test('lockfile root inspection is read-only and leaves the inspected file byte-identical',()=>{
  const target=new URL('../package-lock.json',import.meta.url);const before=readFileSync(target);
  const result=inspectLocalLockfile(fileURLToPath(new URL('..',import.meta.url)));
  assert.equal(result.status,'PASS');assert.equal(result.preserve,true);
  assert.equal(result.action,'DO_NOT_RESET_OR_REGENERATE');
  assert.ok(readFileSync(target).equals(before));
});
