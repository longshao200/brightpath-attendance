#!/usr/bin/env node
// LOCAL-ONLY diagnostic/repair for the Miniflare D1 SQLite file used by `npm run dev`.
// - Never opens a network connection, never reads .dev.vars/.env, never touches
//   Staging/Production/Supabase. Refuses any path outside .wrangler/state/v3/d1/.
// - Default mode is read-only (`inspect`). `repair` requires --confirm, refuses
//   while a dev server holds the file, writes a timestamped backup first, applies
//   only missing *additive* migrations from ./drizzle in filename order inside one
//   transaction, and never deletes or rewrites existing rows.
//
//   node scripts/local-d1-schema-check.mjs inspect [db-file]
//   node scripts/local-d1-schema-check.mjs repair --confirm [db-file]
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, copyFileSync, existsSync, statSync } from 'node:fs';
import { resolve, join, relative, sep } from 'node:path';
import { execSync } from 'node:child_process';

const root = resolve(new URL('..', import.meta.url).pathname);
const d1Dir = join(root, '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject');
const [mode = 'inspect', ...rest] = process.argv.slice(2);
const confirm = rest.includes('--confirm');
const explicit = rest.find(a => !a.startsWith('--'));

function fail(message) { console.error(`ERROR: ${message}`); process.exit(2); }
if (!['inspect', 'repair'].includes(mode)) fail('mode must be inspect or repair');

function locate() {
  if (explicit) {
    const p = resolve(explicit);
    if (!p.startsWith(resolve(root, '.wrangler', 'state', 'v3', 'd1') + sep)) fail(`refusing non-local path ${p}`);
    return p;
  }
  if (!existsSync(d1Dir)) fail(`no local D1 directory at ${relative(root, d1Dir)}; start npm run dev once`);
  const files = readdirSync(d1Dir).filter(f => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
  if (files.length !== 1) fail(`expected exactly one local D1 database, found: ${files.join(', ') || 'none'}; pass the path explicitly`);
  return join(d1Dir, files[0]);
}

// Same ordering the repository's SQLite runtime tests use: every drizzle/*.sql in
// filename order. (drizzle/meta/_journal.json omits 0005/0006/0007/0013, so a
// journal-only replay cannot rebuild the schema.)
const migrations = readdirSync(join(root, 'drizzle')).filter(f => f.endsWith('.sql')).sort()
  .map(f => ({ tag: f.slice(0, -4), sql: readFileSync(join(root, 'drizzle', f), 'utf8') }));
const statements = sql => sql.split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean);

function snapshot(db) {
  const objects = db.prepare("SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_KV','_cf_METADATA','d1_migrations')").all();
  const columns = new Set();
  for (const t of objects.filter(o => o.type === 'table')) for (const c of db.prepare(`PRAGMA table_info(${JSON.stringify(t.name)})`).all()) columns.add(`${t.name}.${c.name}`);
  return { objects: new Set(objects.map(o => `${o.type}:${o.name}`)), columns };
}

// Replay main's migrations into memory and record what each migration introduces.
const reference = new DatabaseSync(':memory:');
reference.exec('PRAGMA foreign_keys = OFF');
let previous = snapshot(reference);
const steps = migrations.map(m => {
  for (const s of statements(m.sql)) reference.exec(s);
  const next = snapshot(reference);
  const step = { ...m,
    addsObjects: [...next.objects].filter(x => !previous.objects.has(x)),
    // Columns added to tables that already existed (new tables are covered by addsObjects).
    addsColumns: [...next.columns].filter(x => !previous.columns.has(x) && previous.objects.has(`table:${x.split('.')[0]}`)),
  };
  step.additive = statements(m.sql).every(s => /^\s*(?:--[^\n]*\n\s*)*(CREATE (UNIQUE )?(TABLE|INDEX)|ALTER TABLE \S+ ADD COLUMN)/i.test(s));
  previous = next;
  return step;
});

// Only objects/columns that survive to main's final schema count (later
// migrations may drop or rebuild objects an earlier one created).
const finalSchema = snapshot(reference);
for (const s of steps) {
  s.addsObjects = s.addsObjects.filter(o => finalSchema.objects.has(o));
  s.addsColumns = s.addsColumns.filter(c => finalSchema.columns.has(c));
}

