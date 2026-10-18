import pg from "pg";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { loadMigrationPlan } from "./migrate-postgres-staging.mjs";

const quoteIdentifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
const expectedMigrationTag = "0015_weekly_schedule_start_date";
const safeFingerprint = (value) => createHash("sha256").update(String(value)).digest("hex").slice(0, 12);

function connectionIdentity(connectionString) {
  const parsed = new URL(connectionString);
  return {
    host: parsed.hostname.toLowerCase(),
    port: parsed.port || "5432",
    database: parsed.pathname.replace(/^\//, ""),
    user: decodeURIComponent(parsed.username),
  };
}

const identityFingerprint = (identity) => safeFingerprint(`${identity.host}:${identity.port}/${identity.database}:${identity.user}`);

export function summarizeWeeklyStartDateState({ schemaExists, tableExists, column, matchingHistoryRows }) {
  const migrationRecordedExactlyOnce = matchingHistoryRows.length === 1;
  const columnExists = Boolean(column);
  return {
    brightpath_schema_exists: schemaExists,
    class_weekly_slots_exists: tableExists,
    start_date_exists: columnExists,
    start_date_type: column?.data_type ?? "MISSING",
    start_date_nullable: column?.is_nullable === "YES",
    migration_0015_record_count: matchingHistoryRows.length,
    migration_0015_recorded_exactly_once: migrationRecordedExactlyOnce,
    schema_history_aligned: columnExists === migrationRecordedExactlyOnce,
  };
}

export async function workerDatabaseIdentity(connectionString, { env = process.env, fetchImpl = fetch, config: suppliedConfig } = {}) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = env.CLOUDFLARE_API_TOKEN;
  const diagnostic = { accountIdPresent: Boolean(accountId), apiTokenPresent: Boolean(apiToken) };
  const unavailable = (failureCondition) => ({ checked: false, failureCondition, diagnostic });
  if (!accountId || !apiToken) return unavailable("CLOUDFLARE_READ_CREDENTIALS_UNAVAILABLE");
  const config = suppliedConfig ?? JSON.parse(await readFile(new URL("../wrangler.staging.jsonc", import.meta.url), "utf8"));
  const configuredId = String(config.hyperdrive?.find((binding) => binding.binding === "HYPERDRIVE")?.id ?? "");
  diagnostic.configuredBindingPresent = Boolean(configuredId);
  if (!configuredId) return unavailable("CONFIGURED_HYPERDRIVE_BINDING_MISSING");
  const headers = { authorization: `Bearer ${apiToken}` };
  let bindingsResponse, hyperdriveResponse, bindings, hyperdrive;
  try {
    [bindingsResponse, hyperdriveResponse] = await Promise.all([
      fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/services/brightpath-attendance-staging/environments/production/bindings`, { headers }),
      fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/hyperdrive/configs/${encodeURIComponent(configuredId)}`, { headers }),
    ]);
    diagnostic.workerBindingsHttpStatus = bindingsResponse.status;
    diagnostic.hyperdriveHttpStatus = hyperdriveResponse.status;
    if (!bindingsResponse.ok || !hyperdriveResponse.ok) return unavailable("CLOUDFLARE_READ_HTTP_FAILED");
    bindings = await bindingsResponse.json();
    hyperdrive = await hyperdriveResponse.json();
  } catch {
    // Fetch/JSON errors can include credentials or connection metadata. Never log them.
    return unavailable("CLOUDFLARE_READ_RESPONSE_UNAVAILABLE");
  }
  if (bindings.success === false || hyperdrive.success === false || !Array.isArray(bindings.result)) return unavailable("CLOUDFLARE_READ_RESULT_INVALID");
  diagnostic.postgresSelected = bindings.result.some(binding => binding.name === "BRIGHTPATH_DATABASE" && (binding.text ?? binding.value) === "postgres");
  const deployed = (bindings.result ?? []).find((binding) => binding.name === "HYPERDRIVE");
  const deployedId = String(deployed?.id ?? deployed?.config_id ?? "");
  const origin = hyperdrive.result?.origin;
  diagnostic.deployedBindingPresent = Boolean(deployedId);
  if (!origin?.host || !origin?.database || !origin?.user) return unavailable("HYPERDRIVE_ORIGIN_METADATA_UNAVAILABLE");
  const workerIdentity = { host: String(origin.host).toLowerCase(), port: String(origin.port ?? 5432), database: String(origin.database), user: String(origin.user) };
  let migrationIdentity;
  try { migrationIdentity = connectionIdentity(connectionString); }
  catch { return unavailable("DATABASE_URL_IDENTITY_INVALID"); }
  for (const field of ["host", "port", "database", "user"]) diagnostic[`${field}Matches`] = migrationIdentity[field] === workerIdentity[field];
  return {
    checked: true,
    diagnostic,
    deployedBindingMatchesConfig: deployedId === configuredId,
    migrationIdentityFingerprint: identityFingerprint(connectionIdentity(connectionString)),
    workerIdentityFingerprint: identityFingerprint(workerIdentity),
    migrationAndWorkerDatabaseMatch: identityFingerprint(connectionIdentity(connectionString)) === identityFingerprint(workerIdentity),
  };
}

