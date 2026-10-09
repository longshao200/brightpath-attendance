import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const adapter = await readFile(new URL("../lib/postgres-d1-adapter.ts", import.meta.url), "utf8");
const reminders = await readFile(new URL("../lib/email-notifications.ts", import.meta.url), "utf8");
const pdf = await readFile(new URL("../app/api/reports/pdf/route.ts", import.meta.url), "utf8");
const renderer = await readFile(new URL("../lib/report-pdf-renderer.mjs", import.meta.url), "utf8");

const reportDates=await readFile(new URL("../components/report-date-filter.tsx",import.meta.url),"utf8");

test("Student insert binds all eleven columns and create-plus-enrol is atomic", () => {
  const creation = api.match(/case "add_student"[\s\S]*?case "archive_student"/)?.[0] ?? "";
  const insert = creation.match(/INSERT INTO students[\s\S]*?user\.id\)/)?.[0] ?? "";
  assert.equal((insert.match(/\?/g) ?? []).length, 11);
  assert.match(insert, /guardianContact \|\| null/);
  assert.match(creation, /db\.batch\(statements\)/);
  assert.match(adapter, /async batch[\s\S]*?beginTransaction\(client\)[\s\S]*?COMMIT[\s\S]*?ROLLBACK/);
  assert.doesNotMatch(creation, /DUPLICATE_STUDENT/);
  assert.match(api, /Unable to save this change\. Please check the details and try again\./);
});

test("Class dates derive a readonly weekday in create and edit UI and API", () => {
  for (const day of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) assert.match(page, new RegExp(day));
  assert.match(page, /WeeklyScheduleEditor/);
  assert.match(page, /weekdayFromCalendarDate/);
  assert.match(page, /Day<Input[^>]*readOnly value=\{WEEKDAYS\[slot.weekday\]\}/);
  assert.doesNotMatch(page, /Confirm this deliberate exception|allowWeekdayMismatch/);
  assert.match(api, /deriveClassWeekday\(startDate\)/);
  assert.doesNotMatch(api, /WEEKDAY_MISMATCH|allowWeekdayMismatch/);
});

test("Reports are role-aware, compact and table first", () => {
  assert.match(page, /\['class_students','Class Student List'\]/);
  assert.match(reportDates, /"Report month"/);
  assert.match(reportDates, /type="month"/);
  assert.match(reportDates, /This Week/);
  assert.match(reportDates, /\['custom', 'Custom'\]/);
  assert.match(page, /All Teachers/);
  assert.match(page, /All Classes/);
  assert.match(page, /All My Students|All Students/);
  assert.match(page, /headers=\{\["Student","Present","Absent","Leave"\]\}/);
  assert.doesNotMatch(page, /Attendance Distribution|Required Records/);
});

test("PDF uses a downloadable blob backed by a real contextual PDF response", () => {
  assert.match(page, /fetch\(`\/api\/reports\/pdf/);
  assert.match(page, /URL\.createObjectURL/);
  assert.match(page, /link\.download/);
  assert.match(pdf, /"Content-Type":"application\/pdf"/);
  assert.match(pdf, /Teacher Attendance Report|\$\{type\[0\]\.toUpperCase\(\)\+type\.slice\(1\)\} Attendance Report/);
  assert.match(pdf, /Attendance Report/);
  assert.match(pdf, /filename=/);
  assert.match(pdf, /buildStudentAttendanceSummary\(rows\)/);
  assert.match(pdf, /heading:"Attendance by Lesson"/);
  assert.match(pdf, /makeReportPdf\(/);
});

test("Reminder delivery is T-30, T-5 and end-10 while retaining the durable identifier", () => {
  assert.match(reminders, /CLASS_END_5_MIN/);
  assert.match(reminders, /: -10/);
  assert.match(reminders, /Class starts in 30 minutes/);
  assert.match(reminders, /Class starts in 5 minutes/);
  assert.match(reminders, /Class ends in 10 minutes/);
  assert.match(reminders, /ON CONFLICT \(occurrence_key, reminder_type\)/);
});
