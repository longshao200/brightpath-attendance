import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("Class Detail uses the requested responsive operational layout", () => {
  const detail = page.match(/function ClassDetail[\s\S]*?function ReportsPanel/)?.[0] ?? "";
  assert.match(detail, /lg:grid-cols-\[minmax\(0,1\.65fr\)_minmax\(320px,1fr\)\]/);
  assert.match(detail, /Lessons & Attendance/);
  assert.match(detail, /Attendance History/);
  assert.match(detail, /Current Students \(\{students\.length\}\)/);
  assert.ok(detail.indexOf("Lessons & Attendance") < detail.indexOf("Attendance History"));
});

test("Class Detail history is recent, class-scoped, and traceable", () => {
  assert.match(page, /data\.history\.filter\(\(row\) => row\.class_id === classRow\.id\)/);
  assert.match(page, /history\.slice\(0,8\)/);
  assert.match(page, /aria-label="View Attendance"/);
  assert.match(page, /setHistoryClassFilter\(String\(selectedClass\.id\)\)/);
  assert.match(page, /visibleHistory\.map/);
});

test("Current Students stays connected to enrolments and authorized actions", () => {
  assert.match(page, /function activeRosterForClass/);
  assert.match(page, /activeRosterForClass\(data, classRow\.id\)/);
  assert.match(page, /Enrol Student/);
  assert.match(page, /remove_enrolment/);
  assert.match(page, /aria-label="View Student"/);
  assert.match(page, /aria-label="Edit Student"/);
  assert.match(page, /aria-label="Remove from Class"/);
  assert.match(page, /students\.slice\(0,5\)\.map\(studentCard\)/);
  assert.match(page, /View all \{students\.length\} students/);
  assert.match(page, /open=\{showAllStudents\}/);
  assert.match(page, />No students enrolled</);
});
