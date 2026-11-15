import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { loadMigrationPlan, runMigrationPlan } from '../scripts/migrate-postgres-staging.mjs';
import {
  TEST_PROJECT_REF, TEST_DATABASE_HOST, BOOTSTRAP_CONFIRMATION, loadTestBootstrapPlan,
  testConnectionOptions, initializeTestSchema, pgliteSession, snapshotTestSchema,
  runTestBootstrapCommand, safeBootstrapFailure,
} from '../scripts/bootstrap-test-database.mjs';

const plan = await loadTestBootstrapPlan();
const source = await readFile(new URL('../db/schema.postgres.ts', import.meta.url), 'utf8');
const bundle = await build({ stdin: { contents: source + '\nexport {getTableConfig} from "drizzle-orm/pg-core"; export {isTable} from "drizzle-orm";',
  resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false });
const schemaModule = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const applicationTables = Object.values(schemaModule).filter(schemaModule.isTable).map(schemaModule.getTableConfig);
const expectedJournalCount = plan.manifest.journal.length;
const environment = () => ({ ENVIRONMENT: 'test', TEST_SUPABASE_PROJECT_REF: TEST_PROJECT_REF,
  TEST_BOOTSTRAP_CONFIRM: BOOTSTRAP_CONFIRMATION, TEST_BOOTSTRAP_PLAN_SHA256: plan.digest,
  TEST_DATABASE_URL: `postgresql://postgres:synthetic%40password@${TEST_DATABASE_HOST}:5432/postgres` });

async function fixture(run, { initialized = true } = {}) {
  const db = new PGlite();
  const client = pgliteSession(db);
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
    if (initialized) await initializeTestSchema(client, plan);
    await run(db, client);
  } finally { await db.close(); }
}

test('only the exact Test direct TLS connection is accepted, independently of generic/staging URLs', () => {
  const options = testConnectionOptions({ ...environment(), STAGING_DATABASE_URL: 'postgres://forbidden', DATABASE_URL: 'postgres://forbidden' }, plan.digest);
  assert.equal(options.host, TEST_DATABASE_HOST);
  assert.equal(options.password, 'synthetic@password');
  assert.equal(options.port, 5432);
  assert.deepEqual(options.ssl, { rejectUnauthorized: true, servername: TEST_DATABASE_HOST });
  assert.equal(options.connectionString, undefined);
});

