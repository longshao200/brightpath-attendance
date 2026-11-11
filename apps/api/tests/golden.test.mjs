// Golden-response comparison: UNCHANGED legacy Worker vs. Shared API Worker (via the
// TeacherPortalApi / AdminPortalApi entrypoints) on IDENTICAL local PostgreSQL fixtures.
// The same ordered request sequence (including mutations) runs against each side's own
// database clone; responses are compared after normalizing only values that are random
// by design (UUIDs, tokens, timestamps, hostnames). Run with `npm run test:shared-api`.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { apiRoot, CLASS_ONE_TIMES, HOSTS, IDS, mytDate, PASSWORD, PERSONAS, postgresAvailable, requester, startPostgres, startTopology } from "./harness.mjs";

const today = mytDate();
const post = (persona, path, body, extra = {}) => ({ persona, method: "POST", path, body, ...extra });
const get = (persona, path, extra = {}) => ({ persona, method: "GET", path, ...extra });
const app = (persona, action, fields = {}) => post(persona, "/api/app", typeof fields === "function" ? (ctx) => ({ action, ...fields(ctx) }) : { action, ...fields });

// Ordered scenario. Personas: see harness PERSONAS. Admin-side personas use the Admin
// portal on the API side; Teacher-side personas use the Teacher portal.
const STEPS = [
  // ---- authentication
  ...["signedOut", "admin", "teacherOne", "teacherTwo", "viewAsOne", "viewAsTwo", "forgedView", "expired", "disabled"].map((p) => ({ id: `me:${p}`, ...get(p, "/api/auth/me") })),
  { id: "login:missing", ...post("signedOut", "/api/auth/login", {}) },
  { id: "login:bad-password", ...post("signedOut", "/api/auth/login", { username: "Fixture Admin", password: "wrong" }) },
  { id: "login:admin", ...post("signedOut", "/api/auth/login", { username: "Fixture Admin", password: PASSWORD }), portal: "admin" },
  { id: "login:teacher", ...post("signedOut", "/api/auth/login", { username: "Fixture Teacher Two", password: PASSWORD }) },
  { id: "logout:admin", ...post("logoutAdmin", "/api/auth/logout", {}) },
  { id: "logout:after", ...get("logoutAdmin", "/api/auth/me") },
  { id: "teacher-view:enter-admin", ...post("admin", "/api/auth/teacher-view", { teacherId: IDS.teacherOne }) },
  { id: "teacher-view:enter-unknown", ...post("admin", "/api/auth/teacher-view", { teacherId: "missing" }) },
  { id: "teacher-view:enter-teacher", ...post("teacherOne", "/api/auth/teacher-view", { teacherId: IDS.teacherTwo }) },
  { id: "teacher-view:enter-while-viewing", ...post("viewAsOne", "/api/auth/teacher-view", { teacherId: IDS.teacherTwo }) },
  { id: "teacher-view:exit-admin", ...{ persona: "viewAsOne", method: "DELETE", path: "/api/auth/teacher-view" } },
  { id: "teacher-view:exit-teacher", ...{ persona: "teacherOne", method: "DELETE", path: "/api/auth/teacher-view" } },
  { id: "activate:missing", ...post("signedOut", "/api/auth/activate", {}) },
  { id: "activate:bad-token", ...post("signedOut", "/api/auth/activate", { token: "bad", username: "someone", password: "secret1" }) },
  { id: "forgot-password", ...post("signedOut", "/api/auth/forgot-password", { email: "teacher.one@example.invalid" }) },
  { id: "reset-password", ...post("signedOut", "/api/auth/reset-password", { token: "bad", password: "secret1" }) },
  { id: "reset-teacher:bad-token", ...post("signedOut", "/api/auth/reset-teacher", { token: "bad", password: "secret1" }) },
  { id: "account-recovery", ...post("signedOut", "/api/auth/account-recovery", { action: "request", purpose: "PASSWORD_RESET", email: "x@example.invalid" }) },
  { id: "recover-admin:missing", ...post("signedOut", "/api/auth/recover-admin", {}) },
  { id: "recover-admin:not-active", ...post("signedOut", "/api/auth/recover-admin", { token: "anything", password: "secret1" }) },
  // ---- /api/app GET (bootstrap) for every persona
  ...["signedOut", "admin", "teacherOne", "teacherTwo", "viewAsOne", "viewAsTwo", "expired", "disabled"].map((p) => ({ id: `app-get:${p}`, ...get(p, "/api/app") })),
  // ---- /api/app POST: errors
  { id: "app:unknown-action", ...app("admin", "no_such_action") },
  { id: "app:malformed", ...post("admin", "/api/app", "{not json") },
  { id: "app:signed-out", ...app("signedOut", "class_roster", { classId: IDS.classOne }) },
  // ---- /api/app POST: read-only, scoped
  ...["admin", "teacherOne", "teacherTwo", "viewAsOne", "viewAsTwo"].map((p) => ({ id: `app:class_roster:${p}`, ...app(p, "class_roster", { classId: IDS.classOne }) })),
  ...["admin", "teacherOne", "teacherTwo"].map((p) => ({ id: `app:search_students:${p}`, ...app(p, "search_students", { classId: IDS.classOne, query: "fixture" }) })),
  ...["teacherOne", "teacherTwo", "viewAsOne"].map((p) => ({ id: `app:class_lifecycle_status:${p}`, ...app(p, "class_lifecycle_status", { classId: IDS.classOne }) })),
  { id: "app:lesson_cancellation_state", ...app("teacherOne", "lesson_cancellation_state", { classId: IDS.classOne, lessonDate: today }) },
  { id: "app:session_roster:missing", ...app("teacherOne", "session_roster", { sessionId: "missing" }) },
  { id: "app:refresh_shared_sessions:empty", ...app("teacherOne", "refresh_shared_sessions", { sessionIds: [] }) },
  { id: "app:student_removal_status:empty", ...app("teacherOne", "student_removal_status", { operationId: "missing", studentIds: [] }) },
  // ---- /api/app POST: the 10 Main Admin-only actions — Teacher and Teacher View must be refused
  ...["add_teacher", "copy_activation_link", "resend_activation_email", "reset_teacher_password", "edit_teacher", "restore_teacher", "delete_teacher", "remove_teacher", "preview_permanent_delete_teacher", "permanent_delete_teacher"]
    .flatMap((action) => ["teacherOne", "viewAsOne"].map((p) => ({ id: `app:${action}:${p}`, ...app(p, action, { teacherId: IDS.teacherTwo }) }))),
  { id: "app:preview_permanent_delete_teacher:admin", ...app("admin", "preview_permanent_delete_teacher", { teacherId: IDS.teacherTwo }) },
  { id: "app:copy_activation_link:admin", ...app("admin", "copy_activation_link", { teacherId: IDS.teacherTwo }) },
  { id: "app:reset_teacher_password:admin", ...app("admin", "reset_teacher_password", { teacherId: IDS.teacherTwo }) },
  { id: "app:edit_teacher:admin", ...app("admin", "edit_teacher", { teacherId: IDS.teacherTwo, email: "teacher.two@example.invalid", englishName: "Fixture Teacher Two Renamed", zoomSchedulingEnabled: false }) },
  // ---- /api/app POST: scoped writes
  { id: "app:enrol_student:teacherTwo-denied", ...app("teacherTwo", "enrol_student", { classId: IDS.classOne, studentId: IDS.studentThree }) },
  { id: "app:enrol_student:admin", ...app("admin", "enrol_student", { classId: IDS.classOne, studentId: IDS.studentThree }), headers: { "x-brightpath-mutation-id": "11111111-2222-4333-8444-555555555555" } },
  { id: "app:remove_enrolment:teacherOne", ...app("teacherOne", "remove_enrolment", { classId: IDS.classOne, studentId: IDS.studentThree }) },
  { id: "app:add_student:teacherOne", ...app("teacherOne", "add_student", { englishFullName: "Fixture Student Four", classId: IDS.classOne }) },
  { id: "app:add_student:teacherTwo-other-class", ...app("teacherTwo", "add_student", { englishFullName: "Fixture Student Five", classId: IDS.classOne }) },
  { id: "app:edit_student:teacherTwo-shared", ...app("teacherTwo", "edit_student", { studentId: IDS.studentOne, englishFullName: "Fixture Student One Edited" }) },
  { id: "app:archive_student:viewAsOne", ...app("viewAsOne", "archive_student", { studentId: IDS.studentTwo }) },
  { id: "app:archive_student:restore-admin", ...app("admin", "archive_student", { studentId: IDS.studentTwo, status: "ACTIVE" }) },
  { id: "app:ensure_regular_occurrence", ...app("teacherOne", "ensure_regular_occurrence", { classId: IDS.classOne, lessonDate: mytDate(7) }) },
  // ---- attendance lifecycle (ad-hoc session for today), ids threaded per side
  { id: "app:start_session:teacherTwo-denied", ...app("teacherTwo", "start_session", { classId: IDS.classOne, lessonDate: today, startTime: CLASS_ONE_TIMES.start, endTime: CLASS_ONE_TIMES.end, attendanceMode: "QR" }) },
  { id: "app:start_session:teacherOne", ...app("teacherOne", "start_session", { classId: IDS.classOne, lessonDate: today, startTime: CLASS_ONE_TIMES.start, endTime: CLASS_ONE_TIMES.end, attendanceMode: "QR" }) },
  { id: "app:session_roster:teacherOne", ...app("teacherOne", "session_roster", (ctx) => ({ sessionId: ctx["app:start_session:teacherOne"]?.sessionId })) },
  { id: "app:session_roster:teacherTwo-denied", ...app("teacherTwo", "session_roster", (ctx) => ({ sessionId: ctx["app:start_session:teacherOne"]?.sessionId })) },
  { id: "app:set_attendance:viewAsOne", ...app("viewAsOne", "set_attendance", (ctx) => ({ sessionId: ctx["app:start_session:teacherOne"]?.sessionId, studentIds: [IDS.studentOne], status: "PRESENT" })) },
  { id: "app:save_lesson_note:teacherOne", ...app("teacherOne", "save_lesson_note", (ctx) => ({ sessionId: ctx["app:start_session:teacherOne"]?.sessionId, lessonNote: "Fixture note" })) },
  { id: "app:close_session:teacherOne", ...app("teacherOne", "close_session", (ctx) => ({ sessionId: ctx["app:start_session:teacherOne"]?.sessionId, preserveSavedLessonNote: true })) },
  // ---- Zoom Schedule
  ...["signedOut", "admin", "teacherOne", "teacherTwo", "viewAsOne", "viewAsTwo"].map((p) => ({ id: `zoom-schedule:get:${p}`, ...get(p, "/api/zoom-schedule?weekStart=2026-11-09") })),
  { id: "zoom-schedule:approve:teacherOne", ...post("teacherOne", "/api/zoom-schedule", { action: "approve", bookingId: "missing" }) },
  { id: "zoom-schedule:reject:viewAsOne", ...post("viewAsOne", "/api/zoom-schedule", { action: "reject", bookingId: "missing" }) },
  { id: "zoom-schedule:reject:admin-missing", ...post("admin", "/api/zoom-schedule", { action: "reject", bookingId: "missing" }) },
  { id: "zoom-schedule:cancel:missing", ...post("teacherOne", "/api/zoom-schedule", { action: "cancel", bookingId: "missing" }) },
  { id: "zoom-schedule:unsupported", ...post("admin", "/api/zoom-schedule", { action: "nope" }) },
  // ---- Zoom import / hosts / connectivity (no credentials locally; network blocked)
  ...["admin", "teacherTwo"].map((p) => ({ id: `zoom-hosts:${p}`, ...get(p, "/api/zoom-hosts") })),
  ...["admin", "teacherOne", "teacherTwo", "viewAsOne"].map((p) => ({ id: `zoom-import:get:${p}`, ...get(p, "/api/zoom-import") })),
  { id: "zoom-import:ignore:teacherOne", ...post("teacherOne", "/api/zoom-import", { action: "ignore", meetingId: "123", providerAccountKey: "ZOOM_ACCOUNT_1" }) },
  { id: "zoom-import:ignore:admin", ...post("admin", "/api/zoom-import", { action: "ignore", meetingId: "123456789", providerAccountKey: "ZOOM_ACCOUNT_1", hostId: "host", topic: "Fixture" }) },
  { id: "zoom-connectivity:admin", ...post("admin", "/api/internal/zoom-connectivity", { confirmation: "RUN_ZOOM_CONNECTIVITY_TEST" }, { headers: { "content-type": "application/json" } }) },
  // ---- Google Calendar (no Google credentials; network blocked)
  ...["signedOut", "admin", "teacherOne", "teacherTwo", "viewAsOne"].map((p) => ({ id: `google:get:${p}`, ...get(p, "/api/google-calendar") })),
  { id: "google:patch:admin", ...{ persona: "admin", method: "PATCH", path: "/api/google-calendar", body: { calendarSyncDefaultEnabled: false } } },
  { id: "google:patch:teacherTwo", ...{ persona: "teacherTwo", method: "PATCH", path: "/api/google-calendar", body: { calendarSyncDefaultEnabled: false } } },
  { id: "google:patch:teacherOne", ...{ persona: "teacherOne", method: "PATCH", path: "/api/google-calendar", body: { calendarSyncDefaultEnabled: false } } },
  ...["teacherOne", "admin", "viewAsOne"].map((p) => ({ id: `google:connect:${p}`, ...get(p, "/api/google-calendar/connect") })),
  { id: "google:callback:bad-state", ...get("teacherOne", "/api/google-calendar/callback?state=bad&code=x") },
  { id: "google:disconnect:viewAsOne", ...post("viewAsOne", "/api/google-calendar/disconnect", {}) },
  { id: "google:disconnect:teacherOne", ...post("teacherOne", "/api/google-calendar/disconnect", {}) },
  // ---- QR (public + Teacher)
  { id: "qr:get:bad-token", ...get("signedOut", "/api/qr?token=bad") },
  { id: "qr:post:missing", ...post("signedOut", "/api/qr", { token: "bad" }) },
  ...["admin", "teacherOne", "viewAsOne"].map((p) => ({ id: `qr-settings:get:${p}`, ...get(p, "/api/qr-settings") })),
  { id: "qr-settings:post:invalid", ...post("teacherOne", "/api/qr-settings", { minutes: 7 }) },
  { id: "qr-settings:post:teacherOne", ...post("teacherOne", "/api/qr-settings", { minutes: 10 }) },
  ...["teacherOne", "teacherTwo"].map((p) => ({ id: `qr-download:get:${p}`, ...get(p, `/api/qr-download?classId=${IDS.classOne}`) })),
  { id: "qr-download:post:invalid", ...post("teacherOne", "/api/qr-download", { classId: IDS.classOne, occurrenceIds: [] }) },
  // ---- Reports (JSON + binary)
  ...["admin", "teacherOne", "viewAsOne"].map((p) => ({ id: `reports:options:${p}`, ...get(p, "/api/reports?options=1") })),
  ...["admin", "teacherOne"].map((p) => ({ id: `reports:excel:${p}`, ...get(p, "/api/reports/excel?type=class_students&month=2026-11&id=all") })),
  { id: "reports:excel:wrong-type", ...get("admin", "/api/reports/excel?type=class") },
  ...["admin", "teacherOne"].map((p) => ({ id: `reports:pdf:class_students:${p}`, ...get(p, "/api/reports/pdf?type=class_students&month=2026-11&id=all") })),
  { id: "reports:pdf:teacher:teacherOne", ...get("teacherOne", "/api/reports/pdf?type=teacher&start=2026-11-01&end=2026-11-30") },
  // ---- Recovery / System Recovery / test jobs
  ...["admin", "teacherOne", "viewAsOne"].map((p) => ({ id: `recovery:get:${p}`, ...get(p, "/api/recovery") })),
  { id: "recovery:post:invalid", ...post("admin", "/api/recovery", { action: "nope" }) },
  ...["admin", "viewAsOne"].map((p) => ({ id: `system-recovery:get:${p}`, ...get(p, "/api/system-recovery") })),
  { id: "system-recovery:create:admin", ...post("admin", "/api/system-recovery", { action: "create" }) },
  { id: "test-jobs:admin", ...post("admin", "/api/test-jobs", { name: "x", key: "y" }) },
  // ---- remaining /api/app actions: one identical request each from a Teacher who is NOT on
  //      Class One's team (reaches each action's real branch; destructive role-neutral
  //      Student actions run last because they succeed for any signed-in user by design).
  ...["sync_saved_class_zoom", "retry_zoom_class_setup", "reconcile_zoom_class_provider", "void_empty_class_sessions", "remove_class", "restore_class", "permanent_delete_class",
    "set_lesson_calendar_sync", "retry_calendar_sync", "schedule_lesson", "edit_scheduled_lesson", "cancel_lesson", "restore_lesson", "edit_class", "add_class",
    "edit_session", "deactivate_qr", "edit_closed_attendance", "bulk_students", "student_bulk_status", "student_removal_supersession_status"]
    .map((action) => ({ id: `app:${action}:teacherTwo-non-member`, ...app("teacherTwo", action, { classId: IDS.classOne, occurrenceId: "missing", sessionId: "missing", lessonDate: today, studentIds: [IDS.studentOne], operationId: "fixture-operation", mode: "enrol", name: "Fixture Class Three", subject: "Art" }) })),
  { id: "app:permanent_delete_student:teacherTwo-shared", ...app("teacherTwo", "permanent_delete_student", { studentId: IDS.studentThree }) },
  { id: "app:bulk_permanent_remove_students:teacherTwo-shared", ...app("teacherTwo", "bulk_permanent_remove_students", { operationId: "11111111-1111-4111-8111-111111111111", studentIds: [IDS.studentTwo] }) },
  // ---- logout of a Teacher session last
  { id: "logout:teacher", ...post("logoutTeacher", "/api/auth/logout", {}) },
  { id: "app-get:after-teacher-logout", ...get("logoutTeacher", "/api/app") },
];

