// Operator-only temporary Worker: no HTTP handler, routes, public domains or API input.
// Bind only the exact Test Hyperdrive, existing signing secret, release SHA and expiry.
import pg from 'pg';
import { signTestStatement } from '../lib/test-database-capability.mjs';
import { TEST_RESOURCES, assertTestDatabaseIdentity } from '../lib/test-resource-boundaries.mjs';
const preflightWorker = {
  async scheduled(controller, env) {
    controller.noRetry();
    if (!/^[a-f0-9]{40}$/.test(env.RELEASE_SHA ?? '') || !Number.isFinite(Number(env.EXPIRES))
      || Date.now() > Number(env.EXPIRES) || Number(env.EXPIRES) > Date.now()+20*60*1000) return;
    const client = new pg.Client({connectionString:env.HYPERDRIVE.connectionString,connectionTimeoutMillis:10000,query_timeout:10000});
    try {
      await client.connect(); await client.query('BEGIN');
      const {rows:[row]} = await client.query(`SELECT current_user AS username,current_database() AS database,txid_current()::text AS transaction,
        r.rolsuper AS superuser,r.rolbypassrls AS bypassrls,r.rolcreatedb AS createdb,r.rolcreaterole AS createrole,r.rolreplication AS replication,
        EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relowner=r.oid) OR EXISTS(SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspowner=r.oid) OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.proowner=r.oid) AS owner,
        EXISTS(SELECT 1 FROM pg_catalog.pg_roles p WHERE p.oid<>r.oid AND pg_has_role(r.oid,p.oid,'MEMBER')) AS "privilegedMembership",
        brightpath_test_runtime_security.identity() AS installed,(SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls
        FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`);
      assertTestDatabaseIdentity({...row,user:row.username,project:row.installed?.project,host:TEST_RESOURCES.host,hyperdrive:TEST_RESOURCES.hyperdrive});
      if (row.tls !== true || row.installed?.policies !== TEST_RESOURCES.runtimePolicyCount || row.installed?.allRls !== true) throw new Error('UNSAFE_RUNTIME');
      const signed = await signTestStatement("SELECT count(*)::int AS count FROM accounts WHERE username_normalized='TEST ADMIN' AND role='MAIN_ADMIN' AND status='ACTIVE'",[],row.transaction,env.TEST_RUNTIME_SQL_SIGNING_KEY);
      const {rows:[result]} = await client.query('SELECT brightpath_test_runtime_security.execute($1,$2) AS result',[signed.payload,signed.signature]);
      const testAdminCount = result.result.rows[0].count;
      await client.query('ROLLBACK'); // Includes the gateway nonce: no persistent probe writes.
      console.log(JSON.stringify({probe:'BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1',status:testAdminCount===1?'PASS':'BLOCKED',releaseSha:env.RELEASE_SHA,
        observedAt:new Date().toISOString(),hyperdrive:TEST_RESOURCES.hyperdrive,project:row.installed.project,role:row.username,tls:true,signedSql:true,testAdminCount}));
    } catch {
      await client.query('ROLLBACK').catch(()=>{});
      console.log(JSON.stringify({probe:'BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1',status:'BLOCKED',releaseSha:env.RELEASE_SHA,observedAt:new Date().toISOString()}));
    } finally { await client.end().catch(()=>{}); }
  },
};
export default preflightWorker;
