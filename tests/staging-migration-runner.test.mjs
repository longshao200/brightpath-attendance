import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { safeMigrationDiagnostic } from "../scripts/migrate-postgres-staging.mjs";

test("staging migration diagnostics retain useful PostgreSQL errors and redact credentials", () => {
  const error = Object.assign(new Error('relation "zoom_class_mappings" does not exist at postgresql://admin:password@database.example/brightpath'), { code: "42P01" });
  assert.deepEqual(safeMigrationDiagnostic(error), {
    operation: "staging_postgres_migrate",
    errorName: "Error",
    errorMessage: 'relation "zoom_class_mappings" does not exist at [redacted-url]',
    databaseCode: "42P01",
  });
});

test("staging migration runner fails safely before connecting when configuration is absent", () => {
  const result = spawnSync(process.execPath, ["scripts/migrate-postgres-staging.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, STAGING_DATABASE_URL: "" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /STAGING_DATABASE_URL is unavailable/);
  assert.doesNotMatch(result.stderr, /postgres(?:ql)?:\/\//i);
});

test("staging migration runner uses the established Drizzle history location", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../scripts/migrate-postgres-staging.mjs", import.meta.url), "utf8");
  assert.match(source, /migrationsSchema: "drizzle"/);
  assert.match(source, /migrationsTable: "__drizzle_migrations"/);
  assert.match(source, /migrationsFolder: "drizzle-postgres"/);
});
