import { pathToFileURL } from 'node:url';
import { runtimeConnectionOptions } from './check-test-runtime-connection.mjs';
import { hashPassword } from '../lib/password-security.mjs';
import { signTestStatement } from '../lib/test-database-capability.mjs';
import { TEST_RESOURCES,assertTestDatabaseIdentity } from '../lib/test-resource-boundaries.mjs';

// Secure operator-only initialization, never an HTTP route or automatic login
// fallback. Does not overwrite existing accounts or print authentication data.
export async function initializeTestAdmin(environment,createClient) {
  const options=runtimeConnectionOptions(environment);
  if(environment.TEST_INITIAL_ADMIN_CONFIRM!==`INITIALIZE TEST ADMIN ${TEST_RESOURCES.project}`
    ||typeof environment.TEST_INITIAL_ADMIN_PASSWORD!=='string'||environment.TEST_INITIAL_ADMIN_PASSWORD.length<16
    ||/[\0\r\n]/.test(environment.TEST_INITIAL_ADMIN_PASSWORD))throw new Error('TEST_INITIAL_ADMIN_CONFIGURATION_REQUIRED');
  const client=await createClient(options);
  try{
    await client.connect();await client.query('BEGIN');
    const row=(await client.query(`SELECT current_user AS username,current_database() AS database,txid_current()::text AS transaction,
      r.rolsuper AS superuser,r.rolbypassrls AS bypassrls,r.rolcreatedb AS createdb,r.rolcreaterole AS createrole,r.rolreplication AS replication,
      EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relowner=r.oid) OR EXISTS(SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspowner=r.oid) OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.proowner=r.oid) AS owner,
      EXISTS(SELECT 1 FROM pg_catalog.pg_roles p WHERE p.oid<>r.oid AND pg_has_role(r.oid,p.oid,'MEMBER')) AS "privilegedMembership",
      brightpath_test_runtime_security.identity() AS installed FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)).rows[0];
    assertTestDatabaseIdentity({...row,user:row.username,project:row.installed?.project,host:TEST_RESOURCES.host,hyperdrive:TEST_RESOURCES.hyperdrive});
    const execute=async(sql,values)=>{
      const signed=await signTestStatement(sql,values,row.transaction,environment.TEST_RUNTIME_SQL_SIGNING_KEY);
      return (await client.query('SELECT brightpath_test_runtime_security.execute($1,$2) AS result',[signed.payload,signed.signature])).rows[0].result;
    };
    // Serialize two initializers without exposing broad application table access.
    await client.query('SELECT pg_advisory_xact_lock(741935,301)');
    const count=await execute('SELECT count(*)::int AS count FROM accounts',[]);
    if(count.rows[0].count!==0)throw new Error('TEST_INITIAL_ADMIN_ACCOUNTS_ALREADY_EXIST');
    const secured=await hashPassword(environment.TEST_INITIAL_ADMIN_PASSWORD);
    await execute("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status,session_version) VALUES($1,'TEST ADMIN','TEST ADMIN',$2,$3,'MAIN_ADMIN','ACTIVE',1)",[crypto.randomUUID(),secured.hash,secured.salt]);
    await client.query('COMMIT');return {created:true,username:'TEST ADMIN',project:TEST_RESOURCES.project};
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
  finally{await client.end().catch(()=>undefined);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.length!==3||process.argv[2]!=='--apply')throw new Error('TEST_INITIAL_ADMIN_ARGUMENT_REJECTED');
  try{const result=await initializeTestAdmin(process.env,async options=>{const{Client}=await import('pg');return new Client(options);});console.log(JSON.stringify(result));}
  catch(error){console.error(JSON.stringify({status:'BLOCKED',reason:error?.message?.startsWith('TEST_')?error.message:'TEST_INITIAL_ADMIN_INITIALIZATION_FAILED'}));process.exitCode=1;}
}
