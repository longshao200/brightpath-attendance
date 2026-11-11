// TEST-ONLY local harness for the Phase 3A API-only proof. LOCAL ONLY.
// - Runs the BUILT API-only Worker (dist/server/index.js) in Miniflare/workerd.
// - Two tiny portal Workers bind to the named entrypoints TeacherPortalApi / AdminPortalApi.
// - Database: a local Miniflare D1 (SQLite) or a throwaway local PostgreSQL 16 cluster
//   reached through a local Hyperdrive binding. Schema comes from the repository's own
//   drizzle/ and drizzle-postgres/ SQL files; no remote database, no migration tooling.
// - Every outbound fetch from the API Worker is blocked and recorded.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

export const proofRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = resolve(proofRoot, "../..");
const runtime = join(proofRoot, ".proof-runtime");
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// ---------------------------------------------------------------- dummy fixtures
export const TOKENS = { admin: "a".repeat(64), teacherOne: "b".repeat(64), teacherTwo: "c".repeat(64), disabled: "d".repeat(64), expired: "e".repeat(64) };
export const IDS = { teacherOne: "proof-teacher-1", teacherTwo: "proof-teacher-2", classOne: "proof-class-1", classTwo: "proof-class-2" };
export const cookie = {
  session: (token) => `brightpath_session=${token}`,
  teacherView: (token, teacherId, forged = false) => `brightpath_teacher_view=${teacherId}.${forged ? "0".repeat(64) : sha256(`${token}:${teacherId}:teacher-view`)}`,
};
const future = "2099-01-01T00:00:00.000Z", past = "2000-01-01T00:00:00.000Z";
const FIXTURE_SQL = [
  `INSERT INTO teachers (id, english_name, email, status, zoom_scheduling_enabled) VALUES ('${IDS.teacherOne}', 'Proof Teacher One', 'teacher.one@example.invalid', 'ACTIVE', 1)`,
  `INSERT INTO teachers (id, english_name, email, status, zoom_scheduling_enabled) VALUES ('${IDS.teacherTwo}', 'Proof Teacher Two', 'teacher.two@example.invalid', 'ACTIVE', 0)`,
  `INSERT INTO accounts (id, username, username_normalized, password_hash, password_salt, role, status, teacher_id, session_version) VALUES ('proof-admin', 'Proof Admin', 'PROOF ADMIN', 'x', 'x', 'MAIN_ADMIN', 'ACTIVE', NULL, 1)`,
  `INSERT INTO accounts (id, username, username_normalized, password_hash, password_salt, role, status, teacher_id, session_version) VALUES ('proof-account-t1', 'Proof Teacher One', 'PROOF TEACHER ONE', 'x', 'x', 'TEACHER', 'ACTIVE', '${IDS.teacherOne}', 1)`,
  `INSERT INTO accounts (id, username, username_normalized, password_hash, password_salt, role, status, teacher_id, session_version) VALUES ('proof-account-t2', 'Proof Teacher Two', 'PROOF TEACHER TWO', 'x', 'x', 'TEACHER', 'ACTIVE', '${IDS.teacherTwo}', 1)`,
  `INSERT INTO accounts (id, username, username_normalized, password_hash, password_salt, role, status, teacher_id, session_version) VALUES ('proof-account-disabled', 'Proof Disabled', 'PROOF DISABLED', 'x', 'x', 'MAIN_ADMIN', 'DISABLED', NULL, 1)`,
  ...[["admin", "proof-admin", future], ["teacherOne", "proof-account-t1", future], ["teacherTwo", "proof-account-t2", future], ["disabled", "proof-account-disabled", future], ["expired", "proof-admin", past]]
    .map(([key, account, expires]) => `INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at) VALUES ('proof-session-${key}', '${account}', '${sha256(TOKENS[key])}', 1, '${expires}')`),
  `INSERT INTO classes (id, name, subject, teacher_id, weekly_day, start_date, start_time, end_time, status) VALUES ('${IDS.classOne}', 'Proof Class One', 'Math', '${IDS.teacherOne}', 1, '2026-11-02', '16:00', '17:00', 'ACTIVE')`,
  `INSERT INTO classes (id, name, subject, teacher_id, weekly_day, start_date, start_time, end_time, status) VALUES ('${IDS.classTwo}', 'Proof Class Two', 'Science', '${IDS.teacherTwo}', 2, '2026-11-03', '16:00', '17:00', 'ACTIVE')`,
  `INSERT INTO class_teachers (class_id, teacher_id) VALUES ('${IDS.classOne}', '${IDS.teacherOne}')`,
  `INSERT INTO class_teachers (class_id, teacher_id) VALUES ('${IDS.classTwo}', '${IDS.teacherTwo}')`,
  ...[["proof-student-1", "PROOF STUDENT ONE", IDS.classOne], ["proof-student-2", "PROOF STUDENT TWO", IDS.classOne], ["proof-student-3", "PROOF STUDENT THREE", IDS.classTwo]].flatMap(([id, name, classId]) => [
    `INSERT INTO students (id, english_full_name, normalized_english_name, status) VALUES ('${id}', '${name}', '${name}', 'ACTIVE')`,
    `INSERT INTO enrolments (id, class_id, student_id, status) VALUES ('enrol-${id}', '${classId}', '${id}', 'ACTIVE')`,
  ]),
  `INSERT INTO teacher_calendar_connections (id, teacher_id, provider, google_account_email, calendar_id, calendar_name, access_token, refresh_token, token_expires_at) VALUES ('proof-calendar-1', '${IDS.teacherOne}', 'GOOGLE', 'teacher.one@example.invalid', 'primary', 'Proof Calendar', 'dummy-access-token-not-real', 'dummy-refresh-token-not-real', '${future}')`,
];

