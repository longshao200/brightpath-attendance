import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {connect,createServer,rootCertificates} from 'node:tls';
import {testSetupConnectionOptions,testSetupOperatorUrl,testSetupTarget} from '../scripts/test-setup-connection.mjs';
import {runtimeConnectionOptions} from '../scripts/check-test-runtime-connection.mjs';
import {verifyTestSetupDatabaseReadOnly} from '../scripts/check-test-setup-database.mjs';
import {inspectTestSupabaseConfiguration} from '../scripts/inspect-test-supabase-configuration.mjs';
import {completeTestAdminSetup} from '../scripts/complete-test-admin-setup.mjs';
import {TEST_SESSION_POOLER_HOST as host} from '../scripts/bootstrap-test-database.mjs';
import {TEST_RESOURCES} from '../lib/test-resource-boundaries.mjs';
import {TEST_ACCOUNT} from '../scripts/test-release-preflight.mjs';
const project=TEST_RESOURCES.project;
const fixture=name=>new URL(`./fixtures/test-pooler-tls/${name}`,import.meta.url);
const environment=()=>({ENVIRONMENT:'test',TEST_SUPABASE_PROJECT_REF:project,TEST_DATABASE_CONNECTION_MODE:'session-pooler',
  TEST_DATABASE_CA_FILE:fileURLToPath(fixture('ca.pem')),TEST_DATABASE_URL:`postgresql://postgres.${project}:synthetic@${host}:5432/postgres`});
