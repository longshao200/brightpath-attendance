import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { currentMalaysiaDate, deterministicRegularLessonId, futureRegularDates } from "../lib/regular-lesson-dates.mjs";

const materializer = await readFile(new URL("../lib/regular-lesson-materialization.ts", import.meta.url), "utf8");
const appApi = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const worker = await readFile(new URL("../worker/index.ts", import.meta.url), "utf8");
const sync = await readFile(new URL("../lib/google-calendar-sync.ts", import.meta.url), "utf8");

test("an active weekly Class produces exactly eight dates in an eight-week window", () => {
  const dates = futureRegularDates({ start_date: "2026-09-01", weekly_day: 4 }, "2026-09-24", 8);
  assert.deepEqual(dates, [
    "2026-09-24", "2026-10-01", "2026-10-08", "2026-10-15",
    "2026-10-22", "2026-10-29", "2026-11-05", "2026-11-12",
  ]);
});

test("materialization never creates a date before Class start_date", () => {
  const dates = futureRegularDates({ start_date: "2026-10-10", weekly_day: 6 }, "2026-09-24", 8);
  assert.deepEqual(dates, ["2026-10-10", "2026-10-17", "2026-10-24", "2026-10-31", "2026-11-07", "2026-11-14"]);
  assert.ok(dates.every((date) => date >= "2026-10-10"));
});

test("deterministic Regular IDs and existence checks make repeated materialization idempotent", () => {
  assert.equal(deterministicRegularLessonId("class-1", "2026-10-01"), "regular:class-1:2026-10-01");
  assert.match(materializer, /WHERE NOT EXISTS \(/);
  assert.match(materializer, /class_id=\? AND type='REGULAR' AND lesson_date=\?/);
  assert.match(materializer, /deterministicRegularLessonId/);
});

test("materialized lessons copy Class teacher and start/end time", () => {
  assert.match(materializer, /classRule\.teacher_id, date, classRule\.start_time, classRule\.end_time/);
  assert.match(materializer, /UPDATE lesson_instances SET teacher_id=\?, start_time=\?, end_time=\?/);
});

test("Add Class saves first, materializes eight weeks, then reuses Google sync", () => {
  const addClass = appApi.slice(appApi.indexOf('case "add_class"'), appApi.indexOf('case "edit_class"'));
  assert.ok(addClass.indexOf("INSERT INTO classes") < addClass.indexOf("materializeFutureRegularLessons"));
  assert.match(addClass, /materializeFutureRegularLessons\(db, classId, malaysia\.date, 8\)/);
  assert.match(addClass, /syncRegularLessons\(materialized\.createdIds\)/);
});

test("Edit Class reconciles future rows but protects completed and CLOSED history", () => {
  assert.match(materializer, /row\.status !== "ACTIVE" \|\| Boolean\(row\.has_attendance\)/);
  assert.match(materializer, /EXISTS \(SELECT 1 FROM attendance_sessions/);
  assert.match(materializer, /deleteFutureRegularGoogleEvent/);
  assert.match(appApi, /syncRegularLessons\(materialized\.lessonIds\)/);
});

test("Teacher reassignment removes the old future event before changing lesson ownership", () => {
  const removal = materializer.indexOf("deleteFutureRegularGoogleEvent(String(row.id), fromDate)", materializer.indexOf("teacherChanged"));
  const update = materializer.indexOf("UPDATE lesson_instances SET teacher_id=?", removal);
  assert.ok(removal > -1 && update > removal);
  assert.match(sync, /PREVIOUS_TEACHER_CONNECTION_UNAVAILABLE/);
});

test("cron maintenance is Malaysia-dated, bounded, and syncs only newly materialized lessons", () => {
  assert.equal(currentMalaysiaDate(new Date("2026-09-24T16:30:00Z")), "2026-09-25");
  assert.match(worker, /maintainRegularLessonWindow\(db, currentMalaysiaDate\(\), 10\)/);
  assert.match(materializer, /LIMIT \?/);
  assert.match(materializer, /ORDER BY RANDOM\(\)/);
  assert.match(materializer, /syncRegularLessons\(materialized\.createdIds\)/);
});

test("Google failure remains summarized and does not undo Class persistence", () => {
  assert.match(appApi, /Class saved\. Some Google Calendar lessons could not be synced\./);
  assert.match(appApi, /calendarSync: summary/);
  assert.match(materializer, /summary\.failed \+= 1/);
});

test("EXTRA synchronization remains on its existing direct path", () => {
  const extra = appApi.slice(appApi.indexOf('if (type === "EXTRA")'));
  assert.match(extra, /syncLessonToGoogle\(lessonId\)/);
  assert.doesNotMatch(materializer, /type='EXTRA'|type, 'EXTRA'/);
});
