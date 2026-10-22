import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const stagingConfig = readFileSync("wrangler.staging.jsonc", "utf8");
const productionConfig = readFileSync(".openai/hosting.json", "utf8");
const databaseRouter = readFileSync("lib/database.ts", "utf8");
const adapter = readFileSync("lib/postgres-d1-adapter.ts", "utf8");
const postgresSchema = readFileSync("db/schema.postgres.ts", "utf8");
const postgresMigration = readFileSync("drizzle-postgres/0000_true_the_phantom.sql", "utf8");

test("staging Worker uses only the dedicated Hyperdrive binding", () => {
  assert.match(stagingConfig, /"name": "brightpath-attendance-staging"/);
  assert.match(stagingConfig, /"binding": "HYPERDRIVE"/);
  assert.match(stagingConfig, /47275361c2aa4fdfb4a511c87c4e45c5/);
  assert.doesNotMatch(stagingConfig, /d1_databases|site-creator-d1/);
  assert.match(stagingConfig, /"BRIGHTPATH_DATABASE": "postgres"/);
});

test("production Sites manifest remains on the existing D1 binding", () => {
  assert.deepEqual(JSON.parse(productionConfig), {
    d1: "DB",
    project_id: "appgprj_6a923f919aa4819197e3fd453c83bbb1",
    r2: null,
  });
});

test("database routing requires an explicit staging PostgreSQL selection", () => {
  assert.match(databaseRouter, /BRIGHTPATH_DATABASE === "postgres"/);
  assert.match(databaseRouter, /runtime\.HYPERDRIVE\?\.connectionString/);
  assert.match(databaseRouter, /if \(!runtime\.DB\)/);
});

test("PostgreSQL adapter preserves prepared statements and atomic batches", () => {
  assert.match(adapter, /replaceQuestionParameters/);
  assert.match(adapter, /STRING_AGG/);
  assert.match(adapter, /CAST\(\? AS text\) IS NULL/);
  assert.match(adapter, /await client\.query\("BEGIN; SET LOCAL search_path TO brightpath, public; SET LOCAL TIME ZONE 'UTC'"\)/);
  assert.match(adapter, /timeDatabaseOperation\('commit',[\s\S]*?client\.query\("COMMIT"\)/);
  assert.match(adapter, /timeDatabaseOperation\('rollback',[\s\S]*?client\.query\("ROLLBACK"\)/);
  assert.match(adapter, /SET LOCAL search_path TO brightpath, public/);
});

test("every PostgreSQL operation resolves tables in brightpath inside its transaction", () => {
  assert.doesNotMatch(adapter, /client\.query\("SET search_path/);
  assert.match(adapter, /beginTransaction[\s\S]*?"BEGIN; SET LOCAL search_path TO brightpath, public; SET LOCAL TIME ZONE 'UTC'"/);
  const execute = adapter.match(/async execute<[\s\S]*?\n  async batch/)?.[0] ?? "";
  const batch = adapter.match(/async batch\(statements[\s\S]*?\n  }\n}/)?.[0] ?? "";
  for (const operation of [execute, batch]) {
    assert.ok(operation.indexOf("beginTransaction(client)") < operation.indexOf("this.query"));
    assert.match(operation, /client\.query\("COMMIT"\)/);
    assert.match(operation, /client\.query\("ROLLBACK"\)/);
  }
});

test("PostgreSQL schema contains every current BrightPath table", () => {
  for (const table of [
    "teachers",
    "accounts",
    "auth_sessions",
    "activation_tokens",
    "password_reset_tokens",
    "students",
    "classes",
    "enrolments",
    "lesson_instances",
    "attendance_sessions",
    "attendance_records",
    "audit_logs",
  ]) {
    assert.match(postgresSchema, new RegExp(`table\\("${table}"`));
  }
  assert.match(postgresSchema, /pgSchema\("brightpath"\)/);
  assert.match(postgresMigration, /REVOKE ALL ON SCHEMA "brightpath" FROM PUBLIC/);
  assert.match(postgresMigration, /REVOKE ALL ON SCHEMA "brightpath" FROM anon, authenticated/);
});