test('operator and restricted runtime use pinned session routing without changing actual DB-role expectations',()=>{
  const env=environment();const operator=testSetupConnectionOptions(env,testSetupOperatorUrl(env).href);
  assert.equal(operator.host,host);assert.equal(operator.user,`postgres.${project}`);assert.equal(operator.ssl.rejectUnauthorized,true);assert.equal(operator.ssl.servername,host);
  const runtime=runtimeConnectionOptions({...env,TEST_RUNTIME_DATABASE_URL:`postgresql://${TEST_RESOURCES.role}.${project}:synthetic@${host}:5432/postgres`});
  assert.equal(runtime.user,`${TEST_RESOURCES.role}.${project}`);assert.match(runtime.ssl.ca,/BEGIN CERTIFICATE/);
  assert.equal(runtime.ssl.minVersion,'TLSv1.2');assert.equal(runtime.connectionString,undefined);
  assert.equal(testSetupTarget({}).host,TEST_RESOURCES.host);
});
test('unsafe project, host, mode, port, CA or TLS overrides fail before clients or secret writes',()=>{
  const env=environment();
  for(const change of [{TEST_DATABASE_CONNECTION_MODE:'transaction-pooler'},{TEST_DATABASE_CONNECTION_MODE:'direct'},
    {TEST_DATABASE_CA_FILE:undefined},{TEST_DATABASE_CA_FILE:fileURLToPath(fixture('server-key.pem'))},
    {NODE_TLS_REJECT_UNAUTHORIZED:'0'},{PGSSLMODE:'disable'},
    ...[`postgresql://postgres.foreign:synthetic@${host}:5432/postgres`,`postgresql://postgres.${project}:synthetic@${host}:6543/postgres`,
      `postgresql://postgres.${project}:synthetic@foreign.pooler.supabase.com:5432/postgres`,`postgresql://postgres.${project}:synthetic@${host}:5432/postgres?sslmode=disable`].map(TEST_DATABASE_URL=>({TEST_DATABASE_URL}))]){
    assert.throws(()=>testSetupConnectionOptions({...env,...change},({...env,...change}).TEST_DATABASE_URL));
  }
  assert.throws(()=>testSetupOperatorUrl({SUPABASE_ACCESS_TOKEN:'synthetic-api-token'}),/DATABASE_PASSWORD_REQUIRED/);
});
test('Management API checks are exact-Test metadata GETs and never presented as SQL or exclusive scope proof',async()=>{
  const secret='synthetic-private-api-token';const calls=[];
  const result=await inspectTestSupabaseConfiguration({...environment(),SUPABASE_ACCESS_TOKEN:secret},async(url,init)=>{
    calls.push(url);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
    assert.ok(url.startsWith(`https://api.supabase.com/v1/projects/${project}`));
    return Response.json(url.endsWith('/pooler')?[{connection_string:`postgres://postgres.${project}:${secret}@${host}:5432/postgres`}]:{id:project});
  });
  assert.equal(calls.length,2);assert.equal(result.managementApi.projectRead.status,'PASS');assert.equal(result.managementApi.poolerRead.matchesReviewedSessionPooler,true);
  assert.equal(result.configuredConnectionMethod,'session-pooler');assert.equal(result.selectedConnectionMode,'session-pooler');
  assert.equal(result.managementApi.postgresConnectivity,'NOT_PROVEN_BY_MANAGEMENT_API');
  assert.equal(result.managementApi.scopeAssurance,'ONLY_TEST_METADATA_READS_CHECKED_EXCLUSIVE_SCOPE_REQUIRES_POLICY_REVIEW');
  assert.doesNotMatch(JSON.stringify(result),new RegExp(secret));
  const noToken=await inspectTestSupabaseConfiguration({},()=>assert.fail('No token must not prompt or call API'));assert.equal(noToken.managementApi.status,'NOT_AVAILABLE');
  const unsafe=await inspectTestSupabaseConfiguration({SUPABASE_ACCESS_TOKEN:secret,NODE_TLS_REJECT_UNAUTHORIZED:'0'},()=>assert.fail('No unverified HTTPS allowed'));
  assert.equal(unsafe.managementApi.code,'TLS_VERIFICATION_REQUIRED');
});
const row=()=>({username:'postgres',database:'postgres',project_ref:project,plan_sha256:TEST_RESOURCES.bootstrapPlanSha256,tls:true,runtime_login:true,setup_read:true,identity:{executorSecure:true,allRls:true,policies:TEST_RESOURCES.runtimePolicyCount}});
test('read-only SQL verifies real tenant/roles/profile without reading secret values or mutating data',async()=>{
  const queries=[];const result=await verifyTestSetupDatabaseReadOnly(environment(),async options=>{
    assert.equal(options.user,`postgres.${project}`);return {connect:async()=>{},end:async()=>{},query:async sql=>{queries.push(sql);return {rows:[row()]};}};
  });
  assert.equal(result.status,'PASS');assert.equal(result.signingMaterialReturned,false);assert.ok(queries.includes('BEGIN READ ONLY'));assert.ok(queries.includes('ROLLBACK'));
  assert.ok(queries.every(sql=>!/CREATE ROLE|GRANT|ALTER ROLE|encode\(c\.signing_key/.test(sql)));
  for(const change of [{project_ref:'foreign'},{username:`postgres.${project}`},{tls:false},{runtime_login:false},{setup_read:false}]){
    await assert.rejects(verifyTestSetupDatabaseReadOnly(environment(),async()=>({connect:async()=>{},end:async()=>{},query:async()=>({rows:[{...row(),...change}]})})),error=>error.message==='DB_IDENTITY_REJECTED');
  }
});
test('live setup is blocked before installation if read-only preflight fails',async()=>{
  await assert.rejects(completeTestAdminSetup({...environment(),CLOUDFLARE_ACCOUNT_ID:TEST_ACCOUNT,CLOUDFLARE_API_TOKEN:'synthetic',TEST_INITIAL_ADMIN_PASSWORD:'abcdefgh'},
    {createClient:async()=>assert.fail('Unexpected client'),verify:async()=>({status:'BLOCKED'}),install:async()=>assert.fail('No install allowed')}),error=>error.phase==='connection_preflight'&&!error.secretInstalled);
});
test('identity rejection names only failed fixed checks and never leaks returned SQL values',async()=>{
  const cases=[['username','private-role','setupRole'],['database','private-db','database'],['project_ref','private-project','project'],
    ['plan_sha256','private-plan','plan'],['tls',false,'backendTls'],['runtime_login',false,'runtimeLogin'],['setup_read',false,'setupRead'],
    ['identity',{executorSecure:false,allRls:true,policies:TEST_RESOURCES.runtimePolicyCount},'executorSecure'],
    ['identity',{executorSecure:true,allRls:false,policies:TEST_RESOURCES.runtimePolicyCount},'allRls'],['identity',{executorSecure:true,allRls:true,policies:TEST_RESOURCES.runtimePolicyCount-1},'policyCount']];
  for(const [field,value,failed] of cases){
    await assert.rejects(verifyTestSetupDatabaseReadOnly(environment(),async()=>({connect:async()=>{},end:async()=>{},query:async()=>({rows:[{...row(),[field]:value}]})})),error=>{
      const diagnostic=error.diagnostic();assert.equal(diagnostic.code,'DB_IDENTITY_REJECTED');
      assert.deepEqual(Object.entries(diagnostic.checks).filter(([,v])=>v==='FAIL').map(([k])=>k),[failed]);
      assert.doesNotMatch(JSON.stringify(diagnostic),/private-|synthetic/);return true;
    });
  }
});
test('backend TLS observations distinguish missing rows, false and null without relaxing the guard',async()=>{
  for(const observation of [{tls_row_present:true,tls:false,tls_version:null},{tls_row_present:false,tls:null,tls_version:null},
    {tls_row_present:true,tls:null,tls_version:'private-value'}]){
    const queries=[];
    await assert.rejects(verifyTestSetupDatabaseReadOnly(environment(),async()=>({connect:async()=>{},end:async()=>{},query:async sql=>{
      queries.push(sql);return {rows:[{...row(),...observation}]};
    }})),error=>{
      assert.deepEqual(error.diagnostic().backendTls,{rowPresent:observation.tls_row_present,backendSsl:observation.tls===false?'FALSE':'NULL',version:null});
      assert.equal(error.diagnostic().checks.backendTls,'FAIL');return true;
    });
    assert.ok(queries.includes('ROLLBACK'));
  }
  const result=await verifyTestSetupDatabaseReadOnly(environment(),async()=>({connect:async()=>{},end:async()=>{},query:async()=>({rows:[{...row(),tls_row_present:true,tls_version:'TLSv1.3'}]})}));
  assert.deepEqual(result.backendTls,{rowPresent:true,backendSsl:'TRUE',version:'TLSv1.3'});
});
test('setup pooler trust and hostname are enforced by actual loopback TLS',async t=>{
  const server=createServer({key:await readFile(fixture('server-key.pem')),cert:await readFile(fixture('server.pem'))},socket=>socket.end());
  server.on('tlsClientError',()=>{});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  const ssl=testSetupConnectionOptions(environment(),environment().TEST_DATABASE_URL).ssl;
  const handshake=options=>new Promise((resolve,reject)=>{const socket=connect({host:'127.0.0.1',port:server.address().port,...options});socket.once('secureConnect',()=>{const verified=socket.authorized;socket.destroy();resolve(verified);});socket.once('error',reject);});
  assert.equal(await handshake(ssl),true);await assert.rejects(handshake({...ssl,ca:rootCertificates[0]}));
  await assert.rejects(handshake({...ssl,servername:'wrong.synthetic.invalid'}),e=>e.code==='ERR_TLS_CERT_ALTNAME_INVALID');
});
