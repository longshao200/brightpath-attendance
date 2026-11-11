// Phase 3B-2A portal audience: server-side session isolation between the Teacher and
// Admin portals of the Shared API Worker, with the legacy Worker unchanged.
// Local only: throwaway PostgreSQL (schema incl. 0033_auth_session_portal_audience),
// Miniflare/workerd, dummy fixtures, outbound network blocked. Run: `npm run test:shared-api`.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createHash } from "node:crypto";
import { cookieFor, HOSTS, IDS, PASSWORD, postgresAvailable, requester, startPostgres, startTopology } from "./harness.mjs";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const hex = (seed) => sha256(`audience-${seed}`);
const future = "2099-01-01T00:00:00.000Z", past = "2000-01-01T00:00:00.000Z";
const API_DB = "fixture_api", LEGACY_DB = "fixture_legacy";
// Staging-like DUMMY settings so the real reset/recovery routes run their database
// paths locally. Nothing can be sent: outbound network is blocked by the harness.
// Dummy Google settings let /api/google-calendar/connect reach its Teacher check (it loads
// configuration before authorizing); connect only builds a redirect URL, no network call.
const EXTRA_ENV = { RESEND_API_KEY: "dummy-not-a-key", PASSWORD_RESET_FROM_EMAIL: "noreply@example.invalid", APP_BASE_URL: "https://teacher.portal.invalid",
  GOOGLE_CLIENT_ID: "dummy-client.apps.googleusercontent.invalid", GOOGLE_CLIENT_SECRET: "dummy-not-a-secret", GOOGLE_CALENDAR_REDIRECT_URI: "https://teacher.portal.invalid/api/google-calendar/callback" };

