import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { BASELINE_TAGS, baselineMigrationHistory, loadBaselinePlan } from "../scripts/baseline-staging-migration-history.mjs";

const expectedTimestamps = [1789107928425, 1789108192729, 1789227172392, 1790265600000, 1790352000000, 1790467200000];
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("baseline plan contains only the six approved historical journal migrations", async () => {
  const { plan } = await loadBaselinePlan();
  assert.deepEqual(plan.map(({ tag }) => tag), BASELINE_TAGS);
  assert.deepEqual(plan.map(({ createdAt }) => createdAt), expectedTimestamps);
  assert.equal(plan.some(({ tag }) => tag === "0011_zoom_class_imports"), false);
});

test("baseline hashes are SHA-256 digests of the exact migration SQL files", async () => {
  const { plan } = await loadBaselinePlan();
  for (const migration of plan) {
    const sql = await read(`drizzle-postgres/${migration.tag}.sql`);
    assert.equal(migration.hash, createHash("sha256").update(sql).digest("hex"));
  }
});

function mockClient({ existingRows = [], missingRelation = null, postcheckPlan = null } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, parameters) {
      calls.push({ sql, parameters });
      if (sql.includes("to_regclass('drizzle.__drizzle_migrations')")) return { rows: [{ history_table: "drizzle.__drizzle_migrations" }] };
      if (sql.startsWith("SELECT id, hash, created_at") && !calls.some((call) => call.sql.startsWith("INSERT INTO"))) return { rows: existingRows };
      if (sql.includes("to_regnamespace")) return { rows: [{ brightpath_schema: "brightpath" }] };
      if (sql.includes("unnest($1::text[])")) return { rows: parameters[0].map((requested_name) => ({ requested_name, relation: requested_name === missingRelation ? null : requested_name })) };
      if (sql.startsWith("SELECT id, hash, created_at")) return { rows: (postcheckPlan ?? []).map((migration, index) => ({ id: index + 1, hash: migration.hash, created_at: migration.createdAt })) };
      return { rows: [] };
    },
  };
}

test("baseline refuses non-empty history and rolls back without inserting", async () => {
  const client = mockClient({ existingRows: [{ id: 1, hash: "unexpected", created_at: 1 }] });
  await assert.rejects(baselineMigrationHistory(client), /not empty/);
  assert.equal(client.calls.some(({ sql }) => sql.startsWith("INSERT INTO")), false);
  assert.equal(client.calls.at(-1).sql, "ROLLBACK");
});

test("baseline verifies required historical relations and rolls back on a missing object", async () => {
  const client = mockClient({ missingRelation: "brightpath.system_recovery_points" });
  await assert.rejects(baselineMigrationHistory(client), /system_recovery_points/);
  assert.equal(client.calls.some(({ sql }) => sql.startsWith("INSERT INTO")), false);
  assert.equal(client.calls.at(-1).sql, "ROLLBACK");
});

test("baseline uses one transaction and mutates only the migration-history table", async () => {
  const baseline = await loadBaselinePlan();
  const client = mockClient({ postcheckPlan: baseline.plan });
  await baselineMigrationHistory(client, baseline);
  assert.equal(client.calls[0].sql, "BEGIN");
  assert.equal(client.calls.at(-1).sql, "COMMIT");
  const mutations = client.calls.filter(({ sql }) => /\b(?:INSERT|UPDATE|DELETE|CREATE|DROP|ALTER)\b/i.test(sql));
  assert.equal(mutations.length, 6);
  assert.ok(mutations.every(({ sql }) => /^INSERT INTO drizzle\.__drizzle_migrations/.test(sql)));
});

test("baseline tooling never prints its secret and workflow is manual, main-only, and staging-only", async () => {
  const [source, workflow] = await Promise.all([
    read("scripts/baseline-staging-migration-history.mjs"),
    read(".github/workflows/baseline-staging-migration-history.yml"),
  ]);
  assert.doesNotMatch(source, /console\.(?:log|table|error)\([^\n]*STAGING_DATABASE_URL/);
  assert.doesNotMatch(workflow, /db:migrate:staging/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /node-version: 22/);
  assert.match(workflow, /run: npm ci/);
});