const invalidUrls = [
  'postgresql://postgres:secret@db.teacher.invalid:5432/postgres',
  `postgresql://postgres:secret@${TEST_DATABASE_HOST}.evil.invalid:5432/postgres`,
  `postgresql://postgres:secret@${TEST_DATABASE_HOST}:6543/postgres`,
  `postgresql://postgres:secret@${TEST_DATABASE_HOST}:5432/teacher`,
  `postgresql://postgres.other:secret@${TEST_DATABASE_HOST}:5432/postgres`,
  `postgresql://postgres:secret@127.0.0.1:5432/postgres`,
  `postgresql://postgres:secret@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
  `postgresql://postgres:secret@${TEST_DATABASE_HOST}:5432/postgres?host=db.teacher.invalid`,
  `postgresql://postgres:secret@${TEST_DATABASE_HOST}:5432/postgres?sslmode=disable`,
  `postgresql://postgres:secret@${TEST_DATABASE_HOST}:5432/postgres?options=-csearch_path=public`,
  `postgresql://postgres:secret@${TEST_DATABASE_HOST}:5432/postgres#fragment`,
  `https://postgres:secret@${TEST_DATABASE_HOST}:5432/postgres`,
  `postgresql://postgres@${TEST_DATABASE_HOST}:5432/postgres`,
  `postgresql://postgres:%00@${TEST_DATABASE_HOST}:5432/postgres`,
  `postgresql://postgres:%ZZ@${TEST_DATABASE_HOST}:5432/postgres`,
  '', undefined, 'secret invalid URL',
];
for (const [index, url] of invalidUrls.entries()) test(`rejects unsafe target ${index} before constructing or connecting a client`, async () => {
  let constructed = false;
  await assert.rejects(runTestBootstrapCommand(['--apply'], { ...environment(), TEST_DATABASE_URL: url }, () => { constructed = true; }), /TEST_DATABASE/);
  assert.equal(constructed, false);
});
for (const key of ['ENVIRONMENT','TEST_SUPABASE_PROJECT_REF','TEST_BOOTSTRAP_CONFIRM','TEST_BOOTSTRAP_PLAN_SHA256','TEST_DATABASE_URL']) {
  test(`missing ${key} cannot fall back or construct a client`, async () => {
    const env = environment(); delete env[key];
    env.STAGING_DATABASE_URL = environment().TEST_DATABASE_URL;
    env.DATABASE_URL = environment().TEST_DATABASE_URL;
    await assert.rejects(runTestBootstrapCommand(['--apply'], env, () => { throw new Error('CLIENT_CONSTRUCTED'); }), /TEST_/);
  });
}
for (const key of ['PGHOST','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGOPTIONS','PGSSLMODE','PGSERVICE','PGPASSFILE']) {
  test(`rejects ambient ${key}`, () => assert.throws(() => testConnectionOptions({ ...environment(), [key]: 'synthetic' }, plan.digest), /AMBIENT_PG_OPTIONS_FORBIDDEN/));
}
test('unknown arguments cannot supply alternate config or target', async () => {
  for (const args of [['--apply','--host=other'],['--root=other'],['--reset'],['--apply=true']]) {
    await assert.rejects(runTestBootstrapCommand(args, environment(), () => { throw new Error('CLIENT_CONSTRUCTED'); }), /ARGUMENTS_REJECTED/);
  }
});
test('wrong project, confirmation, digest, environment and disabled TLS cannot construct a client', async () => {
  for (const mutation of [{ENVIRONMENT: 'staging'}, {TEST_SUPABASE_PROJECT_REF: 'other'}, {TEST_BOOTSTRAP_CONFIRM: 'true'},
    {TEST_BOOTSTRAP_PLAN_SHA256: 'a'.repeat(64)}, {NODE_TLS_REJECT_UNAUTHORIZED: '0'}]) {
    let constructed = false;
    await assert.rejects(runTestBootstrapCommand(['--apply'], {...environment(), ...mutation}, () => { constructed = true; }));
    assert.equal(constructed, false);
  }
});
test('errors never echo raw credentials, URLs, SQL, assertion values or pg details', () => {
  for (const value of [new Error('password=secret postgresql://postgres:secret@forbidden'), new Error('INSERT synthetic-secret'),
    Object.assign(new Error('bad'), { detail: 'password=secret' }), new Error('TEST_SCHEMA_DRIFT'), new Error('SYNTHETIC_PASSWORD')]) {
    const text = JSON.stringify(safeBootstrapFailure(value));
    assert.doesNotMatch(text, /secret|postgresql|INSERT|forbidden|SYNTHETIC_PASSWORD/);
  }
});
test('default command runs only offline even when ambient real connection variables are hostile', async () => {
  const result = await runTestBootstrapCommand([], { TEST_DATABASE_URL: 'do-not-parse', STAGING_DATABASE_URL: 'do-not-use', PGHOST: 'do-not-use' }, () => { throw new Error('CLIENT_CONSTRUCTED'); });
  assert.equal(result.mode, 'offline');
  assert.deepEqual(result.first, { initialized: true, artifacts: plan.artifacts.length, tables: applicationTables.length });
  assert.equal(result.repeat.initialized, false);
});
test('validated future apply constructs a client only after guards, then rejects a wrong session before DDL', async () => {
  const commands = [];
  const fake = { connect: async () => { commands.push('connect'); }, end: async () => { commands.push('end'); },
    query: async sql => {
      commands.push(sql);
      return { rows: sql.includes('current_database') ? [{ database: 'other', username: 'postgres' }] : [] };
    } };
  await assert.rejects(runTestBootstrapCommand(['--apply'], environment(), async config => {
    assert.equal(config.host, TEST_DATABASE_HOST); return fake;
  }), /SESSION_IDENTITY_REJECTED/);
  assert.equal(commands[0], 'connect');
  assert.equal(commands.at(-1), 'end');
  assert.ok(commands.includes('ROLLBACK'));
  assert.ok(!commands.some(sql => /^CREATE|^INSERT|^ALTER|^REVOKE/.test(sql)));
});

