import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { compile } from "./support/route-runtime.mjs";
import * as security from "../lib/password-security.mjs";
import {
  ADMIN_USERNAME, ADMIN_RECOVERY_EMAIL, STAGING_PROJECT, stagingConnectionOptions, normalizeProvisioningUsername, validateProvisioningUsername,
  provisionMainAdmin, validatePassword, readSecret, readNewPassword, main, safeProvisioningError,
} from "../scripts/provision-main-admin.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = source => source.replace(/^import .*;\n/gm, "").replace(/^export \{[^\n]*\} from [^\n]*\n/gm, "").replace(/^export /gm, "");
const audience = compile(strip(read("lib/portal-audience.ts")), { AsyncLocalStorage }, "return {runWithPortalContext,currentPortalContext,currentPortalAudience,sessionAllowedForPortal,PORTAL_ACCOUNT_ROLE};");
const environment = {
  ENVIRONMENT: "staging", BRIGHTPATH_DATABASE: "postgres", STAGING_SUPABASE_PROJECT_REF: STAGING_PROJECT,
  STAGING_DATABASE_URL: `postgresql://postgres:synthetic-db-credential@db.${STAGING_PROJECT}.supabase.co/postgres`,
};
// Synthetic credentials and recovery address only; no real database is contacted.
const username = "admin", recoveryEmail = "second.admin@example.test";
const originalPassword = "Synthetic-original!23", password = "Synthetic-second!456";
const request = (body, cookie = "") => new Request("https://synthetic.invalid/api/auth/login", {
  method: "POST", headers: { cookie }, body: JSON.stringify(body),
});

test("Staging connection pin accepts direct/session-pooler URLs with certificate verification", () => {
  const direct = stagingConnectionOptions(environment);
  assert.equal(direct.database, "postgres");
  assert.equal(direct.ssl.rejectUnauthorized, true);
  const pooler = stagingConnectionOptions({ ...environment,
    STAGING_DATABASE_URL: `postgres://postgres.${STAGING_PROJECT}:synthetic@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full` });
  assert.equal(pooler.user, `postgres.${STAGING_PROJECT}`);
  assert.equal(pooler.port, 5432);
  assert.equal(ADMIN_USERNAME, "admin");
  assert.equal(validateProvisioningUsername(), "admin");
  assert.equal(validateProvisioningUsername(" Second Main Admin "), "Second Main Admin");
  for (const value of ["", " ", null, "a".repeat(321), "invalid\nname"]) assert.throws(() => validateProvisioningUsername(value), /ACCOUNT_INPUT_REJECTED/);
  assert.equal(normalizeProvisioningUsername(ADMIN_USERNAME), "ADMIN");
  assert.equal(ADMIN_RECOVERY_EMAIL, "onlinetuitionwangke@gmail.com");
});

test("missing/inconsistent environments, foreign projects, insecure TLS and transaction poolers fail closed", () => {
  for (const override of [
    { ENVIRONMENT: "production" }, { ENVIRONMENT: "test" }, { BRIGHTPATH_DATABASE: "d1" },
    { STAGING_SUPABASE_PROJECT_REF: "another-project" }, { STAGING_DATABASE_URL: undefined },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    ...["postgres://postgres:secret@127.0.0.1/postgres", `postgres://postgres:secret@db.${STAGING_PROJECT}.supabase.co/other`,
      `postgres://postgres:secret@db.${STAGING_PROJECT}.supabase.co:6543/postgres`,
      `postgres://postgres:secret@db.${STAGING_PROJECT}.supabase.co/postgres?sslmode=disable`,
      `postgres://postgres:secret@db.${STAGING_PROJECT}.supabase.co/postgres?options=-csearch_path=public`,
      "postgres://postgres.wrong:secret@aws-1-ap-southeast-1.pooler.supabase.com/postgres",
      `postgres://postgres@db.${STAGING_PROJECT}.supabase.co/postgres`,
      `postgres://postgres:%ZZ@db.${STAGING_PROJECT}.supabase.co/postgres`].map(STAGING_DATABASE_URL => ({ STAGING_DATABASE_URL })),
  ]) assert.throws(() => stagingConnectionOptions({ ...environment, ...override }), /REJECTED/);
});

