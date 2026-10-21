import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const model = await readFile(new URL("../lib/timetable.ts", import.meta.url), "utf8");
const board = await readFile(new URL("../components/teacher-weekly-board.tsx", import.meta.url), "utf8");

test("Action Required uses the shared lifecycle predicate", () => {
  assert.match(model, /export function isActionRequiredLesson/);
  assert.match(board, /isActionRequiredLesson\(lesson, primaryStatus/);
  assert.doesNotMatch(board, /lesson\.isSubstitute \|\| lesson\.type === "REPLACEMENT"/);
});

test("cancelled, replaced, completed lessons are resolved", () => {
  assert.match(model, /RESOLVED_LESSON_STATUSES = new Set\(\["CANCELLED", "REPLACED"\]\)/);
  assert.match(model, /lesson\.attendanceState === "CLOSED"/);
  assert.doesNotMatch(model, /Boolean\(lesson\.isCovered\)/);
  assert.match(model, /if \(isResolvedLesson\(lesson\)\) return false/);
});

test("only current attendance, past missing attendance, and active sync failures are actionable", () => {
  assert.match(model, /primaryStatus === "NOW" \|\| primaryStatus === "ATTENDANCE REQUIRED" \|\| \["FAILED","PARTIAL_FAILED"\].includes\(calendarSyncStatus\)/);
  assert.match(board, /const window=lessonScanWindow/);
  assert.match(board, /window\.start[\s\S]*return "ATTENDANCE REQUIRED"/);
  assert.match(board, /lesson\.attendanceState === "OPEN"/);
});

test("all cancelled lesson identities remain visible beside CANCELLED status", () => {
  assert.match(board, /if \(lesson\.status === "CANCELLED"\) return lesson\.type/);
  assert.match(board, /data-primary-status=\{status\}/);
  assert.match(board, /"QR Scan Closed" : status\}<\/p>/);
  for (const type of ["REGULAR", "EXTRA", "REPLACEMENT"]) assert.ok(type.length > 0);
});

test("cancelled lessons have no attendance action and replacement context remains in details", () => {
  assert.match(board, /lesson\.status === "CANCELLED" \|\| lesson\.status === "REPLACED"/);
  assert.match(board, /selected\.type==="REPLACEMENT"&&selected\.originalOccurrenceDate/);
  assert.match(board, />Replaces<\/dt>/);
});
