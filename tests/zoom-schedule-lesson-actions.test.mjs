import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const app = homePageSource();
const api = appRouteSource();
const zoomApi = fs.readFileSync("app/api/zoom-schedule/route.ts", "utf8");
// The cancellation Attendance guard is shared with the worker's original-Regular recovery retry.
const attendanceGuard = fs.readFileSync("lib/zoom-replacement-source-recovery.ts", "utf8");
const zoom = fs.readFileSync("components/zoom-schedule.tsx", "utf8");
const ensure = api.slice(api.indexOf('case "ensure_regular_occurrence"'), api.indexOf('case "cancel_lesson"'));
const cancel = api.slice(api.indexOf('case "cancel_lesson"'), api.indexOf('case "restore_lesson"'));

test("Zoom cards preserve canonical Class, slot and occurrence identity", () => {
  assert.match(zoomApi, /li\.id AS occurrence_id/);
  assert.match(zoomApi, /class_slot_id/);
  assert.match(zoomApi, /occurrence_id: regular\?\.id \?\? null/);
  assert.match(zoom, /classId: row\.class_id, classSlotId: row\.class_slot_id, lessonDate: row\.lesson_date/);
});

test("synthetic V2 occurrences resolve by exact slot before cancellation", () => {
  assert.match(ensure, /ws\.id=\? AND ws\.class_id=\?/);
  assert.match(ensure, /class_id=\? AND class_slot_id=\? AND type='REGULAR' AND lesson_date=\?/);
  assert.match(ensure, /OCCURRENCE_IDENTITY_INVALID/);
  assert.match(zoom, /occurrenceId: occurrence\.occurrence_id/);
  const cancelSelected = zoom.slice(zoom.indexOf("async function cancelSelected"), zoom.indexOf("async function saveSubstitute"));
  assert.doesNotMatch(cancelSelected, /startsWith\("regular:"\) \? ""/);
});

test("Open Class Detail resolves stable class_id through authoritative app state", () => {
  assert.match(zoom, /openClassDetail\(String\(selected\.class_id\)\)/);
  assert.match(app, /function openZoomClassDetail\(classId: string\)[\s\S]*findClass\(classId\)/);
  assert.match(app, /This Class is no longer available or you no longer have access/);
  // Email deep links read location.search; cross-view actions must still never
  // reload, assign a new URL, or invoke location.assign/replace.
  assert.doesNotMatch(zoom, /location\.reload|window\.location(?:\.(?:href|search|pathname))?\s*=(?!=)|window\.location\.(?:assign|replace)\s*\(/);
});

test("Regular cancellation offers Cancel Only and the shared Replacement flow", () => {
  const cancelDialog = zoom.slice(zoom.indexOf('<AlertDialog open={cancelOpen'), zoom.indexOf('<Dialog open={substituteOpen'));
  assert.match(cancelDialog, /cancellationHasChoice/);
  assert.match(cancelDialog, /<strong>Cancel<\/strong>/);
  assert.match(cancelDialog, /<strong>Replacement<\/strong>/);
  assert.match(cancelDialog, /cancellationHasChoice\?"Continue"/);
  assert.match(cancelDialog, /Back/);
  assert.match(cancelDialog, /Cancel Lesson/);
  assert.doesNotMatch(cancelDialog, /Cancel Only|Cancel &amp; Create Replacement/);
  assert.match(zoom, /createReplacement\?\.\(occurrence\)/);
  assert.match(app, /setZoomContext\(zoomReplacementContext\(lesson/);
  assert.match(app, /<ScheduleLessonDialog/);
  assert.ok(zoom.indexOf("createReplacement?.(occurrence)") < zoom.indexOf('action: "cancel_lesson"'));
});

test("Extra and Replacement never expose nested Replacement creation", () => {
  assert.match(zoom, /const cancellationHasChoice = selected\?\.type === "REGULAR"/);
  assert.match(zoom, /\{cancellationHasChoice&&<div/);
  assert.doesNotMatch(zoom, /Cancel Only|Cancel &amp; Create Replacement/);
});

test("attendance and terminal states gate cancellation truthfully", () => {
  assert.match(zoomApi, /ats\.status AS attendance_status/);
  assert.match(zoom, /selectedAttendanceOpen[\s\S]*Continue Attendance/);
  assert.match(zoom, /selectedCompleted[\s\S]*View Attendance/);
  assert.match(zoom, /Book a new lesson manually in Zoom Schedule/);
  assert.match(zoom, /!selectedAttendanceOpen && !selectedCompleted && !selectedEnded/);
  assert.match(cancel, /LESSON_ALREADY_ENDED/);
  assert.match(attendanceGuard, /Attendance is already open for this Lesson/);
});

test("ongoing cancellation uses Malaysia timing and an explicit warning", () => {
  assert.match(zoom, /malaysiaLessonTiming/);
  assert.match(zoom, /Cancel ongoing lesson\?/);
  assert.match(zoom, /This lesson has started/);
});

test("exact cancellation remains provider and Calendar scoped", () => {
  assert.match(cancel, /removeZoomClassOccurrence\(classId[\s\S]*occurrence\.class_slot_id/);
  assert.match(cancel, /deleteOwnedFutureGoogleEvent\(occurrenceId/);
  assert.doesNotMatch(cancel, /removeZoomClassMeeting/);
});
