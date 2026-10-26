import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { validateTestRuntimeSecurity, EXECUTOR_ROLE } from './test-runtime-security.mjs';

export const TEST_PROJECT_REF = 'gglcsbjuctkumorhlqsw';
export const TEST_DATABASE_HOST = `db.${TEST_PROJECT_REF}.supabase.co`;
export const TEST_SESSION_POOLER_HOST = 'aws-0-ap-southeast-1.pooler.supabase.com';
export const TEST_SESSION_POOLER_USER = `postgres.${TEST_PROJECT_REF}`;
export const BOOTSTRAP_CONFIRMATION = `INITIALIZE brightpath-test ${TEST_PROJECT_REF}`;
export const TEST_SCHEMA_CORRECTIONS = [{
  tag: 'test_teacher_activation_default_v1', kind: 'test',
  sql: "ALTER TABLE brightpath.teachers ALTER COLUMN status SET DEFAULT 'PENDING_ACTIVATION'",
}];
const folder = new URL('../drizzle-postgres/', import.meta.url);
const manifestPath = new URL('./test-bootstrap-manifest.json', import.meta.url);
const schemas = ['brightpath', 'drizzle', 'brightpath_test_bootstrap'];
const apiRoles = ['anon', 'authenticated', 'service_role'];
const quote = value => '"' + value.replaceAll('"', '""') + '"';
export const sha256 = value => createHash('sha256').update(value).digest('hex');

function requireState(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}

