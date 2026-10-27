import { testSetupConnectionOptions,testSetupOperatorUrl } from './test-setup-connection.mjs';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { testRuntimeVerificationSql } from './test-runtime-security.mjs';
import { safeSetupError,SafeTestSetupError } from './test-setup-errors.mjs';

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
      (SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname='brightpath_test_runtime') AS runtime_login,
      has_table_privilege(current_user,'brightpath_test_runtime_security.configuration','SELECT') AS setup_read,
      brightpath_test_runtime_security.identity() AS identity
      FROM brightpath_test_bootstrap.receipt r WHERE r.singleton`);
    if(row?.username!=='postgres'||row.database!=='postgres'||row.project_ref!==TEST_RESOURCES.project||row.tls!==true||row.runtime_login!==true||row.setup_read!==true
      ||row.plan_sha256!=='41070ffd9e3385acca3a6b5ce02ace46008541d8bb8cf197e89ea0ab77442ad3'
      ||row.identity?.executorSecure!==true||row.identity?.allRls!==true||row.identity?.policies!==115)throw new SafeTestSetupError('DB_IDENTITY_REJECTED',stage);
    await client.query(testRuntimeVerificationSql()); // Catalog/function/ACL checks only; READ ONLY remains active.
    await client.query('ROLLBACK');
    return {status:'PASS',project:row.project_ref,setupRole:row.username,runtimeRole:TEST_RESOURCES.role,privileges:'EXACT_REVIEWED_PROFILE',policies:115,
      clientCertificateAndHostnameVerification:true,serverConnectionTls:true,signingMaterialReturned:false,writes:'NOT_RUN'};
  }catch(error){throw safeSetupError(error,stage);}
  finally{if(client){await client.query('ROLLBACK').catch(()=>{});await client.end().catch(()=>{});}}
}
