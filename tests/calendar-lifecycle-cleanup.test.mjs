import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = fs.readFileSync("app/api/app/route.ts", "utf8");
const calendar = fs.readFileSync("lib/google-calendar-sync.ts", "utf8");
const page = fs.readFileSync("app/page.tsx", "utf8");

const cancel = api.match(/case "cancel_lesson"[\s\S]*?case "restore_lesson"/)?.[0] ?? "";
const archive = api.match(/case "remove_class"[\s\S]*?case "restore_class"/)?.[0] ?? "";
const permanentDelete = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
const restoreLesson = api.match(/case "restore_lesson"[\s\S]*?case "start_session"/)?.[0] ?? "";
const restoreClass = api.match(/case "restore_class"[\s\S]*?case "permanent_delete_class"/)?.[0] ?? "";

test("Regular provider cancellation is verified before BrightPath cancellation while Calendar cleanup follows it", () => {
  assert.match(cancel, /UPDATE lesson_instances SET status='CANCELLED'[\s\S]*await db\.batch\(statements\);[\s\S]*deleteOwnedFutureGoogleEvent\(occurrenceId/);
  assert.match(cancel, /deleteOwnedFutureGoogleEvent\(String\(existing\.id\)/);
  const durableCancel = cancel.indexOf("await db.batch(statements);");
  const zoomOccurrenceCleanup = cancel.indexOf("removeZoomClassOccurrence(classId");
  const calendarOccurrenceCleanup = cancel.indexOf("deleteOwnedFutureGoogleEvent(occurrenceId", durableCancel);
  assert.ok(zoomOccurrenceCleanup >= 0 && zoomOccurrenceCleanup < durableCancel, "Regular Zoom provider cleanup must succeed before durable cancellation");
  assert.ok(calendarOccurrenceCleanup > durableCancel, "the exact owned Calendar mapping must be cleaned after cancellation");
  assert.doesNotMatch(cancel.slice(durableCancel, calendarOccurrenceCleanup), /removeZoomClassMeeting\(/);
  assert.match(calendar, /WHERE l\.lesson_instance_id=\? AND l\.provider='GOOGLE'/);
});

test("missing mappings are skipped and provider failures remain observable without reverting cancellation", () => {
  assert.match(calendar, /if \(!link\) return \{ status: "SKIPPED" \}/);
  assert.match(calendar, /markFailed\(mapping\.id/);
  assert.match(cancel, /calendarCleanupFeedback\(cleanup, "Lesson cancelled, but its Google Calendar event could not be removed\."\)/);
  assert.match(page, /result\.calendarCleanupWarning/);
  assert.match(cancel, /occurrence\.status === "CANCELLED"[\s\S]*deleteOwnedFutureGoogleEvent/);
});

test("archive selects every future non-completed mapped lesson and uses bounded cleanup", () => {
  assert.match(archive, /JOIN lesson_calendar_links l/);
  assert.match(archive, /li\.lesson_date>=\?/);
  assert.match(archive, /li\.status!='COMPLETED'/);
  assert.doesNotMatch(archive, /li\.type='REGULAR'/);
  assert.match(archive, /runBoundedCalendarCleanup/);
  assert.ok(archive.indexOf("UPDATE classes SET status='ARCHIVED'") < archive.indexOf("runBoundedCalendarCleanup"));
});

test("lesson restore is eligibility-aware, Regular-only and retry-safe", () => {
  assert.match(restoreLesson, /occurrence\.type !== 'REGULAR'/);
  assert.match(restoreLesson, /Cancelled Extra and Replacement lessons require a new booking/);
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