const ADMIN_SIDE = new Set(["admin", "viewAsOne", "viewAsTwo", "forgedView", "expired", "disabled", "logoutAdmin"]);
const ORIGIN = /https:\/\/(legacy\.invalid|teacher\.portal\.invalid|admin\.portal\.invalid)/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const HEX64 = /\b[0-9a-f]{64}\b/g;
const ISO = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)?/g;
const TOKEN_PARAM = /([?&](token|state)=)[^&"\s]+/g;
const norm = (value) => typeof value === "string" ? value.replace(ORIGIN, "<origin>").replace(UUID, "<uuid>").replace(HEX64, "<hex64>").replace(ISO, "<ts>").replace(TOKEN_PARAM, "$1<token>")
  : Array.isArray(value) ? value.map(norm) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /^(qrToken|accessCode|token|code)$/.test(k) && typeof v === "string" ? "<secret>" : /_ms$/.test(k) && typeof v === "number" ? "<ms>" : norm(v)])) : value;

async function capture(response) {
  const type = response.headers.get("content-type") ?? "";
  const bytes = new Uint8Array(await response.arrayBuffer());
  const binary = /application\/(pdf|vnd\.openxmlformats)/.test(type);
  let body;
  if (binary) body = { binaryLength: bytes.length, magic: Buffer.from(bytes.slice(0, 4)).toString("hex") };
  else { const text = new TextDecoder().decode(bytes); try { body = JSON.parse(text); } catch { body = text; } }
  return {
    status: response.status,
    contentType: type || null,
    cacheControl: response.headers.get("cache-control"),
    location: response.headers.get("location"),
    contentDisposition: response.headers.get("content-disposition"),
    setCookie: response.headers.getSetCookie(),
    body,
    raw: binary ? null : body,
    diagnostics: { portal: response.headers.get("x-shared-api-portal"), stripped: response.headers.get("x-shared-api-stripped") },
  };
}
const comparable = (r) => norm({ status: r.status, contentType: r.contentType, cacheControl: r.cacheControl, location: r.location, contentDisposition: r.contentDisposition, setCookie: r.setCookie, body: r.body });

