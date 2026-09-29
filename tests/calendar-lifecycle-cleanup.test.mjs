import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = fs.readFileSync("app/api/app/route.ts", "utf8");
const calendar = fs.readFileSync("lib/google-calendar-sync.ts", "utf8");
const page = fs.readFileSync("app/page.tsx", "utf8");

const cancel = api.match(/case "cancel_lesson"[\s\S]*?case "restore_lesson"/)?.[0] ?? "";
const archive = api.match(/case "remove_class"[\s\S]*?case "restore_class"/)?.[0] ?? "";
const permanentDelete = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";

test("Regular, Extra and Replacement cancellation deletes only the exact owned mapping after cancellation", () => {
  assert.match(cancel, /UPDATE lesson_instances SET status='CANCELLED'[\s\S]*await db\.batch\(statements\);[\s\S]*deleteOwnedFutureGoogleEvent\(occurrenceId/);
  assert.match(cancel, /deleteOwnedFutureGoogleEvent\(String\(existing\.id\)/);
  assert.doesNotMatch(cancel, /type === "REGULAR"[\s\S]*deleteOwnedFutureGoogleEvent\(occurrenceId/);
  assert.match(calendar, /WHERE l\.lesson_instance_id=\? AND l\.provider='GOOGLE'/);
});

test("missing mappings are skipped and provider failures remain observable without reverting cancellation", () => {
  assert.match(calendar, /if \(!link\) return \{ status: "SKIPPED" \}/);
  assert.match(calendar, /markFailed\(mapping\.id/);
  assert.match(cancel, /calendarCleanupFeedback\(cleanup, "Lesson cancelled, but its Google Calendar event could not be removed\."\)/);
  assert.match(page, /result\.calendarCleanupWarning/);
});

test("archive selects every future non-completed mapped lesson and uses bounded cleanup", () => {
  assert.match(archive, /JOIN lesson_calendar_links l/);
  assert.match(archive, /li\.lesson_date>=\?/);
  assert.match(archive, /li\.status!='COMPLETED'/);
  assert.doesNotMatch(archive, /li\.type='REGULAR'/);
  assert.match(archive, /runBoundedCalendarCleanup/);
  assert.ok(archive.indexOf("UPDATE classes SET status='REMOVED'") < archive.indexOf("runBoundedCalendarCleanup"));
});

test("permanent delete snapshots, captures owned mappings, deletes BrightPath data, then cleans provider events", () => {
  assert.ok(permanentDelete.indexOf("createClassRecoverySnapshot") < permanentDelete.indexOf("ownedMappings"));
  assert.ok(permanentDelete.indexOf("ownedMappings") < permanentDelete.indexOf("DELETE FROM classes"));
  assert.ok(permanentDelete.indexOf("DELETE FROM classes") < permanentDelete.indexOf("deleteOwnedGoogleEventMapping"));
  assert.match(permanentDelete, /calendar_cleanup_status/);
  assert.match(permanentDelete, /calendarCleanupWarning/);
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