const file = locate();
const target = new DatabaseSync(file, { readOnly: mode === 'inspect' });
const actual = snapshot(target);
const status = steps.map(s => {
  const missing = [...s.addsObjects.filter(o => !actual.objects.has(o)), ...s.addsColumns.filter(c => !actual.columns.has(c))];
  return { tag: s.tag, additive: s.additive, introduces: s.addsObjects.length + s.addsColumns.length, missing };
});
const missingSteps = status.filter(s => s.missing.length);
const schemaColumnsMissing = [...finalSchema.columns].filter(c => !actual.columns.has(c));
const ref = finalSchema;
const counts = Object.fromEntries(['accounts', 'teachers', 'students', 'classes', 'account_preferences', 'account_activity']
  .filter(t => actual.objects.has(`table:${t}`)).map(t => [t, target.prepare(`SELECT count(*) AS n FROM ${t}`).get().n]));
const tracked = actual.objects.has('table:d1_migrations') ? target.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(r => r.name) : null;

console.log(JSON.stringify({
  databaseTarget: relative(root, file), sizeBytes: statSync(file).size, mode,
  mainMigrationFiles: steps.length, lastMigrationFile: steps.at(-1).tag,
  accountPreferencesTable: actual.objects.has('table:account_preferences') ? 'PRESENT' : 'MISSING',
  migration0027_account_preferences: status.find(s => s.tag === '0027_account_preferences').missing.length ? 'NOT APPLIED' : 'APPLIED',
  wranglerD1MigrationsTable: tracked ?? 'absent (schema applied manually; status derived from schema diff)',
  missingMigrations: missingSteps.map(s => ({ tag: s.tag, additive: s.additive, missing: s.missing })),
  totalMissingColumnsVsMain: schemaColumnsMissing.length,
  extraObjectsNotInMain: [...actual.objects].filter(o => !ref.objects.has(o)),
  rowCounts: counts,
}, null, 2));

if (mode === 'inspect') process.exit(missingSteps.length ? 1 : 0);

// ---- repair ----
if (!missingSteps.length) { console.log('Nothing to repair.'); process.exit(0); }
if (!confirm) fail('repair requires --confirm');
const nonAdditive = missingSteps.filter(s => !s.additive);
if (nonAdditive.length) fail(`refusing: missing non-additive migrations need manual review: ${nonAdditive.map(s => s.tag).join(', ')}`);
const partial = missingSteps.filter(s => s.missing.length !== s.introduces);
if (partial.length) fail(`refusing: partially applied migrations need manual review: ${partial.map(s => s.tag).join(', ')}`);
try {
  const holders = execSync(`fuser ${JSON.stringify(file)} 2>/dev/null || true`).toString().trim()
    .split(/\s+/).filter(pid => pid && Number(pid) !== process.pid).join(' ');
  if (holders) fail(`stop npm run dev first; file is open by PID(s) ${holders}`);
} catch { /* fuser unavailable: rely on the operator having stopped dev */ }

target.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const backup = `${file}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
copyFileSync(file, backup);
console.log(`Backup written: ${relative(root, backup)}`);
const before = JSON.stringify(counts);
target.exec('BEGIN IMMEDIATE');
try {
  for (const s of missingSteps) {
    for (const stmt of statements(steps.find(x => x.tag === s.tag).sql)) target.exec(stmt);
    console.log(`Applied ${s.tag}`);
  }
  target.exec('COMMIT');
} catch (error) {
  target.exec('ROLLBACK');
  fail(`rolled back, database unchanged: ${error.message}`);
}
const after = snapshot(target);
const stillMissing = steps.flatMap(s => [...s.addsObjects.filter(o => !after.objects.has(o)), ...s.addsColumns.filter(c => !after.columns.has(c))]);
const afterCounts = JSON.stringify(Object.fromEntries(Object.keys(counts).map(t => [t, target.prepare(`SELECT count(*) AS n FROM ${t}`).get().n])));
console.log(JSON.stringify({ stillMissing, rowCountsBefore: JSON.parse(before), rowCountsAfter: JSON.parse(afterCounts) }, null, 2));
process.exit(stillMissing.length ? 1 : 0);
