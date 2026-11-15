import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { loadMigrationPlan, runMigrationPlan, safeMigrationDiagnostic } from "../scripts/migrate-postgres-staging.mjs";
import { summarizeWeeklyStartDateState } from "../scripts/inspect-staging-migration-state.mjs";

const silentLogger = { log() {} };

function mockClient({ recorded = [], failSql = "", hideInserted = false, weeklyStartDate = null } = {}) {
  const calls = [];
  const history = [...recorded];
  return {
    calls,
    history,
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes(failSql) && failSql) throw new Error("postgresql://admin:secret@staging.invalid/brightpath failed");
      if (sql.startsWith("SELECT id, hash, created_at")) return { rows: history.map((hash, index) => ({ id: index + 1, hash, created_at: index + 1 })) };
      if (sql.includes("information_schema.columns") && sql.includes("class_weekly_slots")) return { rows: weeklyStartDate ? [weeklyStartDate] : [] };
      if (sql.startsWith("INSERT INTO") && !hideInserted) history.push(params[0]);
      return { rows: [] };
    },
  };
}

const migration = (tag, sql, createdAt, index = 0) => ({ tag, statements: [sql], createdAt, index, hash: createHash("sha256").update(`${tag}:${sql}`).digest("hex") });

async function fixture({ entries, files, legacy = [] }) {
  const root = await mkdtemp(join(tmpdir(), "brightpath-migrations-"));
  const folder = join(root, "drizzle-postgres");
  await mkdir(join(folder, "meta"), { recursive: true });
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ version: "7", dialect: "postgresql", entries }));
  await writeFile(join(folder, "meta/_legacy-untracked.json"), JSON.stringify({ tags: legacy }));
  for (const [tag, sql] of Object.entries(files)) await writeFile(join(folder, `${tag}.sql`), sql);
  return root;
}

test("staging migration diagnostics retain useful PostgreSQL errors and redact credentials", () => {
  const error = Object.assign(new Error('relation missing at postgresql://admin:password@database.example/brightpath'), { code: "42P01" });
  const diagnostic = safeMigrationDiagnostic(error);
  assert.equal(diagnostic.databaseCode, "42P01");
  assert.match(diagnostic.errorMessage, /\[redacted-url\]/);
  assert.doesNotMatch(JSON.stringify(diagnostic), /admin|password|database\.example/);
});

test("pending 0014 and future journal migrations are discovered generically", async () => {
  const plan = await loadMigrationPlan();
  assert.equal(plan.find(({ tag }) => tag === "0015_weekly_schedule_start_date")?.tag, "0015_weekly_schedule_start_date");
  assert.ok(plan.some(({ tag }) => tag === "0031_attendance_all_marked_grace"));
  const journal = JSON.parse(await readFile(new URL("../drizzle-postgres/meta/_journal.json", import.meta.url), "utf8"));
  assert.deepEqual(plan.map(({ tag }) => tag), journal.entries.map(({ tag }) => tag));
  const root = await fixture({
    entries: [{ idx: 0, when: 1, tag: "0013_current", breakpoints: true }, { idx: 1, when: 2, tag: "0014_future", breakpoints: true }],
    files: { "0013_current": "SELECT 13;", "0014_future": "SELECT 14;" },
  });
  try { assert.deepEqual((await loadMigrationPlan(root)).map(({ tag }) => tag), ["0013_current", "0014_future"]); }
  finally { await rm(root, { recursive: true, force: true }); }
});

test("runner applies unrecorded journal migrations and skips exact recorded hashes", async () => {
  const first = migration("0012_existing", "SELECT 12", 12);
  const second = migration("0013_pending", "SELECT 13", 13, 1);
  const client = mockClient({ recorded: [first.hash] });
  const result = await runMigrationPlan(client, [first, second], silentLogger);
  assert.deepEqual(result, { expected: 2, alreadyApplied: 1, applied: 1, remaining: 0 });
  assert.equal(client.calls.filter(({ sql }) => sql === "SELECT 12").length, 0);
  assert.equal(client.calls.filter(({ sql }) => sql === "SELECT 13").length, 1);
});

