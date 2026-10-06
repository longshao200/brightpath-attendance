import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { initialLessonCalendarSync, lessonCalendarSyncRequested } from "../lib/lesson-calendar-preference.mjs";

const api = fs.readFileSync("app/api/app/route.ts", "utf8");
const page = fs.readFileSync("app/page.tsx", "utf8");

test("lesson-level preference accepts browser and JSON values without inheriting Class Auto Sync", () => {
  for (const value of [true, "true", "on"]) assert.equal(lessonCalendarSyncRequested(value), true);
  for (const value of [false, "false", undefined, null, 1]) assert.equal(lessonCalendarSyncRequested(value), false);
});

test("Extra and Replacement default from the assigned Teacher connection", () => {
  assert.equal(initialLessonCalendarSync(true, true), true);
  assert.equal(initialLessonCalendarSync(true, false), false);
  assert.equal(initialLessonCalendarSync(false, true), false);
});

test("the shared dialog always exposes and submits the explicit lesson preference", () => {
  const dialog = page.slice(page.indexOf("function ScheduleLessonDialog"), page.indexOf("function ManageEnrolmentDialog"));
  assert.match(dialog, /Sync to Google Calendar/);
  assert.match(dialog, /name="calendarSyncEnabled" value=\{String\(calendarSyncEnabled\)\}/);
  assert.match(dialog, /disabled=\{!teacherCalendarConnected\}/);
  assert.doesNotMatch(dialog, /calendarConnection\?\.connected/);
});

test("Extra and Replacement persist the same explicit request field", () => {
  const schedule = api.slice(api.indexOf('case "schedule_lesson"'), api.indexOf('case "edit_scheduled_lesson"'));
  assert.equal((schedule.match(/lessonCalendarSyncRequested\(body\.calendarSyncEnabled\)/g) ?? []).length, 2);
  assert.match(schedule, /'EXTRA'[\s\S]*calendarSyncEnabled \? 1 : 0/);
  assert.match(schedule, /'REPLACEMENT'[\s\S]*calendarSyncEnabled \? 1 : 0/);
});

test("sync OFF creates no task while sync ON registers shared reconciliation", () => {
  const schedule = api.slice(api.indexOf('case "schedule_lesson"'), api.indexOf('case "cancel_lesson"'));
  assert.match(schedule, /if \(calendarSyncEnabled\) waitUntil\(syncLessonToGoogle\(lessonId, \{ operation: "schedule_extra" \}\)/);
  assert.match(schedule, /calendarSyncEnabled \? syncLessonToGoogle\(replacementId/);
});

test("editing Extra or Replacement preserves explicit preference and reconciles the same lesson identity", () => {
  const edit = api.slice(api.indexOf('case "edit_scheduled_lesson"'), api.indexOf('case "ensure_regular_occurrence"'));
  assert.match(edit, /\["EXTRA", "REPLACEMENT"\]/);
  assert.match(edit, /calendar_sync_enabled=\?/);
  assert.match(edit, /syncLessonToGoogle\(occurrenceId, \{ operation: "edit_scheduled_lesson" \}\)/);
  assert.match(edit, /deleteOwnedFutureGoogleEvent\(occurrenceId/);
  assert.doesNotMatch(edit, /INSERT INTO lesson_instances/);
});

test("Main Admin and Teacher flows derive availability from the assigned Class Teacher", () => {
  assert.match(api, /teacher_calendar_connected/);
  assert.match(page, /classRow\.teacher_calendar_connected/);
  assert.doesNotMatch(page.slice(page.indexOf("function ScheduleLessonDialog"), page.indexOf("function ManageEnrolmentDialog")), /actorRole|viewingAsTeacher/);
});
