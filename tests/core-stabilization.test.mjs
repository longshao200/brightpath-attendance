import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const lessonTimeSource = await readFile(new URL("../lib/lesson-time.ts", import.meta.url), "utf8");
const lessonTimeJs = ts.transpileModule(lessonTimeSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const lessonTime = await import(`data:text/javascript;base64,${Buffer.from(lessonTimeJs).toString("base64")}`);

test("Monday 14 Sep 2026 PostgreSQL time is current and AVAILABLE during its Malaysia lesson window", () => {
  const now = Date.parse("2026-09-14T21:30:00+08:00");
  const timing = lessonTime.malaysiaLessonTiming("2026-09-14", "21:10:00", "23:00:00", now);
  assert.equal(new Date("2026-09-14T00:00:00Z").getUTCDay(), 1);
  assert.equal(timing.active, true);
  assert.equal(timing.before, false);
  assert.equal(timing.ended, false);
  assert.match(api, /attendanceState = session\?\.status === "CLOSED"[\s\S]*timing\.active \? "AVAILABLE"/);
});

test("central Students render immediately and search only filters; enrolment reloads all shared views", () => {
  const manager = page.match(/function ManageEnrolmentDialog[\s\S]*?function EditSessionDialog/)?.[0] ?? "";
  assert.match(manager, /const results = data\.students/);
  assert.match(manager, /Central Student Database/);
  assert.match(manager, /Enrolled/);
  assert.match(manager, /await post\(\{ action: "enrol_student"/);
  assert.match(page, /await load\(\);[\s\S]*return result/);
});

test("safe Class cleanup is owner-scoped, removes enrolments, and preserves Student identities", () => {
  const deletion = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
  assert.match(deletion, /ensureClassLifecycleAccess\(user, classId\)/);
  assert.match(deletion, /DELETE FROM enrolments WHERE class_id=\?/);
  assert.doesNotMatch(deletion, /DELETE FROM students/);
  assert.match(deletion, /OPEN Attendance Session[\s\S]*Close or discard/);
  assert.match(deletion, /historical Attendance[\s\S]*preserve Attendance History/);
});

test("full application payload has no runaway interval and reminders stay outside HTTP app route", () => {
  const homePolling = page.match(/const load = useCallback[\s\S]*?if \(!notice/)?.[0] ?? "";
  assert.doesNotMatch(homePolling, /setInterval/);
  assert.match(page, /action: "session_roster"/);
  assert.doesNotMatch(api, /processDueReminders/);
});
