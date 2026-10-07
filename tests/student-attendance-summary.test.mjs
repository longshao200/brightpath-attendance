import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const summarySource = fs.readFileSync("lib/attendance-report-summary.ts", "utf8");
const pdf = fs.readFileSync("app/api/reports/pdf/route.ts", "utf8");
const renderer = fs.readFileSync("lib/report-pdf-renderer.mjs", "utf8");
const page = fs.readFileSync("app/page.tsx", "utf8");

test("student summary uses one authoritative row set and explicit attendance states", () => {
  assert.match(summarySource, /\["PRESENT", "LATE", "ABSENT", "LEAVE"\]/);
  assert.match(summarySource, /item\.totalLessons \+= 1/);
  assert.match(summarySource, /item\.present \/ item\.totalLessons/);
  assert.match(summarySource, /item\.totalLessons \?/);
});

test("browser and PDF share the same summary aggregator and retain details", () => {
  assert.match(page, /buildStudentAttendanceSummary\(chosenRecords\)/);
  assert.match(pdf, /buildStudentAttendanceSummary\(rows\)/);
  for (const source of [page, pdf]) {
    assert.match(source, /Attendance summary|ATTENDANCE SUMMARY/);
    assert.match(source, /Detailed attendance|DETAILED ATTENDANCE/);
    assert.match(source, /Attendance Rate/);
  }
});

test("report query excludes future, cancelled, replaced-original, and out-of-range lessons", () => {
  assert.match(pdf, /li\.lesson_date>=\?/);
  assert.match(pdf, /li\.lesson_date<=\?/);
  assert.match(pdf, /li\.status NOT IN \('CANCELLED','REPLACED'\)/);
  assert.match(pdf, /li\.type IN \('REGULAR','EXTRA','REPLACEMENT'\)/);
  assert.match(pdf, /c\.teacher_id=\?/);
});

test("all-Student and single-Student exports use compact summary then one detail table", () => {
  assert.match(pdf, /headers:\["Student","Total Lessons","Present","Absent","Leave","Attendance Rate"\]/);
  assert.match(pdf, /headers:\["Student","Date","Class","Status"\]/);
  assert.match(page, /aria-label="Attendance summary"/);
});

test("aggregation is linear and does not issue a query per Student", () => {
  assert.doesNotMatch(summarySource, /prepare\(|SELECT |await /);
  assert.match(summarySource, /const summaries = new Map/);
});

test("PDF preserves Chinese and English Student names with a Unicode CJK font", () => {
  assert.match(renderer, /UniGB-UCS2-H/);
  assert.match(renderer, /utf16Hex/);
  assert.doesNotMatch(renderer, /function safe[^\n]*normalize\("NFKD"\)/);
});
