import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';

export const RUNTIME_SECURITY_SCHEMA = 'brightpath_test_runtime_security';
export const EXECUTOR_ROLE = 'brightpath_test_executor';
// Evidence: direct SQL in app/lib; dynamic restore's PROTECTED_TABLES; dynamic
// Teacher removal token cleanup; exact no-op lifecycle locks. No DDL/sequence/
// REFERENCES/TRIGGER/default privilege or migration-schema grants.
export const TEST_RUNTIME_PERMISSIONS = Object.freeze({
  account_activity:'SIU',
  account_preferences:'SIU',
  zoom_notification_deliveries:'SIU',
  zoom_account_logins:'SIUD', zoom_account_login_viewers:'SID',
  teachers:'SIUD', accounts:'SIUD', auth_sessions:'SID', students:'SIUD', classes:'SIUD',
  enrolments:'SIUD', lesson_instances:'SIUD', attendance_sessions:'SIUD', attendance_records:'SIUD',
  teacher_calendar_connections:'SIUD', teacher_permanent_removals:'SI', teacher_access_email_attempts:'SIUD',
  activation_tokens:'SIUD',google_calendar_oauth_states:'SIUD',password_reset_tokens:'SIUD',email_deliveries:'SIUD',
  class_teachers:'SIUD',class_weekly_slots:'SIU',class_slot_teachers:'SID',class_slot_provider_mappings:'SIUD',
  zoom_class_mappings:'SIUD',zoom_booking_requests:'SIUD',lesson_calendar_links:'SIUD',recovery_snapshots:'SIU',
  system_recovery_points:'SIU',system_recovery_jobs:'SIU',system_restore_jobs:'SIU',system_recovery_audit:'SIU',
  audit_logs:'SIUD',lesson_calendar_policy_transitions:'SID',student_removal_operations:'SIU',lesson_qr_credentials:'SIU',
});
export const COMMANDS={S:'SELECT',I:'INSERT',U:'UPDATE',D:'DELETE'};
const quote = value => '"'+value.replaceAll('"','""')+'"';

