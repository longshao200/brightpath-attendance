import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { loadTestBootstrapPlan,initializeTestSchema,pgliteSession } from '../scripts/bootstrap-test-database.mjs';
import { testRuntimeProvisioningSql,TEST_RUNTIME_PERMISSIONS,validateTestRuntimeSecurity,testRuntimeGatewayUpgradeSql } from '../scripts/test-runtime-security.mjs';
import { renderTestStatement,signTestStatement } from '../lib/test-database-capability.mjs';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as password from '../lib/password-security.mjs';
import * as boundaries from '../lib/test-resource-boundaries.mjs';
import { preparedRuntimeSql } from '../scripts/prepare-test-runtime.mjs';
import { initializeTestAdmin } from '../scripts/initialize-test-admin.mjs';

test('bind rendering preserves SQL strings/comments and prevents injected statements',async()=>{
  assert.equal(renderTestStatement("SELECT $1, '$2', \"$3\" -- $4\n",["x'); DELETE FROM teachers; --"]),"SELECT 'x''); DELETE FROM teachers; --', '$2', \"$3\" -- $4\n");
  for(const [sql,args] of [['SELECT $1;DELETE FROM teachers',[1]],['SELECT $2',[1]],['SELECT 1',[{}]],['CREATE TABLE no(id text)',[]],['SELECT $1',[NaN]],['SELECT $1',[{password:'must-not-be-logged'}]]])
    assert.throws(()=>renderTestStatement(sql,args),/TEST_SQL/);
});

