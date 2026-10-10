import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_SCHEMA = "drizzle";
const MIGRATIONS_TABLE = "__drizzle_migrations";

export function safeMigrationDiagnostic(error) {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errorMessage = rawMessage
    .replace(/\b(?:postgres(?:ql)?|https?):\/\/\S+/gi, "[redacted-url]")
    .replace(/\b(?:authorization|password|secret|token|user(?:name)?)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\b(?:basic|bearer)\s+\S+/gi, "$1 [redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 300);
  const code = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : undefined;
  return { operation: "staging_postgres_migrate", errorName: error instanceof Error ? error.name : typeof error, errorMessage, ...(code ? { databaseCode: code } : {}) };
}

export async function loadMigrationPlan(root = projectRoot) {
  const folder = resolve(root, "drizzle-postgres");
  const journal = JSON.parse(await readFile(resolve(folder, "meta/_journal.json"), "utf8"));
  const legacy = JSON.parse(await readFile(resolve(folder, "meta/_legacy-untracked.json"), "utf8"));
  if (!Array.isArray(journal.entries) || !Array.isArray(legacy.tags)) throw new Error("Migration metadata is invalid.");
  const files = (await readdir(folder)).filter((name) => /^\d{4}_.+\.sql$/.test(name)).map((name) => name.slice(0, -4)).sort();
  const journalTags = journal.entries.map((entry) => entry.tag);
  const duplicateTags = journalTags.filter((tag, index) => journalTags.indexOf(tag) !== index);
  if (duplicateTags.length) throw new Error(`Migration journal contains duplicate tags: ${[...new Set(duplicateTags)].join(", ")}`);
  for (const [index, entry] of journal.entries.entries()) {
    if (entry.idx !== index || !Number.isSafeInteger(entry.when) || typeof entry.tag !== "string") throw new Error(`Migration journal entry ${index} has invalid ordering metadata.`);
    if (index > 0 && entry.when <= journal.entries[index - 1].when) throw new Error(`Migration journal timestamp is not increasing at ${entry.tag}.`);
  }
  const missingFiles = journalTags.filter((tag) => !files.includes(tag));
  if (missingFiles.length) throw new Error(`Migration journal references missing files: ${missingFiles.join(", ")}`);
  const unknownLegacy = legacy.tags.filter((tag) => !files.includes(tag) || journalTags.includes(tag));
  if (unknownLegacy.length) throw new Error(`Legacy migration metadata is invalid: ${unknownLegacy.join(", ")}`);
  const undiscoverable = files.filter((tag) => !journalTags.includes(tag) && !legacy.tags.includes(tag));
  if (undiscoverable.length) throw new Error(`Migration files are not discoverable from the journal: ${undiscoverable.join(", ")}`);

  const plan = [];
  for (const entry of journal.entries) {
    const sql = await readFile(resolve(folder, `${entry.tag}.sql`), "utf8");
    plan.push({ tag: entry.tag, index: entry.idx, createdAt: entry.when, hash: createHash("sha256").update(sql).digest("hex"), statements: sql.split("--> statement-breakpoint").map((statement) => statement.trim()).filter(Boolean) });
  }
  return plan;
}

const historySql = `SELECT id, hash, created_at FROM "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" ORDER BY created_at, id`;

async function weeklyStartDateState(client, migration, appliedRows) {
  if (!migration) return null;
  const result = await client.query(`SELECT is_nullable,data_type FROM information_schema.columns WHERE table_schema='brightpath' AND table_name='class_weekly_slots' AND column_name='start_date'`);
  const column = result.rows[0] ?? null;
  const matchingHistoryRows = appliedRows.filter((row) => String(row.hash) === migration.hash);
  if (matchingHistoryRows.length > 1) throw new Error(`Migration history drift detected for ${migration.tag}: recorded ${matchingHistoryRows.length} times; expected exactly once.`);
  const recorded = matchingHistoryRows.length === 1;
  if (recorded !== Boolean(column)) throw new Error(`Migration/schema drift detected for ${migration.tag}: history=${recorded ? "applied" : "pending"}, column=${column ? "present" : "missing"}.`);
  if (column && (column.data_type !== "date" || column.is_nullable !== "YES")) throw new Error(`Unexpected class_weekly_slots.start_date definition: ${column.data_type}/${column.is_nullable}.`);
  return { recorded, columnExists: Boolean(column) };
}

// The application must not deploy ahead of the Calendar booking schema.
export async function verifyCalendarMigrationState(client, plan, appliedRows, { requireApplied = false } = {}) {
  const migration = plan.find(item => item.tag === "0019_calendar_recipients");
  if (!migration) return;
  const recorded = appliedRows.filter(row => String(row.hash) === migration.hash).length;
  const {rows} = await client.query(`SELECT data_type,is_nullable,column_default FROM information_schema.columns
    WHERE table_schema='brightpath' AND table_name='zoom_booking_requests' AND column_name='calendar_sync_enabled'`);
  const column = rows[0];
  if (recorded > 1 || Boolean(recorded) !== Boolean(column)) throw new Error(`Calendar migration/schema drift: 0019 history=${recorded}, booking calendar_sync_enabled=${column ? "present" : "missing"}. Inspect the target database and journal; do not replay migrations blindly.`);
  if (column && (column.data_type !== "integer" || column.is_nullable !== "NO" || !/^0(?:::integer)?$/.test(String(column.column_default)))) throw new Error("Unexpected zoom_booking_requests.calendar_sync_enabled definition; expected integer NOT NULL DEFAULT 0.");
  if (requireApplied && !recorded) throw new Error("Calendar schema is pending: apply the reviewed 0019_calendar_recipients migration before deployment.");
  if (recorded) {
    const {rows: identities} = await client.query(`SELECT to_regclass('brightpath.lesson_calendar_links_recipient_unique') IS NOT NULL AS recipient_index,
      to_regclass('brightpath.lesson_calendar_links_lesson_provider_unique') IS NULL AS old_index_removed,
      to_regclass('brightpath.lesson_calendar_policy_transitions') IS NOT NULL AS transitions`);
    if (!identities[0]?.recipient_index || !identities[0]?.old_index_removed || !identities[0]?.transitions) throw new Error("Calendar recipient schema is incomplete despite recorded 0019 migration.");
  }
}

export async function runMigrationPlan(client, plan, logger = console) {
  await client.query(`CREATE SCHEMA IF NOT EXISTS "${MIGRATIONS_SCHEMA}"`);
  await client.query(`CREATE TABLE IF NOT EXISTS "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`);
  const before = await client.query(historySql);
  await verifyCalendarMigrationState(client, plan, before.rows);
  const appliedHashes = new Set(before.rows.map((row) => String(row.hash)));
  const weeklyStartDateMigration = plan.find((migration) => migration.tag === "0015_weekly_schedule_start_date");
  await weeklyStartDateState(client, weeklyStartDateMigration, before.rows);
  const expectedHashes = new Set(plan.map((migration) => migration.hash));
  const pending = plan.filter((migration) => !appliedHashes.has(migration.hash));
  logger.log(`Expected migrations: ${plan.length}`);
  logger.log(`Already applied: ${plan.length - pending.length}`);
  logger.log(`Pending: ${pending.length}`);

  for (const migration of pending) {
    logger.log(`Applying: ${migration.tag}`);
    await client.query("BEGIN");
    try {
      for (const statement of migration.statements) await client.query(statement);
      await client.query(`INSERT INTO "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" (hash, created_at) VALUES ($1, $2)`, [migration.hash, migration.createdAt]);
      await client.query("COMMIT");
      logger.log(`Applied successfully: ${migration.tag}`);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  const after = await client.query(historySql);
  await verifyCalendarMigrationState(client, plan, after.rows, { requireApplied: true });
  const recorded = new Set(after.rows.map((row) => String(row.hash)));
  await weeklyStartDateState(client, weeklyStartDateMigration, after.rows);
  const remaining = plan.filter((migration) => !recorded.has(migration.hash));
  logger.log(`Remaining unapplied: ${remaining.length}`);
  if (remaining.length) throw new Error(`Expected migrations remain unapplied: ${remaining.map((migration) => migration.tag).join(", ")}`);
  const unexpectedPendingHash = pending.find((migration) => !expectedHashes.has(migration.hash));
  if (unexpectedPendingHash) throw new Error("Migration plan identity verification failed.");
  return { expected: plan.length, alreadyApplied: plan.length - pending.length, applied: pending.length, remaining: remaining.length };
}

async function main() {
  const connectionString = process.env.STAGING_DATABASE_URL;
  if (!connectionString) {
    console.error("staging_migration_configuration_error", { errorMessage: "STAGING_DATABASE_URL is unavailable." });
    process.exitCode = 1;
    return;
  }
  const pool = new pg.Pool({ connectionString, max: 1 });
  try {
    const plan = await loadMigrationPlan();
    await runMigrationPlan(pool, plan);
    console.log("Staging PostgreSQL migration verification succeeded.");
  } catch (error) {
    console.error("staging_migration_failed", safeMigrationDiagnostic(error));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
