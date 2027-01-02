import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = appRouteSource();
const calendar = fs.readFileSync("lib/google-calendar-sync.ts", "utf8");
const page = homePageSource();
const restoreClass = api.match(/case "restore_class"[\s\S]*?case "set_lesson_calendar_sync"/)?.[0] ?? "";
const restoreLesson = api.match(/case "restore_lesson"[\s\S]*?case "start_session"/)?.[0] ?? "";

test("Class restore commits BrightPath state before scheduling Calendar restoration", () => {
  assert.ok(restoreClass.indexOf("UPDATE classes SET status='ACTIVE'") < restoreClass.indexOf("deferLifecycleCalendarSync"));
  assert.match(restoreClass, /calendar_sync_enabled[\s\S]*type!='REGULAR' OR \?=1/);
  assert.match(api, /waitUntil\(runBoundedCalendarCleanup\(uniqueIds, \(lessonId\) => syncLessonToGoogle\(lessonId, \{ operation \}\)\)/);
  assert.doesNotMatch(restoreClass, /await syncLessonToGoogle/);
});

test("restore selects only current or future active, sync-enabled lifecycle lesson types", () => {
  assert.match(restoreClass, /lesson_date>=\?/);
  assert.match(restoreClass, /status='ACTIVE'/);
  assert.match(restoreClass, /type IN \('REGULAR','EXTRA','REPLACEMENT'\)/);
  assert.match(restoreClass, /calendar_sync_enabled=1/);
  assert.doesNotMatch(restoreClass, /status!='COMPLETED'/);
});

test("Extra and Replacement preferences are preserved rather than overwritten from the Class", () => {
  assert.doesNotMatch(restoreClass, /UPDATE lesson_instances SET calendar_sync_enabled/);
  assert.match(calendar, /Boolean\(lesson\.calendar_sync_enabled\)/);
  assert.match(calendar, /lesson\.type !== "REGULAR" \|\| Boolean\(lesson\.class_calendar_sync_enabled\)/);
});

test("individual supported lesson restore is also deferred and never recreates history", () => {
  const legacyRestore=restoreLesson.slice(restoreLesson.indexOf("const alreadyActive"));
  assert.ok(legacyRestore.indexOf("UPDATE lesson_instances SET status='ACTIVE'") < legacyRestore.lastIndexOf("deferLifecycleCalendarSync"));
  assert.ok(legacyRestore.indexOf("await reuse") < legacyRestore.indexOf("deferLifecycleCalendarSync"));
  assert.ok(restoreLesson.indexOf("await zoomRegularSoftAction") < restoreLesson.indexOf("deferLifecycleCalendarSync"));
  assert.match(restoreLesson, /lesson_date\) >= malaysiaNow\(\)\.date/);
  assert.match(restoreLesson, /"restore_lesson"/);
});

test("retry and Archive/Restore round trips remain mapping and provider idempotent", () => {
  assert.match(calendar, /ON CONFLICT\(lesson_instance_id, provider, teacher_id, google_calendar_id\) DO NOTHING/);
  assert.match(calendar, /googleEventIdForLesson\(String\(lesson\.id\), linkId\)/);
  assert.match(calendar, /reconcileGoogleEvent/);
  assert.match(calendar, /WHERE id=\? AND google_event_id IS NULL/);
  assert.match(calendar, /WHERE li\.id=\? AND c\.status='ACTIVE'/);
});

test("provider failures cannot roll back restore and scope failure remains observable", () => {
  assert.match(api, /summary\.results\.some\(\(result\) => result\.errorCode === "GOOGLE_SCOPE_REQUIRED"\)/);
  assert.match(calendar, /markFailed\(linkId, errorCode\)/);
  assert.match(page, /Class restored\. Reconnect Google Calendar to restore Calendar events\./);
  assert.doesNotMatch(page, /Class restored, but some Google Calendar events could not be recreated\./);
});