const migrationStatements = (folder) => readdirSync(join(repoRoot, folder)).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort()
  .flatMap((name) => readFileSync(join(repoRoot, folder, name), "utf8").split("--> statement-breakpoint").map((sql) => sql.trim()).filter(Boolean));

// ---------------------------------------------------------------- throwaway PostgreSQL
const PG_BIN = "/usr/lib/postgresql/16/bin";
const PG_PORT = 55432;
export function postgresAvailable() {
  return existsSync(join(PG_BIN, "initdb")) && spawnSync("id", ["postgres"]).status === 0;
}
function asPostgres(command, args, input) {
  const result = spawnSync("runuser", ["-u", "postgres", "--", command, ...args], { encoding: "utf8", input, cwd: "/tmp" });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}
export function startPostgres() {
  const dir = join(runtime, "postgres");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  mkdirSync(join(dir, "socket"), { recursive: true });
  spawnSync("chown", ["-R", "postgres:postgres", dir]);
  for (const path of [runtime, proofRoot]) chmodSync(path, 0o755);
  asPostgres(join(PG_BIN, "initdb"), ["-D", join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
  asPostgres(join(PG_BIN, "pg_ctl"), ["-D", join(dir, "data"), "-l", join(dir, "server.log"), "-w", "-o", `-p ${PG_PORT} -k ${join(dir, "socket")} -c listen_addresses=127.0.0.1`, "start"]);
  const psql = (sql, db = "postgres") => asPostgres(join(PG_BIN, "psql"), ["-h", join(dir, "socket"), "-p", String(PG_PORT), "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-q"], sql);
  // Supabase provides the anon/authenticated roles; the schema revokes privileges from them.
  psql("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE proof_app LOGIN PASSWORD 'proof-local-only'; CREATE DATABASE proofdb OWNER proof_app;");
  // Apply the repository's PostgreSQL schema as the app role so it owns the brightpath schema.
  const schema = `SET ROLE proof_app;\n${migrationStatements("drizzle-postgres").join(";\n")};\n`;
  psql(schema, "proofdb");
  psql(`SET ROLE proof_app; SET search_path TO brightpath;\n${FIXTURE_SQL.join(";\n")};\n`, "proofdb");
  return {
    connectionString: `postgres://proof_app:proof-local-only@127.0.0.1:${PG_PORT}/proofdb`,
    count: (sql) => psql(`SET search_path TO brightpath; ${sql}`, "proofdb"),
    stop: () => asPostgres(join(PG_BIN, "pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "stop"]),
  };
}

// ---------------------------------------------------------------- Miniflare topology
const portalScript = `export default { fetch(request, env) { return env.API.fetch(request); } };`;
export async function startTopology({ database, postgres }) {
  const scriptPath = join(proofRoot, "dist/server/index.js");
  if (!existsSync(scriptPath)) throw new Error("Build the API-only Worker first: npm run proof:real-api");
  mkdirSync(runtime, { recursive: true });
  const outbound = [];
  const apiBindings = database === "postgres" ? { BRIGHTPATH_DATABASE: "postgres", ENVIRONMENT: "local-proof" } : { ENVIRONMENT: "local-proof" };
  const mf = new Miniflare({
    workers: [
      // Hostname routes + dispatchFetch keep the browser-facing URL and Origin. (mf.getWorker()
      // tunnels through Miniflare's /cdn-cgi path, whose own validation rejects foreign Origins.)
      { name: "teacher-portal", modules: true, script: portalScript, compatibilityDate: "2026-05-15", routes: ["teacher.proof.invalid/*"], serviceBindings: { API: { name: "api", entrypoint: "TeacherPortalApi" } } },
      { name: "admin-portal", modules: true, script: portalScript, compatibilityDate: "2026-05-15", routes: ["admin.proof.invalid/*"], serviceBindings: { API: { name: "api", entrypoint: "AdminPortalApi" } } },
      {
        name: "api",
        modules: true,
        scriptPath,
        modulesRoot: join(proofRoot, "dist/server"),
        modulesRules: [{ type: "ESModule", include: ["**/*.js"] }],
        compatibilityDate: "2026-05-15",
        compatibilityFlags: ["nodejs_compat"],
        routes: ["api.proof.invalid/*"],
        bindings: apiBindings,
        ...(database === "postgres" ? { hyperdrives: { HYPERDRIVE: postgres.connectionString } } : { d1Databases: { DB: "proof-d1" } }),
        outboundService: (request) => { outbound.push(request.url); return new Response("External network blocked by the Phase 3A proof harness", { status: 599 }); },
      },
    ],
  });
  await mf.ready;
  if (database === "d1") {
    const db = await mf.getD1Database("DB", "api");
    for (const sql of migrationStatements("drizzle")) await db.prepare(sql).run();
    for (const sql of FIXTURE_SQL) await db.prepare(sql).run();
  }
  const call = (host) => (path, { method = "GET", cookies = [], headers = {}, body } = {}) => {
    return mf.dispatchFetch(`https://${host}${path}`, { method, headers: { ...(cookies.length ? { cookie: cookies.join("; ") } : {}), ...headers }, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
  };
  return { mf, outbound, teacher: call("teacher.proof.invalid"), admin: call("admin.proof.invalid"), apiDefault: (path) => mf.dispatchFetch(`https://api.proof.invalid${path}`), dispose: () => mf.dispose() };
}

export function writeEvidence(name, data) {
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, `${name}.json`), JSON.stringify(data, null, 2));
}
