import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("staging migration inspection is read-only, rolls back, and never prints its secret", async () => {
  const source = await read("scripts/inspect-staging-migration-state.mjs");
  assert.match(source, /BEGIN TRANSACTION READ ONLY/);
  assert.match(source, /client\.query\("ROLLBACK"\)/);
  assert.doesNotMatch(source, /\b(?:INSERT|UPDATE|DELETE|CREATE|DROP|ALTER)\b/i);
  assert.doesNotMatch(source, /console\.(?:log|table|error)\([^\n]*STAGING_DATABASE_URL/);
});

test("manual staging inspection workflow is main-only and uses the staging environment", async () => {
  const workflow = await read(".github/workflows/inspect-staging-migration-state.yml");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /node-version: 22/);
  assert.match(workflow, /run: npm ci/);
  assert.match(workflow, /node scripts\/inspect-staging-migration-state\.mjs/);
});

test("inspection prints every required safe diagnostic section and query", async () => {
  const source = await read("scripts/inspect-staging-migration-state.mjs");
  for (const section of ["MIGRATION HISTORY TABLES", "MIGRATION HISTORY", "RELEVANT BRIGHTPATH TABLES", "SEARCH PATH"]) {
    assert.match(source, new RegExp(`=== ${section} ===`));
  }
  assert.match(source, /WHERE table_name = '__drizzle_migrations'/);
  assert.match(source, /SELECT id, hash, created_at/);
  assert.match(source, /current_setting\('search_path'\)/);
  for (const table of ["accounts", "classes", "google_calendar_oauth_states", "teacher_calendar_connections", "lesson_calendar_links", "system_recovery_points", "zoom_class_mappings"]) {
    assert.match(source, new RegExp(`to_regclass\\('brightpath\\.${table}'\\)`));
  }
});
