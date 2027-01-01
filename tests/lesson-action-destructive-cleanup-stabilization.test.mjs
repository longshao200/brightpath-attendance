import { appRouteSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = appRouteSource();
const zoom = fs.readFileSync("components/zoom-schedule.tsx", "utf8");
const cancel = api.slice(api.indexOf('case "cancel_lesson"'), api.indexOf('case "restore_lesson"'));
const permanentDelete = api.slice(api.indexOf('case "permanent_delete_class"'), api.indexOf('case "enrol_student"'));

test("one Cancel Lesson action drives provider-aware Extra, Replacement and Regular cleanup", () => {
  assert.doesNotMatch(zoom, /Cancel Zoom Lesson/);
  assert.equal((zoom.match(/>Cancel Lesson<\/Button>/g) ?? []).length, 1);
  assert.match(cancel, /removeZoomBookingMeeting\(zoomBooking\)/);
  assert.match(cancel, /removeZoomClassOccurrence/);
  assert.match(cancel, /deleteOwnedFutureGoogleEvent/);
assert.match(cancel, /await ensureClassAccess\(user,classId\)/);
});

test("Permanent Remove preserves Zoom identity and retains its local destructive semantics", () => {
  assert.doesNotMatch(permanentDelete, /removeZoomBookingMeeting|removeZoomClassMeeting|archiveRestoredZoomClassOccurrences/);
  assert.doesNotMatch(permanentDelete, /DELETE FROM (zoom_booking_requests|zoom_class_mappings|class_slot_provider_mappings)/);
  assert.match(permanentDelete, /DELETE FROM enrolments WHERE class_id=\?/);
  assert.match(permanentDelete, /DELETE FROM lesson_calendar_links/);
  assert.match(permanentDelete, /UPDATE classes SET status='ARCHIVED'.*WHERE id=\?/);
  assert.doesNotMatch(permanentDelete, /DELETE FROM (classes|lesson_instances|attendance_sessions|attendance_records)\b/);
});
