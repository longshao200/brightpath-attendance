import { pathToFileURL } from 'node:url';
import { installExistingTestSigningKey, testSigningKeyInstallOptions } from './install-test-signing-key.mjs';
import { initializeTestAdmin } from './initialize-test-admin.mjs';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { TEST_ACCOUNT } from './test-release-preflight.mjs';
import { safeSetupError } from './test-setup-errors.mjs';
import { testSetupOperatorUrl,testSetupTarget } from './test-setup-connection.mjs';
import { verifyTestSetupDatabaseReadOnly } from './check-test-setup-database.mjs';

// Operator process only. Secrets are never returned, logged, written to files or argv.
export async function completeTestAdminSetup(environment, {createClient,send=fetch,install=installExistingTestSigningKey,initialize=initializeTestAdmin,verify=verifyTestSetupDatabaseReadOnly}) {
  let phase='input'; let secretInstalled=false;
  try {
    if(environment.ENVIRONMENT!=='test'||environment.CLOUDFLARE_ACCOUNT_ID!==TEST_ACCOUNT
      ||typeof environment.TEST_INITIAL_ADMIN_PASSWORD!=='string'||environment.TEST_INITIAL_ADMIN_PASSWORD.length<8
      ||/[\0\r\n]/.test(environment.TEST_INITIAL_ADMIN_PASSWORD))throw Error('INPUT');
    const operatorUrl=testSetupOperatorUrl(environment);
    const setup={...environment,TEST_SIGNING_KEY_INSTALL_DATABASE_URL:operatorUrl.href};
    const options=testSigningKeyInstallOptions(setup);
    phase='connection_preflight';
    const verified=await verify(setup,createClient);
    if(verified?.status!=='PASS')throw Error('PREFLIGHT');
    phase='secret_install';
    const installed=await install(setup,createClient,send);
    if(installed?.installed!==true||installed.keyRegenerated!==false)throw Error('INSTALL');
    secretInstalled=true;
    phase='runtime_material';
    const operator=await createClient(options);
    try {
      await operator.connect();await operator.query('BEGIN READ ONLY');
      const {rows:[row]}=await operator.query(`SELECT current_user AS username,current_database() AS database,r.project_ref,r.plan_sha256,
        encode(c.signing_key,'hex') AS signing_key,
        encode(extensions.hmac('hyperdrive-origin-v1',c.signing_key,'sha256'),'hex') AS runtime_password,
        (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls
        FROM brightpath_test_bootstrap.receipt r CROSS JOIN brightpath_test_runtime_security.configuration c
        WHERE r.singleton AND c.singleton AND c.version=1`);
      if(row?.username!=='postgres'||row.database!=='postgres'||row.project_ref!==TEST_RESOURCES.project||row.tls!==true
        ||row.plan_sha256!=='41070ffd9e3385acca3a6b5ce02ace46008541d8bb8cf197e89ea0ab77442ad3'
        ||!/^[a-f0-9]{64}$/.test(row.signing_key??'')||!/^[a-f0-9]{64}$/.test(row.runtime_password??''))throw Error('IDENTITY');
      const runtimeUrl=new URL(operatorUrl);runtimeUrl.username=testSetupTarget(environment,TEST_RESOURCES.role).user;runtimeUrl.password=row.runtime_password;
      await operator.query('ROLLBACK');
      phase='admin_initialize';
      const initialized=await initialize({ENVIRONMENT:'test',TEST_SUPABASE_PROJECT_REF:TEST_RESOURCES.project,
        TEST_RUNTIME_DATABASE_URL:runtimeUrl.href,TEST_RUNTIME_SQL_SIGNING_KEY:row.signing_key,
        TEST_DATABASE_CONNECTION_MODE:environment.TEST_DATABASE_CONNECTION_MODE,TEST_DATABASE_CA_FILE:environment.TEST_DATABASE_CA_FILE,
        TEST_INITIAL_ADMIN_CONFIRM:`INITIALIZE TEST ADMIN ${TEST_RESOURCES.project}`,
        TEST_INITIAL_ADMIN_PASSWORD:environment.TEST_INITIAL_ADMIN_PASSWORD},createClient);
      row.signing_key=undefined;row.runtime_password=undefined;runtimeUrl.password='';operatorUrl.password='';
      if(initialized?.created!==true||initialized.project!==TEST_RESOURCES.project)throw Error('INITIALIZE');
      return {status:'PASS',secretInstalled:true,adminCreated:true,project:TEST_RESOURCES.project,
        keyRegenerated:false,runtimeVerification:'PENDING_PRIVATE_SIGNED_WORKER_PROOF'};
    } finally {await operator.query('ROLLBACK').catch(()=>{});await operator.end().catch(()=>{});}
  } catch(error) {
    const detail=safeSetupError(error,phase);
    const safe=new Error('TEST_ADMIN_SETUP_BLOCKED');safe.phase=phase;safe.secretInstalled=secretInstalled||detail.secretInstalled===true;
    safe.secretWriteAttempted=detail.secretWriteAttempted===true;safe.diagnostic=detail.diagnostic();throw safe;
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    if(process.argv.length!==3||process.argv[2]!=='--apply')throw Error('INPUT');
    const result=await completeTestAdminSetup(process.env,{createClient:async options=>{const{Client}=await import('pg');return new Client(options);}});
    console.log(JSON.stringify(result));
  } catch(error){console.error(JSON.stringify({status:'BLOCKED',reason:'TEST_ADMIN_SETUP_BLOCKED',phase:error.phase??'input',diagnostic:error.diagnostic??safeSetupError(error,'input').diagnostic(),secretWriteAttempted:error.secretWriteAttempted===true,secretInstalled:error.secretInstalled===true}));process.exitCode=1;}
}