// Owner/operator-only installation. No credentials are embedded. The signing
// key is generated inside PostgreSQL and may leave only through secure secret
// installation orchestration, never through a report, PR or console output.
export function testRuntimeProvisioningSql() {
  const schema=RUNTIME_SECURITY_SCHEMA;
  const policies=Object.entries(TEST_RUNTIME_PERMISSIONS).flatMap(([table,commands])=>[...commands].map(letter=>{
    const command=COMMANDS[letter], expression=`(SELECT ${schema}.permit('${table}','${command}'))`;
    return `GRANT ${command} ON brightpath.${quote(table)} TO ${EXECUTOR_ROLE};
      CREATE POLICY bp_test_runtime_${letter.toLowerCase()} ON brightpath.${quote(table)} FOR ${command} TO ${EXECUTOR_ROLE}
      ${command==='INSERT'?`WITH CHECK (${expression})`:command==='UPDATE'?`USING (${expression}) WITH CHECK (${expression})`:`USING (${expression})`};`;
  })).join('\n');
  const scopes=Object.entries(TEST_RUNTIME_PERMISSIONS).map(([table,commands])=>`(table_name='${table}' AND command_name IN (${[...commands].map(c=>`'${COMMANDS[c]}'`).join(',')}))`).join(' OR ');
  return `
DO $guard$ BEGIN
 IF current_database()<>'postgres' OR current_user<>'postgres' OR
   NOT EXISTS(SELECT 1 FROM brightpath_test_bootstrap.receipt WHERE project_ref='${TEST_RESOURCES.project}' AND plan_sha256='${TEST_RESOURCES.bootstrapPlanSha256}')
 THEN RAISE EXCEPTION 'TEST_RUNTIME_TARGET_REJECTED'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('${TEST_RESOURCES.role}','${EXECUTOR_ROLE}')) OR
   EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='${schema}')
 THEN RAISE EXCEPTION 'TEST_RUNTIME_ALREADY_PRESENT_REQUIRES_VALIDATION'; END IF;
END $guard$;
CREATE ROLE ${TEST_RESOURCES.role} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
CREATE ROLE ${EXECUTOR_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
CREATE SCHEMA ${schema};
REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE ${schema}.configuration(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),version integer NOT NULL CHECK(version=1),signing_key bytea NOT NULL);
CREATE TABLE ${schema}.claims(nonce uuid PRIMARY KEY,claimed_at timestamptz NOT NULL DEFAULT clock_timestamp());
INSERT INTO ${schema}.configuration VALUES(true,1,extensions.gen_random_bytes(32));
ALTER TABLE ${schema}.configuration ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${schema}.claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA ${schema} TO ${TEST_RESOURCES.role},${EXECUTOR_ROLE};
GRANT USAGE ON SCHEMA brightpath TO ${EXECUTOR_ROLE};

CREATE FUNCTION ${schema}.verified(payload text,signature text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $fn$
DECLARE body jsonb; expected bytea; supplied bytea; mismatch integer:=0; idx integer;
BEGIN
 IF payload IS NULL OR signature IS NULL OR length(payload)>1000000 OR signature !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 body:=payload::jsonb;
 IF NOT COALESCE(body->>'version'='1' AND body->>'project'='${TEST_RESOURCES.project}' AND body->>'transaction'=txid_current()::text AND
   (body->>'expires')::bigint>extract(epoch from clock_timestamp()) AND (body->>'expires')::bigint<=extract(epoch from clock_timestamp())+60,false)
 THEN RETURN false; END IF;
 SELECT extensions.hmac(convert_to(payload,'UTF8'),signing_key,'sha256') INTO expected FROM ${schema}.configuration WHERE singleton;
 supplied:=decode(signature,'hex');
 FOR idx IN 0..31 LOOP mismatch:=mismatch | (get_byte(expected,idx) # get_byte(supplied,idx)); END LOOP;
 RETURN COALESCE(mismatch=0,false);
EXCEPTION WHEN OTHERS THEN RETURN false; END $fn$;

CREATE FUNCTION ${schema}.permit(table_name text,command_name text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog AS $fn$
BEGIN
 RETURN (${scopes}) AND ${schema}.verified(current_setting('brightpath_test.payload',true),current_setting('brightpath_test.signature',true));
EXCEPTION WHEN OTHERS THEN RETURN false; END $fn$;

CREATE FUNCTION ${schema}.claim(payload text,signature text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $fn$
BEGIN
 IF ${schema}.verified(payload,signature) IS DISTINCT FROM true THEN RAISE EXCEPTION 'TEST_SQL_CAPABILITY_REJECTED'; END IF;
 INSERT INTO ${schema}.claims(nonce) VALUES((payload::jsonb->>'nonce')::uuid);
END $fn$;

CREATE FUNCTION ${schema}.identity() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT jsonb_build_object('project',r.project_ref,'version',c.version,'plan',r.plan_sha256,
  'executorSecure',EXISTS(SELECT 1 FROM pg_catalog.pg_roles e WHERE e.rolname='${EXECUTOR_ROLE}' AND NOT(e.rolsuper OR e.rolbypassrls OR e.rolcreatedb OR e.rolcreaterole OR e.rolreplication OR e.rolcanlogin OR e.rolinherit)
   AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles p WHERE p.oid<>e.oid AND pg_has_role(e.oid,p.oid,'MEMBER'))),
  'policies',(SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname='brightpath'),
  'allRls',(SELECT bool_and(t.relrowsecurity) FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='brightpath' AND t.relkind='r'))
 FROM brightpath_test_bootstrap.receipt r CROSS JOIN ${schema}.configuration c WHERE r.singleton AND c.singleton
$fn$;

CREATE FUNCTION ${schema}.execute(payload text,signature text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $fn$
DECLARE statement text; result_row record; result_rows jsonb[]:='{}'::jsonb[]; code text;
BEGIN
 PERFORM ${schema}.claim(payload,signature);
 statement:=payload::jsonb->>'sql';
 IF statement !~* '^\\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\\y' OR statement ~* '${schema}' THEN RAISE EXCEPTION 'TEST_SQL_COMMAND_REJECTED'; END IF;
 PERFORM set_config('brightpath_test.payload',payload,true);
 PERFORM set_config('brightpath_test.signature',signature,true);
 PERFORM set_config('standard_conforming_strings','on',true);
 -- Explicit pg_temp LAST prevents a pooled connection's temporary objects
 -- shadowing business tables; pg_catalog FIRST prevents function shadowing.
 PERFORM set_config('search_path','pg_catalog, brightpath, public, pg_temp',true);
 -- Execute at top level: nesting the statement in another CTE breaks the
 -- atomic token-consumption DML CTEs used by account/password recovery.
 -- The renderer adds RETURNING only when the original DML has none.
 FOR result_row IN EXECUTE statement LOOP
  result_rows:=array_append(result_rows,to_jsonb(result_row));
 END LOOP;
 RETURN jsonb_build_object('rows',to_jsonb(result_rows),'changes',cardinality(result_rows));
EXCEPTION WHEN OTHERS THEN
 GET STACKED DIAGNOSTICS code=RETURNED_SQLSTATE;
 RAISE EXCEPTION 'TEST_RUNTIME_STATEMENT_FAILED' USING ERRCODE=code;
END $fn$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${schema} FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION ${schema}.verified(text,text),${schema}.permit(text,text),${schema}.claim(text,text) TO ${EXECUTOR_ROLE};
GRANT EXECUTE ON FUNCTION ${schema}.identity(),${schema}.execute(text,text) TO ${TEST_RESOURCES.role};
-- Ownership is confined to the gateway function; neither role owns any table,
-- schema, migration object or signing-key object. Runtime has no executor membership.
GRANT CREATE ON SCHEMA ${schema} TO ${EXECUTOR_ROLE};
GRANT ${EXECUTOR_ROLE} TO postgres WITH INHERIT FALSE, SET TRUE;
ALTER FUNCTION ${schema}.execute(text,text) OWNER TO ${EXECUTOR_ROLE};
REVOKE CREATE ON SCHEMA ${schema} FROM ${EXECUTOR_ROLE};
REVOKE ${EXECUTOR_ROLE} FROM postgres;
${policies}
`;
}