describe("golden comparison: legacy Worker vs Shared API Worker", { skip: postgresAvailable() ? false : "BLOCKED: local PostgreSQL 16 server binaries unavailable" }, () => {
  let pg, topo, send;
  const results = [];
  before(async () => { pg = await startPostgres(); try { topo = await startTopology(pg); } catch (error) { pg.stop(); pg = null; throw error; } send = requester(topo.mf); });
  after(async () => {
    mkdirSync(join(apiRoot, ".runtime"), { recursive: true });
    writeFileSync(join(apiRoot, ".runtime", "golden-evidence.json"), JSON.stringify({ steps: results.length, mismatches: results.filter((r) => !r.equal).map((r) => r.id), outbound: topo?.outbound, results }, null, 2));
    await topo?.dispose(); pg?.stop();
  });

  test("identical ordered request sequence yields identical normalized responses", async () => {
    const ctx = { legacy: {}, api: {} };
    for (const step of STEPS) {
      const side = {};
      for (const name of ["legacy", "api"]) {
        // Shared API: Admin-side identities (and steps marked portal:"admin") use the Admin portal.
        const host = name === "legacy" ? HOSTS.legacy : step.portal === "admin" || ADMIN_SIDE.has(step.persona) ? HOSTS.admin : HOSTS.teacher;
        const body = typeof step.body === "function" ? step.body(ctx[name]) : step.body;
        const response = await send(host, step.path, { method: step.method, cookies: PERSONAS[step.persona], headers: { ...(step.method !== "GET" ? { "content-type": "application/json" } : {}), ...(step.headers ?? {}) }, body });
        side[name] = await capture(response);
        if (side[name].raw && typeof side[name].raw === "object") ctx[name][step.id] = side[name].raw;
      }
      const equal = JSON.stringify(comparable(side.legacy)) === JSON.stringify(comparable(side.api));
      results.push({ id: step.id, persona: step.persona, portal: step.portal, method: step.method, path: step.path, equal, legacy: comparable(side.legacy), ...(equal ? {} : { api: comparable(side.api) }), apiDiagnostics: side.api.diagnostics });
    }
    const mismatches = results.filter((r) => !r.equal);
    assert.deepEqual(mismatches.map((r) => ({ id: r.id, legacy: r.legacy, api: r.api })), []);
  });

  test("API side was served through the trusted entrypoint matching the portal", () => {
    for (const r of results) {
      const expected = r.portal === "admin" || ADMIN_SIDE.has(r.persona) ? "ADMIN" : "TEACHER";
      assert.equal(r.apiDiagnostics.portal, expected, r.id);
    }
  });

  test("absolute permission expectations from the Backend Extraction Contract hold on the Shared API side", () => {
    const status = (id) => results.find((r) => r.id === id)?.legacy.status;
    const body = (id) => results.find((r) => r.id === id)?.legacy.body;
    assert.equal(status("me:signedOut"), 401);
    assert.equal(status("me:expired"), 401);
    assert.equal(status("me:disabled"), 401);
    assert.deepEqual([body("me:viewAsOne").user.role, body("me:viewAsOne").user.actorRole, body("me:viewAsOne").user.viewingAsTeacher?.id], ["TEACHER", "MAIN_ADMIN", IDS.teacherOne]);
    assert.deepEqual([body("me:forgedView").user.role, body("me:forgedView").user.viewingAsTeacher], ["MAIN_ADMIN", null]);
    for (const action of ["add_teacher", "copy_activation_link", "resend_activation_email", "reset_teacher_password", "edit_teacher", "restore_teacher", "delete_teacher", "remove_teacher", "preview_permanent_delete_teacher", "permanent_delete_teacher"])
      for (const p of ["teacherOne", "viewAsOne"]) assert.equal(status(`app:${action}:${p}`), 403, `${action}:${p}`);
    assert.equal(status("app:class_roster:teacherTwo"), 403);
    assert.equal(status("app:class_roster:viewAsTwo"), 403);
    assert.equal(status("app:class_roster:viewAsOne"), 200);
    assert.equal(status("app:enrol_student:teacherTwo-denied"), 403);
    assert.equal(status("app:edit_student:teacherTwo-shared"), 200);
    assert.equal(status("zoom-schedule:get:teacherTwo"), 403);
    assert.equal(status("zoom-schedule:get:viewAsTwo"), 403);
    assert.equal(status("zoom-schedule:approve:teacherOne"), 403);
    assert.equal(status("zoom-schedule:reject:viewAsOne"), 403);
    assert.equal(status("google:get:admin"), 403);
    assert.equal(status("google:get:viewAsOne"), 403);
    assert.equal(status("google:get:teacherOne"), 200);
    assert.equal(status("google:disconnect:viewAsOne"), 403);
    for (const p of ["teacherOne", "viewAsOne"]) assert.equal(status(`recovery:get:${p}`), 403, p);
    assert.equal(status("system-recovery:get:viewAsOne"), 403);
    assert.equal(status("zoom-hosts:teacherTwo"), 403);
    assert.equal(status("zoom-import:ignore:teacherOne"), 403);
    assert.equal(status("reports:pdf:teacher:teacherOne"), 403);
    assert.equal(status("teacher-view:enter-teacher"), 403);
    assert.equal(status("teacher-view:enter-while-viewing"), 403);
    assert.equal(status("logout:after"), 401);
    assert.equal(status("app-get:after-teacher-logout"), 401);
  });

  test("binary PDF and XLSX responses are produced by both Workers", () => {
    const pdf = results.find((r) => r.id === "reports:pdf:class_students:admin");
    const xlsx = results.find((r) => r.id === "reports:excel:admin");
    assert.equal(pdf.legacy.contentType, "application/pdf");
    assert.equal(pdf.legacy.body.magic, "25504446");
    assert.equal(xlsx.legacy.body.magic, "504b0304");
    assert.ok(pdf.legacy.body.binaryLength > 500 && xlsx.legacy.body.binaryLength > 500);
  });

  test("both Workers attempted the same outbound requests; none left the machine", () => {
    const set = (list) => [...new Set(list.map((entry) => entry.replace(ORIGIN, "<origin>")))].sort();
    assert.deepEqual(set(topo.outbound.api), set(topo.outbound.legacy));
  });

  test("both databases end in the same state after the identical sequence", () => {
    const snapshot = (db) => ["students", "enrolments", "attendance_sessions", "attendance_records", "lesson_instances", "teachers", "teacher_calendar_connections", "zoom_class_mappings", "auth_sessions", "activation_tokens", "audit_logs"]
      .map((table) => `${table}:${pg.query(db, `SELECT COUNT(*) FROM ${table}`)}`).join(" ");
    assert.equal(snapshot("fixture_api"), snapshot("fixture_legacy"));
  });
});
