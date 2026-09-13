import assert from "node:assert/strict";
import test from "node:test";
import { assertStagingBootstrapEnvironment, bootstrapMainAdmin, nonInteractiveCredentials } from "../scripts/bootstrap-staging-admin.mjs";

test("bootstrap rejects production and non-PostgreSQL environments", () => {
  assert.throws(
    () => assertStagingBootstrapEnvironment({ ENVIRONMENT: "production", BRIGHTPATH_DATABASE: "postgres", STAGING_DATABASE_URL: "postgres://unused" }),
    /restricted to the staging PostgreSQL environment/,
  );
  assert.throws(
    () => assertStagingBootstrapEnvironment({ ENVIRONMENT: "staging", BRIGHTPATH_DATABASE: "d1", STAGING_DATABASE_URL: "postgres://unused" }),
    /restricted to the staging PostgreSQL environment/,
  );
});

test("non-interactive bootstrap reads credentials without adding them to command arguments", () => {
  assert.deepEqual(nonInteractiveCredentials({
    STAGING_MAIN_ADMIN_RECOVERY_EMAIL: " Admin@Example.com ",
    STAGING_MAIN_ADMIN_PASSWORD: "secret-value",
  }), {
    recoveryEmail: "admin@example.com",
    password: "secret-value",
    confirmation: "secret-value",
  });
  assert.throws(() => nonInteractiveCredentials({}), /credentials are not configured/);
});

test("bootstrap does not hash or insert when a Main Admin already exists", async () => {
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes("SELECT id FROM accounts")) return { rowCount: 1, rows: [{ id: "existing" }] };
      return { rowCount: 0, rows: [] };
    },
  };
  const result = await bootstrapMainAdmin(client, { password: "not-used", recoveryEmail: "admin@example.com" });
  assert.deepEqual(result, { created: false });
  assert.equal(queries.some((sql) => sql.includes("INSERT INTO accounts")), false);
  assert.deepEqual(queries.slice(-1), ["COMMIT"]);
});

test("bootstrap serializes creation and stores only the derived password values", async () => {
  const queries = [];
  const client = {
    async query(sql, values) {
      queries.push({ sql, values });
      return { rowCount: sql.includes("SELECT id FROM accounts") ? 0 : 1, rows: [] };
    },
  };
  const password = "temporary-test-password";
  const result = await bootstrapMainAdmin(client, { password, recoveryEmail: "admin@example.com" });
  const insertion = queries.find(({ sql }) => sql.includes("INSERT INTO accounts"));
  assert.deepEqual(result, { created: true });
  assert.ok(queries.some(({ sql }) => sql.includes("pg_advisory_xact_lock")));
  assert.ok(insertion);
  assert.equal(insertion.values.includes(password), false);
  assert.equal(insertion.values[1], "HO SHAOLONG");
  assert.equal(insertion.values[5], "admin@example.com");
});
