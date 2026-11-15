import { testSetupConnectionOptions,testSetupOperatorUrl } from './test-setup-connection.mjs';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { testRuntimeVerificationSql } from './test-runtime-security.mjs';
import { safeSetupError,SafeTestSetupError,sanitizedBackendTls } from './test-setup-errors.mjs';

// Authenticated PostgreSQL check only. No Management API, key values or writes.
export async function verifyTestSetupDatabaseReadOnly(environment,createClient){
  let client;let stage='input';
  try{
    if(environment.ENVIRONMENT!=='test'||environment.TEST_SUPABASE_PROJECT_REF&&environment.TEST_SUPABASE_PROJECT_REF!==TEST_RESOURCES.project)throw Error('INPUT');
    const options=testSetupConnectionOptions(environment,testSetupOperatorUrl(environment).href);
    stage='db_connect';client=await createClient(options);await client.connect();
    stage='db_read';await client.query('BEGIN READ ONLY');
    const {rows:[row]}=await client.query(`SELECT current_user AS username,current_database() AS database,r.project_ref,r.plan_sha256,
      (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,
      EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls_row_present,
      (SELECT version FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls_version,
      (SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname='brightpath_test_runtime') AS runtime_login,
      has_table_privilege(current_user,'brightpath_test_runtime_security.configuration','SELECT') AS setup_read,
      brightpath_test_runtime_security.identity() AS identity
      FROM brightpath_test_bootstrap.receipt r WHERE r.singleton`);
    const checks={receiptPresent:Boolean(row),setupRole:row?.username==='postgres',database:row?.database==='postgres',project:row?.project_ref===TEST_RESOURCES.project,
      plan:row?.plan_sha256===TEST_RESOURCES.bootstrapPlanSha256,backendTls:row?.tls===true,
      runtimeLogin:row?.runtime_login===true,setupRead:row?.setup_read===true,executorSecure:row?.identity?.executorSecure===true,
      allRls:row?.identity?.allRls===true,policyCount:row?.identity?.policies===TEST_RESOURCES.runtimePolicyCount};
    if(!Object.values(checks).every(Boolean))throw new SafeTestSetupError('DB_IDENTITY_REJECTED',stage,{checks,backendTls:row??{}});
    await client.query(testRuntimeVerificationSql()); // Catalog/function/ACL checks only; READ ONLY remains active.
    await client.query('ROLLBACK');
    return {status:'PASS',project:row.project_ref,setupRole:row.username,runtimeRole:TEST_RESOURCES.role,privileges:'EXACT_REVIEWED_PROFILE',policies:TEST_RESOURCES.runtimePolicyCount,
      clientCertificateAndHostnameVerification:true,serverConnectionTls:true,backendTls:sanitizedBackendTls(row),signingMaterialReturned:false,writes:'NOT_RUN'};
  }catch(error){throw safeSetupError(error,stage);}
  finally{if(client){await client.query('ROLLBACK').catch(()=>{});await client.end().catch(()=>{});}}
}
