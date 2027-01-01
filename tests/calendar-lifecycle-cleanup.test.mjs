import { appRouteSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = appRouteSource();
const calendar = fs.readFileSync("lib/google-calendar-sync.ts", "utf8");

const archive = api.match(/case "remove_class"[\s\S]*?case "restore_class"/)?.[0] ?? "";
const permanentDelete = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
const restoreLesson = api.match(/case "restore_lesson"[\s\S]*?case "start_session"/)?.[0] ?? "";
const restoreClass = api.match(/case "restore_class"[\s\S]*?case "permanent_delete_class"/)?.[0] ?? "";

test("archive selects every future non-completed mapped lesson and uses bounded cleanup", () => {
  assert.match(archive, /JOIN lesson_calendar_links l/);
  assert.match(archive, /li\.lesson_date>=\?/);
  assert.match(archive, /li\.status!='COMPLETED'/);
  assert.doesNotMatch(archive, /li\.type='REGULAR'/);
  assert.match(archive, /runBoundedCalendarCleanup/);
  assert.ok(archive.indexOf("UPDATE classes SET status='ARCHIVED'") < archive.indexOf("runBoundedCalendarCleanup"));
});

test("lesson restore is eligibility-aware, Zoom Regular only and retry-safe", () => {
  assert.match(restoreLesson, /isZoom && occurrence\.type !== 'REGULAR'/);
  assert.match(restoreLesson, /Only Zoom Regular lessons can be restored/);
  assert.match(restoreLesson, /calendar_sync_enabled/);
  assert.match(restoreLesson, /classRow\.calendar_sync_enabled/);
  assert.match(restoreLesson, /lesson_date\) >= malaysiaNow\(\)\.date/);
  assert.match(restoreLesson, /deferLifecycleCalendarSync\(\[occurrenceId\], "restore_lesson"\)/);
  assert.match(restoreLesson, /alreadyActive[\s\S]*unchanged: true/);
});

test("class restore honors Auto Sync and safely reconciles repeated restores", () => {
  assert.match(restoreClass, /calendar_sync_enabled/);
  assert.match(restoreClass, /status='ACTIVE'/);
  assert.match(restoreClass, /type IN \('REGULAR','EXTRA','REPLACEMENT'\)/);
  assert.match(restoreClass, /status='ACTIVE'[\s\S]*calendar_sync_enabled=1/);
  assert.match(restoreClass, /deferLifecycleCalendarSync\(lessonIds, "restore_class"\)/);
  assert.match(restoreClass, /alreadyActive[\s\S]*unchanged: true/);
});

test("permanent removal snapshots, captures owned mappings, hides the retained graph, then cleans provider events", () => {
  assert.ok(permanentDelete.indexOf("createClassRecoverySnapshot") < permanentDelete.indexOf("ownedMappings"));
  const removal = permanentDelete.indexOf("UPDATE classes SET status='ARCHIVED'");
  assert.ok(removal > -1);
  assert.ok(permanentDelete.indexOf("ownedMappings") < removal);
  assert.ok(removal < permanentDelete.indexOf("deleteOwnedGoogleEventMapping"));
  assert.doesNotMatch(permanentDelete, /DELETE FROM (attendance_records|attendance_sessions|lesson_instances|classes)\b/);
  assert.match(permanentDelete, /calendar_cleanup_status/);
  assert.match(permanentDelete, /calendarCleanupWarning/);
  assert.match(permanentDelete, /calendarCleanupResults/);
  assert.match(permanentDelete, /errorCode: cleanup\.results\[index\]\?\.errorCode/);
});

test("404 and 410 are successful idempotent deletes while authorization and scope failures retain evidence", () => {
  assert.match(calendar, /response\.status === 404 \|\| response\.status === 410/);
  assert.match(calendar, /insufficientPermissions[^\n]*GOOGLE_SCOPE_REQUIRED/);
  assert.match(calendar, /sync_status='FAILED', last_error_code=\?/);
  assert.match(calendar, /DELETE FROM lesson_calendar_links WHERE id=\?/);
});

test("cleanup is mapping-driven and never discovers events by title or Class metadata", () => {
  assert.doesNotMatch(calendar, /events\?.*(q|query)|summary.*DELETE|class_name.*DELETE/i);
  assert.match(calendar, /encodeURIComponent\(String\(mapping\.google_event_id\)\)/);
  assert.doesNotMatch(calendar, /Promise\.all\(items\.map/);
});
