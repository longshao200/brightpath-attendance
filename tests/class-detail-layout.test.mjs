import { homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await homePageSource();
const studentsDialog = await readFile(new URL("../components/class-students-dialog.tsx", import.meta.url), "utf8");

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
  assert.match(page, /<AttendanceHistoryTable rows=\{visibleHistory\}/);
});

test("Current Students preview stays compact and exposes the total", () => {
  const detail = page.match(/function ClassDetail[\s\S]*?function ReportsPanel/)?.[0] ?? "";
  assert.match(page, /function activeRosterForClass/);
  assert.match(detail, /activeRosterForClass\(data, classRow\.id\)/);
  assert.match(detail, /Current Students \(\{students\.length\}\)/);
  assert.match(detail, /buildClassStudentsPreview\(students\)/);
  assert.match(detail, /studentPreview\.preview\.map/);
  assert.match(detail, /studentPreview\.actionLabel/);
});

test("full Current Students view owns accessible authorized actions", () => {
  const detail = page.match(/function ClassDetail[\s\S]*?function ReportsPanel/)?.[0] ?? "";
  assert.match(studentsDialog, /students\.map/);
  assert.match(studentsDialog, /aria-label="View Student"/);
  assert.match(studentsDialog, /aria-label="Edit Student"/);
  assert.match(studentsDialog, /aria-label="Remove Student"/);
  assert.match(studentsDialog, /!removed&&/);
  assert.doesNotMatch(studentsDialog, /fetch\s*\(/);
  assert.match(detail, /<ClassStudentsDialog[^\n]*students=\{students\}/);
  assert.match(detail, /Enrol Student/);
  assert.match(page, /remove_enrolment/);
});

test("classes with five or fewer Students can still open the complete action view", () => {
  const detail = page.match(/function ClassDetail[\s\S]*?function ReportsPanel/)?.[0] ?? "";
  assert.match(detail, /studentPreview\.actionLabel/);
  assert.match(detail, /onClick=\{\(\)=>setStudentsOpen\(true\)\}/);
});