export function testRuntimeVerificationSql() {
  const definition=testRuntimeProvisioningSql();
  const expectedFunctions=['claim','execute','identity','permit','verified'].map(name=>{
    const start=definition.indexOf('AS $fn$',definition.indexOf(`CREATE FUNCTION ${RUNTIME_SECURITY_SCHEMA}.${name}(`))+7;
    return `('${name}',${name==='execute'?`'${EXECUTOR_ROLE}'`:`'postgres'`},${quoteLiteral(definition.slice(start,definition.indexOf('$fn$;',start)))})`;
  }).join(',');
  const expectedPolicies=Object.entries(TEST_RUNTIME_PERMISSIONS).flatMap(([table,commands])=>[...commands].map(letter=>`('${table}','bp_test_runtime_${letter.toLowerCase()}','${COMMANDS[letter]}')`)).join(',');
  return `DO $validate$
DECLARE r record; permission text; allowed boolean; actual boolean;
BEGIN
 IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('${TEST_RESOURCES.role}','${EXECUTOR_ROLE}'))<>2 OR EXISTS(
   SELECT 1 FROM pg_roles runtime_role WHERE rolname IN ('${TEST_RESOURCES.role}','${EXECUTOR_ROLE}') AND
   (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit OR (runtime_role.rolname='${EXECUTOR_ROLE}' AND runtime_role.rolcanlogin) OR
   EXISTS(SELECT 1 FROM pg_roles p WHERE p.oid<>runtime_role.oid AND pg_has_role(runtime_role.oid,p.oid,'MEMBER')))) THEN RAISE EXCEPTION 'TEST_RUNTIME_ROLE_DRIFT'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('${TEST_RESOURCES.role}','${EXECUTOR_ROLE}') AND
   (has_schema_privilege(rolname,'public','CREATE') OR has_database_privilege(rolname,current_database(),'CREATE'))) THEN RAISE EXCEPTION 'TEST_RUNTIME_PUBLIC_CREATE_DRIFT'; END IF;
 IF EXISTS(SELECT 1 FROM (VALUES ${expectedFunctions}) f(name,owner,body) LEFT JOIN pg_namespace n ON n.nspname='${RUNTIME_SECURITY_SCHEMA}'
 LEFT JOIN pg_proc p ON p.pronamespace=n.oid AND p.proname=f.name WHERE p.oid IS NULL OR p.prosrc<>f.body OR pg_get_userbyid(p.proowner)<>f.owner OR NOT p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'])
 OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='${RUNTIME_SECURITY_SCHEMA}')<>5 THEN RAISE EXCEPTION 'TEST_RUNTIME_FUNCTION_DRIFT'; END IF;
 IF (SELECT count(*) FROM pg_policies WHERE schemaname IN ('brightpath','${RUNTIME_SECURITY_SCHEMA}'))<>${Object.values(TEST_RUNTIME_PERMISSIONS).reduce((n,s)=>n+s.length,0)} OR EXISTS(
 SELECT 1 FROM (VALUES ${expectedPolicies}) e(table_name,policy_name,command_name) LEFT JOIN pg_policies p ON p.schemaname='brightpath' AND p.tablename=e.table_name AND p.policyname=e.policy_name
 WHERE p.policyname IS NULL OR p.cmd<>e.command_name OR p.roles<>ARRAY['${EXECUTOR_ROLE}']::name[] OR p.permissive<>'PERMISSIVE'
 OR (p.cmd<>'INSERT' AND regexp_replace(p.qual,'[[:space:]]','','g') IS DISTINCT FROM '(SELECT${RUNTIME_SECURITY_SCHEMA}.permit('||quote_literal(e.table_name)||'::text,'||quote_literal(e.command_name)||'::text)ASpermit)')
 OR (p.cmd IN ('INSERT','UPDATE') AND regexp_replace(p.with_check,'[[:space:]]','','g') IS DISTINCT FROM '(SELECT${RUNTIME_SECURITY_SCHEMA}.permit('||quote_literal(e.table_name)||'::text,'||quote_literal(e.command_name)||'::text)ASpermit)')) THEN RAISE EXCEPTION 'TEST_RUNTIME_POLICY_DRIFT'; END IF;
 FOR r IN SELECT p.oid,p.proname,p.proowner,p.proacl FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='${RUNTIME_SECURITY_SCHEMA}' LOOP
  IF EXISTS(SELECT 1 FROM aclexplode(COALESCE(r.proacl,acldefault('f',r.proowner))) a WHERE a.grantee=0) OR
   has_function_privilege('${TEST_RESOURCES.role}',r.oid,'EXECUTE')<>(r.proname IN ('execute','identity')) OR
   has_function_privilege('${EXECUTOR_ROLE}',r.oid,'EXECUTE')<>(r.proname IN ('execute','claim','permit','verified')) THEN RAISE EXCEPTION 'TEST_RUNTIME_FUNCTION_ACL_DRIFT'; END IF;
 END LOOP;
 FOR r IN SELECT name,role_name FROM unnest(ARRAY['brightpath','drizzle','brightpath_test_bootstrap','${RUNTIME_SECURITY_SCHEMA}']) name CROSS JOIN unnest(ARRAY['${TEST_RESOURCES.role}','${EXECUTOR_ROLE}','anon','authenticated','service_role']) role_name LOOP
  allowed:=(r.role_name='${EXECUTOR_ROLE}' AND r.name IN ('brightpath','${RUNTIME_SECURITY_SCHEMA}')) OR (r.role_name='${TEST_RESOURCES.role}' AND r.name='${RUNTIME_SECURITY_SCHEMA}');
  IF has_schema_privilege(r.role_name,r.name,'USAGE')<>allowed OR has_schema_privilege(r.role_name,r.name,'CREATE') THEN RAISE EXCEPTION 'TEST_RUNTIME_SCHEMA_ACL_DRIFT'; END IF;
 END LOOP;
 FOR r IN SELECT c.oid,n.nspname,c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('brightpath','drizzle','brightpath_test_bootstrap','${RUNTIME_SECURITY_SCHEMA}') AND c.relkind IN ('r','p','S','v','m','f') LOOP
  IF r.relkind='S' THEN
    IF has_sequence_privilege('${TEST_RESOURCES.role}',r.oid,'USAGE,SELECT,UPDATE') OR has_sequence_privilege('${EXECUTOR_ROLE}',r.oid,'USAGE,SELECT,UPDATE') THEN RAISE EXCEPTION 'TEST_RUNTIME_SEQUENCE_DRIFT'; END IF;
  ELSE
   FOREACH permission IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
    IF has_table_privilege('${TEST_RESOURCES.role}',r.oid,permission) THEN RAISE EXCEPTION 'TEST_RUNTIME_DIRECT_PRIVILEGE_DRIFT'; END IF;
    allowed:=r.nspname='brightpath' AND CASE r.relname ${Object.entries(TEST_RUNTIME_PERMISSIONS).map(([table,commands])=>`WHEN '${table}' THEN permission IN (${[...commands].map(c=>`'${COMMANDS[c]}'`).join(',')})`).join(' ')} ELSE false END;
    IF has_table_privilege('${EXECUTOR_ROLE}',r.oid,permission)<>allowed THEN RAISE EXCEPTION 'TEST_EXECUTOR_PRIVILEGE_DRIFT'; END IF;
   END LOOP;
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('brightpath','${RUNTIME_SECURITY_SCHEMA}') AND c.relkind='r' AND NOT c.relrowsecurity) THEN RAISE EXCEPTION 'TEST_RUNTIME_RLS_DRIFT'; END IF;
 IF NOT EXISTS(SELECT 1 FROM ${RUNTIME_SECURITY_SCHEMA}.configuration WHERE singleton AND version=1 AND octet_length(signing_key)=32) THEN RAISE EXCEPTION 'TEST_RUNTIME_KEY_DRIFT'; END IF;
END $validate$;`;
}

