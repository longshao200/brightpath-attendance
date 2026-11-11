// Shared API Worker (Phase 3B-1A) LOCAL test harness. Nothing here touches a real
// database, provider, Cloudflare account or network:
// - throwaway PostgreSQL 16 cluster on 127.0.0.1, schema from drizzle-postgres/*.sql,
//   one template DB cloned into two identical DBs (legacy / api) for golden comparison;
// - Miniflare/workerd runs the UNCHANGED legacy build (dist/server) and the new
//   Shared API build (apps/api/dist/server) side by side with local Hyperdrive bindings;
// - every outbound fetch from either Worker is blocked and recorded.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { hashPassword } from "../../../lib/password-security.mjs";

export const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = resolve(apiRoot, "../..");
const runtime = join(apiRoot, ".runtime");
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// ---------------------------------------------------------------- dummy fixtures
export const PASSWORD = "local-fixture-password";
export const TOKENS = { admin: "a".repeat(64), teacherOne: "b".repeat(64), teacherTwo: "c".repeat(64), disabled: "d".repeat(64), expired: "e".repeat(64), logoutAdmin: "f".repeat(64), logoutTeacher: "9".repeat(64) };
export const IDS = { teacherOne: "fx-teacher-1", teacherTwo: "fx-teacher-2", classOne: "fx-class-1", classTwo: "fx-class-2", studentOne: "fx-student-1", studentTwo: "fx-student-2", studentThree: "fx-student-3" };
export const cookieFor = {
  session: (token) => `brightpath_session=${token}`,
  teacherView: (token, teacherId, forged = false) => `brightpath_teacher_view=${teacherId}.${forged ? "0".repeat(64) : sha256(`${token}:${teacherId}:teacher-view`)}`,
};
export const PERSONAS = {
  signedOut: [],
  admin: [cookieFor.session(TOKENS.admin)],
  teacherOne: [cookieFor.session(TOKENS.teacherOne)],
  teacherTwo: [cookieFor.session(TOKENS.teacherTwo)],
  viewAsOne: [cookieFor.session(TOKENS.admin), cookieFor.teacherView(TOKENS.admin, IDS.teacherOne)],
  viewAsTwo: [cookieFor.session(TOKENS.admin), cookieFor.teacherView(TOKENS.admin, IDS.teacherTwo)],
  forgedView: [cookieFor.session(TOKENS.admin), cookieFor.teacherView(TOKENS.admin, IDS.teacherOne, true)],
  expired: [cookieFor.session(TOKENS.expired)],
  disabled: [cookieFor.session(TOKENS.disabled)],
  logoutAdmin: [cookieFor.session(TOKENS.logoutAdmin)],
  logoutTeacher: [cookieFor.session(TOKENS.logoutTeacher)],
};
const future = "2099-01-01T00:00:00.000Z", past = "2000-01-01T00:00:00.000Z";
// Class One has a Regular lesson TODAY (Malaysia time) that is in progress now, so the
// attendance lifecycle (start/roster/mark/note/close) runs its real success path.
export const mytDate = (offsetDays = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date(Date.now() + offsetDays * 86_400_000));
export const mytTime = (offsetMinutes = 0) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Date.now() + offsetMinutes * 60_000));
// The window is clamped inside the current Malaysia day so it never straddles midnight.
const nowMinutes = (() => { const [h, m] = mytTime().split(":").map(Number); return h * 60 + m; })();
const hhmm = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export const CLASS_ONE_TIMES = { weekday: new Date(`${mytDate()}T00:00:00Z`).getUTCDay(), start: hhmm(Math.max(0, nowMinutes - 10)), end: hhmm(Math.min(23 * 60 + 59, nowMinutes + 50)) };

