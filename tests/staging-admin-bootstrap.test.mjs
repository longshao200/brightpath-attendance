import assert from "node:assert/strict";
import test from "node:test";
import {
  assertStagingBootstrapEnvironment,
  bootstrapMainAdmin,
  readBootstrapCredentials,
  redactBootstrapError,
} from "../scripts/bootstrap-staging-admin.mjs";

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

test("non-interactive credentials come from the environment without prompting", async () => {
  let prompts = 0;
  const credentials = await readBootstrapCredentials(
    {
      STAGING_MAIN_ADMIN_PASSWORD: "secret-password",
      STAGING_MAIN_ADMIN_RECOVERY_EMAIL: " Admin@Example.com ",
    },
    {
      readVisible: async () => { prompts += 1; },
      readSecret: async () => { prompts += 1; },
    },
  );
  assert.deepEqual(credentials, { password: "secret-password", recoveryEmail: "admin@example.com" });
  assert.equal(prompts, 0);
});

test("interactive mode uses the visible email and two hidden password prompts", async () => {
  const visiblePrompts = [];
  const secretPrompts = [];
  const credentials = await readBootstrapCredentials({}, {
    readVisible: async (prompt) => { visiblePrompts.push(prompt); return "Admin@Example.com"; },
    readSecret: async (prompt) => { secretPrompts.push(prompt); return "secret-password"; },
  });
  assert.deepEqual(credentials, { password: "secret-password", recoveryEmail: "admin@example.com" });
  assert.deepEqual(visiblePrompts, ["Main Admin recovery email: "]);
  assert.deepEqual(secretPrompts, ["Main Admin password (input hidden): ", "Confirm password (input hidden): "]);
});

test("readline uses the promise interface while hidden input retains keypress support", async () => {
  const source = await import("node:fs/promises").then(({ readFile }) => readFile(new URL("../scripts/bootstrap-staging-admin.mjs", import.meta.url), "utf8"));
  assert.match(source, /import \{ emitKeypressEvents \} from "node:readline"/);
  assert.match(source, /import \{ createInterface \} from "node:readline\/promises"/);
  assert.match(source, /input\.question\(prompt\)\.finally/);
});

test("reported failures redact every credential", () => {
  const environment = {
    STAGING_DATABASE_URL: "postgres://secret-host/database",
    STAGING_MAIN_ADMIN_PASSWORD: "secret-password",
    STAGING_MAIN_ADMIN_RECOVERY_EMAIL: "admin@example.com",
  };
  const message = redactBootstrapError(new Error(Object.values(environment).join(" ")), environment);
  for (const secret of Object.values(environment)) assert.doesNotMatch(message, new RegExp(secret.replaceAll("/", "\\/")));
  assert.equal(message, "[REDACTED] [REDACTED] [REDACTED]");
});
