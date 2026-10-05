import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Create and Edit Class expose one academic identity, Teaching Team, and independently editable stable Slots", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /function TeacherPicker/);
  assert.match(page, /function WeeklyScheduleEditor/);
  assert.match(page, /Teaching Team/);
  assert.match(page, /Add Teacher/);
  assert.match(page, /Add another Slot/);
  assert.match(page, /Remove Slot/);
  assert.match(page, /key=\{slot\.id\}/);
  assert.match(page, /teacherIds: classTeacherIds, weeklySlots: classSlots/);
  assert.match(page, /teacherIds, weeklySlots: slots/);
  for (const platform of ["ZOOM", "MICROSOFT_TEAMS", "GOOGLE_MEET", "OTHER"]) assert.match(page, new RegExp(platform));
  assert.doesNotMatch(page, /Assigned Teacher\s*<Select name="teacherId"/);
});

test("V2 Slot validation is enforced on the trusted server boundary", async () => {
  const route = await read("app/api/app/route.ts");
  assert.match(route, /must end after it starts/);
  assert.match(route, /requires at least one Teacher/);
  assert.match(route, /Duplicate identical Weekly Slots are not allowed/);
  assert.match(route, /Weekly Slot IDs must be unique/);
  assert.match(route, /ON CONFLICT\(id\) DO UPDATE/);
  assert.match(route, /UPDATE class_weekly_slots SET status='DISABLED'/);
});

test("slot removal preserves rows and history while stopping future materialization", async () => {
  const [route, materializer] = await Promise.all([read("app/api/app/route.ts"), read("lib/regular-lesson-materialization.ts")]);
  assert.match(route, /UPDATE class_weekly_slots SET status='DISABLED'/);
  assert.match(materializer, /s\.status='ACTIVE'/);
  assert.match(materializer, /has_finalized_attendance/);
  assert.match(materializer, /status='CANCELLED'/);
  assert.doesNotMatch(route.slice(route.indexOf("function v2RelationshipStatements"), route.indexOf("function calendarSyncFeedback")), /DELETE FROM class_weekly_slots/);
});

test("Extra uses an explicit editable clicked date and active schedule excludes terminal lessons", async () => {
  const schedule = await read("components/zoom-schedule.tsx");
  assert.match(schedule, /lessonDate: date/);
  assert.match(schedule, /type="date" required value=\{form\.lessonDate\}/);
  assert.match(schedule, /!\["CANCELLED", "REPLACED"\]\.includes\(String\(row\.status\)\)/);
  assert.match(schedule, /originalLessonId/);
});

test("Zoom board defaults to readable five-day-scale columns with weekend horizontal access and soft account lanes", async () => {
  const schedule = await read("components/zoom-schedule.tsx");
  assert.match(schedule, /Array\.from\(\{ length: 7 \}/);
  assert.match(schedule, /overflow-auto/);
  assert.match(schedule, /min-w-\[1610px\]/);
  assert.match(schedule, /minmax\(220px,1fr\)/);
  assert.match(schedule, /gap-2 text-\[9px\]/);
  assert.doesNotMatch(schedule, /divide-x divide-slate-200 text-\[8px\]/);
});