export async function inspectStagingMigrationState(connectionString = process.env.STAGING_DATABASE_URL) {
  if (!connectionString) throw new Error("Staging database connection is unavailable.");

  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, query_timeout: 30_000 });
  let connected = false;
  try {
    await client.connect();
    connected = true;
    await client.query("BEGIN TRANSACTION READ ONLY");

    const expectedMigrationSql = await readFile(new URL(`../drizzle-postgres/${expectedMigrationTag}.sql`, import.meta.url));
    const expectedMigrationHash = createHash("sha256").update(expectedMigrationSql).digest("hex");
    const migrationPlan = await loadMigrationPlan();
    const migrationTagsByHash = new Map(migrationPlan.map((migration) => [migration.hash, migration.tag]));
    const [identity, columns, constraints, indexes, weeklySlotColumns, relations] = await Promise.all([
      client.query("SELECT current_database() AS database_name, current_schema() AS current_schema, inet_server_addr()::text AS server_address, inet_server_port() AS server_port"),
      client.query(`SELECT column_name,is_nullable,data_type,column_default FROM information_schema.columns WHERE table_schema='brightpath' AND table_name='zoom_booking_requests' ORDER BY ordinal_position`),
      client.query(`SELECT conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='brightpath.zoom_booking_requests'::regclass ORDER BY conname`),
      client.query(`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='brightpath' AND tablename='zoom_booking_requests' ORDER BY indexname`),
      client.query(`SELECT column_name,is_nullable,data_type,column_default FROM information_schema.columns WHERE table_schema='brightpath' AND table_name='class_weekly_slots' ORDER BY ordinal_position`),
      client.query(`SELECT to_regnamespace('brightpath') IS NOT NULL AS schema_exists, to_regclass('brightpath.class_weekly_slots') IS NOT NULL AS table_exists`),
    ]);
    const database = identity.rows[0] ?? {};
    const providerMeetingColumn = columns.rows.find((row) => row.column_name === "provider_meeting_id");
    const providerStatusConstraint = constraints.rows.find((row) => String(row.definition).includes("provider_status"));
    const providerIdentityIndex = indexes.rows.find((row) => row.indexname === "zoom_booking_requests_provider_identity_unique");
    const expectedStates = ["DISABLED", "CREATING", "BOOKED", "PROVIDER_MISSING", "FAILED", "CANCELLED"];

    console.log("=== SAFE DATABASE IDENTITY ===");
    console.table([{
      database_name: database.database_name,
      current_schema: database.current_schema,
      server_fingerprint: safeFingerprint(`${database.server_address}:${database.server_port}`),
    }]);
    const weeklyStartDate = weeklySlotColumns.rows.find((row) => row.column_name === "start_date");
    console.log("=== PHASE 4 BOOKING SCHEMA ===");
    console.table([{
      table: "brightpath.zoom_booking_requests",
      provider_meeting_id_exists: Boolean(providerMeetingColumn),
      provider_meeting_id_nullable: providerMeetingColumn?.is_nullable === "YES",
      provider_meeting_id_has_no_default: providerMeetingColumn?.column_default == null,
      provider_status_constraint: providerStatusConstraint?.definition ?? "MISSING",
      provider_status_phase4_states: expectedStates.every((state) => String(providerStatusConstraint?.definition ?? "").includes(state)),
      provider_identity_index_exists: Boolean(providerIdentityIndex),
      provider_identity_index_is_partial_unique: /CREATE UNIQUE INDEX[\s\S]*\(provider_account_key, provider_meeting_id\)[\s\S]*WHERE[\s\S]*provider_meeting_id IS NOT NULL[\s\S]*provider_meeting_kind[\s\S]*ONE_OFF/i.test(String(providerIdentityIndex?.indexdef ?? "")),
    }]);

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
    let expectedMigrationRows = [];
    for (const row of historyTables.rows) {
      const schema = String(row.table_schema);
      const table = String(row.table_name);
      console.log(`-- ${schema}.${table} --`);
      const history = await client.query(
        `SELECT id, hash, created_at FROM ${quoteIdentifier(schema)}.${quoteIdentifier(table)} ORDER BY created_at, id`,
      );
      const annotatedHistory = history.rows.map((entry) => ({ ...entry, tag: migrationTagsByHash.get(String(entry.hash)) ?? "UNKNOWN" }));
      console.table(annotatedHistory.slice(-5).map((entry) => ({ id: entry.id, tag: entry.tag, hash_prefix: String(entry.hash).slice(0, 12), created_at: entry.created_at, is_expected_start_date_migration: entry.hash === expectedMigrationHash })));
      expectedMigrationRows.push(...history.rows.filter((entry) => entry.hash === expectedMigrationHash));
      console.log("Latest recorded repository migration:", annotatedHistory.at(-1)?.tag ?? "NONE");
      console.log(`${expectedMigrationTag} record count:`, history.rows.filter((entry) => entry.hash === expectedMigrationHash).length);
    }

    console.log("=== WEEKLY SCHEDULE START DATE SCHEMA ===");
    console.table([summarizeWeeklyStartDateState({
      schemaExists: relations.rows[0]?.schema_exists === true,
      tableExists: relations.rows[0]?.table_exists === true,
      column: weeklyStartDate,
      matchingHistoryRows: expectedMigrationRows,
    })]);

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

    console.log("=== WORKER DATABASE COMPARISON ===");
    console.table([await workerDatabaseIdentity(connectionString)]);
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
