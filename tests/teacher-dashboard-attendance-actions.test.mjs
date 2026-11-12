import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const board = await readFile(new URL("../components/teacher-weekly-board.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");

test("current Dashboard attendance starts QR for the exact selected occurrence", () => {
  assert.match(page, /const attendanceMode = qrWindow\(row\)\.active \? "QR"/);
  assert.match(page, /action: "start_session", attendanceMode, classId: row\.class_id, lessonDate: row\.lesson_date, occurrenceId/);
  assert.doesNotMatch(page.slice(page.indexOf("async function openDashboardAttendance"), page.indexOf("async function logout")), /attendanceMode: "MANUAL"/);
  assert.match(page, /if \(session\?\.id\) \{ setActiveSession\(session\); return true; \}/);
});

test("current card and Lesson Details share state labels and one handler", () => {
  assert.match(board, /const attendanceLabel = \(lesson: TimetableLesson\)/);
  assert.match(board, /status === "NOW"[\s\S]*return "Take Attendance"/);
  assert.match(board, /attendanceState === "OPEN"[\s\S]*return "Continue Attendance"/);
  assert.match(board, /attendanceState === "CLOSED"[\s\S]*return "View Attendance"/);
  assert.match(board, /status === "ATTENDANCE REQUIRED"[\s\S]*return "Complete Attendance"/);
  assert.equal((board.match(/openAttendance\(/g) ?? []).length, 3);
  assert.match(page, /openLesson=\{openDashboardAttendance\}/);
});

test("future, cancelled, replaced, and covered lessons expose no attendance action", () => {
  assert.match(board, /lesson\.status === "CANCELLED" \|\| lesson\.status === "REPLACED" \|\| lesson\.attendanceState === "REPLACED"/);
  assert.match(board, /if \(status === "ATTENDANCE REQUIRED"\) return "Complete Attendance";\s*if \(lesson\.attendanceState === "OPEN"\) return "Continue Attendance";\s*return null/);
});

test("OPEN and CLOSED Dashboard actions never call start_session", () => {
  const handler = page.slice(page.indexOf("async function openDashboardAttendance"), page.indexOf("async function logout"));
  assert.match(handler, /state === "OPEN"[\s\S]*setActiveSession\(session\)/);
  assert.match(handler, /state === "CLOSED"[\s\S]*setHistorySession\(finalized\)/);
  assert.ok(handler.indexOf('state === "OPEN"') < handler.indexOf('action: "start_session"'));
  assert.ok(handler.indexOf('state === "CLOSED"') < handler.indexOf('action: "start_session"'));
});

test("past missing attendance remains manual and live timing remains server enforced", () => {
  assert.match(page, /timing\.ended && state === "NOT_RECORDED" \? "MANUAL" : null/);
  assert.match(api, /attendanceMode === "QR" && !qrWindow/);
  assert.match(api, /attendanceMode === "MANUAL" && !timing\.ended/);
});

test("repeated clicks are locked and the server reuses the existing QR session payload", () => {
  assert.match(page, /if \(!attendanceMode \|\| dashboardAttendanceLock\.current\) return false/);
  assert.match(page, /dashboardAttendanceLock\.current = lesson\.key/);
  assert.match(api, /if \(duplicateSession\)[\s\S]*existing: true[\s\S]*session:/);
  assert.match(api, /qr_access_code: qrToken/);
  assert.match(api, /roster: projectedRoster/);
});

test("substitute authorization and public QR privacy remain on existing server paths", () => {
  assert.match(api, /ensureLessonAttendanceAccess\(user, occurrenceId\)/);
  assert.match(api, /const actualTeacherId = classRow\.teacher_id \?\? user\.teacherId \?\? null/);
  assert.doesNotMatch(page, /\/api\/qr/);
});
