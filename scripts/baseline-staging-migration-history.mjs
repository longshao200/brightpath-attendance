import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const BASELINE_TAGS = [
  "0000_true_the_phantom",
  "0001_superb_toxin",
  "0002_low_the_enforcers",
  "0004_google_calendar_oauth",
  "0005_google_calendar_lesson_links",
  "0009_system_recovery",
];

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export async function loadBaselinePlan(root = projectRoot) {
  const migrationRoot = resolve(root, "drizzle-postgres");
  const journal = JSON.parse(await readFile(resolve(migrationRoot, "meta/_journal.json"), "utf8"));
  const entriesByTag = new Map(journal.entries.map((entry) => [entry.tag, entry]));
  const plan = [];
  const requiredRelations = new Set();

  for (const tag of BASELINE_TAGS) {
    const entry = entriesByTag.get(tag);
    if (!entry || !Number.isSafeInteger(entry.when)) throw new Error(`Approved migration ${tag} is missing valid journal metadata.`);
    const sql = await readFile(resolve(migrationRoot, `${tag}.sql`), "utf8");
    const hash = createHash("sha256").update(sql).digest("hex");
    plan.push({ tag, hash, createdAt: entry.when });
    for (const match of sql.matchAll(/CREATE TABLE\s+"brightpath"\."([^"]+)"/gi)) {
      requiredRelations.add(`brightpath.${match[1]}`);
    }
  }

  if (plan.some(({ tag }) => tag === "0011_zoom_class_imports")) throw new Error("The unapplied Zoom import migration cannot be baselined.");
  return { plan, requiredRelations: [...requiredRelations].sort() };
}

export async function baselineMigrationHistory(client, suppliedBaseline) {
  const baseline = suppliedBaseline ?? await loadBaselinePlan();
  await client.query("BEGIN");
  try {
    console.log("=== PRECHECK ===");
    const historyTable = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') AS history_table");
    if (!historyTable.rows[0]?.history_table) throw new Error("Drizzle migration history table is missing.");

    await client.query("LOCK TABLE drizzle.__drizzle_migrations IN EXCLUSIVE MODE");
    const existingHistory = await client.query("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id");
    if (existingHistory.rows.length !== 0) throw new Error("Drizzle migration history is not empty; refusing to baseline.");

    const schema = await client.query("SELECT to_regnamespace('brightpath') AS brightpath_schema");
    if (!schema.rows[0]?.brightpath_schema) throw new Error("Required BrightPath schema is missing.");
    const relations = await client.query(
      "SELECT requested_name, to_regclass(requested_name) AS relation FROM unnest($1::text[]) AS requested_name ORDER BY requested_name",
      [baseline.requiredRelations],
    );
    const missing = relations.rows.filter((row) => !row.relation).map((row) => row.requested_name);
    if (missing.length) throw new Error(`Required historical relations are missing: ${missing.join(", ")}`);
    console.log(`Verified empty migration history and ${relations.rows.length} historical relations.`);

    console.log("=== BASELINE PLAN ===");
    console.table(baseline.plan.map(({ tag, hash, createdAt }) => ({ migration: tag, hash, created_at: createdAt })));

    for (const migration of baseline.plan) {
      await client.query(
        "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
        [migration.hash, migration.createdAt],
      );
    }

    console.log("=== INSERTED MIGRATION HISTORY ===");
    console.log(`Inserted ${baseline.plan.length} migration-history rows.`);
    console.log("=== POSTCHECK ===");
    const postcheck = await client.query("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id");
    if (postcheck.rows.length !== baseline.plan.length) throw new Error("Migration-history postcheck count does not match the baseline plan.");
    for (const [index, migration] of baseline.plan.entries()) {
      const row = postcheck.rows[index];
      if (row.hash !== migration.hash || String(row.created_at) !== String(migration.createdAt)) {
        throw new Error("Migration-history postcheck contents do not match the baseline plan.");
      }
    }
    console.table(postcheck.rows);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function main() {
  const connectionString = process.env.STAGING_DATABASE_URL;
  if (!connectionString) {
    console.error("Staging database connection is unavailable.");
    process.exitCode = 1;
    return;
  }

  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, query_timeout: 30_000 });
  try {
    await client.connect();
    await baselineMigrationHistory(client);
  } catch (error) {
    const databaseCode = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : undefined;
    console.error("Staging migration-history baseline failed.", {
      errorName: error instanceof Error ? error.name : typeof error,
      ...(databaseCode ? { databaseCode } : {}),
    });
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
