import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { completeTestAdminSetup } from '../scripts/complete-test-admin-setup.mjs';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { TEST_ACCOUNT } from '../scripts/test-release-preflight.mjs';

const environment=()=>({ENVIRONMENT:'test',CLOUDFLARE_ACCOUNT_ID:TEST_ACCOUNT,CLOUDFLARE_API_TOKEN:'synthetic-token',
  TEST_BOOTSTRAP_PASSWORD:'synthetic-operator',TEST_INITIAL_ADMIN_PASSWORD:'abcdefgh'});
const material=()=>({username:'postgres',database:'postgres',project_ref:TEST_RESOURCES.project,
  plan_sha256:'e8351df9c5b8cdae7c99f0d6dde52fb276b568ae03625f07ae6b57cd45946022',tls:true,signing_key:'a'.repeat(64),runtime_password:'b'.repeat(64)});
test('secure operator flow installs existing key and delegates account creation to restricted initializer without exposing secrets',async()=>{
  const calls=[];
  const createClient=async options=>{
    assert.equal(options.host,TEST_RESOURCES.host);assert.equal(options.user,'postgres');assert.equal(options.ssl.rejectUnauthorized,true);
    return {connect:async()=>{},end:async()=>{},query:async sql=>{calls.push(sql);return {rows:[material()]};}};
  };
  const result=await completeTestAdminSetup(environment(),{createClient,verify:async()=>({status:'PASS'}),install:async env=>{
    assert.equal(new URL(env.TEST_SIGNING_KEY_INSTALL_DATABASE_URL).hostname,TEST_RESOURCES.host);
    return {installed:true,keyRegenerated:false};
  },initialize:async(env,factory)=>{
    assert.equal(factory,createClient);assert.equal(env.TEST_INITIAL_ADMIN_PASSWORD,'abcdefgh');
    assert.equal(new URL(env.TEST_RUNTIME_DATABASE_URL).username,TEST_RESOURCES.role);
    assert.equal(new URL(env.TEST_RUNTIME_DATABASE_URL).password,'b'.repeat(64));
    assert.equal(env.TEST_RUNTIME_SQL_SIGNING_KEY,'a'.repeat(64));
    assert.equal(env.TEST_INITIAL_ADMIN_CONFIRM,`INITIALIZE TEST ADMIN ${TEST_RESOURCES.project}`);
    return {created:true,project:TEST_RESOURCES.project};
  }});
  assert.equal(result.status,'PASS');assert.equal(result.runtimeVerification,'PENDING_PRIVATE_SIGNED_WORKER_PROOF');
  assert.doesNotMatch(JSON.stringify(result),/abcdefgh|synthetic|aaaaaaaa|bbbbbbbb/);
  assert.ok(calls.includes('BEGIN READ ONLY'));assert.ok(calls.every(sql=>!/ALTER|CREATE ROLE|GRANT|INSERT|UPDATE/.test(sql)));
});
test('unsafe inputs are rejected before any secret installation or database client',async()=>{
  const unexpected=async()=>{assert.fail('No operator action is allowed for unsafe input');};
  for(const change of [{ENVIRONMENT:'staging'},{CLOUDFLARE_ACCOUNT_ID:'foreign'},{TEST_INITIAL_ADMIN_PASSWORD:'abcdefg'},{TEST_INITIAL_ADMIN_PASSWORD:'abcdefgh\n'},{TEST_BOOTSTRAP_PASSWORD:''}]){
    await assert.rejects(completeTestAdminSetup({...environment(),...change},{createClient:unexpected,install:unexpected}),error=>error.message==='TEST_ADMIN_SETUP_BLOCKED'&&error.phase==='input'&&!error.secretInstalled);
  }
});
test('foreign database material and initialization failures fail closed with sanitized partial-state reporting',async()=>{
  for(const foreign of [true,false]){
    const createClient=async()=>({connect:async()=>{},end:async()=>{},query:async()=>({rows:[{...material(),project_ref:foreign?'teacher-project':TEST_RESOURCES.project}]})});
    await assert.rejects(completeTestAdminSetup(environment(),{createClient,verify:async()=>({status:'PASS'}),install:async()=>({installed:true,keyRegenerated:false}),initialize:async()=>{throw Error('synthetic-private-password');}}),error=>{
      assert.equal(error.secretInstalled,true);assert.equal(error.phase,foreign?'runtime_material':'admin_initialize');
      assert.doesNotMatch(error.message,/synthetic-private-password/);return true;
    });
  }
});
test('operator shell disables tracing, masks all inputs and clears process credentials',()=>{
  const source=readFileSync(new URL('../scripts/complete-test-admin-setup.sh',import.meta.url),'utf8');
  assert.match(source,/set \+x/);assert.match(source,/\[\[ ! -t 0 \]\]/);
  assert.equal((source.match(/read -r -s -p/g)??[]).length,4);
  assert.match(source,/trap 'unset CLOUDFLARE_API_TOKEN TEST_BOOTSTRAP_PASSWORD TEST_INITIAL_ADMIN_PASSWORD/);
  assert.doesNotMatch(source,/set -x|echo.*\$(?:CLOUDFLARE_API_TOKEN|TEST_BOOTSTRAP_PASSWORD|TEST_INITIAL_ADMIN_PASSWORD)/);
});
