import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile, mkdtemp, writeFile, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connect, createServer, rootCertificates} from 'node:tls';
import {once} from 'node:events';
import {TEST_PROJECT_REF, TEST_DATABASE_HOST, TEST_SESSION_POOLER_HOST as host, TEST_SESSION_POOLER_USER as user,
  BOOTSTRAP_CONFIRMATION, loadTestBootstrapPlan, testConnectionOptions, initializeTestSchema,
  runTestBootstrapCommand, safeBootstrapFailure} from '../scripts/bootstrap-test-database.mjs';
const plan=await loadTestBootstrapPlan();
const fixture=name=>new URL(`./fixtures/test-pooler-tls/${name}`,import.meta.url);
const environment=()=>({ENVIRONMENT:'test',TEST_SUPABASE_PROJECT_REF:TEST_PROJECT_REF,
 TEST_BOOTSTRAP_CONFIRM:BOOTSTRAP_CONFIRMATION,TEST_BOOTSTRAP_PLAN_SHA256:plan.digest,
 TEST_DATABASE_CONNECTION_MODE:'session-pooler',TEST_DATABASE_CA_FILE:fileURLToPath(fixture('ca.pem')),
 TEST_DATABASE_URL:`postgresql://${user}:synthetic%40password@${host}:5432/postgres`});

test('opt-in pooler uses exact Test endpoint and explicit CA with strict hostname verification',()=>{
 const options=testConnectionOptions(environment(),plan.digest);
 assert.equal(options.host,host);assert.equal(options.user,user);assert.equal(options.database,'postgres');assert.equal(options.port,5432);
 assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.ssl.servername,host);assert.equal(options.ssl.minVersion,'TLSv1.2');
 assert.match(options.ssl.ca,/BEGIN CERTIFICATE/);assert.equal(options.password,'synthetic@password');assert.equal(options.connectionString,undefined);
 assert.equal(options.options,'-c search_path=pg_catalog -c timezone=UTC');
});

test('default and explicit Direct options remain identical and never read pooler CA configuration',()=>{
 const env={...environment(),TEST_DATABASE_URL:`postgresql://postgres:synthetic@${TEST_DATABASE_HOST}:5432/postgres`,TEST_DATABASE_CA_FILE:'must-not-read'};
 delete env.TEST_DATABASE_CONNECTION_MODE;
 const defaults=testConnectionOptions(env,plan.digest),explicit=testConnectionOptions({...env,TEST_DATABASE_CONNECTION_MODE:'direct'},plan.digest);
 assert.deepEqual(explicit,defaults);assert.equal(defaults.user,'postgres');assert.equal(defaults.host,TEST_DATABASE_HOST);
 assert.deepEqual(defaults.ssl,{rejectUnauthorized:true,servername:TEST_DATABASE_HOST});
});

test('offline plan ignores pooler settings and never constructs a client',async()=>{
 const result=await runTestBootstrapCommand(['--plan'],{...environment(),TEST_DATABASE_CA_FILE:'must-not-read',TEST_DATABASE_URL:'must-not-parse'},()=>{throw new Error('factory called');});
 assert.equal(result.mode,'plan');assert.equal(result.plan_sha256,plan.digest);
});

const rejected=[
 {TEST_DATABASE_CONNECTION_MODE:''},{TEST_DATABASE_CONNECTION_MODE:'transaction-pooler'},
 {TEST_DATABASE_CONNECTION_MODE:'direct'}, {ENVIRONMENT:'teacher'}, {TEST_SUPABASE_PROJECT_REF:'teacher'},
 {TEST_BOOTSTRAP_CONFIRM:'true'},{TEST_BOOTSTRAP_PLAN_SHA256:'wrong'}, {NODE_TLS_REJECT_UNAUTHORIZED:'0'},
 {PGSSLMODE:'disable'},{PGHOST:'teacher'},{PGOPTIONS:'-c role=other'},
 ...[
  `postgresql://${user}:synthetic@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres`,
  `postgresql://${user}:synthetic@${host}.evil.invalid:5432/postgres`,
  `postgresql://postgres.otherproject:synthetic@${host}:5432/postgres`,
  `postgresql://postgres:synthetic@${host}:5432/postgres`,
  `postgresql://${user}:synthetic@${host}:6543/postgres`,
  `postgresql://${user}:synthetic@${host}:5432/teacher`,
  `postgresql://${user}:synthetic@127.0.0.1:5432/postgres`,
  `postgresql://${user}:synthetic@${host}:5432/postgres?sslmode=disable`,
  `postgresql://${user}:synthetic@${host}:5432/postgres?sslrootcert=other`,
  `postgresql://${user}:synthetic@${host}:5432/postgres#override`,
 ].map(TEST_DATABASE_URL=>({TEST_DATABASE_URL})),
 {TEST_DATABASE_CA_FILE:undefined},{TEST_DATABASE_CA_FILE:'missing-synthetic-ca.pem'},
];
for(const [index,change]of rejected.entries())test(`unsafe pooler config ${index} rejects before client construction`,async()=>{
 let constructed=false;
 // Exercises the command gate with a supplied mock factory; never executes the CLI or real pg.
 await assert.rejects(runTestBootstrapCommand(['--apply'],{...environment(),...change},()=>{constructed=true;throw new Error('factory called');}));
 assert.equal(constructed,false);
});