test('restricted gateway: signed bound CRUD, triggers, replay/forgery denial, transaction rollback and no direct privilege',async()=>{
  const db=new PGlite({extensions:{pgcrypto}});
  try{
    await db.exec('CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;CREATE SCHEMA extensions;CREATE EXTENSION pgcrypto WITH SCHEMA extensions;');
    const reviewedPlan = await loadTestBootstrapPlan();
    assert.equal(boundaries.TEST_RESOURCES.bootstrapPlanSha256, reviewedPlan.digest);
    assert.equal(Object.values(TEST_RUNTIME_PERMISSIONS).reduce((count, commands) => count + commands.length, 0), boundaries.TEST_RESOURCES.runtimePolicyCount);
    await initializeTestSchema(pgliteSession(db),reviewedPlan);
    await db.exec(preparedRuntimeSql('trial'));
    assert.equal((await db.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname='brightpath_test_runtime'")).rows[0].count,0);
    await db.exec(testRuntimeProvisioningSql());
    await db.exec(testRuntimeGatewayUpgradeSql());
    assert.equal(await validateTestRuntimeSecurity(pgliteSession(db)),true);
    for(const mutation of [
      'GRANT SELECT ON brightpath.accounts TO brightpath_test_runtime',
      'ALTER ROLE brightpath_test_executor BYPASSRLS',
      'ALTER POLICY bp_test_runtime_s ON brightpath.accounts USING (true)',
      'GRANT EXECUTE ON FUNCTION brightpath_test_runtime_security.identity() TO PUBLIC',
    ]){
      await db.exec('BEGIN');await db.exec(mutation);
      await assert.rejects(validateTestRuntimeSecurity(pgliteSession(db)),/TEST_RUNTIME_SECURITY_DRIFT/);
      await db.exec('ROLLBACK');
    }
    const repeat=await initializeTestSchema(pgliteSession(db),await loadTestBootstrapPlan());
    assert.equal(repeat.initialized,false);
    const key=(await db.query("SELECT encode(signing_key,'hex') AS key FROM brightpath_test_runtime_security.configuration")).rows[0].key;
    // A real runtime session must be tested: SET ROLE alone leaves the fixture
    // superuser as session_user and would incorrectly permit SET ROLE again.
    await db.exec('SET SESSION AUTHORIZATION brightpath_test_runtime');
    for(const sql of ['SELECT * FROM brightpath.teachers','SELECT * FROM brightpath_test_runtime_security.configuration','SELECT * FROM drizzle.__drizzle_migrations','CREATE TABLE brightpath.no(id text)','SET ROLE brightpath_test_executor'])
      await assert.rejects(db.exec(sql),/permission denied/);
    await db.exec('BEGIN');
    const transaction=(await db.query('SELECT txid_current()::text AS id')).rows[0].id;
    const execute=async(sql,args=[])=>{
      const signed=await signTestStatement(sql,args,transaction,key);
      return (await db.query('SELECT brightpath_test_runtime_security.execute($1,$2) AS result',[signed.payload,signed.signature])).rows[0].result;
    };
    assert.equal((await execute("INSERT INTO teachers(id,english_name,email,status) VALUES($1,$2,$3,'ACTIVE')",['synthetic','Synthetic', 'synthetic@example.invalid'])).changes,1);
    assert.equal((await execute('SELECT english_name FROM teachers WHERE id=$1',['synthetic'])).rows[0].english_name,'Synthetic');
    assert.equal((await execute('UPDATE teachers SET english_name=$1 WHERE id=$2 RETURNING id',["Name'); DELETE FROM teachers; --",'synthetic'])).rows[0].id,'synthetic');
    const replay=await signTestStatement('SELECT id FROM teachers',[],transaction,key);
    await db.exec('SAVEPOINT null_signature');
    await assert.rejects(db.query('SELECT brightpath_test_runtime_security.execute($1,NULL)',[replay.payload]),/TEST_RUNTIME_STATEMENT_FAILED/);
    await db.exec('ROLLBACK TO SAVEPOINT null_signature');
    await db.query('SELECT brightpath_test_runtime_security.execute($1,$2)',[replay.payload,replay.signature]);
    await db.exec('SAVEPOINT denial');
    await assert.rejects(db.query('SELECT brightpath_test_runtime_security.execute($1,$2)',[replay.payload,replay.signature]),/TEST_RUNTIME_STATEMENT_FAILED/);
    await db.exec('ROLLBACK TO SAVEPOINT denial');
    await db.exec('SAVEPOINT forgery');
    await assert.rejects(db.query('SELECT brightpath_test_runtime_security.execute($1,$2)',[replay.payload.replace('SELECT id','DELETE'),'0'.repeat(64)]),/TEST_RUNTIME_STATEMENT_FAILED/);
    await db.exec('ROLLBACK TO SAVEPOINT forgery');
    const expired=await signTestStatement('SELECT id FROM teachers',[],transaction,key,Date.now()-120000);
    await db.exec('SAVEPOINT expiry');
    await assert.rejects(db.query('SELECT brightpath_test_runtime_security.execute($1,$2)',[expired.payload,expired.signature]),/TEST_RUNTIME_STATEMENT_FAILED/);
    await db.exec('ROLLBACK TO SAVEPOINT expiry');
    await db.exec('ROLLBACK');
    await db.exec('BEGIN');
    await assert.rejects(db.query('SELECT brightpath_test_runtime_security.execute($1,$2)',[replay.payload,replay.signature]),/TEST_RUNTIME_STATEMENT_FAILED/);
    await db.exec('ROLLBACK;SET SESSION AUTHORIZATION postgres;RESET ROLE');
    assert.equal((await db.query('SELECT current_user AS name')).rows[0].name,'postgres');
    assert.equal((await db.query("SELECT count(*)::int AS count FROM brightpath.teachers WHERE id='synthetic'")).rows[0].count,0);
    const role=(await db.query("SELECT rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,rolcanlogin FROM pg_roles WHERE rolname='brightpath_test_runtime'")).rows[0];
    assert.ok(Object.values(role).every(v=>v===false));
    assert.equal((await db.query("SELECT count(*)::int AS count FROM pg_policies WHERE schemaname='brightpath'")).rows[0].count,Object.values(TEST_RUNTIME_PERMISSIONS).reduce((n,s)=>n+s.length,0));

    // Run the real PostgreSQL adapter and real session/password implementation
    // against the restricted gateway; only the TCP transport is replaced.
    class LocalClient{
      async connect(){await db.exec('SET SESSION AUTHORIZATION brightpath_test_runtime');}
      async end(){await db.exec('SET SESSION AUTHORIZATION postgres;RESET ROLE');}
      async query(sql,values){
        if(sql.startsWith('BEGIN;')||['COMMIT','ROLLBACK'].includes(sql)){await db.exec(sql);return {rows:[],rowCount:0};}
        const result=await db.query(sql,values);return {rows:result.rows,rowCount:result.affectedRows??result.rows.length};
      }
    }
    const load=(path,require)=>{
      const output=ts.transpileModule(readFileSync(new URL(path,import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
      const context={exports:{},require,crypto,TextEncoder,Date,Request,Response,URL,console};vm.runInNewContext(output,context);return context.exports;
    };
    const adapterModule=load('../lib/postgres-d1-adapter.ts',name=>name==='pg'?{Client:LocalClient,types:{setTypeParser(){}}}
      :name.includes('database-operation-timing')?{timeDatabaseOperation:(_,fn)=>fn()}
        :name.includes('test-database-capability')?{signTestStatement}:boundaries);
    const adapter=new adapterModule.PostgresD1Database('synthetic-local-only',key);
    const initialEnvironment={ENVIRONMENT:'test',TEST_SUPABASE_PROJECT_REF:boundaries.TEST_RESOURCES.project,
      TEST_RUNTIME_DATABASE_URL:`postgresql://brightpath_test_runtime:synthetic@${boundaries.TEST_RESOURCES.host}:5432/postgres`,
      TEST_RUNTIME_SQL_SIGNING_KEY:key,TEST_INITIAL_ADMIN_CONFIRM:`INITIALIZE TEST ADMIN ${boundaries.TEST_RESOURCES.project}`,
      TEST_INITIAL_ADMIN_PASSWORD:'abcdefgh'};
    assert.equal((await initializeTestAdmin(initialEnvironment,async()=>new LocalClient())).created,true);
    const adminPassword = await adapter.prepare("SELECT password_hash,password_salt FROM accounts WHERE username_normalized='TEST ADMIN'").first();
    assert.notEqual(adminPassword.password_hash,initialEnvironment.TEST_INITIAL_ADMIN_PASSWORD);
    assert.equal(await password.verifyPassword(initialEnvironment.TEST_INITIAL_ADMIN_PASSWORD,adminPassword.password_salt,adminPassword.password_hash),true);
    await assert.rejects(initializeTestAdmin(initialEnvironment,async()=>new LocalClient()),/ACCOUNTS_ALREADY_EXIST/);
    assert.equal((await adapter.prepare("INSERT INTO teachers(id,english_name,email,status) VALUES(?,?,?,'ACTIVE')").bind('auth-teacher','Synthetic','auth@example.invalid').run()).meta.changes,1);
    const secured=await password.hashPassword('Synthetic-only-password');
    await adapter.prepare("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status,teacher_id,session_version) VALUES(?,?,?,?,?,'TEACHER','ACTIVE',?,1)")
      .bind('auth-account','SYNTHETIC','SYNTHETIC',secured.hash,secured.salt,'auth-teacher').run();
    const material=await adapter.prepare('SELECT password_hash,password_salt FROM accounts WHERE username_normalized=?').bind('SYNTHETIC').first();
    assert.ok(await password.verifyPassword('Synthetic-only-password',material.password_salt,material.password_hash));
    assert.equal(await password.verifyPassword('wrong',material.password_salt,material.password_hash),false);
    const auth=load('../lib/server-auth.ts',name=>name==='cloudflare:workers'?{env:{ENVIRONMENT:'test'}}:name.includes('database')?{getDatabase:()=>adapter}:password);
    const cookie=await auth.createSession({id:'auth-account',session_version:1});
    const request=new Request('https://test.example.invalid/',{headers:{cookie:cookie.split(';')[0]}});
    assert.equal((await auth.requireUser(request)).teacherId,'auth-teacher');
    // Each independent feature probes its reviewed table; integration runs every present definition.
    const probes = [
      {table:'account_activity', key:'account_id', id:'auth-account', column:'last_access_at', initial:'2026-11-15T01:00:00.000Z', updated:'2026-11-15T01:05:00.000Z',
        insert:'INSERT INTO account_activity(account_id,last_access_at) VALUES(?,?)', values:['auth-account','2026-11-15T01:00:00.000Z']},
      {table:'account_preferences', key:'account_id', id:'auth-account', column:'theme', initial:'light', updated:'dark',
        insert:'INSERT INTO account_preferences(account_id,theme) VALUES(?,?)', values:['auth-account','light']},
      {table:'zoom_notification_deliveries', key:'delivery_key', id:'synthetic-runtime-probe', column:'status', initial:'SENDING', updated:'SENT',
        insert:'INSERT INTO zoom_notification_deliveries(delivery_key,event_type,request_id,account_id,recipient,message_payload,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
        values:['synthetic-runtime-probe','pending','synthetic-request','auth-account','synthetic@example.invalid','{}','SENDING','2026-11-15T01:00:00.000Z','2026-11-15T01:00:00.000Z']},
    ];
    for (const probe of probes.filter(item => TEST_RUNTIME_PERMISSIONS[item.table])) {
      assert.equal(TEST_RUNTIME_PERMISSIONS[probe.table], 'SIU');
      assert.equal((await adapter.prepare(probe.insert).bind(...probe.values).run()).meta.changes, 1);
      const select = 'SELECT '+probe.column+' AS value FROM '+probe.table+' WHERE '+probe.key+'=?';
      const readValue = async () => { const value = (await adapter.prepare(select).bind(probe.id).first()).value; return probe.column.endsWith('_at') ? new Date(value).toISOString() : value; };
      assert.equal(await readValue(), probe.initial);
      assert.equal((await adapter.prepare('UPDATE '+probe.table+' SET '+probe.column+'=? WHERE '+probe.key+'=?').bind(probe.updated,probe.id).run()).meta.changes, 1);
      assert.equal(await readValue(), probe.updated);
      await assert.rejects(adapter.prepare('DELETE FROM '+probe.table+' WHERE '+probe.key+'=?').bind(probe.id).run());
      assert.equal(await readValue(), probe.updated);
    }
    await assert.rejects(auth.requireUser(request,'MAIN_ADMIN'),error=>error.status===403);
    await assert.rejects(adapter.batch([
      adapter.prepare("UPDATE teachers SET english_name='must-rollback' WHERE id='auth-teacher'"),
      adapter.prepare("INSERT INTO teachers(id,english_name,email,status) VALUES('auth-teacher','duplicate','dup@example.invalid','ACTIVE')"),
    ]));
    assert.equal((await adapter.prepare("SELECT english_name FROM teachers WHERE id='auth-teacher'").first()).english_name,'Synthetic');
    assert.match((await adapter.prepare("SELECT created_at FROM teachers WHERE id='auth-teacher'").first()).created_at,/Z$/);
    const consumed=await adapter.prepare("WITH changed AS (UPDATE teachers SET english_name='Synthetic after CTE' WHERE id=? RETURNING id) SELECT id FROM changed").bind('auth-teacher').first();
    assert.equal(consumed.id,'auth-teacher');
    await auth.revokeCurrentSession(request);
    assert.equal(await auth.getUser(request),null);
  }finally{await db.close();}
});

test('initial Test Admin rejects short passwords before connecting, retaining Test-only configuration guards',async()=>{
  const environment={ENVIRONMENT:'test',TEST_SUPABASE_PROJECT_REF:boundaries.TEST_RESOURCES.project,
    TEST_RUNTIME_DATABASE_URL:`postgresql://brightpath_test_runtime:synthetic@${boundaries.TEST_RESOURCES.host}:5432/postgres`,
    TEST_INITIAL_ADMIN_CONFIRM:`INITIALIZE TEST ADMIN ${boundaries.TEST_RESOURCES.project}`};
  const connect=async()=>{assert.fail('Invalid initial Test Admin input must not create a database client');};
  for(const value of ['','abcdefg','abcdefgh\n','abcdefgh\0',undefined])
    await assert.rejects(initializeTestAdmin({...environment,TEST_INITIAL_ADMIN_PASSWORD:value},connect),/TEST_INITIAL_ADMIN_CONFIGURATION_REQUIRED/);
  await assert.rejects(initializeTestAdmin({...environment,ENVIRONMENT:'staging',TEST_INITIAL_ADMIN_PASSWORD:'abcdefgh'},connect),/TEST_RUNTIME_CONNECTION_IDENTITY_REJECTED/);
});