test("runner stops on start_date migration history/schema drift in either direction", async () => {
  const item = migration("0015_weekly_schedule_start_date", "ALTER TABLE example ADD COLUMN start_date date", 15);
  await assert.rejects(runMigrationPlan(mockClient({ recorded: [item.hash] }), [item], silentLogger), /history=applied, column=missing/);
  await assert.rejects(runMigrationPlan(mockClient({ weeklyStartDate: { data_type: "date", is_nullable: "YES" } }), [item], silentLogger), /history=pending, column=present/);
});

test("runner rejects duplicate 0015 history records even when the physical column exists", async () => {
  const item = migration("0015_weekly_schedule_start_date", "ALTER TABLE example ADD COLUMN start_date date", 15);
  const client = mockClient({ recorded: [item.hash, item.hash], weeklyStartDate: { data_type: "date", is_nullable: "YES" } });
  await assert.rejects(runMigrationPlan(client, [item], silentLogger), /recorded 2 times; expected exactly once/);
});

test("inspection summary reports schema, type, nullability, exact history count, and alignment", () => {
  assert.deepEqual(summarizeWeeklyStartDateState({
    schemaExists: true,
    tableExists: true,
    column: { data_type: "date", is_nullable: "YES" },
    matchingHistoryRows: [{ id: 15 }],
  }), {
    brightpath_schema_exists: true,
    class_weekly_slots_exists: true,
    start_date_exists: true,
    start_date_type: "date",
    start_date_nullable: true,
    migration_0015_record_count: 1,
    migration_0015_recorded_exactly_once: true,
    schema_history_aligned: true,
  });
});

test("migration is recorded only after SQL succeeds and failure leaves it unapplied", async () => {
  const item = migration("0013_pending", "FAIL MIGRATION", 13);
  const client = mockClient({ failSql: "FAIL MIGRATION" });
  await assert.rejects(runMigrationPlan(client, [item], silentLogger), /staging\.invalid/);
  assert.equal(client.history.includes(item.hash), false);
  assert.ok(client.calls.some(({ sql }) => sql === "ROLLBACK"));
  assert.equal(client.calls.some(({ sql }) => sql.startsWith("INSERT INTO")), false);
});

test("missing journal file and undiscoverable migration file both fail preflight", async () => {
  const missing = await fixture({ entries: [{ idx: 0, when: 1, tag: "0013_missing", breakpoints: true }], files: {} });
  const mismatch = await fixture({ entries: [], files: { "0014_unjournaled": "SELECT 14;" } });
  try {
    await assert.rejects(loadMigrationPlan(missing), /references missing files: 0013_missing/);
    await assert.rejects(loadMigrationPlan(mismatch), /not discoverable from the journal: 0014_unjournaled/);
  } finally {
    await Promise.all([missing, mismatch].map((root) => rm(root, { recursive: true, force: true })));
  }
});

test("runner refuses success when postcheck still finds an expected migration unapplied", async () => {
  const item = migration("0013_pending", "SELECT 13", 13);
  const client = mockClient({ hideInserted: true });
  const logs = [];
  await assert.rejects(runMigrationPlan(client, [item], { log: (message) => logs.push(message) }), /remain unapplied/);
  assert.ok(logs.includes("Remaining unapplied: 1"));
  assert.equal(logs.some((message) => message.includes("verification succeeded")), false);
});

test("safe observability reports counts and tags without connection secrets", async () => {
  const item = migration("0013_zoom_one_off_provider_foundation", "SELECT 13", 13);
  const client = mockClient();
  const logs = [];
  await runMigrationPlan(client, [item], { log: (message) => logs.push(message) });
  assert.deepEqual(logs, ["Expected migrations: 1", "Already applied: 0", "Pending: 1", "Applying: 0013_zoom_one_off_provider_foundation", "Applied successfully: 0013_zoom_one_off_provider_foundation", "Remaining unapplied: 0"]);
  assert.doesNotMatch(logs.join("\n"), /postgres(?:ql)?:\/\/|password|secret@/i);
});

test("staging migration runner fails safely before connecting when configuration is absent", () => {
  const result = spawnSync(process.execPath, ["scripts/migrate-postgres-staging.mjs"], { cwd: new URL("..", import.meta.url), env: { ...process.env, STAGING_DATABASE_URL: "" }, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /STAGING_DATABASE_URL is unavailable/);
  assert.doesNotMatch(result.stderr, /postgres(?:ql)?:\/\//i);
});
