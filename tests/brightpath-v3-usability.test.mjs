import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const adapter = await readFile(new URL("../lib/postgres-d1-adapter.ts", import.meta.url), "utf8");
const reminders = await readFile(new URL("../lib/email-notifications.ts", import.meta.url), "utf8");


test("Student insert includes separate parent phones and legacy contacts; create-plus-enrol stays atomic", () => {
  const creation = api.match(/case "add_student"[\s\S]*?case "archive_student"/)?.[0] ?? "";
  const insert = creation.match(/INSERT INTO students[\s\S]*?\.bind\(studentId,[^;]+/)?.[0] ?? "";
  assert.equal((insert.match(/\?/g) ?? []).length, 13);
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
// Superseded report/source assertion: verified by monthly-reports-runtime and report-date-filter-runtime.

// Superseded report/source assertion: verified by monthly-reports-runtime and report-date-filter-runtime.


test("Reminder delivery is T-30, T-5 and end-10 while retaining the durable identifier", () => {
  assert.match(reminders, /CLASS_END_5_MIN/);
  assert.match(reminders, /: -10/);
  assert.match(reminders, /Class starts in 30 minutes/);
  assert.match(reminders, /Class starts in 5 minutes/);
  assert.match(reminders, /Class ends in 10 minutes/);
  assert.match(reminders, /ON CONFLICT \(occurrence_key, reminder_type\)/);
});
