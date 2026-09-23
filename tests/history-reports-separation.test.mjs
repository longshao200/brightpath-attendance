import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const pdf = await readFile(new URL("../app/api/reports/pdf/route.ts", import.meta.url), "utf8");

test("Attendance History remains Session-oriented and filterable", () => {
  assert.match(api, /WHERE s\.status='CLOSED'/);
  assert.match(page, /Detailed Attendance Sessions/);
  assert.match(page, /historyStartDate/);
  assert.match(page, /historyTeacherFilter/);
  assert.match(page, /historyStudentFilter/);
  assert.match(page, /historyStatusFilter/);
  assert.match(page, /historyTypeFilter/);
  assert.match(page, /View Attendance/);
});

test("Reports provide role-aware Teacher, Class and Student tables", () => {
  assert.match(page, /Choose a report, month and record to view/);
  assert.match(page, /Attendance Completed/);
  assert.match(page, /headers=\{\["Student","Present","Absent","Leave"\]\}/);
  assert.match(page, /Recent Lessons/);
  assert.match(page, /All My Students|All Students/);
  assert.doesNotMatch(page, /Attendance Distribution|Required Records/);
});

test("Report actions carry period and entity scope into History", () => {
  assert.match(page, /openHistory\(\{classId:/);
  assert.match(page, /startDate:String\(row\.lesson_date\)/);
  assert.match(page, /setHistoryStartDate/);
  assert.match(page, /setHistoryEndDate/);
});

test("PDF is a structured report using authoritative finalized records", () => {
  assert.match(pdf, /s\.status='CLOSED'/);
  assert.match(pdf, /Student attendance summary/);
  assert.match(pdf, /Recent completed lessons/);
  assert.match(pdf, /"Content-Type":"application\/pdf"/);
  assert.match(pdf, /function wrap/);
  assert.doesNotMatch(pdf, /window\.print/);
});