function quoteLiteral(text){return "'"+text.replaceAll("'","''")+"'";}

// Atomic probe: all synthetic business changes and one-use capabilities are
// rolled back to the savepoint. Installation itself can then commit separately.
export function testRuntimeSqlProbe() {
  const schema=RUNTIME_SECURITY_SCHEMA;
  return `GRANT ${TEST_RESOURCES.role} TO postgres WITH INHERIT FALSE, SET TRUE;
SAVEPOINT bp_runtime_probe;
CREATE TEMP TABLE bp_runtime_probe(ordinal integer,payload text,signature text);
GRANT SELECT ON bp_runtime_probe TO ${TEST_RESOURCES.role};
WITH target AS MATERIALIZED (SELECT 'bp-probe-'||extensions.gen_random_uuid()::text AS id),
statements AS (
 SELECT 1 AS ordinal,format('INSERT INTO teachers(id,english_name,email,status) VALUES(%L,''Synthetic connectivity probe'',''probe@example.invalid'',''ACTIVE'') RETURNING id',id) AS sql FROM target
 UNION ALL SELECT 2,format('WITH changed AS (UPDATE teachers SET english_name=''Synthetic atomic CTE probe'' WHERE id=%L RETURNING id) SELECT id FROM changed',id) FROM target
), bodies AS (SELECT ordinal,json_build_object('version',1,'project','${TEST_RESOURCES.project}','transaction',txid_current()::text,'expires',floor(extract(epoch from clock_timestamp()))::bigint+45,'nonce',extensions.gen_random_uuid()::text,'sql',sql)::text AS payload FROM statements)
INSERT INTO bp_runtime_probe(ordinal,payload,signature)
SELECT ordinal,payload,encode(extensions.hmac(convert_to(payload,'UTF8'),c.signing_key,'sha256'),'hex') FROM bodies CROSS JOIN ${schema}.configuration c;
SET LOCAL ROLE ${TEST_RESOURCES.role};
DO $probe$
DECLARE p record; result jsonb;
BEGIN
 IF current_user<>'${TEST_RESOURCES.role}' THEN RAISE EXCEPTION 'TEST_RUNTIME_ROLE_NOT_ACTIVE'; END IF;
 BEGIN PERFORM 1 FROM brightpath.accounts LIMIT 1; RAISE EXCEPTION 'TEST_RUNTIME_DIRECT_READ_ALLOWED'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM 1 FROM ${schema}.configuration; RAISE EXCEPTION 'TEST_RUNTIME_KEY_READ_ALLOWED'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 FOR p IN SELECT * FROM bp_runtime_probe ORDER BY ordinal LOOP
 BEGIN PERFORM ${schema}.execute(p.payload,repeat('0',64)); RAISE EXCEPTION 'TEST_RUNTIME_FORGED_CAPABILITY_ALLOWED'; EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'TEST_RUNTIME_STATEMENT_FAILED' THEN RAISE; END IF; END;
 BEGIN PERFORM ${schema}.execute(p.payload,NULL); RAISE EXCEPTION 'TEST_RUNTIME_NULL_SIGNATURE_ALLOWED'; EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'TEST_RUNTIME_STATEMENT_FAILED' THEN RAISE; END IF; END;
 SELECT ${schema}.execute(p.payload,p.signature) INTO result;
 IF (result->>'changes')::integer<>1 OR result->'rows'->0->>'id' NOT LIKE 'bp-probe-%' THEN RAISE EXCEPTION 'TEST_RUNTIME_WRITE_NOT_VERIFIED'; END IF;
 BEGIN PERFORM ${schema}.execute(p.payload,p.signature); RAISE EXCEPTION 'TEST_RUNTIME_REPLAY_ALLOWED'; EXCEPTION WHEN unique_violation THEN NULL; END;
 END LOOP;
END $probe$;
RESET ROLE;
ROLLBACK TO SAVEPOINT bp_runtime_probe;
REVOKE ${TEST_RESOURCES.role} FROM postgres;`;
}

