import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import * as policy from '../lib/test-website-policy.mjs';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { verifyTestReleaseEvidence, TEST_ACCOUNT } from '../scripts/test-release-preflight.mjs';
import { testSigningKeyInstallOptions, isReviewedTestPlaceholder, installExistingTestSigningKey } from '../scripts/install-test-signing-key.mjs';

const sha = 'a'.repeat(40);
test('private-repository Test deployment can read mandatory PR and CI evidence without write permissions',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/deploy-test.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const permissions=workflow.split('permissions:\n')[1]?.split('\n\n')[0];
  assert.match(permissions,/contents: read/);assert.match(permissions,/actions: read/);assert.match(permissions,/pull-requests: read/);
  assert.doesNotMatch(permissions,/: write/);assert.match(workflow,/environment: test/);assert.match(workflow,/refs\/heads\/main/);
});
test('Windows masked helper accepts eight lowercase characters and retains confirmation/control-character denial', {skip:process.platform!=='win32'}, () => {
  // Evaluate the actual parsed guard only: no prompt, credential value or vault write.
  const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',String.raw`
    $ErrorActionPreference='Stop'
    $tokens=$null; $errors=$null
    $ast=[System.Management.Automation.Language.Parser]::ParseFile($env:TEST_HELPER_PATH,[ref]$tokens,[ref]$errors)
    if($errors.Count){throw 'Helper syntax invalid'}
    $guard=$ast.Find({param($node) $node -is [System.Management.Automation.Language.IfStatementAst] -and $node.Extent.Text.Contains('$password.Length')},$true)
    $predicate=[scriptblock]::Create($guard.Clauses[0].Item1.Extent.Text)
    $password='abcdefgh'; $confirmation=$password
    if((& $predicate)){throw 'Eight lowercase characters rejected'}
    $password='abcdefg'; $confirmation=$password
    if(-not (& $predicate)){throw 'Seven characters accepted'}
    $password='abcdefgh'; $confirmation='different'
    if(-not (& $predicate)){throw 'Mismatched confirmation accepted'}
    $password='abcdefgh'+[char]10; $confirmation=$password
    if(-not (& $predicate)){throw 'Control character accepted'}
    Write-Output 'MASKED_HELPER_POLICY_PASS'
  `],{encoding:'utf8',env:{...process.env,TEST_HELPER_PATH:fileURLToPath(new URL('../scripts/set-test-admin-credential.ps1',import.meta.url))}});
  assert.match(result,/MASKED_HELPER_POLICY_PASS/);
  const helper=readFileSync(new URL('../scripts/set-test-admin-credential.ps1',import.meta.url),'utf8');
  assert.equal((helper.match(/Read-Host[^\n]+-AsSecureString/g)??[]).length,2);
  assert.match(helper,/PasswordVault/);
});
const readyRuntime = () => ({ENVIRONMENT:'test',BRIGHTPATH_DATABASE:'postgres',APPLICATION_VERSION:sha,
  TEST_WEBSITE_ORIGIN:policy.TEST_WEBSITE_ORIGIN,TEST_SUPABASE_PROJECT_REF:TEST_RESOURCES.project,
  TEST_HYPERDRIVE_ID:TEST_RESOURCES.hyperdrive,TEST_BACKUP_BUCKET_NAME:TEST_RESOURCES.bucket,
  TEST_RUNTIME_SQL_SIGNING_KEY:'b'.repeat(64),HYPERDRIVE:{connectionString:'postgres://brightpath_test_runtime:synthetic@hyperdrive.local:5432/postgres'},
  ASSETS:{fetch(){}},SYSTEM_BACKUPS:{get(){},put(){}},TEACHER_UPDATES:{getByName(){}}});

test('basic Test website requires all exact resources, key, version, origin and no provider secrets', () => {
  policy.assertTestWebsiteRuntime(readyRuntime(),policy.TEST_WEBSITE_ORIGIN);
  for (const field of Object.keys(readyRuntime())) {
    const runtime = readyRuntime(); delete runtime[field];
    assert.throws(()=>policy.assertTestWebsiteRuntime(runtime,policy.TEST_WEBSITE_ORIGIN),field);
  }
  for (const [key,value] of Object.entries({DB:{},ZOOM_CLIENT_SECRET:'synthetic',TEST_ZOOM_CLIENT_SECRET:'synthetic',DATABASE_URL:'postgres://foreign',TEST_HYPERDRIVE_ID:'foreign',TEST_BACKUP_BUCKET_NAME:'teacher',APPLICATION_VERSION:'main'})) {
    assert.throws(()=>policy.assertTestWebsiteRuntime({...readyRuntime(),[key]:value},policy.TEST_WEBSITE_ORIGIN),key);
  }
  assert.throws(()=>policy.assertTestWebsiteRuntime(readyRuntime(),'https://teacher.invalid'));
  const runtime=readyRuntime();runtime.HYPERDRIVE.connectionString='postgres://postgres:synthetic@hyperdrive.local/postgres';
  assert.throws(()=>policy.assertTestWebsiteRuntime(runtime,policy.TEST_WEBSITE_ORIGIN));
});

test('actual Worker permits configured Test HTML/auth and blocks providers and automatic jobs', async () => {
  const source=readFileSync(new URL('../worker/index.ts',import.meta.url),'utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  let requests=0;
  const handler={fetch:async()=>{requests++;return new Response('basic website');}};
  const dependency=new Proxy({}, {get:(_,name)=>name==='__esModule'?true:name==='default'?handler:()=>{throw Error('Unexpected background work');}});
  const context={exports:{},require:path=>path.endsWith('test-website-policy.mjs')?policy:dependency,Response,URL,console};
  vm.runInNewContext(compiled,context);
  const worker=context.exports.default;const runtime=readyRuntime();delete runtime.TEACHER_UPDATES; // Positive Worker smoke does not simulate update subscriptions.
  runtime.TEACHER_UPDATES={getByName(){throw Error('No subscription expected');}};
  for (const path of ['/', '/api/auth/login','/api/auth/logout']) {
    const response=await worker.fetch(new Request(policy.TEST_WEBSITE_ORIGIN+path),runtime,{});
    assert.equal(response.status,200);assert.equal(await response.text(),'basic website');
  }
  for (const path of ['/api/zoom-hosts','/api/zoom-schedule','/api/zoom-import','/api/google-calendar','/api/google-calendar/callback','/api/auth/forgot-password']) {
    const response=await worker.fetch(new Request(policy.TEST_WEBSITE_ORIGIN+path),runtime,{});
    assert.equal(response.status,503);assert.equal((await response.json()).error,'TEST_PROVIDER_CONFIGURATION_REQUIRED');
  }
  assert.equal(requests,3);
  await worker.scheduled({},runtime,{waitUntil(){throw Error('Cron must stay disabled');}});
});

const readyEvidence = () => ({account:TEST_ACCOUNT,mainSha:sha,
  pr:{base:{ref:'main',repo:{full_name:'longshao200/brightpath-attendance'}},head:{sha:'c'.repeat(40)},merged:true,merge_commit_sha:sha,merged_by:{type:'User'}},
  runs:[{name:'Validate BrightPath',head_sha:'c'.repeat(40),status:'completed',conclusion:'success'}],
  hyperdrive:{id:TEST_RESOURCES.hyperdrive,origin:{host:TEST_RESOURCES.host,user:TEST_RESOURCES.role,database:'postgres',port:5432,scheme:'postgres'},caching:{disabled:true},mtls:{sslmode:'require'}},
  bucket:{name:TEST_RESOURCES.bucket},managedDomain:{enabled:false},customDomains:{domains:[]},schedules:{schedules:[]},secrets:[{name:'TEST_RUNTIME_SQL_SIGNING_KEY'}],
  runtimeProof:{probe:'BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1',status:'PASS',releaseSha:sha,hyperdrive:TEST_RESOURCES.hyperdrive,project:TEST_RESOURCES.project,role:TEST_RESOURCES.role,tls:true,signedSql:true,testAdminCount:1,observedAt:new Date().toISOString()}});
test('release preflight requires human-reviewed merged exact main, CI and fresh live signed SQL/admin proof', () => {
  verifyTestReleaseEvidence(readyEvidence(),sha);
  const mutations=[e=>e.pr.merged=false,e=>e.pr.merged_by.type='Bot',e=>e.mainSha='d'.repeat(40),e=>e.runs[0].conclusion='failure',e=>e.hyperdrive.origin.user='postgres',e=>e.hyperdrive.mtls.sslmode='disable',e=>e.managedDomain.enabled=true,e=>e.schedules.schedules.push({cron:'* * * * *'}),e=>e.secrets.push({name:'RESEND_API_KEY'}),e=>e.runtimeProof.signedSql=false,e=>e.runtimeProof.testAdminCount=0,e=>e.runtimeProof.releaseSha='e'.repeat(40),e=>e.runtimeProof.observedAt=new Date(Date.now()-16*60*1000).toISOString(),e=>e.runtimeProof.observedAt=new Date(Date.now()+60000).toISOString(),e=>delete e.runtimeProof];
  for (const mutate of mutations){const e=readyEvidence();mutate(e);assert.throws(()=>verifyTestReleaseEvidence(e,sha));}
});

const placeholder = '--abc\r\nContent-Disposition: form-data; name="worker.js"\r\n\r\nexport default {async fetch(request, env, ctx) { console.info({message: \'Hello World Worker received a request!\'}); return new Response(\'Hello World!\'); }};\r\n--abc--\r\n';
test('secret installer requires strict Test operator identity and rejects modified placeholder code', () => {
  const environment={CLOUDFLARE_ACCOUNT_ID:TEST_ACCOUNT,CLOUDFLARE_API_TOKEN:'synthetic-test-token',TEST_SIGNING_KEY_INSTALL_DATABASE_URL:`postgres://postgres:synthetic@${TEST_RESOURCES.host}:5432/postgres`};
  assert.equal(testSigningKeyInstallOptions(environment).ssl.rejectUnauthorized,true);
  for (const url of ['postgres://postgres:synthetic@teacher.invalid:5432/postgres',`postgres://postgres:synthetic@${TEST_RESOURCES.host}:5432/postgres?sslmode=disable`]) {
    assert.throws(()=>testSigningKeyInstallOptions({...environment,TEST_SIGNING_KEY_INSTALL_DATABASE_URL:url}));
  }
  assert.ok(isReviewedTestPlaceholder(placeholder));
  assert.equal(isReviewedTestPlaceholder(placeholder.replace("return new Response", "fetch(env.TEST_RUNTIME_SQL_SIGNING_KEY); return new Response")),false);
  assert.equal(isReviewedTestPlaceholder(placeholder+placeholder),false);
});
test('operator secret install transfers only the existing synthetic key, no rotation or account writes', async () => {
  const environment={CLOUDFLARE_ACCOUNT_ID:TEST_ACCOUNT,CLOUDFLARE_API_TOKEN:'synthetic-test-token',TEST_SIGNING_KEY_INSTALL_DATABASE_URL:`postgres://postgres:synthetic@${TEST_RESOURCES.host}:5432/postgres`};
  let installed=false;const queries=[];
  const result=await installExistingTestSigningKey(environment,async()=>({connect:async()=>{},end:async()=>{},query:async sql=>{queries.push(sql);return {rows:[{username:'postgres',database:'postgres',project_ref:TEST_RESOURCES.project,plan_sha256:'41070ffd9e3385acca3a6b5ce02ace46008541d8bb8cf197e89ea0ab77442ad3',tls:true,signing_key:'d'.repeat(64)}]};}}),async(url,init)=>{
    assert.equal(init.redirect,'error');
    if(url.endsWith('/subdomain'))return Response.json({success:true,result:{enabled:false,previews_enabled:false}});
    if(url.endsWith('/secrets')){
      if(init.method==='PUT'){const body=JSON.parse(init.body);assert.deepEqual(body,{name:'TEST_RUNTIME_SQL_SIGNING_KEY',type:'secret_text',text:'d'.repeat(64)});installed=true;return Response.json({success:true});}
      return Response.json({success:true,result:installed?[{name:'TEST_RUNTIME_SQL_SIGNING_KEY'}]:[]});
    }
    return new Response(placeholder);
  });
  assert.equal(result.installed,true);assert.equal(result.keyRegenerated,false);
  assert.doesNotMatch(JSON.stringify(result),/dddddddd|synthetic-test-token/);
  assert.ok(queries.every(sql=>!/CREATE|INSERT|UPDATE|ALTER|GRANT/i.test(sql)));
});