test('malformed, leaf and private-key CA files reject before client construction and redact paths/content',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'brightpath-pooler-ca-'));
 try{for(const [i,pem]of [ 'not a certificate',await readFile(fixture('server.pem'),'utf8'),await readFile(fixture('server-key.pem'),'utf8'),
  (await readFile(fixture('ca.pem'),'utf8')).repeat(2)].entries()){
  const path=join(dir,`synthetic-${i}.pem`);await writeFile(path,pem);let constructed=false;
  const error=await runTestBootstrapCommand(['--apply'],{...environment(),TEST_DATABASE_CA_FILE:path},()=>{constructed=true;}).catch(e=>e);
  assert.equal(constructed,false);assert.deepEqual(safeBootstrapFailure(error),{error:'TEST_POOLER_CA_INVALID'});
 }}finally{await rm(dir,{recursive:true,force:true});}
});

test('pooler login routing name does not weaken actual postgres session identity/rollback guard',async()=>{
 for(const identity of [{database:'teacher',username:'postgres'},{database:'postgres',username:user},{database:'postgres',username:'other'}]){
  const queries=[];
  const client={query:async sql=>{queries.push(sql);return {rows:sql.includes('current_database')?[identity]:[]};}};
  await assert.rejects(initializeTestSchema(client,plan),/TEST_SESSION_IDENTITY_REJECTED/);
  assert.equal(queries.at(-1),'ROLLBACK');assert.ok(!queries.some(sql=>/^CREATE|^ALTER|^INSERT/.test(sql)));
 }
});

test('mock command receives strict pooler config then rejects wrong session without DDL',async()=>{
 const queries=[];let constructed=0;
 const fake={connect:async()=>{},end:async()=>queries.push('end'),query:async sql=>{queries.push(sql);return{rows:sql.includes('current_database')?[{database:'other',username:'postgres'}]:[]};}};
 await assert.rejects(runTestBootstrapCommand(['--apply'],environment(),async config=>{constructed++;assert.equal(config.user,user);assert.equal(config.ssl.rejectUnauthorized,true);return fake;}),/TEST_SESSION_IDENTITY_REJECTED/);
 assert.equal(constructed,1);assert.ok(queries.includes('ROLLBACK'));assert.equal(queries.at(-1),'end');
});

test('real loopback TLS: configured CA and hostname pass; wrong CA and hostname fail closed',async t=>{
 const server=createServer({key:await readFile(fixture('server-key.pem')),cert:await readFile(fixture('server.pem'))},socket=>socket.end());
 server.on('tlsClientError',()=>{});server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const options=testConnectionOptions(environment(),plan.digest);
 const handshake=ssl=>new Promise((resolve,reject)=>{
  const socket=connect({host:'127.0.0.1',port:server.address().port,...ssl});
  socket.setTimeout(3000,()=>socket.destroy(new Error('synthetic TLS timeout')));
  socket.once('secureConnect',()=>{const verified=socket.authorized;socket.destroy();resolve(verified);});
  socket.once('error',reject);
 });
 assert.equal(await handshake(options.ssl),true);
 await assert.rejects(handshake({...options.ssl,ca:rootCertificates[0]}));
 await assert.rejects(handshake({...options.ssl,servername:'wrong.synthetic.invalid'}),e=>e.code==='ERR_TLS_CERT_ALTNAME_INVALID');
});