test('complete replay records every legacy prerequisite and journal hash, and normal journal runner is a no-op', async () => fixture(async (db, client) => {
  const sqlFiles = (await readdir(new URL('../drizzle-postgres/', import.meta.url))).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();
  assert.deepEqual(plan.migrations.map(({ tag }) => `${tag}.sql`), sqlFiles);
  assert.equal(plan.migrations.filter(item => item.kind === 'legacy').length, 5);
  const artifacts = (await db.query('SELECT * FROM brightpath_test_bootstrap.applied_artifacts ORDER BY ordinal')).rows;
  assert.equal(artifacts.length, plan.artifacts.length);
  assert.deepEqual(artifacts.map(({ ordinal, tag, kind, sha256 }) => ({ ordinal, tag, kind, sha256 })),
    plan.artifacts.map(({ tag, kind, sha256 }, ordinal) => ({ ordinal, tag, kind, sha256 })));
  assert.equal((await db.query('SELECT * FROM drizzle.__drizzle_migrations')).rows.length, expectedJournalCount);
  const result = await runMigrationPlan(client, await loadMigrationPlan(), { log() {} });
  assert.deepEqual(result, { expected: expectedJournalCount, alreadyApplied: expectedJournalCount, applied: 0, remaining: 0 });
  for (const table of (await snapshotTestSchema(client)).tables.filter(item => item.schema === 'brightpath')) {
    assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM brightpath."${table.name}"`)).rows[0].n, 0, table.name);
  }
  assert.equal((await initializeTestSchema(client, plan)).initialized, false);
}));

test('all application-declared tables and columns exist with matching types and nullability', async () => fixture(async (db) => {
  const columns = (await db.query("SELECT table_name,column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema='brightpath'")).rows;
  for (const config of applicationTables) {
    for (const column of config.columns) {
      const actual = columns.find(item => item.table_name === config.name && item.column_name === column.name);
      assert.ok(actual, config.name + '.' + column.name);
      assert.equal(actual.is_nullable, column.notNull ? 'NO' : 'YES', config.name + '.' + column.name);
      const type = column.getSQLType().replace('timestamptz','timestamp with time zone').replace(/^time$/, 'time without time zone');
      assert.equal(actual.data_type, type, config.name + '.' + column.name);
      if (typeof column.default === 'string') {
        assert.equal(actual.column_default, `'${column.default.replaceAll("'", "''")}'::text`, config.name + '.' + column.name + ' default');
      } else if (typeof column.default === 'number') {
        assert.equal(actual.column_default.replace(/::integer$/, ''), String(column.default), config.name + '.' + column.name + ' default');
      }
    }
  }
  const actualTables = (await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='brightpath' AND table_type='BASE TABLE'")).rows.map(row => row.table_name).sort();
  assert.deepEqual(actualTables, applicationTables.map(table => table.name).sort());
}));

test('synthetic data survives repeats, with actual foreign-key, unique, check and trigger enforcement', async () => fixture(async (db, client) => {
  await db.exec("INSERT INTO brightpath.teachers(id,english_name,email) VALUES('synthetic-teacher','Synthetic Teacher','teacher@example.invalid');");
  const before = (await db.query('SELECT * FROM brightpath.teachers')).rows;
  assert.equal((await initializeTestSchema(client, plan)).initialized, false);
  assert.deepEqual((await db.query('SELECT * FROM brightpath.teachers')).rows, before);
  await assert.rejects(db.exec("INSERT INTO brightpath.teachers(id,english_name,email) VALUES('duplicate','Synthetic','teacher@example.invalid')"), /unique/);
  await assert.rejects(db.exec("INSERT INTO brightpath.teachers(id,english_name,email,status) VALUES('bad-status','Synthetic','bad@example.invalid','INVALID')"), /check constraint/);
  await assert.rejects(db.exec("INSERT INTO brightpath.class_teachers(class_id,teacher_id) VALUES('missing-class','synthetic-teacher')"), /foreign key/);
  await db.exec("INSERT INTO brightpath.teacher_permanent_removals(teacher_id,operation_id,confirmed_status) VALUES('synthetic-removed','synthetic-op','DISABLED')");
  await assert.rejects(db.exec("INSERT INTO brightpath.teachers(id,english_name,email) VALUES('synthetic-removed','Synthetic Removed','removed@example.invalid')"), /permanently removed/);
}));

test('Data API roles including BYPASSRLS service_role cannot reach internal objects; RLS independently denies rows', async () => fixture(async (db, client) => {
  for (const role of ['anon','authenticated','service_role']) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(db.exec('SELECT * FROM brightpath.accounts'), /permission denied/);
    await assert.rejects(db.exec('SELECT * FROM drizzle.__drizzle_migrations'), /permission denied/);
    await assert.rejects(db.exec('SELECT * FROM brightpath_test_bootstrap.receipt'), /permission denied/);
    await db.exec('RESET ROLE');
  }
  const snapshot = await snapshotTestSchema(client);
  assert.ok(snapshot.tables.filter(item => item.relkind === 'r').every(item => item.relrowsecurity));
  assert.equal(snapshot.policies.length, 0);
  await db.exec("INSERT INTO brightpath.teachers(id,english_name,email) VALUES('rls-synthetic','Synthetic','rls@example.invalid'); BEGIN;");
  try {
    await db.exec('GRANT USAGE ON SCHEMA brightpath TO authenticated; GRANT SELECT,INSERT ON brightpath.teachers TO authenticated; GRANT SELECT ON brightpath.teacher_permanent_removals TO authenticated; SET LOCAL ROLE authenticated');
    assert.equal((await db.query('SELECT * FROM brightpath.teachers')).rows.length, 0);
    await assert.rejects(db.exec("INSERT INTO brightpath.teachers(id,english_name,email) VALUES('rls-denied','Synthetic','denied@example.invalid')"), /row-level security/);
  } finally { await db.exec('ROLLBACK'); }
  assert.equal((await initializeTestSchema(client, plan)).initialized, false);
}));

