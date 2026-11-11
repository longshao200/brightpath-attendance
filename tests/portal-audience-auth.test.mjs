// Phase 3B-2A portal audience: main-suite checks of the decision rule, the schema and
// migrations, and the legacy-compatibility guarantees. The end-to-end local proof
// (Shared API + legacy Worker on PostgreSQL) is `npm run test:shared-api`.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { compile } from "./support/route-runtime.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source) => source.replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const audience = compile(strip(read("lib/portal-audience.ts")), { AsyncLocalStorage }, "return {runWithPortalContext,currentPortalContext,currentPortalAudience,sessionAllowedForPortal,PORTAL_ACCOUNT_ROLE};");

test("decision rule: audience must match (or LEGACY with the flag) AND the account role must be the portal's", () => {
  const teacher = (allowLegacySessions) => ({ audience: "TEACHER", allowLegacySessions });
  const admin = (allowLegacySessions) => ({ audience: "ADMIN", allowLegacySessions });
  const table = [
    [teacher(false), "TEACHER", "TEACHER", true], [teacher(false), "ADMIN", "MAIN_ADMIN", false], [teacher(false), "LEGACY", "TEACHER", false],
    [teacher(true), "LEGACY", "TEACHER", true], [teacher(true), "LEGACY", "MAIN_ADMIN", false], [teacher(true), "TEACHER", "MAIN_ADMIN", false],
    [admin(false), "ADMIN", "MAIN_ADMIN", true], [admin(false), "TEACHER", "TEACHER", false], [admin(false), "LEGACY", "MAIN_ADMIN", false],
    [admin(true), "LEGACY", "MAIN_ADMIN", true], [admin(true), "LEGACY", "TEACHER", false], [admin(true), "ADMIN", "TEACHER", false],
    [teacher(true), undefined, "TEACHER", false], [admin(true), "PUBLIC", "MAIN_ADMIN", false], [teacher(true), "teacher", "TEACHER", false],
  ];
  for (const [context, sessionAudience, role, expected] of table) assert.equal(audience.sessionAllowedForPortal(context, sessionAudience, role), expected, JSON.stringify([context, sessionAudience, role]));
  assert.deepEqual({ ...audience.PORTAL_ACCOUNT_ROLE }, { TEACHER: "TEACHER", ADMIN: "MAIN_ADMIN" });
});

test("portal context exists only inside runWithPortalContext and cannot be mutated by callers", async () => {
  assert.equal(audience.currentPortalContext(), null, "legacy Worker: no context");
  await audience.runWithPortalContext({ audience: "ADMIN", allowLegacySessions: false }, async () => {
    await Promise.resolve();
    assert.equal(audience.currentPortalAudience(), "ADMIN");
    assert.throws(() => { audience.currentPortalContext().audience = "TEACHER"; }, TypeError);
  });
  assert.equal(audience.currentPortalContext(), null);
});

test("legacy Worker path is byte-for-byte the previous SQL; portal path adds only portal_audience", () => {
  const auth = read("lib/server-auth.ts");
  assert.match(auth, /\} else \{\n    \/\/ Legacy Worker: unchanged statement; the column default records LEGACY\.\n    await getDb\(\)\.prepare\(\n      "INSERT INTO auth_sessions \(id, account_id, token_hash, session_version, expires_at\) VALUES \(\?, \?, \?, \?, \?\)",/);
  assert.match(auth, /"INSERT INTO auth_sessions \(id, account_id, token_hash, session_version, expires_at, portal_audience\) VALUES \(\?, \?, \?, \?, \?, \?\)",\n    \)\.bind\(crypto\.randomUUID\(\), account\.id, tokenHash, account\.session_version, expires\.toISOString\(\), portal\.audience\)/);
  assert.match(auth, /t\.zoom_scheduling_enabled\$\{portal \? ", s\.portal_audience" : ""\}\n     FROM auth_sessions s JOIN accounts a ON a\.id = s\.account_id/);
  assert.match(auth, /if \(portal && !sessionAllowedForPortal\(portal, row\.portal_audience, row\.role\)\) return null;/);
  // Revocation paths stay audience-independent (delete by account or by exact token).
  assert.match(auth, /DELETE FROM auth_sessions WHERE token_hash = \?/);
  for (const file of ["app/api/auth/reset-password/route.ts", "app/api/auth/account-recovery/route.ts", "app/api/auth/reset-teacher/route.ts", "app/api/auth/recover-admin/route.ts"]) assert.match(read(file), /DELETE FROM auth_sessions WHERE account_id/, file);
  assert.doesNotMatch(read("app/api/app/route.ts"), /portal_audience|currentPortal/, "/api/app business logic untouched");
});

test("login: the portal role check runs after password verification and before any write or session", () => {
  const login = read("app/api/auth/login/route.ts");
  const check = login.indexOf("if (portal && account.role !== PORTAL_ACCOUNT_ROLE[portal]) return Response.json({ error: \"This account cannot sign in to this portal.\" }, { status: 403 });");
  assert.ok(check > login.indexOf("if (!valid) return Response.json({ error: \"Incorrect username or password.\" }, { status: 401 });"));
  assert.ok(check > 0 && check < login.indexOf("await getDb().batch(") && check < login.indexOf("createSession("));
});

test("migrations: additive LEGACY default + CHECK in both dialects, journalled, mirrored in both Drizzle schemas", () => {
  const sqlite = read("drizzle/0028_auth_session_portal_audience.sql");
  const postgres = read("drizzle-postgres/0033_auth_session_portal_audience.sql");
  assert.match(sqlite, /ALTER TABLE `auth_sessions` ADD COLUMN `portal_audience` text DEFAULT 'LEGACY' NOT NULL CHECK \(`portal_audience` IN \('LEGACY', 'TEACHER', 'ADMIN'\)\);/);
  assert.match(postgres, /ALTER TABLE brightpath\.auth_sessions ADD COLUMN portal_audience text DEFAULT 'LEGACY' NOT NULL;/);
  assert.match(postgres, /ADD CONSTRAINT auth_sessions_portal_audience_check CHECK \(portal_audience IN \('LEGACY', 'TEACHER', 'ADMIN'\)\);/);
  for (const sql of [sqlite, postgres]) assert.doesNotMatch(sql, /DROP|RENAME|UPDATE |DELETE /i, "additive only");
  for (const [journal, tag] of [["drizzle/meta/_journal.json", "0028_auth_session_portal_audience"], ["drizzle-postgres/meta/_journal.json", "0033_auth_session_portal_audience"]]) {
    const entries = JSON.parse(read(journal)).entries;
    assert.equal(entries.at(-1).tag, tag);
    assert.equal(entries.at(-1).idx, entries.at(-2).idx + 1);
    assert.ok(entries.at(-1).when > entries.at(-2).when);
  }
  for (const schema of ["db/schema.ts", "db/schema.postgres.ts"]) {
    const source = read(schema);
    assert.match(source, /portalAudience: text\("portal_audience"\)\.notNull\(\)\.default\("LEGACY"\),/, schema);
    assert.match(source, /check\("auth_sessions_portal_audience_check", sql`\$\{table\.portalAudience\} IN \('LEGACY', 'TEACHER', 'ADMIN'\)`\)/, schema);
  }
});