describe("portal audience separation", { skip: postgresAvailable() ? false : "BLOCKED: local PostgreSQL 16 server binaries unavailable" }, () => {
  let pg, topo, send;
  const sessions = {};
  /** Insert a session row directly (both databases) and return its cookie. */
  function session(name, accountId, audience, { expires = future, version = 1, dbs = [API_DB, LEGACY_DB] } = {}) {
    const token = hex(name);
    for (const db of dbs) pg.query(db, `INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at${audience ? ", portal_audience" : ""}) VALUES ('aud-${name}', '${accountId}', '${sha256(token)}', ${version}, '${expires}'${audience ? `, '${audience}'` : ""})`);
    sessions[name] = { token, cookie: cookieFor.session(token) };
    return sessions[name].cookie;
  }
  const rows = (db, sql) => pg.query(db, sql).split("\n").filter(Boolean);
  const call = (host, path, init = {}) => send(host, path, { ...init, headers: { ...(init.method && init.method !== "GET" ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) } });
  const status = async (host, path, cookies, init = {}) => (await call(host, path, { cookies, ...init })).status;
  const body = async (host, path, cookies, init = {}) => { const r = await call(host, path, { cookies, ...init }); return { status: r.status, json: await r.json().catch(() => null), setCookie: r.headers.getSetCookie() }; };

  before(async () => {
    pg = await startPostgres();
    try { topo = await startTopology(pg, { legacyFlag: true, extraEnv: { ...EXTRA_ENV, ENVIRONMENT: "staging" } }); } catch (error) { pg.stop(); pg = null; throw error; }
    send = requester(topo.mf);
    // A PENDING_ACTIVATION Teacher with an account (existing login rule: allowed).
    for (const db of [API_DB, LEGACY_DB]) {
      pg.query(db, "INSERT INTO teachers (id, english_name, email, status) VALUES ('fx-teacher-pending', 'Fixture Pending', 'pending@example.invalid', 'PENDING_ACTIVATION')");
      pg.query(db, "INSERT INTO accounts (id, username, username_normalized, password_hash, password_salt, role, status, teacher_id, session_version) SELECT 'fx-account-pending', 'Fixture Pending', 'FIXTURE PENDING', password_hash, password_salt, 'TEACHER', 'ACTIVE', 'fx-teacher-pending', 1 FROM accounts WHERE id='fx-account-t1'");
    }
    session("teacher", "fx-account-t1", "TEACHER");
    session("admin", "fx-admin", "ADMIN");
    session("teacherLegacy", "fx-account-t1", null); // column omitted -> default LEGACY
    session("adminLegacy", "fx-admin", null);
    session("teacherExpired", "fx-account-t1", "TEACHER", { expires: past });
    session("adminExpired", "fx-admin", "ADMIN", { expires: past });
    session("teacherRevoked", "fx-account-t1", "TEACHER");
    session("adminRevoked", "fx-admin", "ADMIN");
    for (const db of [API_DB, LEGACY_DB]) pg.query(db, `DELETE FROM auth_sessions WHERE id IN ('aud-teacherRevoked','aud-adminRevoked')`);
    session("disabledAdmin", "fx-account-disabled", "ADMIN");
    session("staleVersion", "fx-account-t1", "TEACHER", { version: 0 + 2 }); // account is at version 1
  });
  after(async () => { await topo?.dispose(); pg?.stop(); });

  test("schema: column default LEGACY, CHECK constraint, legacy-style INSERT gets LEGACY", () => {
    assert.deepEqual(rows(API_DB, "SELECT column_default || ' ' || is_nullable FROM information_schema.columns WHERE table_schema='brightpath' AND table_name='auth_sessions' AND column_name='portal_audience'"), ["'LEGACY'::text NO"]);
    assert.deepEqual(rows(API_DB, "SELECT portal_audience FROM auth_sessions WHERE id='aud-teacherLegacy'"), ["LEGACY"]);
    assert.throws(() => pg.query(API_DB, "INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at, portal_audience) VALUES ('bad','fx-admin','x',1,'2099-01-01','PUBLIC')"), /auth_sessions_portal_audience_check/);
  });

  test("session matrix — transition flag OFF (default Shared API)", async () => {
    const matrix = {
      teacher: [200, 401], admin: [401, 200], teacherLegacy: [401, 401], adminLegacy: [401, 401],
      teacherExpired: [401, 401], adminExpired: [401, 401], teacherRevoked: [401, 401], adminRevoked: [401, 401],
      disabledAdmin: [401, 401], staleVersion: [401, 401],
    };
    const observed = {};
    for (const [name, expected] of Object.entries(matrix)) {
      observed[name] = [await status(HOSTS.teacher, "/api/auth/me", [sessions[name].cookie]), await status(HOSTS.admin, "/api/auth/me", [sessions[name].cookie])];
      assert.deepEqual(observed[name], expected, name);
    }
    assert.deepEqual([await status(HOSTS.teacher, "/api/auth/me", []), await status(HOSTS.admin, "/api/auth/me", [])], [401, 401], "no session");
  });

  test("audience mismatch on a protected route returns the existing generic 401 and nothing else", async () => {
    for (const [host, cookie] of [[HOSTS.teacher, sessions.admin.cookie], [HOSTS.admin, sessions.teacher.cookie], [HOSTS.teacher, sessions.teacherLegacy.cookie]]) {
      const r = await body(host, "/api/app", [cookie]);
      assert.deepEqual([r.status, r.json], [401, { error: "Please sign in." }], host);
      assert.deepEqual(r.setCookie, []);
    }
    const me = await body(HOSTS.admin, "/api/auth/me", [sessions.teacher.cookie]);
    assert.deepEqual([me.status, me.json], [401, { user: null }], "/api/auth/me keeps its existing signed-out contract");
  });

  test("session matrix — transition flag ON: LEGACY accepted only for the portal's own role", async () => {
    const cases = { teacher: [200, 401], admin: [401, 200], teacherLegacy: [200, 401], adminLegacy: [401, 200], teacherExpired: [401, 401], teacherRevoked: [401, 401], disabledAdmin: [401, 401] };
    for (const [name, expected] of Object.entries(cases)) {
      assert.deepEqual([await status(HOSTS.teacherFlag, "/api/auth/me", [sessions[name].cookie]), await status(HOSTS.adminFlag, "/api/auth/me", [sessions[name].cookie])], expected, name);
    }
  });

  test("legacy Worker is unchanged: it accepts LEGACY, TEACHER and ADMIN sessions and still rejects expired/revoked/disabled", async () => {
    for (const name of ["teacherLegacy", "adminLegacy", "teacher", "admin"]) assert.equal(await status(HOSTS.legacy, "/api/auth/me", [sessions[name].cookie]), 200, name);
    for (const name of ["teacherExpired", "teacherRevoked", "disabledAdmin", "staleVersion"]) assert.equal(await status(HOSTS.legacy, "/api/auth/me", [sessions[name].cookie]), 401, name);
  });

  test("portal login rules: correct audience on success; 403 with no session and no writes on the wrong portal", async () => {
    const count = (db, account) => Number(rows(db, `SELECT COUNT(*) FROM auth_sessions WHERE account_id='${account}'`)[0]);
    const lastLogin = (db) => rows(db, "SELECT COALESCE(last_login_at::text,'null') FROM teachers WHERE id='fx-teacher-2'")[0];
    const login = (host, username, password = PASSWORD) => body(host, "/api/auth/login", [], { method: "POST", body: { username, password } });

    const beforeT2 = count(API_DB, "fx-account-t2"), beforeLogin = lastLogin(API_DB);
    const teacherOnAdmin = await login(HOSTS.admin, "Fixture Teacher Two");
    assert.deepEqual([teacherOnAdmin.status, teacherOnAdmin.json, teacherOnAdmin.setCookie], [403, { error: "This account cannot sign in to this portal." }, []]);
    assert.equal(count(API_DB, "fx-account-t2"), beforeT2, "no session row");
    assert.equal(lastLogin(API_DB), beforeLogin, "no Teacher login side effects");

    const beforeAdmin = count(API_DB, "fx-admin");
    const adminOnTeacher = await login(HOSTS.teacher, "Fixture Admin");
    assert.deepEqual([adminOnTeacher.status, adminOnTeacher.setCookie], [403, []]);
    assert.equal(count(API_DB, "fx-admin"), beforeAdmin);

    const badPassword = await login(HOSTS.admin, "Fixture Teacher Two", "wrong");
    assert.deepEqual([badPassword.status, badPassword.json], [401, { error: "Incorrect username or password." }], "password check still comes first");

    const teacherOk = await login(HOSTS.teacher, "Fixture Teacher Two");
    const adminOk = await login(HOSTS.admin, "Fixture Admin");
    const pendingOk = await login(HOSTS.teacher, "Fixture Pending");
    const legacyOk = await login(HOSTS.legacy, "Fixture Teacher Two");
    for (const [label, r] of Object.entries({ teacherOk, adminOk, pendingOk, legacyOk })) {
      assert.equal(r.status, 200, label);
      assert.match(r.setCookie[0], /^brightpath_session=[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=1209600$/, label);
      assert.doesNotMatch(r.setCookie[0], /Domain=/i, label);
    }
    const audienceOf = (db, r) => rows(db, `SELECT portal_audience FROM auth_sessions WHERE token_hash='${sha256(r.setCookie[0].split(";")[0].split("=")[1])}'`)[0];
    assert.equal(audienceOf(API_DB, teacherOk), "TEACHER");
    assert.equal(audienceOf(API_DB, adminOk), "ADMIN");
    assert.equal(audienceOf(API_DB, pendingOk), "TEACHER");
    assert.equal(audienceOf(LEGACY_DB, legacyOk), "LEGACY");
    assert.deepEqual(rows(API_DB, "SELECT status FROM teachers WHERE id='fx-teacher-pending'"), ["ACTIVE"], "existing PENDING_ACTIVATION login behaviour preserved");
    assert.equal(teacherOk.json.user.role, "TEACHER");
    assert.equal(adminOk.json.user.actorRole, "MAIN_ADMIN");
    // The new sessions work on their own portal only.
    assert.equal(await status(HOSTS.teacher, "/api/auth/me", [teacherOk.setCookie[0].split(";")[0]]), 200);
    assert.equal(await status(HOSTS.admin, "/api/auth/me", [teacherOk.setCookie[0].split(";")[0]]), 401);
    assert.equal(await status(HOSTS.admin, "/api/auth/me", [adminOk.setCookie[0].split(";")[0]]), 200);
    assert.equal(await status(HOSTS.teacher, "/api/auth/me", [adminOk.setCookie[0].split(";")[0]]), 401);
  });

  test("logout revokes exactly the current session", async () => {
    const a = session("logoutA", "fx-account-t1", "TEACHER"), b = session("logoutB", "fx-account-t1", "TEACHER");
    const out = await body(HOSTS.teacher, "/api/auth/logout", [a], { method: "POST", body: {} });
    assert.equal(out.status, 200);
    assert.match(out.setCookie[0], /^brightpath_session=; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0$/);
    assert.equal(await status(HOSTS.teacher, "/api/auth/me", [a]), 401);
    assert.equal(await status(HOSTS.teacher, "/api/auth/me", [b]), 200);
  });

  test("password reset, account recovery and Teacher removal revoke every audience of the account", async () => {
    // reset-password (email token flow) for Teacher Two: TEACHER + LEGACY + ADMIN-labelled rows all go.
    const t2 = ["LEGACY", "TEACHER"].map((aud, i) => session(`t2-${i}`, "fx-account-t2", aud === "LEGACY" ? null : aud, { dbs: [API_DB] }));
    pg.query(API_DB, `INSERT INTO password_reset_tokens (id, account_id, token_hash, expires_at) VALUES ('prt-1', 'fx-account-t2', '${sha256("password.reset-token-1")}', '${future}')`);
    const reset = await body(HOSTS.teacher, "/api/auth/reset-password", [], { method: "POST", body: { token: "password.reset-token-1", password: "new-password-1" } });
    assert.deepEqual([reset.status, reset.json?.ok], [200, true]);
    assert.deepEqual(rows(API_DB, "SELECT COUNT(*) FROM auth_sessions WHERE account_id='fx-account-t2'"), ["0"]);
    for (const cookie of t2) assert.equal(await status(HOSTS.teacher, "/api/auth/me", [cookie]), 401);

    // account-recovery reset for the Main Admin (recovery_email fixture): ADMIN + LEGACY rows all go.
    const adminCookies = [session("adm-a", "fx-admin", "ADMIN", { dbs: [API_DB] }), session("adm-b", "fx-admin", null, { dbs: [API_DB] })];
    pg.query(API_DB, `INSERT INTO password_reset_tokens (id, account_id, token_hash, expires_at) VALUES ('prt-2', 'fx-admin', '${sha256("account.recovery-token-2")}', '${future}')`);
    const recovery = await body(HOSTS.admin, "/api/auth/account-recovery", [], { method: "POST", body: { action: "reset", purpose: "ACCOUNT_RECOVERY", token: "account.recovery-token-2", password: "new-password-2" } });
    assert.deepEqual([recovery.status, recovery.json?.ok], [200, true]);
    assert.deepEqual(rows(API_DB, "SELECT COUNT(*) FROM auth_sessions WHERE account_id='fx-admin'"), ["0"]);
    for (const cookie of adminCookies) assert.equal(await status(HOSTS.admin, "/api/auth/me", [cookie]), 401);

    // Teacher removal by a (new) ADMIN session revokes Teacher One's TEACHER + LEGACY sessions.
    const admin = session("remover", "fx-admin", "ADMIN", { dbs: [API_DB], version: 2 }); // recovery bumped session_version to 2
    const teacherCookies = [session("t1-a", "fx-account-t1", "TEACHER", { dbs: [API_DB] }), session("t1-b", "fx-account-t1", null, { dbs: [API_DB] })];
    const removal = await body(HOSTS.admin, "/api/app", [admin], { method: "POST", body: { action: "remove_teacher", teacherId: IDS.teacherOne, confirmed: true } });
    assert.deepEqual([removal.status, removal.json?.teacherRemoved], [200, true]);
    assert.deepEqual(rows(API_DB, "SELECT COUNT(*) FROM auth_sessions WHERE account_id='fx-account-t1'"), ["0"]);
    for (const cookie of teacherCookies) assert.equal(await status(HOSTS.teacher, "/api/auth/me", [cookie]), 401);
  });

  test("direct API requests and forged portal identity headers cannot cross audiences", async () => {
    const direct = await body(HOSTS.apiDirect, "/api/auth/me", [sessions.admin.cookie]);
    assert.deepEqual([direct.status, direct.json], [404, { error: "Not found." }]);
    const admin = session("forge-admin", "fx-admin", "ADMIN", { dbs: [API_DB], version: 2 });
    for (const headers of [{ "x-brightpath-portal": "ADMIN" }, { "X-BrightPath-Audience": "ADMIN", "x-brightpath-role": "MAIN_ADMIN", "x-brightpath-actor": "MAIN_ADMIN" }]) {
      const r = await call(HOSTS.teacher, "/api/auth/me", { cookies: [admin], headers });
      assert.equal(r.status, 401);
      assert.equal(r.headers.get("x-shared-api-portal"), "TEACHER");
    }
  });

  test("Teacher View: ADMIN session only, signed against the admin token; enter, switch, return, expiry, invalid signature; no Google OAuth", async () => {
    pg.query(API_DB, "UPDATE teachers SET status='ACTIVE' WHERE id='fx-teacher-1'"); // restored after the removal test
    const token = hex("tv-admin");
    pg.query(API_DB, `INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at, portal_audience) VALUES ('aud-tv', 'fx-admin', '${sha256(token)}', 2, '${future}', 'ADMIN')`);
    const adminCookie = cookieFor.session(token);
    const me = async (host, cookies) => (await body(host, "/api/auth/me", cookies)).json?.user ?? null;

    const enter = await body(HOSTS.admin, "/api/auth/teacher-view", [adminCookie], { method: "POST", body: { teacherId: IDS.teacherOne } });
    assert.equal(enter.status, 200);
    const viewCookie = enter.setCookie[0].split(";")[0];
    assert.match(enter.setCookie[0], /^brightpath_teacher_view=fx-teacher-1\.[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=1209600$/);
    assert.equal(viewCookie, cookieFor.teacherView(token, IDS.teacherOne), "signed against the Main Admin session token");
    const viewing = await me(HOSTS.admin, [adminCookie, viewCookie]);
    assert.deepEqual([viewing.role, viewing.actorRole, viewing.viewingAsTeacher?.id, viewing.teacherId], ["TEACHER", "MAIN_ADMIN", IDS.teacherOne, IDS.teacherOne]);

    // Switching: the existing rule forbids entering while viewing; return, then enter another Teacher.
    assert.equal((await body(HOSTS.admin, "/api/auth/teacher-view", [adminCookie, viewCookie], { method: "POST", body: { teacherId: IDS.teacherTwo } })).status, 403);
    const exit = await body(HOSTS.admin, "/api/auth/teacher-view", [adminCookie, viewCookie], { method: "DELETE" });
    assert.match(exit.setCookie[0], /^brightpath_teacher_view=; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0$/);
    assert.equal((await me(HOSTS.admin, [adminCookie])).role, "MAIN_ADMIN", "returned to Main Admin");
    const switched = await body(HOSTS.admin, "/api/auth/teacher-view", [adminCookie], { method: "POST", body: { teacherId: IDS.teacherTwo } });
    const viewTwo = switched.setCookie[0].split(";")[0];
    assert.equal((await me(HOSTS.admin, [adminCookie, viewTwo])).viewingAsTeacher?.id, IDS.teacherTwo);

    // Invalid signature falls back to plain Main Admin (existing behaviour).
    assert.equal((await me(HOSTS.admin, [adminCookie, cookieFor.teacherView(token, IDS.teacherOne, true)])).viewingAsTeacher, null);
    // A view cookie signed for a different session token does not apply.
    assert.equal((await me(HOSTS.admin, [adminCookie, cookieFor.teacherView(hex("someone-else"), IDS.teacherOne)])).viewingAsTeacher, null);

    // Teacher portal never accepts Teacher View: the ADMIN session is rejected outright.
    assert.equal((await body(HOSTS.teacher, "/api/auth/me", [adminCookie, viewCookie])).status, 401);
    assert.equal((await body(HOSTS.teacher, "/api/app", [adminCookie, viewCookie])).status, 401);
    // A Teacher session with a forged view cookie gains nothing (actorRole stays TEACHER).
    const teacherToken = hex("tv-teacher");
    pg.query(API_DB, `INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at, portal_audience) VALUES ('aud-tv-teacher', 'fx-account-t2', '${sha256(teacherToken)}', 2, '${future}', 'TEACHER')`);
    const teacherUser = await me(HOSTS.teacher, [cookieFor.session(teacherToken), cookieFor.teacherView(teacherToken, IDS.teacherOne)]);
    assert.deepEqual([teacherUser.actorRole, teacherUser.viewingAsTeacher, teacherUser.teacherId], ["TEACHER", null, IDS.teacherTwo]);

    // Google Calendar OAuth stays forbidden in Teacher View.
    for (const [method, path] of [["GET", "/api/google-calendar"], ["GET", "/api/google-calendar/connect"], ["POST", "/api/google-calendar/disconnect"]]) {
      assert.equal((await body(HOSTS.admin, path, [adminCookie, viewTwo], { method, ...(method === "POST" ? { body: {} } : {}) })).status, 403, path);
    }

    // The real Teacher (own TEACHER session) still reaches Google OAuth connect on the Teacher portal.
    const realTeacher = await call(HOSTS.teacher, "/api/google-calendar/connect", { cookies: [cookieFor.session(teacherToken)] });
    assert.equal(realTeacher.status, 302);
    assert.match(realTeacher.headers.get("location"), /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);

    // Expiry: once the Main Admin session expires, Teacher View ends with it.
    pg.query(API_DB, `UPDATE auth_sessions SET expires_at='${past}' WHERE id='aud-tv'`);
    assert.equal((await body(HOSTS.admin, "/api/auth/me", [adminCookie, viewTwo])).status, 401);
  });
});
