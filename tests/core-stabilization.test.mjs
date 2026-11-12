import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const publicQr = await readFile(new URL("../app/qr/page.tsx", import.meta.url), "utf8");
const malaysiaFormatting = await readFile(new URL("../lib/malaysia-date-time.ts", import.meta.url), "utf8");
const lessonTimeSource = await readFile(new URL("../lib/lesson-time.ts", import.meta.url), "utf8");
const lessonTimeJs = ts.transpileModule(lessonTimeSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const lessonTime = await import(`data:text/javascript;base64,${Buffer.from(lessonTimeJs).toString("base64")}`);
const adapterSource = await readFile(new URL("../lib/postgres-d1-adapter.ts", import.meta.url), "utf8");
const normalizerSource = adapterSource.slice(adapterSource.indexOf("export function normalizePostgresRow"), adapterSource.indexOf("function asDatabaseResult"));
const normalizerJs = ts.transpileModule(`${normalizerSource}\nexport { normalizePostgresRow };`, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { normalizePostgresRow } = await import(`data:text/javascript;base64,${Buffer.from(normalizerJs).toString("base64")}`);

test("Monday 14 Sep 2026 PostgreSQL time is current and AVAILABLE during its Malaysia lesson window", () => {
  const now = Date.parse("2026-09-14T21:30:00+08:00");
  const timing = lessonTime.malaysiaLessonTiming("2026-09-14", "21:10:00", "23:00:00", now);
  assert.equal(new Date("2026-09-14T00:00:00Z").getUTCDay(), 1);
  assert.equal(timing.active, true);
  assert.equal(timing.before, false);
  assert.equal(timing.ended, false);
  assert.match(api, /attendanceState = session\?\.status === "CLOSED"[\s\S]*timing\.active \? "AVAILABLE"/);
});

test("lesson boundaries and overnight windows use Malaysia calendar time", () => {
  assert.equal(lessonTime.malaysiaLessonTiming("2026-09-14", "21:10:00", "23:00:00", Date.parse("2026-09-14T21:09:00+08:00")).before, true);
  assert.equal(lessonTime.malaysiaLessonTiming("2026-09-14", "21:10:00", "23:00:00", Date.parse("2026-09-14T21:10:00+08:00")).active, true);
  assert.equal(lessonTime.malaysiaLessonTiming("2026-09-14", "21:10:00", "23:00:00", Date.parse("2026-09-14T23:00:00+08:00")).ended, true);
  assert.equal(lessonTime.malaysiaLessonTiming("2026-09-14", "23:30:00", "00:30:00", Date.parse("2026-09-15T00:10:00+08:00")).active, true);
});

test("PostgreSQL DATE columns retain a canonical date-only JSON contract", () => {
  const row = normalizePostgresRow({ lesson_date: new Date("2026-09-14T00:00:00.000Z"), original_occurrence_date: "2026-09-22T00:00:00.000Z", created_at: new Date("2026-09-14T10:00:00.000Z") });
  assert.equal(row.lesson_date, "2026-09-14");
  assert.equal(row.original_occurrence_date, "2026-09-22");
  assert.equal(row.created_at, "2026-09-14T10:00:00.000Z");
});

test("central Students render immediately and enrolment projects its authoritative roster", () => {
  const manager = page.match(/function ManageEnrolmentDialog[\s\S]*?function EditSessionDialog/)?.[0] ?? "";
  assert.match(manager, /const results = data\.students/);
  assert.match(manager, /Central Student Database/);
  assert.match(manager, /Enrolled/);
  assert.match(manager, /await post\(\{ action: "enrol_student"/);
  assert.equal((manager.match(/action: "enrol_student"/g) ?? []).length, 1);
  const enrolFlow = manager.match(/async function enrol[\s\S]*?async function remove/)?.[0] ?? "";
  assert.match(enrolFlow, /post\([\s\S]*?, false\)/);
  assert.doesNotMatch(enrolFlow, /await refreshRoster\(\)/);
  assert.match(page, /name="classId" value=\{studentClassId\}/);
  assert.match(manager, /Array\.isArray\(result\.roster\)[\s\S]*setCurrent/);
  assert.doesNotMatch(enrolFlow, /refreshApp|await load|void load/);
  assert.match(page, /if \(version !== dataVersion\.current\) return/);
});

test("exact duplicate Classes require an explicit Create Anyway decision", () => {
  assert.match(api, /code: "EXACT_DUPLICATE_CLASS"/);
  assert.match(api, /body\.allowDuplicate !== true/);
  assert.match(page, /duplicateClassPayload[\s\S]*allowDuplicate: true/);
});

test("safe Class cleanup is owner-scoped, removes enrolments, and preserves Student identities", () => {
  const deletion = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
  assert.match(deletion, /ensureClassLifecycleAccess\(user, classId\)/);
  assert.match(deletion, /DELETE FROM enrolments WHERE class_id=\?/);
  assert.doesNotMatch(deletion, /DELETE FROM students/);
  assert.doesNotMatch(deletion, /DELETE FROM (attendance_records|attendance_sessions|lesson_instances|classes)\b/);
  assert.match(deletion, /UPDATE classes SET status='ARCHIVED'.*WHERE id=\?/);
  assert.match(deletion, /UPDATE recovery_snapshots SET restore_status='AVAILABLE'/);
  assert.doesNotMatch(deletion, /OPEN Attendance Session[\s\S]*Close or discard/);
});

test("full application payload has no runaway interval and reminders stay outside HTTP app route", () => {
  const homePolling = page.match(/const load = useCallback[\s\S]*?if \(!notice/)?.[0] ?? "";
  assert.doesNotMatch(homePolling, /setInterval/);
  assert.match(page, /action: "session_roster"/);
  assert.doesNotMatch(api, /processDueReminders/);
});

test("fast mutations reconcile local projections before version-guarded background loading", () => {
  const postFlow = page.match(/async function post[\s\S]*?async function logout/)?.[0] ?? "";
  assert.match(postFlow, /targetedActions = new Set/);
  assert.match(postFlow, /applyAuthoritativeRoster/);
  assert.match(postFlow, /result\.student[\s\S]*result\.class[\s\S]*result\.session/);
  assert.match(postFlow, /\["close_session", "edit_closed_attendance"\]\.includes\(String\(payload\.action\)\) && result\.session[\s\S]*applyAttendanceFinalization\(current, result\)[\s\S]*void load\(version\)/);
  assert.match(page, /if \(version !== dataVersion\.current\) return/);
  assert.match(api, /case "enrol_student"[\s\S]*roster: results\[1\]\.results/);
  assert.match(api, /case "remove_enrolment"[\s\S]*roster: results\[2\]\.results/);
});

test("Live Attendance loads authoritatively and prevents older polls from replacing newer writes", () => {
  const live = page.match(/function LiveSession[\s\S]*?function HistoryDetail/)?.[0] ?? "";
  assert.match(live, /rosterLoading/);
  assert.match(live, /Loading current roster/);
  assert.doesNotMatch(live, /rosterLoading \? "0 \/ 0/);
  assert.match(live, /version >= appliedVersion\.current/);
  assert.match(live, /"roster" in result[\s\S]*appliedVersion\.current = version[\s\S]*setRoster/);
  assert.match(live.match(/async function mark[\s\S]*?async function finish/)?.[0] ?? "", /"finalized" in result && result.finalized\) await refresh\(\)/);
  assert.match(api, /case "set_attendance"[\s\S]*roster: projectSessionRoster\(rosterRows\)/);
});

test("operational and public QR surfaces share Malaysia-facing date formatting", () => {
  assert.match(malaysiaFormatting, /export function formatMalaysiaDate/);
  assert.match(page, /formatMalaysiaDate\(session\.lesson_date\)/);
  assert.match(page, /formatMalaysiaDate\(s\.lesson_date\)/);
  assert.match(publicQr, /formatMalaysiaDate\(session\.lessonDate\)/);
  assert.doesNotMatch(publicQr, /String\(session\.lessonDate\)/);
});