test("username normalization matches real authentication for admin and other existing username formats", () => {
  const auth = compile(strip(read("lib/server-auth.ts")), { ...security, ...audience }, "return {normalizeUsername};");
  for (const value of [" admin ", "ADMIN", "AdMiN", "  Second.Admin@example.test ", "  First\t  Last  ", "lowercase"]) {
    assert.equal(normalizeProvisioningUsername(value), auth.normalizeUsername(value));
  }
  assert.equal(normalizeProvisioningUsername("  Second.Admin@example.test "), "SECOND.ADMIN@EXAMPLE.TEST");
});

test("six-character passwords need no character combination; empty, common weak and malformed passwords fail", async () => {
  for (const value of [undefined, "", "short", "      ", "123456", "654321", "Password", "Password123!", "p@ssword", "qwerty", "admin123", "letmein", "welcome", "abcabc", "a".repeat(30), username, "a".repeat(1025), "synthetic\npassword-long"]) assert.throws(() => validatePassword(value), /PASSWORD_POLICY_REJECTED/);
  for (const value of ["orchid", "ONLYUP", "482719", "@#$%&*", "abcdefghijklmnop", "four synthetic words together", "name@example.test", " space "]) {
    validatePassword(value);
    const secured = await security.hashPassword(value);
    assert.equal(await security.verifyPassword(value, secured.salt, secured.hash), true);
  }
  let count = 0;
  assert.equal(await readNewPassword(async () => { count++; return password; }), password);
  assert.equal(count, 2);
  const inputs = [password, "different-synthetic!456"];
  await assert.rejects(readNewPassword(async () => inputs.shift()), /CONFIRMATION_MISMATCH/);
});

test("hidden input does not echo secrets, restores terminal state and handles cancellation/EOF", async () => {
  for (const outcome of ["success", "cancel", "end", "error"]) {
    const input = new EventEmitter();
    const raw = [], output = [];
    Object.assign(input, { isTTY: true, isRaw: false, setRawMode: value => raw.push(value), resume() {}, pause() {} });
    const pending = readSecret("Password: ", input, { write: value => output.push(value) });
    input.emit("keypress", "synthetic-secret", {});
    if (outcome === "success") input.emit("keypress", "", { name: "return" });
    if (outcome === "cancel") input.emit("keypress", "", { ctrl: true, name: "c" });
    if (outcome === "end") input.emit("end");
    if (outcome === "error") input.emit("error", new Error("synthetic"));
    if (outcome === "success") assert.equal(await pending, "synthetic-secret");
    else await assert.rejects(pending, /CANCELLED/);
    assert.deepEqual(output, ["Password: ", "\n"]);
    assert.deepEqual(raw, [true, false]);
    assert.equal(input.listenerCount("keypress"), 0);
  }
  assert.throws(() => readSecret("", { isTTY: false }), /INTERACTIVE_TERMINAL/);
});

