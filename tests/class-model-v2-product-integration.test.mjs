import { appRouteSource, homePageSource } from './support/app-source.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Create and Edit Class expose one academic identity, Teaching Team, and independently editable stable Slots", async () => {
  const page = await homePageSource();
  assert.match(page, /function TeacherPicker/);
  assert.match(page, /function WeeklyScheduleEditor/);
  assert.match(page, /Teaching Team/);
  assert.match(page, /Add Teacher/);
  assert.match(page, /Add another weekly time/);
  assert.match(page, /> Remove</);
  assert.match(page, /key=\{slot\.id\}/);
  assert.match(page, /teacherIds: classTeacherIds, weeklySlots: savedSlots/);
  assert.match(page, /teacherIds, weeklySlots: savedSlots/);
  for (const platform of ["ZOOM", "MICROSOFT_TEAMS", "GOOGLE_MEET", "OTHER"]) assert.match(page, new RegExp(platform));
  assert.doesNotMatch(page, /Assigned Teacher\s*<Select name="teacherId"/);
});

test("V2 Slot validation is enforced on the trusted server boundary", async () => {
  const route = await appRouteSource();
  assert.match(route, /must end after it starts/);
  assert.match(route, /supports one Teacher/);
  assert.match(route, /const duplicate = weeklySlotDuplicateError\(slots\);\s*if \(duplicate\) throw new Error\(duplicate\)/);
  assert.match(await read("lib/weekly-slot-duplicates.mjs"), /Duplicate identical Weekly Slots are not allowed/);
  assert.match(route, /Weekly Slot IDs must be unique/);
  assert.match(route, /ON CONFLICT\(id\) DO UPDATE/);
  assert.match(route, /UPDATE class_weekly_slots SET status='DISABLED'/);
});

test("slot removal preserves rows and history while stopping future materialization", async () => {
  const [route, materializer] = await Promise.all([appRouteSource(), read("lib/regular-lesson-materialization.ts")]);
  assert.match(route, /UPDATE class_weekly_slots SET status='DISABLED'/);
  assert.match(materializer, /s\.status='ACTIVE'/);
  assert.match(materializer, /has_finalized_attendance/);
  assert.match(materializer, /status='CANCELLED'/);
  assert.doesNotMatch(route.slice(route.indexOf("function v2RelationshipStatements"), route.indexOf("function calendarSyncFeedback")), /DELETE FROM class_weekly_slots/);
});

test("Extra uses an explicit editable clicked date and schedule retains terminal lesson actions", async () => {
  const schedule = await read("components/zoom-schedule.tsx");
  assert.match(schedule, /lessonDate: date/);
  assert.match(schedule, /type="date" required value=\{form\.lessonDate\}/);
  assert.match(schedule, /Book a new lesson manually in Zoom Schedule/);
  assert.match(schedule, /eventTone[\s\S]*\["CANCELLED", "REPLACED"\]/);
  assert.match(schedule, /originalLessonId/);
});

test("Zoom board fits one selected account across seven desktop columns", async () => {
  const schedule = await read("components/zoom-schedule.tsx");
  assert.match(schedule, /Array\.from\(\{ length: 7 \}/);
  assert.match(schedule, /overflow-y-auto overflow-x-auto/);
  assert.match(schedule, /min-w-\[760px\] lg:min-w-0/);
  assert.match(schedule, /minmax\(0,1fr\)/);
  assert.match(schedule, /visibleItems = items\.filter/);
  assert.doesNotMatch(schedule, /data-resource-lane/);
});
