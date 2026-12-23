import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
// The Attendance protection check is shared with the worker's original-Regular recovery retry.
const attendanceGuard = await readFile(new URL("../lib/zoom-replacement-source-recovery.ts", import.meta.url), "utf8");
const schema = await readFile(new URL("../db/schema.ts", import.meta.url), "utf8");

test("one effective occurrence model feeds upcoming lessons and Attendance states", () => {
  assert.match(api, /function buildEffectiveOccurrences/);
  assert.match(api, /const rawOccurrences = buildEffectiveOccurrences/);
  assert.match(api, /const upcoming = effectiveOccurrences\.filter/);
  assert.match(api, /buildAttendanceLessons\(effectiveOccurrences/);
  assert.doesNotMatch(api, /\.slice\(0,\s*4\)/);
  assert.match(api, /WHERE c\.status='ACTIVE' AND li\.lesson_date>=\?/);
});

test("Extra lessons remain independent effective occurrences", () => {
  assert.match(api, /type === "EXTRA"/);
  assert.match(api, /'EXTRA'/);
  assert.match(page, /Effective Regular, Replacement and Extra lessons/);
});

test("Replacement links its original and prevents double obligations", () => {
  assert.match(api, /replaces_lesson_id/);
  assert.match(api, /status='REPLACED'/);
  assert.match(api, /This Regular lesson already has a Replacement/);
  assert.match(page, /Select the lesson being replaced/);
});

test("single occurrence cancellation is authorized and Attendance-safe", () => {
  assert.match(api, /case "cancel_lesson"/);
  assert.match(api, /await ensureClassAccess\(user, classId\)/);
  assert.match(api, /lessonCancellationConflict/);
  assert.match(attendanceGuard, /meaningful Attendance/);
  assert.match(attendanceGuard, /qrCheckins/);
  assert.match(attendanceGuard, /manualRecords/);
  assert.match(api, /status='CANCELLED'/);
  assert.match(page, /Cancel Lesson\?/);
  const cancelDialog = page.match(/function CancelLessonDialog[\s\S]*?function ReplacedLessonDialog/)?.[0] ?? "";
  assert.match(cancelDialog, /CalendarX[\s\S]*?\/> Cancel</);
  assert.doesNotMatch(cancelDialog, /Cancel Only/);
  assert.match(cancelDialog, /CalendarDays[\s\S]*?\/> Replacement</);
  assert.match(page, />Back</);
  assert.match(cancelDialog, /canCreateReplacement \? "Continue" : "Cancel Lesson"/);
  assert.match(page, /formatLessonDate\(lessonRow\.lesson_date\)/);
  assert.doesNotMatch(page, /Only this occurrence is affected/);
});

test("cancel and replacement is one guided BrightPath flow", () => {
  const cancelDialog = page.match(/function CancelLessonDialog[\s\S]*?function ReplacedLessonDialog/)?.[0] ?? "";
  assert.ok(cancelDialog.indexOf('choice === "replacement"') < cancelDialog.indexOf('action: "cancel_lesson"'));
  assert.match(page, /createReplacement\(lessonRow, ""\)/);
  assert.match(page, /replacementOnly/);
  assert.match(page, /Create Replacement Lesson/);
  assert.match(page, /Replacement Date \*/);
  assert.match(page, /Start Time \*/);
  assert.match(page, /End Time \*/);
  // Confirmed UI decision: Platform replaces the former Reason field in the Schedule Lesson form.
  const scheduleDialog = page.match(/function ScheduleLessonDialog[\s\S]*?function ManageEnrolmentDialog/)?.[0] ?? "";
  assert.match(scheduleDialog, /Platform \*/);
  assert.doesNotMatch(scheduleDialog, /label="Reason"/);
  assert.match(page, /Create Replacement/);
  assert.doesNotMatch(page, /window\.(?:confirm|prompt|alert)\s*\(/);
});

test("lesson duplicates use exact fields while similar dates can continue", () => {
  assert.match(api, /class_id=\? AND type=\? AND lesson_date=\? AND start_time=\? AND end_time=\?/);
  assert.match(api, /EXACT_DUPLICATE_LESSON/);
  assert.match(api, /SIMILAR_LESSON/);
  assert.match(api, /body\.allowSimilar !== true/);
  assert.match(page, /Another lesson already exists on this date/);
  assert.match(page, /View Existing Lesson/);
  assert.match(page, /Create Anyway/);
});

test("cancelled lessons restore safely and replaced lessons point to their replacement", () => {
  assert.match(api, /case "restore_lesson"/);
  assert.match(api, /Only a CANCELLED Lesson can be restored/);
  assert.match(api, /This lesson already has a Replacement Lesson/);
  assert.match(page, /\(state === "CANCELLED" \|\| \(state === "REPLACED" && !linkedReplacement\(row\)\)\) && \(row\.type === "REGULAR" \|\| row\.platform_type !== "ZOOM"\)/);
  assert.match(page, /function ReplacedLessonDialog/);
  assert.match(page, /View Replacement/);
  assert.match(page, /Remove Replacement/);
});

test("important actions use BrightPath confirmation dialogs instead of browser prompts", () => {
  assert.doesNotMatch(page, /window\.(?:confirm|prompt|alert)\s*\(/);
  assert.match(page, /function ConfirmationDialog/);
  assert.match(page, /Remove Teacher\?/);
  assert.match(page, /Restore Teacher\?/);
  assert.match(page, /Remove Student from Class\?/);
  assert.match(page, /function RemoveClassDialog/);
  assert.match(page, /function PermanentDeleteClassDialog/);
});

test("existing schema already supports linked replacement and cancelled states", () => {
  assert.match(schema, /replacesLessonId/);
  assert.match(schema, /"REPLACED"/);
  assert.match(schema, /"CANCELLED"/);
});
