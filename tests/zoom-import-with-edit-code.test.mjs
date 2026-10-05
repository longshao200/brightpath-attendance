import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { normalizeZoomMeeting } from "../lib/zoom-import.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

const multiDayMeeting = {
  id: 78123,
  type: 8,
  topic: "2026 S3C History 【Douglas老师 / 叶老师 / Ruby老师】",
  timezone: "Asia/Kuala_Lumpur",
  start_time: "2026-10-08T20:30:00",
  duration: 120,
  recurrence: { type: 2, repeat_interval: 1, weekly_days: "5,7" },
  occurrences: [
    { start_time: "2026-10-08T20:30:00", duration: 120 },
    { start_time: "2026-10-10T20:30:00", duration: 120 },
  ],
};

test("Zoom import models one multi-day series as one Class with dated Weekly Schedules", () => {
  const meeting = normalizeZoomMeeting(multiDayMeeting, "Zoom Account 1");
  assert.equal(meeting.supported, true);
  assert.equal(meeting.meetingId, "78123");
  assert.deepEqual(meeting.weeklySchedules, [
    { weekday: 4, startDate: "2026-10-08", startTime: "20:30", endTime: "22:30" },
    { weekday: 6, startDate: "2026-10-10", startTime: "20:30", endTime: "22:30" },
  ]);
});

test("Import editor submits all schedules without deriving Teachers from title text", async () => {
  const editor = await read("components/zoom-import.tsx");
  assert.match(editor, /meeting\.weeklySchedules/);
  assert.match(editor, /weeklySlots,/);
  assert.match(editor, /startDate: schedule\.startDate/);
  assert.match(editor, /teacherIds: assignedTeacherId \? \[assignedTeacherId\] : \[\]/);
  assert.doesNotMatch(editor, /teacherIds:\s*[^\n]*meeting\.topic/);
  assert.doesNotMatch(editor, /english_name\s*[^\n]*meeting\.topic/);
});

test("Link Existing Class reuses matches, adds missing schedules, and remains idempotent", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  const duplicateGuard = route.indexOf("SELECT disposition,class_id FROM zoom_class_mappings");
  const linkWrite = route.indexOf("INSERT INTO zoom_class_mappings", duplicateGuard);
  assert.ok(duplicateGuard >= 0 && linkWrite > duplicateGuard, "provider identity is checked before a mapping is inserted");
  assert.match(route, /currentSlots\.results\.find/);
  assert.match(route, /INSERT INTO class_weekly_slots \(id,class_id,weekday,start_date,start_time,end_time,platform_type,status\)/);
  assert.match(route, /await db\.batch\(statements\)/);
  assert.doesNotMatch(route, /UPDATE classes SET/);
});

test("legacy recurrence fallback remains present after the Zoom import update", async () => {
  const materializer = await read("lib/regular-lesson-materialization.ts");
  assert.match(materializer, /COALESCE\(s\.start_date,c\.start_date\) AS start_date/);
  assert.match(materializer, /slotRows\.results\.length \? slotRows\.results : \[\{ \.\.\.classRule, id: null \}\]/);
});
