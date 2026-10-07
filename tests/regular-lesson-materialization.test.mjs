import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { currentMalaysiaDate, deterministicRegularLessonId, futureRegularDates } from "../lib/regular-lesson-dates.mjs";

const materializer = await readFile(new URL("../lib/regular-lesson-materialization.ts", import.meta.url), "utf8");
const appApi = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const worker = await readFile(new URL("../worker/index.ts", import.meta.url), "utf8");
const sync = await readFile(new URL("../lib/google-calendar-sync.ts", import.meta.url), "utf8");

test("an active Weekly Schedule produces exactly eight upcoming dates", () => {
  const dates = futureRegularDates({ start_date: "2026-09-01", weekly_day: 4 }, "2026-09-24", 8);
  assert.deepEqual(dates, [
    "2026-09-24", "2026-10-01", "2026-10-08", "2026-10-15",
    "2026-10-22", "2026-10-29", "2026-11-05", "2026-11-12",
  ]);
});

test("materialization never creates a date before Class start_date", () => {
  const dates = futureRegularDates({ start_date: "2026-10-10", weekly_day: 6 }, "2026-09-24", 8);
  assert.deepEqual(dates, ["2026-10-10", "2026-10-17", "2026-10-24", "2026-10-31", "2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28"]);
  assert.ok(dates.every((date) => date >= "2026-10-10"));
});

test("deterministic Regular IDs and existence checks make repeated materialization idempotent", () => {
  assert.equal(deterministicRegularLessonId("class-1", "2026-10-01"), "regular:class-1:2026-10-01");
  assert.match(materializer, /WHERE NOT EXISTS \(/);
  assert.match(materializer, /class_id=\? AND type='REGULAR' AND lesson_date=\?/);
  assert.match(materializer, /deterministicRegularLessonId/);
});

test("materialized lessons copy Class teacher and start/end time", () => {
  assert.match(materializer, /rule\.teacher_id, date, rule\.start_time, rule\.end_time/);
  assert.match(materializer, /UPDATE lesson_instances SET teacher_id=CASE WHEN \?='TEAM' THEN teacher_id ELSE \? END, start_time=\?, end_time=\?/);
});

test("Add Class saves first, materializes eight occurrences per schedule, then defers Google sync", () => {
  const addClass = appApi.slice(appApi.indexOf('case "add_class"'), appApi.indexOf('case "edit_class"'));
  assert.ok(addClass.indexOf("INSERT INTO classes") < addClass.indexOf("materializeFutureRegularLessons"));
  assert.match(addClass, /materializeFutureRegularLessons\(db, classId, malaysia\.date, 8\)/);
  assert.match(addClass, /deferClassCalendarSync\(materialized\.createdIds/);
});

test("Edit Class reconciles future rows but protects completed and CLOSED history", () => {
  assert.match(materializer, /row\.status !== "ACTIVE" \|\| Boolean\(row\.has_finalized_attendance\)/);
  assert.match(materializer, /EXISTS \(SELECT 1 FROM attendance_sessions s WHERE s\.lesson_instance_id=li\.id AND s\.status='CLOSED'\)/);
  assert.doesNotMatch(materializer, /deleteFutureRegularGoogleEvent/);
  assert.match(appApi, /deferClassCalendarSync\(calendarSyncEnabled \? materialized\.lessonIds : \[\]/);
});

test("Teacher reassignment records the authoritative change before deferred calendar replacement", () => {
  assert.match(materializer, /teacherChanged[\s\S]*result\.changedIds\.push/);
  assert.match(appApi, /deleteFutureRegularGoogleEvent[\s\S]*syncRegularLessons/);
  assert.match(appApi, /materialized\.changedIds, \.\.\.materialized\.removedIds/);
  assert.match(sync, /PREVIOUS_TEACHER_CONNECTION_UNAVAILABLE/);
});

test("cron maintenance is Malaysia-dated and keeps bounded processing for every active Class", () => {
  assert.equal(currentMalaysiaDate(new Date("2026-09-24T16:30:00Z")), "2026-09-25");
  assert.match(worker, /maintainRegularLessonWindow\(db, currentMalaysiaDate\(\), 10\)/);
  assert.match(materializer, /SELECT id, calendar_sync_enabled FROM classes WHERE status='ACTIVE'/);
  assert.doesNotMatch(materializer, /WHERE status='ACTIVE' AND calendar_sync_enabled=1/);
  assert.match(materializer, /LIMIT \?/);
  assert.match(materializer, /ORDER BY RANDOM\(\)/);
  assert.match(materializer, /materializeFutureRegularLessons\(db, String\(classRow\.id\), fromDate, 8\)/);
});

test("cron separates regular materialization from optional Class calendar sync", () => {
  const loop = materializer.slice(materializer.indexOf("for (const classRow of classes.results)"));
  assert.ok(loop.indexOf("materializeFutureRegularLessons") < loop.indexOf("Boolean(classRow.calendar_sync_enabled)"));
  assert.match(loop, /Boolean\(classRow\.calendar_sync_enabled\)[\s\S]*syncRegularLessons\(materialized\.lessonIds\)/);
  assert.match(loop, /: \{ synced: 0, failed: 0, skipped: 0 \}/);
});

test("turning Class auto sync off preserves materialized lessons and turning it on syncs the existing window", () => {
  const editClass = appApi.slice(appApi.indexOf('case "edit_class"'), appApi.indexOf('case "void_empty_class_sessions"'));
  assert.match(editClass, /materializeFutureRegularLessons/);
  assert.match(editClass, /deferClassCalendarSync\(calendarSyncEnabled \? materialized\.lessonIds : \[\]/);
  assert.match(editClass, /calendarSyncEnabled \? \[\.\.\.materialized\.changedIds, \.\.\.materialized\.removedIds\] : materialized\.lessonIds/);
  assert.doesNotMatch(editClass, /UPDATE lesson_instances SET status='CANCELLED'/);
});

test("Class restore rematerializes the current Regular window before Calendar reconciliation", () => {
  const restore = appApi.slice(appApi.indexOf('case "restore_class"'), appApi.indexOf('case "permanent_delete_class"'));
  assert.ok(restore.indexOf("UPDATE classes SET status='ACTIVE'") < restore.indexOf("materializeFutureRegularLessons"));
  assert.ok(restore.indexOf("materializeFutureRegularLessons") < restore.indexOf("SELECT id FROM lesson_instances"));
});

test("deferred Google failure is logged and does not undo Class persistence", () => {
  assert.match(appApi, /brightpath_deferred_calendar_sync_failed/);
  assert.match(appApi, /calendarSync: calendarSyncEnabled \? "PENDING" : "SKIPPED"/);
  assert.match(materializer, /summary\.failed \+= 1/);
});

test("EXTRA synchronization remains on its existing direct path", () => {
  const extra = appApi.slice(appApi.indexOf('if (type === "EXTRA")'));
  assert.match(extra, /waitUntil\(syncLessonToGoogle\(lessonId, \{ operation: "schedule_extra" \}\)/);
  assert.doesNotMatch(materializer, /type='EXTRA'|type, 'EXTRA'/);
});

test("REPLACEMENT synchronization remains an independent per-lesson choice", () => {
  const replacement = appApi.slice(appApi.indexOf("const replacementId"), appApi.indexOf("return Response.json", appApi.indexOf("const replacementId")));
  assert.match(replacement, /calendarSyncEnabled \? 1 : 0/);
  assert.match(replacement, /calendarSyncEnabled \? syncLessonToGoogle\(replacementId, \{ operation: "schedule_replacement" \}\)/);
});