// The only real connection configuration. No connectionString is passed to pg,
// so URL parameters and ambient libpq defaults cannot override validated fields.
export function testConnectionOptions(environment, planDigest) {
  requireState(environment.ENVIRONMENT === 'test', 'TEST_ENVIRONMENT_REQUIRED');
  requireState(environment.TEST_SUPABASE_PROJECT_REF === TEST_PROJECT_REF, 'TEST_PROJECT_IDENTITY_REQUIRED');
  requireState(environment.TEST_BOOTSTRAP_CONFIRM === BOOTSTRAP_CONFIRMATION, 'TEST_BOOTSTRAP_CONFIRMATION_REQUIRED');
  requireState(environment.TEST_BOOTSTRAP_PLAN_SHA256 === planDigest, 'TEST_PLAN_CONFIRMATION_REQUIRED');
  requireState(!Object.keys(environment).some(key => /^PG/i.test(key)), 'AMBIENT_PG_OPTIONS_FORBIDDEN');
  requireState(environment.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TEST_TLS_VERIFICATION_REQUIRED');
  const mode = environment.TEST_DATABASE_CONNECTION_MODE ?? 'direct';
  requireState(mode === 'direct' || mode === 'session-pooler', 'TEST_CONNECTION_MODE_REJECTED');
  const pooled = mode === 'session-pooler';
  const host = pooled ? TEST_SESSION_POOLER_HOST : TEST_DATABASE_HOST;
  const user = pooled ? TEST_SESSION_POOLER_USER : 'postgres';
  let url;
  try { url = new URL(environment.TEST_DATABASE_URL); }
  catch { throw new Error('TEST_DATABASE_URL_INVALID'); }
  requireState(['postgres:', 'postgresql:'].includes(url.protocol)
    && url.hostname === host && url.port === '5432'
    && url.pathname === '/postgres' && url.username === user
    && !url.search && !url.hash && Boolean(url.password), 'TEST_DATABASE_IDENTITY_REJECTED');
  let password;
  try { password = decodeURIComponent(url.password); }
  catch { throw new Error('TEST_DATABASE_URL_INVALID'); }
  requireState(password.length > 0 && !password.includes('\0'), 'TEST_DATABASE_URL_INVALID');
  let ca;
  if (pooled) {
    // Explicit operator-reviewed trust anchor only: no system-root fallback,
    // URL TLS options, trust-on-first-use or certificate downloads at runtime.
    try {
      requireState(typeof environment.TEST_DATABASE_CA_FILE === 'string' && environment.TEST_DATABASE_CA_FILE.length > 0,
        'TEST_POOLER_CA_REQUIRED');
      ca = readFileSync(environment.TEST_DATABASE_CA_FILE, 'utf8');
      requireState(ca.length <= 65536 && /^\s*-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/.test(ca),
        'TEST_POOLER_CA_INVALID');
      const certificate = new X509Certificate(ca);
      requireState(certificate.ca && Date.parse(certificate.validFrom) <= Date.now()
        && Date.parse(certificate.validTo) > Date.now(), 'TEST_POOLER_CA_INVALID');
    } catch (error) {
      if (error?.message === 'TEST_POOLER_CA_REQUIRED') throw error;
      throw new Error('TEST_POOLER_CA_INVALID');
    }
  }
  return {
    host, port: 5432, database: 'postgres', user, password,
    ssl: { rejectUnauthorized: true, servername: host, ...(pooled ? { ca, minVersion: 'TLSv1.2' } : {}) },
    options: '-c search_path=pg_catalog -c timezone=UTC', application_name: 'brightpath-test-bootstrap',
    connectionTimeoutMillis: 10000, query_timeout: 120000,
  };
}

export async function loadTestBootstrapPlan() {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const journal = JSON.parse(await readFile(new URL('meta/_journal.json', folder), 'utf8'));
  const legacy = JSON.parse(await readFile(new URL('meta/_legacy-untracked.json', folder), 'utf8'));
  requireState(manifest.version === 1 && manifest.project_ref === TEST_PROJECT_REF, 'BOOTSTRAP_MANIFEST_INVALID');
  const files = (await readdir(folder)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();
  assert.deepEqual(files, manifest.migrations.map(item => `${item.tag}.sql`), 'BOOTSTRAP_FILE_SET_DRIFT');
  assert.deepEqual(journal.entries.map(({ idx, tag, when }) => ({ idx, tag, when })), manifest.journal, 'BOOTSTRAP_JOURNAL_DRIFT');
  assert.deepEqual(legacy.tags, manifest.migrations.filter(item => item.kind === 'legacy').map(item => item.tag), 'BOOTSTRAP_LEGACY_DRIFT');
  const migrations = [];
  for (const item of manifest.migrations) {
    const sql = await readFile(new URL(`${item.tag}.sql`, folder), 'utf8');
    // The existing journal runner hashes raw bytes. Enforce the reviewed LF
    // release artifacts instead of recording OS-dependent history hashes.
    requireState(!sql.includes('\r'), 'BOOTSTRAP_REQUIRES_LF_SQL');
    requireState(sha256(sql) === item.sha256, 'BOOTSTRAP_SQL_HASH_DRIFT');
    migrations.push({ ...item, sql });
  }
  requireState(/^[a-f0-9]{64}$/.test(manifest.schema_sha256), 'BOOTSTRAP_SCHEMA_CONTRACT_INVALID');
  const corrections = TEST_SCHEMA_CORRECTIONS.map(item => ({ ...item, sha256: sha256(item.sql) }));
  assert.deepEqual(manifest.corrections, corrections.map(({ tag, kind, sha256 }) => ({ tag, kind, sha256 })), 'BOOTSTRAP_CORRECTION_DRIFT');
  const digest = sha256(JSON.stringify(manifest));
  return { manifest, migrations, artifacts: [...migrations, ...corrections], digest };
}

export const BOOTSTRAP_METADATA_SQL = `
CREATE SCHEMA brightpath_test_bootstrap;
CREATE TABLE brightpath_test_bootstrap.receipt (
  singleton boolean PRIMARY KEY CHECK (singleton), project_ref text NOT NULL,
  plan_sha256 text NOT NULL, schema_sha256 text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE brightpath_test_bootstrap.applied_artifacts (
  ordinal integer PRIMARY KEY, tag text NOT NULL UNIQUE, kind text NOT NULL CHECK (kind IN ('journal','legacy','test')),
  sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE SCHEMA drizzle;
CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint);
`;

// Logical catalog, not row data. Pin defaults, constraints, index predicates,
// trigger/function bodies, ownership and RLS, not merely table counts.
export async function snapshotTestSchema(client) {
  await client.query('SET LOCAL search_path TO pg_catalog');
  const rows = async sql => (await client.query(sql, [schemas])).rows;
  return {
    schemas: await rows(`SELECT nspname,pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname=ANY($1) ORDER BY 1`),
    tables: await rows(`SELECT n.nspname AS schema,c.relname AS name,c.relkind,c.relrowsecurity,c.relforcerowsecurity,
      pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=ANY($1) AND c.relkind IN ('r','p','v','m','S','f') ORDER BY 1,2`),
    columns: await rows(`SELECT n.nspname AS schema,c.relname AS table_name,a.attname AS name,a.attnum::int AS position,
      format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS not_null,
      pg_get_expr(d.adbin,d.adrelid) AS default_value,a.attidentity,a.attgenerated
      FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
      WHERE n.nspname=ANY($1) AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped ORDER BY 1,2,4`),
    constraints: await rows(`SELECT n.nspname AS schema,c.relname AS table_name,k.conname AS name,k.contype,
      k.convalidated,pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k
      JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=ANY($1) AND k.contype<>'n' ORDER BY 1,2,3`),
    indexes: await rows(`SELECT schemaname,indexname,tablename,indexdef FROM pg_indexes WHERE schemaname=ANY($1) ORDER BY 1,2`),
    triggers: await rows(`SELECT n.nspname AS schema,c.relname AS table_name,t.tgname,t.tgenabled,
      pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1) AND NOT t.tgisinternal ORDER BY 1,2,3`),
    functions: await rows(`SELECT n.nspname AS schema,p.proname,p.prosecdef,p.proconfig,pg_get_functiondef(p.oid) AS definition
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ANY($1) ORDER BY 1,2`),
    policies: await rows(`SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check
      FROM pg_policies WHERE schemaname=ANY($1) ORDER BY 1,2,3`),
    sequences: await rows(`SELECT n.nspname,s.relname,q.seqstart::text,q.seqincrement::text,q.seqmin::text,q.seqmax::text,q.seqcache::text,q.seqcycle
      FROM pg_sequence q JOIN pg_class s ON s.oid=q.seqrelid JOIN pg_namespace n ON n.oid=s.relnamespace
      WHERE n.nspname=ANY($1) ORDER BY 1,2`),
    types: await rows(`SELECT n.nspname,t.typname,t.typtype,t.typcategory FROM pg_type t
      JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=ANY($1) ORDER BY 1,2`),
  };
}

export async function hardenTestSchemas(client) {
  for (const schema of schemas) {
    const name = quote(schema);
    await client.query(`REVOKE ALL ON SCHEMA ${name} FROM PUBLIC,anon,authenticated,service_role;
      REVOKE ALL ON ALL TABLES IN SCHEMA ${name} FROM PUBLIC,anon,authenticated,service_role;
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${name} FROM PUBLIC,anon,authenticated,service_role;
      REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${name} FROM PUBLIC,anon,authenticated,service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${name} REVOKE ALL ON TABLES FROM PUBLIC,anon,authenticated,service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${name} REVOKE ALL ON SEQUENCES FROM PUBLIC,anon,authenticated,service_role;`);
  }
  const { tables } = await snapshotTestSchema(client);
  for (const table of tables.filter(item => item.relkind === 'r')) {
    await client.query(`ALTER TABLE ${quote(table.schema)}.${quote(table.name)} ENABLE ROW LEVEL SECURITY`);
  }
}

export async function validateTestSecurity(client) {
  return validateTestSecurityWithRuntime(client,await validateTestRuntimeSecurity(client));
}

async function validateTestSecurityWithRuntime(client, runtimeApproved) {
  for (const role of apiRoles) {
    const { rows } = await client.query(`SELECT
      EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=ANY($1) AND
        (has_schema_privilege($2,oid,'USAGE') OR has_schema_privilege($2,oid,'CREATE'))) OR
      EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1) AND
        ((c.relkind='r' AND has_table_privilege($2,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) OR
         (c.relkind='S' AND has_sequence_privilege($2,c.oid,'USAGE,SELECT,UPDATE')))) OR
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ANY($1)
        AND has_function_privilege($2,p.oid,'EXECUTE')) AS exposed`, [schemas, role]);
    requireState(rows[0].exposed === false, 'TEST_API_PRIVILEGE_DRIFT');
  }
  const { rows } = await client.query(`SELECT
    EXISTS(SELECT 1 FROM pg_namespace n CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE n.nspname=ANY($1) AND a.grantee<>n.nspowner AND ($2::text IS NULL OR a.grantee<>(SELECT oid FROM pg_roles WHERE rolname=$2))) OR
    EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,c.relowner))) a
      WHERE n.nspname=ANY($1) AND a.grantee<>c.relowner AND ($2::text IS NULL OR a.grantee<>(SELECT oid FROM pg_roles WHERE rolname=$2))) OR
    EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
      WHERE n.nspname=ANY($1) AND (a.grantee<>p.proowner OR p.prosecdef)) AS exposed`, [schemas,runtimeApproved?EXECUTOR_ROLE:null]);
  requireState(rows[0].exposed === false, 'TEST_PUBLIC_PRIVILEGE_DRIFT');
  const defaults = (await client.query(`SELECT EXISTS(SELECT 1 FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
    WHERE d.defaclrole=(SELECT oid FROM pg_roles WHERE rolname=current_user) AND d.defaclobjtype IN ('r','S')
    AND (d.defaclnamespace=0 OR n.nspname=ANY($1)) AND a.grantee<>d.defaclrole) AS exposed`, [schemas])).rows;
  // Do not rewrite project-wide defaults. Refuse incompatible defaults instead.
  requireState(defaults[0].exposed === false, 'TEST_DEFAULT_PRIVILEGE_DRIFT');
}

async function validateInitializedDatabase(client, plan) {
  const runtimeApproved = await validateTestRuntimeSecurity(client);
  const snapshot = await snapshotTestSchema(client);
  // Runtime policies are independently compared in full above. Preserve the
  // original schema/33-artifact digest instead of rewriting migration history.
  if (runtimeApproved) snapshot.policies = [];
  requireState(sha256(JSON.stringify(snapshot)) === plan.manifest.schema_sha256, 'TEST_SCHEMA_DRIFT');
  await validateTestSecurityWithRuntime(client,runtimeApproved);
  const receipt = (await client.query('SELECT project_ref,plan_sha256,schema_sha256 FROM brightpath_test_bootstrap.receipt')).rows;
  assert.deepEqual(receipt, [{ project_ref: TEST_PROJECT_REF, plan_sha256: plan.digest, schema_sha256: plan.manifest.schema_sha256 }], 'TEST_RECEIPT_DRIFT');
  const artifacts = (await client.query('SELECT ordinal,tag,kind,sha256 FROM brightpath_test_bootstrap.applied_artifacts ORDER BY ordinal')).rows;
  assert.deepEqual(artifacts, plan.artifacts.map(({ tag, kind, sha256 }, ordinal) => ({ ordinal, tag, kind, sha256 })), 'TEST_ARTIFACT_HISTORY_DRIFT');
  const history = (await client.query('SELECT hash,created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at,id')).rows;
  assert.deepEqual(history, plan.manifest.journal.map(item => ({
    hash: plan.migrations.find(migration => migration.tag === item.tag).sha256, created_at: String(item.when),
  })), 'TEST_JOURNAL_HISTORY_DRIFT');
  return { tables: snapshot.tables.filter(item => item.schema === 'brightpath' && item.relkind === 'r').length };
}

// This core takes an already supplied session; it never opens a connection.
// The command below is the only real connection path and validates first.
export async function initializeTestSchema(client, plan) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL search_path TO pg_catalog; SET LOCAL TIME ZONE 'UTC'; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='90s'");
    await client.query("SELECT pg_advisory_xact_lock(741935,297)");
    const identity = (await client.query('SELECT current_database() AS database,current_user AS username')).rows[0];
    requireState(identity.database === 'postgres' && identity.username === 'postgres', 'TEST_SESSION_IDENTITY_REJECTED');
    const present = (await client.query('SELECT nspname FROM pg_namespace WHERE nspname=ANY($1) ORDER BY nspname', [schemas])).rows;
    if (present.length) {
      requireState(present.length === schemas.length
        && (await client.query("SELECT to_regclass('brightpath_test_bootstrap.receipt') IS NOT NULL AS present")).rows[0].present,
      'TEST_BOOTSTRAP_NOT_EMPTY_OR_INCOMPLETE');
      const result = await validateInitializedDatabase(client, plan);
      await client.query('COMMIT');
      return { initialized: false, artifacts: plan.artifacts.length, ...result };
    }
    // Supabase owns these roles. Create them only in the isolated PGlite fixture.
    const roles = (await client.query('SELECT rolname FROM pg_roles WHERE rolname=ANY($1) ORDER BY rolname', [apiRoles])).rows;
    requireState(roles.length === apiRoles.length, 'TEST_SUPABASE_ROLES_MISSING');
    await client.query(BOOTSTRAP_METADATA_SQL);
    for (const [ordinal, migration] of plan.artifacts.entries()) {
      await client.query(migration.sql);
      await client.query('INSERT INTO brightpath_test_bootstrap.applied_artifacts(ordinal,tag,kind,sha256) VALUES($1,$2,$3,$4)',
        [ordinal, migration.tag, migration.kind, migration.sha256]);
      const journal = plan.manifest.journal.find(item => item.tag === migration.tag);
      if (journal) await client.query('INSERT INTO drizzle.__drizzle_migrations(hash,created_at) VALUES($1,$2)', [migration.sha256, journal.when]);
    }
    await hardenTestSchemas(client);
    const snapshot = await snapshotTestSchema(client);
    for (const table of snapshot.tables.filter(item => item.schema === 'brightpath' && item.relkind === 'r')) {
      const result = await client.query(`SELECT EXISTS(SELECT 1 FROM brightpath.${quote(table.name)} LIMIT 1) AS populated`);
      requireState(result.rows[0].populated === false, 'TEST_BOOTSTRAP_UNEXPECTED_SEED_DATA');
    }
    await client.query('INSERT INTO brightpath_test_bootstrap.receipt(singleton,project_ref,plan_sha256,schema_sha256) VALUES(true,$1,$2,$3)',
      [TEST_PROJECT_REF, plan.digest, plan.manifest.schema_sha256]);
    const result = await validateInitializedDatabase(client, plan);
    await client.query('COMMIT');
    return { initialized: true, artifacts: plan.artifacts.length, ...result };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

export function pgliteSession(db) {
  return { query: async (sql, parameters) => parameters
    ? db.query(sql, parameters) : (await db.exec(sql)).at(-1) ?? { rows: [] } };
}

export async function runTestBootstrapCommand(args, environment, createClient = async config => {
  const { Client } = await import('pg');
  return new Client(config);
}) {
  requireState(args.length <= 1 && (!args.length || ['--offline','--plan','--apply'].includes(args[0])), 'TEST_BOOTSTRAP_ARGUMENTS_REJECTED');
  const plan = await loadTestBootstrapPlan();
  if (args[0] === '--plan') return { mode: 'plan', project: TEST_PROJECT_REF, plan_sha256: plan.digest,
    artifacts: plan.artifacts.map(({ tag, kind, sha256 }) => ({ tag, kind, sha256 })) };
  if (args[0] !== '--apply') {
    // Default mode does not parse or use any ambient database credentials.
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite();
    try {
      await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
      const session = pgliteSession(db);
      const first = await initializeTestSchema(session, plan);
      const repeat = await initializeTestSchema(session, plan);
      return { mode: 'offline', project: TEST_PROJECT_REF, plan_sha256: plan.digest, first, repeat };
    } finally { await db.close(); }
  }
  const config = testConnectionOptions(environment, plan.digest);
  const client = await createClient(config); // No factory/pg import until all guards pass.
  try {
    await client.connect();
    return { mode: 'apply', ...await initializeTestSchema(client, plan) };
  } finally { await client.end(); }
}

export function safeBootstrapFailure(error) {
  // Never print raw pg/URL/assertion diagnostics: they may contain credentials,
  // SQL, connection details or database values. Codes are deliberately bounded.
  const allowed = new Set([
    'TEST_ENVIRONMENT_REQUIRED', 'TEST_PROJECT_IDENTITY_REQUIRED', 'TEST_BOOTSTRAP_CONFIRMATION_REQUIRED',
    'TEST_PLAN_CONFIRMATION_REQUIRED', 'AMBIENT_PG_OPTIONS_FORBIDDEN', 'TEST_TLS_VERIFICATION_REQUIRED',
    'TEST_DATABASE_URL_INVALID', 'TEST_DATABASE_IDENTITY_REJECTED', 'BOOTSTRAP_MANIFEST_INVALID',
    'TEST_CONNECTION_MODE_REJECTED', 'TEST_POOLER_CA_REQUIRED', 'TEST_POOLER_CA_INVALID',
    'BOOTSTRAP_REQUIRES_LF_SQL', 'BOOTSTRAP_SQL_HASH_DRIFT', 'BOOTSTRAP_SCHEMA_CONTRACT_INVALID',
    'TEST_API_PRIVILEGE_DRIFT', 'TEST_PUBLIC_PRIVILEGE_DRIFT', 'TEST_DEFAULT_PRIVILEGE_DRIFT',
    'TEST_SCHEMA_DRIFT', 'TEST_SESSION_IDENTITY_REJECTED', 'TEST_BOOTSTRAP_NOT_EMPTY_OR_INCOMPLETE',
    'TEST_SUPABASE_ROLES_MISSING', 'TEST_BOOTSTRAP_UNEXPECTED_SEED_DATA', 'TEST_BOOTSTRAP_ARGUMENTS_REJECTED',
  ]);
  const code = allowed.has(error?.message) ? error.message : 'TEST_BOOTSTRAP_FAILED';
  return { error: code };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runTestBootstrapCommand(process.argv.slice(2), process.env), null, 2)); }
  catch (error) { console.error(JSON.stringify(safeBootstrapFailure(error))); process.exitCode = 1; }
}