test('schema, RLS, ACL and history drift fail closed without repairing or replaying', async () => fixture(async (db, client) => {
  const cases = [
    ["ALTER TABLE brightpath.accounts ADD COLUMN unexpected text", "ALTER TABLE brightpath.accounts DROP COLUMN unexpected", /TEST_SCHEMA_DRIFT/],
    ["ALTER TABLE brightpath.teachers DISABLE ROW LEVEL SECURITY", "ALTER TABLE brightpath.teachers ENABLE ROW LEVEL SECURITY", /TEST_SCHEMA_DRIFT/],
    ["GRANT SELECT ON brightpath.accounts TO service_role", "REVOKE ALL ON brightpath.accounts FROM service_role", /TEST_API_PRIVILEGE_DRIFT/],
    ["GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA brightpath TO PUBLIC", "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA brightpath FROM PUBLIC", /TEST_API_PRIVILEGE_DRIFT/],
    ["UPDATE drizzle.__drizzle_migrations SET hash='tampered' WHERE id=1", `UPDATE drizzle.__drizzle_migrations SET hash='${plan.migrations[0].sha256}' WHERE id=1`, /TEST_JOURNAL_HISTORY_DRIFT/],
    ["UPDATE brightpath_test_bootstrap.applied_artifacts SET sha256='tampered' WHERE ordinal=3", `UPDATE brightpath_test_bootstrap.applied_artifacts SET sha256='${plan.migrations[3].sha256}' WHERE ordinal=3`, /TEST_ARTIFACT_HISTORY_DRIFT/],
    ["UPDATE brightpath_test_bootstrap.receipt SET project_ref='other-project'", `UPDATE brightpath_test_bootstrap.receipt SET project_ref='${TEST_PROJECT_REF}'`, /TEST_RECEIPT_DRIFT/],
    ["ALTER DEFAULT PRIVILEGES IN SCHEMA brightpath GRANT SELECT ON TABLES TO anon", "ALTER DEFAULT PRIVILEGES IN SCHEMA brightpath REVOKE SELECT ON TABLES FROM anon", /TEST_DEFAULT_PRIVILEGE_DRIFT/],
  ];
  for (const [mutation, restore, expected] of cases) {
    await db.exec(mutation);
    await assert.rejects(initializeTestSchema(client, plan), expected);
    await db.exec(restore);
  }
  assert.equal((await initializeTestSchema(client, plan)).initialized, false);
}));

test('unmarked nonempty/partial schemas are refused and never reset', async () => fixture(async (db, client) => {
  await db.exec("CREATE SCHEMA brightpath;CREATE TABLE brightpath.keep_me(id text);INSERT INTO brightpath.keep_me VALUES('synthetic-sentinel')");
  await assert.rejects(initializeTestSchema(client, plan), /NOT_EMPTY_OR_INCOMPLETE/);
  assert.equal((await db.query('SELECT id FROM brightpath.keep_me')).rows[0].id, 'synthetic-sentinel');
}, { initialized: false }));

test('a failure after legacy DDL rolls back all schema, journal and receipt changes; retry succeeds', async () => fixture(async (db, client) => {
  const failing = { query(sql, parameters) {
    if (sql.includes('ADD COLUMN "provider_account_key"')) throw new Error('SYNTHETIC_EXECUTION_FAILURE');
    return client.query(sql, parameters);
  } };
  await assert.rejects(initializeTestSchema(failing, plan), /SYNTHETIC_EXECUTION_FAILURE/);
  const result = await db.query("SELECT nspname FROM pg_namespace WHERE nspname IN ('brightpath','drizzle','brightpath_test_bootstrap')");
  assert.equal(result.rows.length, 0);
  assert.equal((await initializeTestSchema(client, plan)).initialized, true);
}, { initialized: false }));
