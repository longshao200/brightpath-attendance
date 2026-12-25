import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const board = await readFile(new URL("../components/teacher-weekly-board.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const recovery = await readFile(new URL("../lib/recovery-snapshots.ts", import.meta.url), "utf8").catch(() => "");

test("Dashboard Open Class resolves classId, closes lesson detail, and preserves lesson context", () => {
  assert.match(board, /openClass: \(lesson: TimetableLesson\) => void/);
  assert.match(board, /setSelected\(null\); props\.openClass\(lesson\)/);
  assert.match(page, /function openDashboardClass\(lesson: \{ classId: string; key: string \}\)/);
  assert.match(page, /findClass\(lesson\.classId\)/);
  assert.match(page, /lesson-\$\{lesson\.key\}/);
});

test("Dashboard Open Class fails safely for an unresolved class", () => {
  assert.match(board, /disabled=\{!canOpenClass\(focus\)\}/);
  assert.match(board, /disabled=\{!canOpenClass\(selected\)\}/);
  assert.match(page, /This Class is no longer available/);
});

test("permanent removal uses short copy with authorized removal and retained recovery identity", () => {
  const dialog = page.match(/function PermanentDeleteClassDialog[\s\S]*?function PermanentDeleteStudentDialog/)?.[0] ?? "";
  const action = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
  assert.match(dialog, /Permanently Remove Class\?/);
  assert.match(dialog, /Main Admin can recover this Class for 90 days; then removal is final/);
  assert.doesNotMatch(dialog, /normal Class Restore|BrightPath-mapped Google events|future Calendar behavior|system architecture/);
  assert.match(action, /ensureClassLifecycleAccess\(user, classId\)/);
  assert.match(action, /UPDATE classes SET status='ARCHIVED'.*WHERE id=\?/);
  assert.doesNotMatch(action, /DELETE FROM (classes|attendance_sessions|attendance_records|lesson_instances)\b/);
  assert.match(action + recovery, /recovery|snapshot/i);
});

test("Class header separates Auto Sync preference from operational failure", () => {
  assert.match(page, /enabled \? "Auto Sync On" : "Auto Sync Off"/);
  // Owner rule 2026-12-25: the failure stays in the data and is not shown.
  assert.doesNotMatch(page, />Sync Failed<|Calendar partially failed/);
  assert.match(page, /Retry Calendar sync/);
  assert.doesNotMatch(page, /Sync Issue/);
  assert.match(api, /THEN 'SYNC_FAILED'/);
  assert.match(page, /Sync future lessons to Google Calendar/);
  assert.match(page, /CalendarStatusBadge enabled=\{Boolean\(classRow\.calendar_sync_enabled\)\}/);
});
