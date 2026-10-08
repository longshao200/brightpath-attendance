import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = fs.readFileSync("app/api/app/route.ts", "utf8");
const page = fs.readFileSync("app/page.tsx", "utf8");
const zoom = fs.readFileSync("components/zoom-schedule.tsx", "utf8");
const edit = api.slice(api.indexOf('case "edit_scheduled_lesson"'), api.indexOf('case "cancel_lesson"'));
const cancel = api.slice(api.indexOf('case "cancel_lesson"'), api.indexOf('case "restore_lesson"'));
const permanentDelete = api.slice(api.indexOf('case "permanent_delete_class"'), api.indexOf('case "enrol_student"'));

test("Class Detail hides ordinary edit only for provider-backed Extra and Replacement lessons", () => {
  assert.match(page, /editable=\["EXTRA","REPLACEMENT"\]\.includes\(String\(row\.type\)\)/);
  assert.match(page, /row\.provider_meeting_id\|\|row\.provider_account_key\|\|slot\?\.platform_type==="ZOOM"/);
  assert.match(page, /zoom\?setZoomRescheduleTarget\(row\):editScheduled\(row\)/);
  assert.match(api, /AS provider_meeting_id/);
  assert.match(page, /size="icon" variant="outline" title="Edit lesson" aria-label="Edit lesson"/);
  assert.doesNotMatch(page, /Cancel Zoom Lesson/);
});

test("crafted edits of booked Zoom lessons are rejected while local edits remain supported", () => {
  assert.match(edit, /zoom_booking_requests WHERE approved_lesson_id=\? AND class_id=\? AND status='BOOKED' AND provider_meeting_id IS NOT NULL/);
  assert.match(edit, /ZOOM_BOOKED_LESSON_EDIT_FORBIDDEN/);
  assert.ok(edit.indexOf("ZOOM_BOOKED_LESSON_EDIT_FORBIDDEN") < edit.indexOf("UPDATE lesson_instances SET lesson_date"));
  assert.match(edit, /UPDATE lesson_instances SET lesson_date/);
});

test("one Cancel Lesson action drives provider-aware Extra, Replacement and Regular cleanup", () => {
  assert.doesNotMatch(zoom, /Cancel Zoom Lesson/);
  assert.equal((zoom.match(/>Cancel Lesson<\/Button>/g) ?? []).length, 1);
  assert.match(cancel, /removeZoomBookingMeeting\(zoomBooking\)/);
  assert.match(cancel, /removeZoomClassOccurrence/);
  assert.match(cancel, /deleteOwnedFutureGoogleEvent/);
assert.match(cancel, /substituteCancelling[\s\S]*await ensureClassAccess\(user,classId\)/);
});

test("Permanent Delete removes every exact one-off provider identity before local descendants", () => {
  assert.match(permanentDelete, /FROM zoom_booking_requests WHERE class_id=\? AND status='BOOKED' AND provider_meeting_id IS NOT NULL/);
  assert.match(permanentDelete, /Promise\.allSettled\(derivedZoomBookings\.results\.map\(\(booking\) => removeZoomBookingMeeting\(booking\)\)\)/);
  assert.match(permanentDelete, /ZOOM_DERIVED_CLEANUP_FAILED/);
  assert.ok(permanentDelete.indexOf("removeZoomBookingMeeting") < permanentDelete.indexOf("DELETE FROM zoom_booking_requests WHERE class_id=?"));
  assert.ok(permanentDelete.indexOf("DELETE FROM zoom_booking_requests WHERE class_id=?") < permanentDelete.indexOf("UPDATE classes SET status='ARCHIVED'"));
  assert.match(permanentDelete, /DELETE FROM lesson_calendar_links WHERE lesson_instance_id IN \(SELECT id FROM lesson_instances WHERE class_id=\?\)/);
  assert.match(permanentDelete, /UPDATE classes SET status='ARCHIVED'.*WHERE id=\?/);
  assert.doesNotMatch(permanentDelete, /DELETE FROM (classes|lesson_instances|attendance_sessions|attendance_records)\b/);
});

test("Permanent Delete remains class-scoped and pending requests become non-actionable", () => {
  assert.match(permanentDelete, /zoom_booking_requests WHERE class_id=\?/);
  assert.match(permanentDelete, /DELETE FROM zoom_booking_requests WHERE class_id=\?/);
  assert.match(permanentDelete, /UPDATE classes SET status='ARCHIVED'.*WHERE id=\?/);
  assert.doesNotMatch(permanentDelete, /DELETE FROM lesson_instances\b/);
  assert.doesNotMatch(permanentDelete, /DELETE FROM zoom_booking_requests(?! WHERE class_id)/);
});