export function testRuntimeGatewayUpgradeSql() {
 const definition=testRuntimeProvisioningSql();
 const begin=definition.indexOf(`CREATE FUNCTION ${RUNTIME_SECURITY_SCHEMA}.execute(`);
 const bodyBegin=definition.indexOf('AS $fn$',begin)+7;
 const bodyEnd=definition.indexOf('$fn$;',bodyBegin);
 const replacement=definition.slice(begin,bodyEnd+5).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION');
 return `BEGIN;SET LOCAL lock_timeout='5s';SET LOCAL statement_timeout='90s';
 DO $guard$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM brightpath_test_bootstrap.receipt WHERE project_ref='${TEST_RESOURCES.project}') OR NOT EXISTS(
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='${RUNTIME_SECURITY_SCHEMA}' AND p.proname='execute'
  AND pg_get_userbyid(p.proowner)='${EXECUTOR_ROLE}' AND md5(p.prosrc) IN ('8214452ee311ac11258bb4c3554d11c2',md5(${quoteLiteral(definition.slice(bodyBegin,bodyEnd))})))
 THEN RAISE EXCEPTION 'TEST_GATEWAY_UPGRADE_SOURCE_REJECTED'; END IF; END $guard$;
 GRANT ${EXECUTOR_ROLE} TO postgres WITH INHERIT FALSE,SET TRUE;
 GRANT CREATE ON SCHEMA ${RUNTIME_SECURITY_SCHEMA} TO ${EXECUTOR_ROLE};
 SET LOCAL ROLE ${EXECUTOR_ROLE};
 ${replacement}
 RESET ROLE;
 REVOKE CREATE ON SCHEMA ${RUNTIME_SECURITY_SCHEMA} FROM ${EXECUTOR_ROLE};
 REVOKE ${EXECUTOR_ROLE} FROM postgres;
 ${testRuntimeVerificationSql()}
 ${testRuntimeSqlProbe()}
 COMMIT;SELECT 'TEST_GATEWAY_CTE_UPGRADE_AND_PROBE_PASS' AS result;`;
}

