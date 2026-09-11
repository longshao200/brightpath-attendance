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

test("Reports provide analysis instead of duplicating raw History", () => {
  assert.match(page, /General Attendance Report/);
  assert.match(page, /Completed Lessons/);
  assert.match(page, /Attendance Distribution/);
  assert.match(page, /Student Attendance Summary/);
  assert.match(page, /Teacher Attendance Summary/);
  assert.match(page, /Class Performance Summary/);
  assert.match(page, /type === "student" \? "student_id" : type === "teacher" \? "teacher_id" : "class_id"/);
  assert.match(pdf, /type === "student" \? "student_name" : type === "teacher" \? "teacher_name" : "class_name"/);
  assert.doesNotMatch(page, /Supporting Attendance Records/);
});

test("Report drill-down carries analytical scope into History", () => {
  assert.match(page, /View Attendance History/);
  assert.match(page, /type === "class" && selected !== "all"/);
  assert.match(page, /type === "student" && selected !== "all"/);
  assert.match(page, /type === "teacher" && selected !== "all"/);
  assert.match(page, /setHistoryStartDate/);
  assert.match(page, /setHistoryEndDate/);
});

test("PDF is a real analytical report using the same finalized records", () => {
  assert.match(pdf, /s\.status='CLOSED'/);
  assert.match(pdf, /Completed lessons:/);
  assert.match(pdf, /Attendance rate:/);
  assert.match(pdf, /Content-Type": "application\/pdf"/);
  assert.doesNotMatch(pdf, /Method \| Teacher/);
  assert.doesNotMatch(pdf, /window\.print/);
});
