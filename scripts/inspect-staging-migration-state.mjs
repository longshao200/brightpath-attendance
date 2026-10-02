import pg from "pg";

const quoteIdentifier = (value) => `"${String(value).replaceAll('"', '""')}"`;

export async function inspectStagingMigrationState(connectionString = process.env.STAGING_DATABASE_URL) {
  if (!connectionString) throw new Error("Staging database connection is unavailable.");

  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, query_timeout: 30_000 });
  let connected = false;
  try {
    await client.connect();
    connected = true;
    await client.query("BEGIN TRANSACTION READ ONLY");

    console.log("=== MIGRATION HISTORY TABLES ===");
    const historyTables = await client.query(`
      SELECT table_schema, table_name
      FROM information_schema.tables
      WHERE table_name = '__drizzle_migrations'
      ORDER BY table_schema
    `);
    console.table(historyTables.rows);

    console.log("=== MIGRATION HISTORY ===");
    if (historyTables.rows.length === 0) console.log("No __drizzle_migrations tables found.");
    for (const row of historyTables.rows) {
      const schema = String(row.table_schema);
      const table = String(row.table_name);
      console.log(`-- ${schema}.${table} --`);
      const history = await client.query(
        `SELECT id, hash, created_at FROM ${quoteIdentifier(schema)}.${quoteIdentifier(table)} ORDER BY created_at, id`,
      );
      console.table(history.rows);
    }

    console.log("=== RELEVANT BRIGHTPATH TABLES ===");
    const relevantTables = await client.query(`
      SELECT
        to_regclass('brightpath.accounts') AS accounts,
        to_regclass('brightpath.classes') AS classes,
        to_regclass('brightpath.google_calendar_oauth_states') AS google_calendar_oauth_states,
        to_regclass('brightpath.teacher_calendar_connections') AS teacher_calendar_connections,
        to_regclass('brightpath.lesson_calendar_links') AS lesson_calendar_links,
        to_regclass('brightpath.system_recovery_points') AS system_recovery_points,
        to_regclass('brightpath.zoom_class_mappings') AS zoom_class_mappings
    `);
    console.table(relevantTables.rows);

    console.log("=== SEARCH PATH ===");
    const searchPath = await client.query("SELECT current_setting('search_path') AS search_path");
    console.table(searchPath.rows);
  } finally {
    if (connected) {
      await client.query("ROLLBACK").catch(() => undefined);
      await client.end();
    }
  }
}

async function main() {
  try {
    await inspectStagingMigrationState();
  } catch (error) {
    const databaseCode = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : undefined;
    console.error("Staging migration inspection failed.", {
      errorName: error instanceof Error ? error.name : typeof error,
      ...(databaseCode ? { databaseCode } : {}),
    });
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
