import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { eligibleZoomReplacementLessons } from "../lib/zoom-replacement-booking.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("eligible source selection uses materialized Regular lessons in the next eight weeks", () => {
  const base = { type: "REGULAR", status: "ACTIVE", attendance_finalized: 0, has_replacement: 0, has_open_replacement_booking: 0 };
  const rows = [
    { ...base, id: "eligible", class_id: "class-a", lesson_date: "2026-10-03" },
    { ...base, id: "past", lesson_date: "2026-09-26" },
    { ...base, id: "outside", lesson_date: "2026-11-28" },
    { ...base, id: "cancelled", status: "CANCELLED", lesson_date: "2026-10-10" },
    { ...base, id: "replaced", status: "REPLACED", lesson_date: "2026-10-17" },
    { ...base, id: "covered", has_replacement: 1, lesson_date: "2026-10-24" },
    { ...base, id: "pending", has_open_replacement_booking: 1, lesson_date: "2026-10-31" },
    { ...base, id: "finalized", attendance_finalized: 1, lesson_date: "2026-11-07" },
    { ...base, id: "extra", type: "EXTRA", lesson_date: "2026-11-14" },
  ];
  assert.deepEqual(eligibleZoomReplacementLessons(rows, "2026-10-03", "2026-11-27").map((row) => row.id), ["eligible"]);
});

test("Replacement drawer submits exact lesson identity and keeps replacement schedule independent", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /replacementSourceLessons\.map/);
  assert.match(ui, /key=\{String\(lesson\.id\)\} value=\{String\(lesson\.id\)\}/);
  assert.match(ui, /originalLessonId/);
  assert.match(ui, /No eligible upcoming lessons are available to replace/);
  assert.doesNotMatch(ui, /value=\{form\.originalOccurrenceDate\}/);
  assert.match(ui, /lessonDate: date/);
  assert.match(ui, /type="date" required value=\{form\.lessonDate\}/);
  assert.match(ui, /value=\{form\.startTime\}/);
  assert.match(ui, /value=\{form\.endTime\}/);
});

test("backend validates source identity and persists the exact replacement relationship", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.ok(route.includes("AND (?='' OR li.class_id=?)"));
  assert.match(route, /eligibleOriginalLessons\(\[lessonId\],classId,ignoredBookingId\)/);
  assert.match(route, /li\.type='REGULAR' AND li\.status='ACTIVE'/);
  assert.match(route, /attendance_sessions ats[\s\S]*ats\.status='CLOSED'/);
  assert.match(route, /replacement\.replaces_lesson_id=li\.id/);
  assert.match(route, /originalLessonId = clean\(body\.originalLessonId\)/);
  assert.match(route, /status='REPLACED'[\s\S]*status='ACTIVE'/);
  assert.match(route, /function newMeetingReplacementStatements[\s\S]*'REPLACEMENT','ACTIVE'[\s\S]*String\(original\.lesson_date\)\.slice\(0, 10\), original\.id/);
  assert.match(route, /original: \{ \.\.\.eligibleApprovalOriginal, id: originalId, lesson_date: eligibleApprovalOriginal\?\.lesson_date \?\? originalDate \}/);
});

test("Zoom capacity uses the selected account and excludes the booking under review", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /accountConflicts\(\[\.\.\.schedule\.items,\.\.\.schedule\.providerReservations\], \{ date: lessonDate, start: startTime, end: endTime \}, providerAccountKey\)/);
  assert.match(route, /accountConflicts\(\[\.\.\.schedule\.items,\.\.\.schedule\.providerReservations\],[\s\S]*providerAccountKey, bookingId\)/);
});