test("only explicit CLI execution can connect; imports/build/startup have no provisioning side effects", async () => {
  for (const args of [[], ["--password", "synthetic"], ["--execute", "extra"]]) await assert.rejects(main(args, {}), /EXPLICIT_EXECUTE/);
  await assert.rejects(main(["--execute"], {}), /CONFIGURATION_REJECTED/);
  await assert.rejects(main(["--execute"], { ...environment, STAGING_MAIN_ADMIN_USERNAME: " " }), /ACCOUNT_INPUT_REJECTED/);
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import pg from 'pg';
    pg.Client.prototype.connect = () => { throw Error('unexpected connection'); };
    await import('./scripts/provision-main-admin.mjs');
  `], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "");
  const tracked = spawnSync("git", ["ls-files", "app", "apps", "worker", "lib", "package.json", ".github/workflows"], { encoding: "utf8" }).stdout.trim().split("\n");
  for (const file of tracked.filter(file => /\.(m?[jt]sx?|json|ya?ml)$/.test(file))) assert.doesNotMatch(read(file), /provision-main-admin/, file);
});

describe("isolated PostgreSQL provisioning and existing authentication", () => {
  let pg, client, appDb, auth, login, original;
  const statements = [];
  const options = (overrides = {}) => ({ environment, username, recoveryEmail, password, ...overrides });
  before(async () => {
    pg = new PGlite();
    await pg.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role");
    // Existing account/recovery schema; intentionally no portal_audience migration.
    for (const file of readdirSync(new URL("../drizzle-postgres/", import.meta.url)).filter(file => /^000[0-2]_.*\.sql$/.test(file)).sort()) {
      await pg.exec(read(`drizzle-postgres/${file}`));
    }
    await pg.exec("ALTER TABLE brightpath.teachers ADD COLUMN zoom_scheduling_enabled integer DEFAULT 0; ALTER TABLE brightpath.teachers ADD COLUMN last_login_at timestamptz");
    // PGlite has no TLS socket: stub only that transport observation. All business
    // SQL, schema catalog checks, constraints, inserts, verification and rollback run
    // in PostgreSQL. No real pg.Client or outbound provider is used by these tests.
    client = { async query(sql, values) {
      statements.push(sql);
      const local = sql.replace("(SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid())", "true");
      const result = await pg.query(local, values);
      return { ...result, rowCount: result.affectedRows ?? result.rows.length };
    } };
    appDb = {
      prepare(sql) {
        let values = [];
        let index = 0;
        const text = sql.replace(/\?/g, () => `$${++index}`);
        return { bind(...args) { values = args; return this; },
          async first() { return (await pg.query(text, values)).rows[0] ?? null; },
          async run() { const result = await pg.query(text, values); return { meta: { changes: result.affectedRows } }; },
          async all() { return { results: (await pg.query(text, values)).rows }; },
        };
      },
      async batch(items) { return Promise.all(items.map(item => item.run())); },
    };
    auth = compile(strip(read("lib/server-auth.ts")), { env: {}, getDatabase: () => appDb, ...security, ...audience }, "return {getDb,getUser,requireUser,createSession,revokeCurrentSession,ensureInitialAdmin,normalizeUsername};");
    login = compile(strip(read("app/api/auth/login/route.ts")), { ...auth, ...security, ...audience }, "return POST;");
  });
  after(async () => pg?.close());
  beforeEach(async () => {
    await pg.exec("TRUNCATE brightpath.teachers, brightpath.accounts CASCADE; SET search_path TO brightpath, public");
    const secured = await security.hashPassword(originalPassword);
    await pg.query(`INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,recovery_email)
      VALUES ('original','HO SHAOLONG','HO SHAOLONG',$1,$2,'MAIN_ADMIN','original@example.test')`, [secured.hash, secured.salt]);
    await pg.exec("INSERT INTO teachers(id,english_name,email,status) VALUES ('teacher','Synthetic Teacher','teacher@example.test','ACTIVE')");
    await pg.query(`INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,teacher_id)
      VALUES ('teacher-account','Teacher','TEACHER',$1,$2,'TEACHER','teacher')`, [secured.hash, secured.salt]);
    await pg.exec("INSERT INTO auth_sessions(id,account_id,token_hash,session_version,expires_at) VALUES ('original-session','original','original-token-hash',1,'2099-01-01')");
    await pg.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id) VALUES ('old-audit','original','SYNTHETIC','ACCOUNT','original')");
    original = (await pg.query("SELECT * FROM accounts WHERE id='original'")).rows[0];
    statements.length = 0;
  });

  test("creates a second independent admin with a verifiable password and safe evidence; original data is untouched", async () => {
    const result = await provisionMainAdmin(client, options({ username: undefined, recoveryEmail: ` ${recoveryEmail.toUpperCase()} ` }));
    assert.equal(result.outcome, "ACCOUNT_CREATED");
    assert.match(result.accountId, /^[0-9a-f-]{36}$/);
    const created = (await pg.query("SELECT * FROM brightpath.accounts WHERE id=$1", [result.accountId])).rows[0];
    assert.equal(created.username, username);
    assert.equal(created.username_normalized, "ADMIN");
    assert.notEqual(created.username, created.recovery_email);
    assert.equal(created.role, "MAIN_ADMIN");
    assert.equal(created.status, "ACTIVE");
    assert.equal(created.teacher_id, null);
    assert.equal(created.recovery_email, recoveryEmail);
    assert.equal(created.session_version, 1);
    assert.equal(await security.verifyPassword(password, created.password_salt, created.password_hash), true);
    assert.notEqual(created.password_salt, original.password_salt);
    for (const secret of [password, created.password_hash, created.password_salt]) assert.equal(JSON.stringify(result).includes(secret), false);
    assert.deepEqual((await pg.query("SELECT * FROM brightpath.accounts WHERE id='original'")).rows[0], original);
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM brightpath.auth_sessions WHERE account_id='original'")).rows[0].n, 1);
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM brightpath.audit_logs")).rows[0].n, 1);
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM brightpath.teachers")).rows[0].n, 1);
    assert.ok(statements.findIndex(sql => sql.startsWith("LOCK TABLE")) < statements.findIndex(sql => sql.includes("WHERE username_normalized=$1")));
    assert.equal(statements.some(sql => /^(UPDATE|DELETE)/.test(sql)), false);
    const repeated = await provisionMainAdmin(client, options({ username: ` ${username} ` }));
    assert.equal(repeated.outcome, "ALREADY_EXISTS");
    assert.equal(repeated.accountId, created.id);
  });

  test("ADMIN collisions abort without overwriting, renaming or promoting any active/disabled account", async () => {
    for (const role of ["TEACHER", "MAIN_ADMIN"]) for (const status of ["ACTIVE", "DISABLED"]) {
      await pg.query("UPDATE brightpath.accounts SET username='admin',username_normalized='ADMIN',role=$1,status=$2 WHERE id='teacher-account'", [role, status]);
      const before = (await pg.query("SELECT * FROM brightpath.accounts ORDER BY id")).rows;
      const sessionsBefore = (await pg.query("SELECT * FROM brightpath.auth_sessions ORDER BY id")).rows;
      await assert.rejects(provisionMainAdmin(client, options()), /ACCOUNT_USERNAME_COLLISION/);
      assert.equal(statements.at(-1), "ROLLBACK");
      assert.deepEqual((await pg.query("SELECT * FROM brightpath.accounts ORDER BY id")).rows, before);
      assert.deepEqual((await pg.query("SELECT * FROM brightpath.auth_sessions ORDER BY id")).rows, sessionsBefore);
      assert.equal(statements.some(sql => /^(INSERT|UPDATE|DELETE)/.test(sql)), false);
    }
  });

  test("a configured username and six-character password use existing login; normalized collisions and renames abort safely", async () => {
    const selectedUsername = validateProvisioningUsername(" Second Main Admin ");
    const selectedPassword = "orchid";
    const created = await provisionMainAdmin(client, options({ username: selectedUsername, password: selectedPassword }));
    assert.equal(created.username, "Second Main Admin");
    assert.equal(created.recoveryEmail, recoveryEmail);
    await pg.exec("SET search_path TO brightpath, public");
    const response = await login(request({ username: " second   MAIN admin ", password: selectedPassword }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).user.id, created.accountId);
    const before = (await pg.query("SELECT * FROM brightpath.accounts ORDER BY id")).rows;
    await assert.rejects(provisionMainAdmin(client, options({ username: "second main admin" })), /ACCOUNT_USERNAME_COLLISION/);
    await assert.rejects(provisionMainAdmin(client, options({ username: "Another Admin" })), /ACCOUNT_RECOVERY_EMAIL_COLLISION/);
    assert.deepEqual((await pg.query("SELECT * FROM brightpath.accounts ORDER BY id")).rows, before);
    const repeated = await provisionMainAdmin(client, options({ username: selectedUsername, password: "unused" }));
    assert.equal(repeated.outcome, "ALREADY_EXISTS");
    assert.equal(repeated.accountId, created.accountId);
  });

  test("recovery email collisions are case/whitespace insensitive and include disabled accounts", async () => {
    await pg.query("UPDATE brightpath.accounts SET recovery_email=$1,status='DISABLED' WHERE id='teacher-account'", [` ${recoveryEmail.toUpperCase()} `]);
    await assert.rejects(provisionMainAdmin(client, options()), /ACCOUNT_RECOVERY_EMAIL_COLLISION/);
  });

  test("Teacher email collisions include disabled Teachers and prevent otherwise exact repeats", async () => {
    await provisionMainAdmin(client, options());
    await pg.query("UPDATE brightpath.teachers SET email=$1,status='DISABLED' WHERE id='teacher'", [` ${recoveryEmail.toUpperCase()} `]);
    await assert.rejects(provisionMainAdmin(client, options()), /TEACHER_EMAIL_COLLISION/);
  });

  test("exact repeat retains password, ID, session version and sessions without hashing a supplied replacement", async () => {
    const first = await provisionMainAdmin(client, options());
    await pg.query("UPDATE brightpath.accounts SET session_version=7 WHERE id=$1", [first.accountId]);
    await pg.query("INSERT INTO brightpath.auth_sessions(id,account_id,token_hash,session_version,expires_at) VALUES ('second-session',$1,'second-hash',7,'2099-01-01')", [first.accountId]);
    const snapshot = await pg.query("SELECT * FROM brightpath.accounts ORDER BY id");
    statements.length = 0;
    const repeat = await provisionMainAdmin(client, options({ password: "ignored" }));
    assert.equal(repeat.outcome, "ALREADY_EXISTS");
    assert.equal(repeat.accountId, first.accountId);
    assert.equal(repeat.sessionVersion, 7);
    assert.deepEqual((await pg.query("SELECT * FROM brightpath.accounts ORDER BY id")).rows, snapshot.rows);
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM brightpath.auth_sessions")).rows[0].n, 2);
    assert.equal(statements.some(sql => sql.startsWith("INSERT")), false);
  });

  test("changed status/recovery identity is a conflict rather than an implicit repair", async () => {
    const first = await provisionMainAdmin(client, options());
    await pg.query("UPDATE brightpath.accounts SET status='DISABLED' WHERE id=$1", [first.accountId]);
    await assert.rejects(provisionMainAdmin(client, options()), /COLLISION/);
    assert.equal((await pg.query("SELECT status FROM brightpath.accounts WHERE id=$1", [first.accountId])).rows[0].status, "DISABLED");
  });

  test("failed post-insert verification rolls back the inserted row and preserves original sessions", async () => {
    const failing = { async query(sql, values) {
      if (sql.includes("FROM brightpath.accounts WHERE id=$1")) throw new Error("synthetic verification failure");
      return client.query(sql, values);
    } };
    await assert.rejects(provisionMainAdmin(failing, options()), /synthetic verification failure/);
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM brightpath.accounts")).rows[0].n, 2);
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM brightpath.auth_sessions")).rows[0].n, 1);
  });

  test("database/transport/schema mismatch and missing original administrator abort before insert", async () => {
    for (const override of [{ database: "wrong" }, { username: "wrong" }, { tls: false }, { replica: true }, { accounts: null }]) {
      const wrong = { async query(sql, values) {
        const result = await client.query(sql, values);
        return sql.includes("current_database()") ? { rows: [{ ...result.rows[0], ...override }] } : result;
      } };
      await assert.rejects(provisionMainAdmin(wrong, options()), /DATABASE_IDENTITY_REJECTED/);
    }
    await pg.exec("ALTER TABLE brightpath.accounts RENAME COLUMN recovery_email TO unavailable_email");
    await assert.rejects(provisionMainAdmin(client, options()), /SCHEMA_REJECTED/);
    await pg.exec("ALTER TABLE brightpath.accounts RENAME COLUMN unavailable_email TO recovery_email; UPDATE brightpath.accounts SET status='DISABLED' WHERE id='original'");
    await assert.rejects(provisionMainAdmin(client, options()), /ORIGINAL_MAIN_ADMIN_NOT_VERIFIED/);
    assert.equal(statements.some(sql => sql.startsWith("INSERT")), false);
  });

  test("new password must differ from the original administrator's password", async () => {
    await assert.rejects(provisionMainAdmin(client, options({ password: originalPassword })), /PASSWORD_MUST_DIFFER/);
  });

  test("simultaneous operators under a simulated PostgreSQL transaction lock create exactly one account", async () => {
    // PGlite has one connection. Model transaction lock ownership for concurrent
    // clients; the real LOCK TABLE statement is still executed, not stubbed out.
    let tail = Promise.resolve();
    const connection = () => {
      let release;
      return { async query(sql, values) {
        if (sql.startsWith("BEGIN")) {
          const preceding = tail;
          tail = new Promise(resolve => { release = resolve; });
          await preceding;
        }
        try { return await client.query(sql, values); }
        finally { if (["COMMIT", "ROLLBACK"].includes(sql)) release(); }
      } };
    };
    const results = await Promise.all([provisionMainAdmin(connection(), options()), provisionMainAdmin(connection(), options())]);
    assert.deepEqual(results.map(result => result.outcome).sort(), ["ACCOUNT_CREATED", "ALREADY_EXISTS"]);
    assert.equal(results[0].accountId, results[1].accountId);
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM brightpath.accounts WHERE role='MAIN_ADMIN'")).rows[0].n, 2);
  });

  test("both admins use real username/password login, independent sessions and existing authorization; Teachers remain denied", async () => {
    const second = await provisionMainAdmin(client, options());
    await pg.exec("SET search_path TO brightpath, public");
    const cookies = [];
    for (const [name, secret, expectedId] of [["HO SHAOLONG", originalPassword, "original"], [` ${username.toLowerCase()} `, password, second.accountId]]) {
      const response = await login(request({ username: name, password: secret }));
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.user.role, "MAIN_ADMIN");
      assert.equal(body.user.id, expectedId);
      assert.equal(body.user.zoomSchedulingEnabled, true);
      const cookie = response.headers.get("set-cookie").split(";")[0];
      cookies.push(cookie);
      assert.equal((await auth.requireUser(request({}, cookie), "MAIN_ADMIN")).id, expectedId);
    }
    assert.notEqual(cookies[0], cookies[1]);
    assert.equal((await login(request({ username, password: "incorrect-synthetic" }))).status, 401);
    const teacherCookie = await auth.createSession({ id: "teacher-account", session_version: 1 });
    await assert.rejects(auth.requireUser(request({}, teacherCookie), "MAIN_ADMIN"), error => error.status === 403);
    const teacherView = compile(strip(read("app/api/auth/teacher-view/route.ts")), {
      ...auth, ...security,
      createTeacherViewCookie: compile(strip(read("lib/server-auth.ts")), { env: {}, getDatabase: () => appDb, ...security, ...audience }, "return createTeacherViewCookie;"),
      clearTeacherViewCookie: () => "",
    }, "return POST;");
    for (const cookie of cookies) assert.equal((await teacherView(request({ teacherId: "teacher" }, cookie))).status, 200);
    assert.equal((await teacherView(request({ teacherId: "teacher" }, teacherCookie))).status, 403);
    await auth.revokeCurrentSession(request({}, cookies[1]));
    assert.equal(await auth.getUser(request({}, cookies[1])), null);
    assert.equal((await auth.getUser(request({}, cookies[0]))).id, "original");
  });

  test("email recovery issues account-bound tokens and resetting second admin preserves original/Teacher sessions", async () => {
    const second = await provisionMainAdmin(client, options());
    await pg.exec("SET search_path TO brightpath, public");
    const originalCookie = await auth.createSession({ id: "original", session_version: 1 });
    const secondCookie = await auth.createSession({ id: second.accountId, session_version: 1 });
    const teacherCookie = await auth.createSession({ id: "teacher-account", session_version: 1 });
    const emails = [];
    const config = () => ({ baseUrl: new URL("https://synthetic.invalid") });
    const recovery = compile(strip(read("lib/account-recovery.ts")), {
      ...auth, ...security, getPasswordResetEnvironment: config,
      sendRecoveryEmail: async (...args) => { emails.push(args); return { providerStatus: 200, messageId: "synthetic" }; },
      RecoveryEmailProviderError: class extends Error {}, console: { info() {}, error() {} },
    }, "return requestAccountRecovery;");
    await recovery(recoveryEmail.toUpperCase(), "PASSWORD_RESET");
    await recovery("original@example.test", "PASSWORD_RESET");
    assert.equal(emails.length, 2);
    const secondToken = new URL(emails[0][1]).searchParams.get("token");
    assert.equal((await pg.query("SELECT account_id FROM password_reset_tokens WHERE token_hash=$1", [await security.sha256(secondToken)])).rows[0].account_id, second.accountId);
    assert.equal(emails[0][0], recoveryEmail);
    const reset = compile(strip(read("app/api/auth/reset-password/route.ts")), { ...auth, ...security, getPasswordResetEnvironment: config }, "return POST;");
    const response = await reset(request({ token: secondToken, password: "changed-synthetic-password!789" }));
    assert.equal(response.status, 200);
    assert.equal(await auth.getUser(request({}, secondCookie)), null);
    assert.equal((await auth.getUser(request({}, originalCookie))).id, "original");
    assert.equal((await auth.getUser(request({}, teacherCookie))).role, "TEACHER");
    assert.equal((await reset(request({ token: secondToken, password }))).status, 400);
    assert.equal((await pg.query("SELECT account_id FROM audit_logs WHERE action='EMAIL_PASSWORD_RESET'")).rows[0].account_id, second.accountId);
  });

  test("portal sessions retain Admin/Teacher audience restrictions and legacy compatibility", async () => {
    const second = await provisionMainAdmin(client, options());
    await pg.exec("SET search_path TO brightpath, public; ALTER TABLE auth_sessions ADD COLUMN portal_audience text NOT NULL DEFAULT 'LEGACY'");
    try {
      const cookie = await audience.runWithPortalContext({ audience: "ADMIN", allowLegacySessions: false }, () => auth.createSession({ id: second.accountId, session_version: 1 }));
      assert.equal((await auth.getUser(request({}, cookie))).id, second.accountId);
      assert.equal(await audience.runWithPortalContext({ audience: "TEACHER", allowLegacySessions: true }, () => auth.getUser(request({}, cookie))), null);
      assert.equal((await audience.runWithPortalContext({ audience: "ADMIN", allowLegacySessions: false }, () => auth.getUser(request({}, cookie)))).role, "MAIN_ADMIN");
      assert.equal((await audience.runWithPortalContext({ audience: "TEACHER", allowLegacySessions: false }, () => login(request({ username, password })))).status, 403);
      assert.equal((await audience.runWithPortalContext({ audience: "ADMIN", allowLegacySessions: false }, () => login(request({ username: "Teacher", password: originalPassword })))).status, 403);
    } finally { await pg.exec("ALTER TABLE auth_sessions DROP COLUMN portal_audience"); }
  });
});

test("raw database failures and connection details never enter operator error output", () => {
  const sensitive = "synthetic-password hash salt connection-string SQL-parameters";
  assert.equal(safeProvisioningError(new Error(sensitive)), "PROVISIONING_FAILED_OR_UNCONFIRMED");
});