async function fixtureSql() {
  const secret = await hashPassword(PASSWORD);
  const account = (id, name, role, status, teacher) => `INSERT INTO accounts (id, username, username_normalized, password_hash, password_salt, role, status, teacher_id, session_version, recovery_email) VALUES ('${id}', '${name}', '${name.toUpperCase()}', '${secret.hash}', '${secret.salt}', '${role}', '${status}', ${teacher ? `'${teacher}'` : "NULL"}, 1, ${role === "MAIN_ADMIN" ? `'${id}@example.invalid'` : "NULL"})`;
  return [
    `INSERT INTO teachers (id, english_name, email, status, zoom_scheduling_enabled) VALUES ('${IDS.teacherOne}', 'Fixture Teacher One', 'teacher.one@example.invalid', 'ACTIVE', 1)`,
    `INSERT INTO teachers (id, english_name, email, status, zoom_scheduling_enabled) VALUES ('${IDS.teacherTwo}', 'Fixture Teacher Two', 'teacher.two@example.invalid', 'ACTIVE', 0)`,
    account("fx-admin", "Fixture Admin", "MAIN_ADMIN", "ACTIVE", null),
    account("fx-account-t1", "Fixture Teacher One", "TEACHER", "ACTIVE", IDS.teacherOne),
    account("fx-account-t2", "Fixture Teacher Two", "TEACHER", "ACTIVE", IDS.teacherTwo),
    account("fx-account-disabled", "Fixture Disabled", "MAIN_ADMIN", "DISABLED", null),
    ...[["admin", "fx-admin", future], ["teacherOne", "fx-account-t1", future], ["teacherTwo", "fx-account-t2", future], ["disabled", "fx-account-disabled", future], ["expired", "fx-admin", past], ["logoutAdmin", "fx-admin", future], ["logoutTeacher", "fx-account-t2", future]]
      .map(([key, owner, expires]) => `INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at) VALUES ('fx-session-${key}', '${owner}', '${sha256(TOKENS[key])}', 1, '${expires}')`),
    `INSERT INTO classes (id, name, subject, teacher_id, weekly_day, start_date, start_time, end_time, status, platform_type) VALUES ('${IDS.classOne}', 'Fixture Class One', 'Math', '${IDS.teacherOne}', ${CLASS_ONE_TIMES.weekday}, '2026-11-01', '${CLASS_ONE_TIMES.start}', '${CLASS_ONE_TIMES.end}', 'ACTIVE', 'OTHER')`,
    `INSERT INTO classes (id, name, subject, teacher_id, weekly_day, start_date, start_time, end_time, status, platform_type) VALUES ('${IDS.classTwo}', 'Fixture Class Two', 'Science', '${IDS.teacherTwo}', 2, '2026-11-03', '16:00', '17:00', 'ACTIVE', 'OTHER')`,
    `INSERT INTO class_teachers (class_id, teacher_id) VALUES ('${IDS.classOne}', '${IDS.teacherOne}')`,
    `INSERT INTO class_teachers (class_id, teacher_id) VALUES ('${IDS.classTwo}', '${IDS.teacherTwo}')`,
    ...[[IDS.studentOne, "FIXTURE STUDENT ONE", IDS.classOne], [IDS.studentTwo, "FIXTURE STUDENT TWO", IDS.classOne], [IDS.studentThree, "FIXTURE STUDENT THREE", IDS.classTwo]].flatMap(([id, name, classId]) => [
      `INSERT INTO students (id, english_full_name, normalized_english_name, status) VALUES ('${id}', '${name}', '${name}', 'ACTIVE')`,
      `INSERT INTO enrolments (id, class_id, student_id, status) VALUES ('enrol-${id}', '${classId}', '${id}', 'ACTIVE')`,
    ]),
    `INSERT INTO teacher_calendar_connections (id, teacher_id, provider, google_account_email, calendar_id, calendar_name, access_token, refresh_token, token_expires_at) VALUES ('fx-calendar-1', '${IDS.teacherOne}', 'GOOGLE', 'teacher.one@example.invalid', 'primary', 'Fixture Calendar', 'dummy-access-not-real', 'dummy-refresh-not-real', '${future}')`,
  ];
}

const migrationStatements = () => readdirSync(join(repoRoot, "drizzle-postgres")).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort()
  .flatMap((name) => readFileSync(join(repoRoot, "drizzle-postgres", name), "utf8").split("--> statement-breakpoint").map((sql) => sql.trim()).filter(Boolean));

