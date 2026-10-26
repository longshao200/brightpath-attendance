import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { loadTestBootstrapPlan, initializeTestSchema, pgliteSession } from '../scripts/bootstrap-test-database.mjs';

test('restricted non-owner cannot run normal application queries under current bootstrap RLS; metadata stays private', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
    await initializeTestSchema(pgliteSession(db), await loadTestBootstrapPlan());
    // Disposable local database only. This is deliberately NOT provisioning SQL
    // for Supabase: demonstrate why bare grants cannot enable a runtime role.
    await db.exec(`CREATE ROLE brightpath_test_runtime NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOLOGIN;
      GRANT USAGE ON SCHEMA brightpath TO brightpath_test_runtime;
      GRANT SELECT,INSERT,UPDATE,DELETE ON brightpath.teachers TO brightpath_test_runtime;
      INSERT INTO brightpath.teachers(id,english_name,email,status) VALUES ('synthetic-teacher','Synthetic','synthetic@example.invalid','ACTIVE');
      SET ROLE brightpath_test_runtime;`);
    assert.equal((await db.query('SELECT * FROM brightpath.teachers')).rows.length, 0);
    // The invoker trigger needs a second table even before RLS evaluates INSERT.
    // Demonstrate both failures; do not bypass either in real provisioning.
    const insert = "INSERT INTO brightpath.teachers(id,english_name,email,status) VALUES ('denied','Synthetic','denied@example.invalid','ACTIVE')";
    await assert.rejects(db.exec(insert), /permission denied for table teacher_permanent_removals/);
    await db.exec('RESET ROLE; GRANT SELECT ON brightpath.teacher_permanent_removals TO brightpath_test_runtime; SET ROLE brightpath_test_runtime;');
    await assert.rejects(db.exec(insert), /row-level security/);
    assert.equal((await db.query("UPDATE brightpath.teachers SET english_name='denied' RETURNING id")).rows.length, 0);
    await assert.rejects(db.query('SELECT * FROM drizzle.__drizzle_migrations'), /permission denied/);
    await assert.rejects(db.query('SELECT * FROM brightpath_test_bootstrap.receipt'), /permission denied/);
    await assert.rejects(db.exec('CREATE TABLE brightpath.denied(id text)'), /permission denied/);
    await assert.rejects(db.exec('TRUNCATE brightpath.teachers'), /permission denied/);
    await assert.rejects(db.exec('ALTER TABLE brightpath.teachers DISABLE ROW LEVEL SECURITY'), /must be owner/);
    await db.exec('RESET ROLE');
    assert.equal((await db.query("SELECT english_name FROM brightpath.teachers WHERE id='synthetic-teacher'")).rows[0].english_name, 'Synthetic');
    const role = (await db.query("SELECT rolsuper,rolbypassrls,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname='brightpath_test_runtime'")).rows[0];
    assert.ok(Object.values(role).every(value => value === false));
    assert.equal((await db.query("SELECT count(*)::int AS count FROM pg_policies WHERE schemaname='brightpath'")).rows[0].count, 0);
  } finally { await db.close(); }
});