export async function validateTestRuntimeSecurity(client) {
  const fail=()=>{throw new Error('TEST_RUNTIME_SECURITY_DRIFT');};
  const present=(await client.query("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ($1,$2)) OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$3) AS present",[TEST_RESOURCES.role,EXECUTOR_ROLE,RUNTIME_SECURITY_SCHEMA])).rows[0].present;
  if(!present)return false;
  const roles=(await client.query(`SELECT rolname,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,rolinherit,rolcanlogin,
    EXISTS(SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER')) AS member
    FROM pg_roles r WHERE rolname IN ($1,$2) ORDER BY rolname`,[TEST_RESOURCES.role,EXECUTOR_ROLE])).rows;
  if(roles.length!==2||roles.some(r=>['rolsuper','rolbypassrls','rolcreatedb','rolcreaterole','rolreplication','rolinherit','member'].some(k=>r[k])||(r.rolname===EXECUTOR_ROLE&&r.rolcanlogin)))fail();
  for(const role of [TEST_RESOURCES.role,EXECUTOR_ROLE]){
    const privileges=(await client.query("SELECT has_schema_privilege($1,'public','CREATE') OR has_database_privilege($1,current_database(),'CREATE') AS unsafe",[role])).rows[0];
    if(privileges.unsafe)fail();
  }
  const tables=(await client.query(`SELECT n.nspname,c.relname,c.relkind,c.relrowsecurity,pg_get_userbyid(c.relowner) AS owner
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','p','S','v','m','f') ORDER BY c.relname`,[RUNTIME_SECURITY_SCHEMA])).rows;
  if(tables.length!==2||tables.map(t=>t.relname).join(',')!=='claims,configuration'||tables.some(t=>t.relkind!=='r'||!t.relrowsecurity||t.owner!=='postgres'))fail();
  const config=(await client.query(`SELECT version,octet_length(signing_key) AS key_length FROM ${RUNTIME_SECURITY_SCHEMA}.configuration WHERE singleton`)).rows;
  if(config.length!==1||config[0].version!==1||config[0].key_length!==32)fail();
  const definition=testRuntimeProvisioningSql();
  const functions=(await client.query(`SELECT p.proname,p.prosrc,p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) AS owner,
    has_function_privilege($2,p.oid,'EXECUTE') AS runtime_exec,has_function_privilege($3,p.oid,'EXECUTE') AS executor_exec,
    EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_exec
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 ORDER BY p.proname`,[RUNTIME_SECURITY_SCHEMA,TEST_RESOURCES.role,EXECUTOR_ROLE])).rows;
  if(functions.map(f=>f.proname).join(',')!=='claim,execute,identity,permit,verified')fail();
  for(const fn of functions){
    const marker=`CREATE FUNCTION ${RUNTIME_SECURITY_SCHEMA}.${fn.proname}(`;
    const begin=definition.indexOf('AS $fn$',definition.indexOf(marker))+7;
    const end=definition.indexOf('$fn$;',begin);
    if(fn.prosrc!==definition.slice(begin,end)||!fn.prosecdef||JSON.stringify(fn.proconfig)!==JSON.stringify(['search_path=pg_catalog'])
      ||fn.owner!==(fn.proname==='execute'?EXECUTOR_ROLE:'postgres')||fn.public_exec
      ||fn.runtime_exec!==['execute','identity'].includes(fn.proname)
      ||fn.executor_exec!==['execute','claim','permit','verified'].includes(fn.proname))fail();
  }
  const policies=(await client.query("SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname IN ('brightpath',$1) ORDER BY tablename,policyname",[RUNTIME_SECURITY_SCHEMA])).rows;
  const expected=[];
  for(const [table,commands]of Object.entries(TEST_RUNTIME_PERMISSIONS))for(const letter of commands)expected.push(`${table}:bp_test_runtime_${letter.toLowerCase()}:${COMMANDS[letter]}`);
  if(policies.length!==expected.length||policies.some(p=>p.schemaname!=='brightpath'||p.permissive!=='PERMISSIVE'||JSON.stringify(p.roles)!==JSON.stringify([EXECUTOR_ROLE])||!expected.includes(`${p.tablename}:${p.policyname}:${p.cmd}`)))fail();
  for(const p of policies){
    const expression=`${RUNTIME_SECURITY_SCHEMA}.permit('${p.tablename}'::text, '${p.cmd}'::text)`;
    const pattern=new RegExp(`^\\(\\s*SELECT ${expression.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')} AS permit\\s*\\)$`);
    if(p.cmd!=='INSERT'&&!pattern.test(p.qual))fail();
    if(['INSERT','UPDATE'].includes(p.cmd)&&!pattern.test(p.with_check))fail();
    if(p.cmd==='INSERT'&&p.qual!==null||['SELECT','DELETE'].includes(p.cmd)&&p.with_check!==null)fail();
  }
  for(const role of [TEST_RESOURCES.role,EXECUTOR_ROLE,'anon','authenticated','service_role']){
    for(const schema of ['brightpath','drizzle','brightpath_test_bootstrap',RUNTIME_SECURITY_SCHEMA]){
      const privileges=(await client.query("SELECT has_schema_privilege($1,$2,'USAGE') AS usage,has_schema_privilege($1,$2,'CREATE') AS create",[role,schema])).rows[0];
      const usage=role===EXECUTOR_ROLE?['brightpath',RUNTIME_SECURITY_SCHEMA].includes(schema):role===TEST_RESOURCES.role&&schema===RUNTIME_SECURITY_SCHEMA;
      if(privileges.usage!==usage||privileges.create)fail();
    }
  }
  const relations=(await client.query(`SELECT n.nspname,c.relname,c.oid,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('brightpath','drizzle','brightpath_test_bootstrap',$1) AND c.relkind IN ('r','p','S','v','m','f')`,[RUNTIME_SECURITY_SCHEMA])).rows;
  for(const role of [TEST_RESOURCES.role,EXECUTOR_ROLE])for(const relation of relations){
    if(relation.relkind==='S'){
      if((await client.query("SELECT has_sequence_privilege($1,$2::oid,'USAGE,SELECT,UPDATE') AS present",[role,relation.oid])).rows[0].present)fail();
      continue;
    }
    for(const [letter,command]of Object.entries({...COMMANDS,T:'TRUNCATE',R:'REFERENCES',G:'TRIGGER'})){
      const actual=(await client.query('SELECT has_table_privilege($1,$2::oid,$3) AS present',[role,relation.oid,command])).rows[0].present;
      const allowed=role===EXECUTOR_ROLE&&relation.nspname==='brightpath'&&Boolean(TEST_RUNTIME_PERMISSIONS[relation.relname]?.includes(letter));
      if(actual!==allowed)fail();
    }
  }
  return true;
}