// ---------------------------------------------------------------- throwaway PostgreSQL
const PG_BIN = "/usr/lib/postgresql/16/bin";
const PG_PORT = 55433;
export const postgresAvailable = () => existsSync(join(PG_BIN, "initdb")) && spawnSync("id", ["postgres"]).status === 0;
function asPostgres(command, args, input) {
  const result = spawnSync("runuser", ["-u", "postgres", "--", command, ...args], { encoding: "utf8", input, cwd: "/tmp", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}
export async function startPostgres() {
  const dir = join(runtime, "postgres");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  mkdirSync(join(dir, "socket"), { recursive: true });
  spawnSync("chown", ["-R", "postgres:postgres", dir]);
  for (const path of [runtime, apiRoot, join(repoRoot, "apps")]) chmodSync(path, 0o755);
  asPostgres(join(PG_BIN, "initdb"), ["-D", join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
  asPostgres(join(PG_BIN, "pg_ctl"), ["-D", join(dir, "data"), "-l", join(dir, "server.log"), "-w", "-o", `-p ${PG_PORT} -k ${join(dir, "socket")} -c listen_addresses=127.0.0.1`, "start"]);
  const psql = (sql, db = "postgres", extra = []) => asPostgres(join(PG_BIN, "psql"), ["-h", join(dir, "socket"), "-p", String(PG_PORT), "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-q", ...extra], sql);
  // Supabase provides anon/authenticated; the schema revokes privileges from them.
  psql("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE fixture_app LOGIN PASSWORD 'local-fixture-only'; CREATE DATABASE fixture_template OWNER fixture_app;");
  psql(`SET ROLE fixture_app;\n${migrationStatements().join(";\n")};\n`, "fixture_template");
  psql(`SET ROLE fixture_app; SET search_path TO brightpath;\n${(await fixtureSql()).join(";\n")};\n`, "fixture_template");
  for (const name of ["fixture_legacy", "fixture_api"]) psql(`CREATE DATABASE ${name} OWNER fixture_app TEMPLATE fixture_template;`);
  // Phase 3B-2A: after the additive migration every pre-existing session is LEGACY. The
  // legacy database keeps that; on the Shared API side each persona's session carries the
  // audience a portal login would have created (Teacher -> TEACHER, Main Admin -> ADMIN).
  psql(`SET search_path TO brightpath; UPDATE auth_sessions s SET portal_audience = CASE a.role WHEN 'TEACHER' THEN 'TEACHER' ELSE 'ADMIN' END FROM accounts a WHERE a.id = s.account_id;`, "fixture_api");
  const url = (db) => `postgres://fixture_app:local-fixture-only@127.0.0.1:${PG_PORT}/${db}`;
  return {
    legacy: url("fixture_legacy"),
    api: url("fixture_api"),
    query: (db, sql) => psql(`SET search_path TO brightpath; ${sql}`, db, ["-t", "-A", "-F", "|"]).trim(),
    stop: () => asPostgres(join(PG_BIN, "pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "stop"]),
  };
}

// ---------------------------------------------------------------- Miniflare topology
async function bundle(contents) {
  const result = await build({ stdin: { contents, resolveDir: repoRoot, loader: "ts" }, bundle: true, format: "esm", platform: "browser", external: ["cloudflare:workers"], write: false, logLevel: "silent" });
  return result.outputFiles[0].text;
}
export const HOSTS = { legacy: "legacy.invalid", teacher: "teacher.portal.invalid", admin: "admin.portal.invalid", apiDirect: "api.direct.invalid", broken: "broken.portal.invalid", teacherFlag: "teacher-flag.portal.invalid", adminFlag: "admin-flag.portal.invalid",
  teacherFrontend: "teacher.frontend.invalid", adminFrontend: "admin.frontend.invalid" };

/**
 * options.legacyFlag: add a second Shared API Worker with PORTAL_ACCEPT_LEGACY_SESSIONS="true"
 *   (same build, same API database) behind teacher-flag/admin-flag portal hosts.
 * options.extraEnv: extra bindings for BOTH legacy and API Workers (local dummy values only).
 * options.providers: { legacy, api } provider mocks (tests/provider-mocks.mjs); each replaces
 *   that Worker's blocking outboundService. Unmocked hosts are still refused and recorded.
 * options.apiVariants: [{ name, bindings, hosts: { teacher, admin } }] extra Shared API Workers
 *   (same build, same API database, same provider mock) with additional bindings, each
 *   behind its own Teacher/Admin portal hosts. Used for configuration-dependent checks.
 * options.frontends: run the BUILT Teacher/Admin portal frontend Workers (apps/teacher|admin/dist)
 *   with their static assets and ONLY the API Service Binding, as their Staging configs declare.
 * options.r2: bind a LOCAL Miniflare R2 bucket SYSTEM_BACKUPS (separate per Worker).
 */
export async function startTopology(postgres, options = {}) {
  const legacyScript = join(repoRoot, "dist/server/index.js");
  const apiScript = join(apiRoot, "dist/server/index.js");
  const frontendScript = (portal) => join(repoRoot, "apps", portal, "dist/server/index.js");
  for (const path of [legacyScript, apiScript, ...(options.frontends ? [frontendScript("teacher"), frontendScript("admin")] : [])]) if (!existsSync(path)) throw new Error(`Missing build output ${path}; run npm run test:shared-api`);
  const outbound = { legacy: [], api: [] };
  const block = (name) => options.providers?.[name]?.outboundService ?? ((request) => { outbound[name].push(`${request.method} ${request.url}`); return new Response("External network blocked by the Shared API local harness", { status: 599 }); });
  const r2 = (bucket) => options.r2 ? { r2Buckets: { SYSTEM_BACKUPS: bucket } } : {};
  const base = { compatibilityDate: "2026-05-15", compatibilityFlags: ["nodejs_compat"], modules: true };
  // Builds use dynamic import() for lazily loaded chunks, which Miniflare cannot
  // discover automatically, so every built JS module is listed explicitly.
  const dist = (scriptPath) => {
    const root = dirname(scriptPath);
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".js") ? [join(dir, entry.name)] : []);
    const files = walk(root).sort((a, b) => (a === scriptPath ? -1 : b === scriptPath ? 1 : a.localeCompare(b)));
    return { modulesRoot: root, modules: files.map((path) => ({ type: "ESModule", path })) };
  };
  const portalScript = await bundle(`import { forwardToSharedApi } from "./apps/api/portal-binding.mjs";
    export default { fetch(request, env) { return forwardToSharedApi(request, env.API, { error() {} }); } };`);
  const updatesHost = await bundle(`export { TeacherUpdates } from "./lib/teacher-updates-object.ts";
    export default { fetch() { return new Response("not routed", { status: 404 }); } };`);
  const env = { BRIGHTPATH_DATABASE: "postgres", ENVIRONMENT: "local-golden", ...(options.extraEnv ?? {}) };
  const mf = new Miniflare({
    workers: [
      // Legacy monolith: UNCHANGED root build, own TeacherUpdates namespace (as today).
      { name: "legacy", ...base, ...dist(legacyScript), routes: [`${HOSTS.legacy}/*`], bindings: env, hyperdrives: { HYPERDRIVE: postgres.legacy }, ...r2("local-backups-legacy"), durableObjects: { TEACHER_UPDATES: { className: "TeacherUpdates", useSQLite: true } }, outboundService: block("legacy") },
      // Stand-in for the legacy-owned namespace the API binds to across scripts (contract §8 DO-1).
      { name: "updates-host", ...base, script: updatesHost, durableObjects: { TEACHER_UPDATES: { className: "TeacherUpdates", useSQLite: true } } },
      // Shared API Worker: new independent build; no public route except a probe of its default export.
      { name: "api", ...base, ...dist(apiScript), routes: [`${HOSTS.apiDirect}/*`], bindings: { ...env, SHARED_API_DIAGNOSTICS: "1" }, hyperdrives: { HYPERDRIVE: postgres.api }, ...r2("local-backups-api"),
        durableObjects: { TEACHER_UPDATES: { className: "TeacherUpdates", scriptName: "updates-host", useSQLite: true } }, outboundService: block("api") },
      { name: "teacher-portal", ...base, script: portalScript, routes: [`${HOSTS.teacher}/*`], serviceBindings: { API: { name: "api", entrypoint: "TeacherPortalApi" } } },
      { name: "admin-portal", ...base, script: portalScript, routes: [`${HOSTS.admin}/*`], serviceBindings: { API: { name: "api", entrypoint: "AdminPortalApi" } } },
      { name: "broken-api", ...base, script: `export default { fetch() { throw new Error("internal detail that must not leak: db password=secret"); } };` },
      { name: "broken-portal", ...base, script: portalScript, routes: [`${HOSTS.broken}/*`], serviceBindings: { API: "broken-api" } },
      ...(options.legacyFlag ? [
        { name: "api-flag", ...base, ...dist(apiScript), bindings: { ...env, SHARED_API_DIAGNOSTICS: "1", PORTAL_ACCEPT_LEGACY_SESSIONS: "true" }, hyperdrives: { HYPERDRIVE: postgres.api },
          durableObjects: { TEACHER_UPDATES: { className: "TeacherUpdates", scriptName: "updates-host", useSQLite: true } }, outboundService: block("api") },
        { name: "teacher-flag-portal", ...base, script: portalScript, routes: [`${HOSTS.teacherFlag}/*`], serviceBindings: { API: { name: "api-flag", entrypoint: "TeacherPortalApi" } } },
        { name: "admin-flag-portal", ...base, script: portalScript, routes: [`${HOSTS.adminFlag}/*`], serviceBindings: { API: { name: "api-flag", entrypoint: "AdminPortalApi" } } },
      ] : []),
      ...(options.frontends ? [["teacher", "TeacherPortalApi", HOSTS.teacherFrontend], ["admin", "AdminPortalApi", HOSTS.adminFrontend]].map(([portal, entrypoint, host]) => (
        { name: `${portal}-frontend`, ...base, ...dist(frontendScript(portal)), routes: [`${host}/*`], assets: { directory: join(repoRoot, "apps", portal, "dist/client"), binding: "ASSETS" },
          serviceBindings: { API: { name: "api", entrypoint } }, outboundService: block("api") })) : []),
      ...(options.apiVariants ?? []).flatMap((variant) => [
        { name: variant.name, ...base, ...dist(apiScript), bindings: { ...env, SHARED_API_DIAGNOSTICS: "1", ...variant.bindings }, hyperdrives: { HYPERDRIVE: postgres.api }, ...r2("local-backups-api"),
          durableObjects: { TEACHER_UPDATES: { className: "TeacherUpdates", scriptName: "updates-host", useSQLite: true } }, outboundService: block("api") },
        { name: `${variant.name}-teacher-portal`, ...base, script: portalScript, routes: [`${variant.hosts.teacher}/*`], serviceBindings: { API: { name: variant.name, entrypoint: "TeacherPortalApi" } } },
        { name: `${variant.name}-admin-portal`, ...base, script: portalScript, routes: [`${variant.hosts.admin}/*`], serviceBindings: { API: { name: variant.name, entrypoint: "AdminPortalApi" } } },
      ]),
    ],
  });
  await mf.ready;
  return { mf, outbound, dispose: () => mf.dispose() };
}

/** Issue a request against a host with persona cookies; Origin defaults to that host. */
export function requester(mf) {
  // redirect: "manual" — compare the real 3xx + Location, never a followed page.
  return (host, path, { method = "GET", cookies = [], headers = {}, body } = {}) => mf.dispatchFetch(`https://${host}${path}`, {
    method,
    redirect: "manual",
    headers: { ...(cookies.length ? { cookie: cookies.join("; ") } : {}), ...(method !== "GET" ? { origin: `https://${host}` } : {}), ...headers },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}
