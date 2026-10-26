import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { testRuntimeProvisioningSql,testRuntimeVerificationSql,testRuntimeSqlProbe,testRuntimeGatewayUpgradeSql,TEST_RUNTIME_PERMISSIONS } from './test-runtime-security.mjs';
import { snapshotTestSchema } from './bootstrap-test-database.mjs';

export function preparedRuntimeSql(mode='plan'){
  const sql=testRuntimeProvisioningSql()+testRuntimeVerificationSql()+testRuntimeSqlProbe();
  if(mode==='trial')return `BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='90s'; ${sql} ROLLBACK; SELECT 'TEST_RUNTIME_TRIAL_PASS_ROLLED_BACK' AS result;`;
  if(mode==='provision')return `BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='90s'; ${sql} COMMIT; SELECT 'TEST_RUNTIME_PROVISIONED_NOLOGIN' AS result;`;
  throw new Error('TEST_RUNTIME_PREPARATION_MODE_REJECTED');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const mode=process.argv[2]??'--plan';
  if(mode==='--plan')console.log(JSON.stringify({project:'gglcsbjuctkumorhlqsw',role:'brightpath_test_runtime',tables:Object.keys(TEST_RUNTIME_PERMISSIONS).length,
    policies:Object.values(TEST_RUNTIME_PERMISSIONS).reduce((n,s)=>n+s.length,0),sha256:createHash('sha256').update(preparedRuntimeSql('provision')).digest('hex'),deployment:'BLOCKED'}));
  else if(['--trial-sql','--provision-sql'].includes(mode))console.log(preparedRuntimeSql(mode==='--trial-sql'?'trial':'provision'));
  else if(mode==='--verify-sql')console.log(`BEGIN;${testRuntimeVerificationSql()}${testRuntimeSqlProbe()}COMMIT;SELECT 'TEST_RUNTIME_VERIFIED' AS result;`);
  else if(mode==='--gateway-upgrade-sql')console.log(testRuntimeGatewayUpgradeSql());
  else if(mode==='--scope-narrowing-sql'){
    const source=testRuntimeProvisioningSql();
    const begin=source.indexOf('CREATE FUNCTION brightpath_test_runtime_security.permit(');
    const end=source.indexOf('$fn$;',begin)+5;
    console.log(`BEGIN;DO $guard$ BEGIN IF NOT EXISTS(SELECT 1 FROM brightpath_test_bootstrap.receipt WHERE project_ref='gglcsbjuctkumorhlqsw') THEN RAISE EXCEPTION 'TEST_RUNTIME_TARGET_REJECTED'; END IF;END $guard$;
      REVOKE DELETE ON brightpath.class_weekly_slots FROM brightpath_test_executor;
      DROP POLICY IF EXISTS bp_test_runtime_d ON brightpath.class_weekly_slots;
      ${source.slice(begin,end).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION')}
      ${testRuntimeVerificationSql()}${testRuntimeSqlProbe()}
      COMMIT;SELECT 'TEST_RUNTIME_LEAST_PRIVILEGE_NARROWED' AS result;`);
  }
  else if(mode==='--capability-hardening-sql'){
    const source=testRuntimeProvisioningSql();
    const replacements=['verified','claim'].map(name=>{
      const begin=source.indexOf(`CREATE FUNCTION brightpath_test_runtime_security.${name}(`);
      const end=source.indexOf('$fn$;',begin)+5;
      return source.slice(begin,end).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION');
    }).join('\n');
    console.log(`BEGIN;DO $guard$ BEGIN IF NOT EXISTS(SELECT 1 FROM brightpath_test_bootstrap.receipt WHERE project_ref='gglcsbjuctkumorhlqsw') THEN RAISE EXCEPTION 'TEST_RUNTIME_TARGET_REJECTED'; END IF;END $guard$;
      ${replacements}${testRuntimeVerificationSql()}${testRuntimeSqlProbe()}
      COMMIT;SELECT 'TEST_RUNTIME_NULL_CAPABILITY_DENIAL_VERIFIED' AS result;`);
  }
  else if(mode==='--catalog-sql'){
    const queries=[];
    const snapshot=await snapshotTestSchema({query:async(sql,values)=>{if(values)queries.push(sql);return {rows:[]};}});
    const names=Object.keys(snapshot);
    const schemas="ARRAY['brightpath','drizzle','brightpath_test_bootstrap']::text[]";
    console.log('SELECT json_build_object('+queries.map((sql,index)=>`'${names[index]}',(SELECT COALESCE(json_agg(q),'[]'::json) FROM (${sql.replaceAll('$1',schemas)}) q)`).join(',')+') AS snapshot');
  }
  else throw new Error('TEST_RUNTIME_PREPARATION_ARGUMENT_REJECTED');
}
