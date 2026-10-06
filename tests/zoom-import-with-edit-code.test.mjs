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

test("provider schedules prefill the shared editable Create Class model", async () => {
  const [prefill, page] = await Promise.all([read("lib/zoom-import-prefill.mjs"), read("app/page.tsx")]);
  assert.match(prefill, /meeting\.weeklySchedules/);
  assert.match(prefill, /startDate: String\(schedule\.startDate/);
  assert.match(prefill, /providerAccountKey/);
  assert.match(page, /classPrefill\?\.weeklySlots/);
  assert.match(page, /WeeklyScheduleEditor/);
});

test("Link Existing Class was removed in favor of exact-id Open Class Detail", async () => {
  const [ui, route] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/zoom-import/route.ts")]);
  assert.doesNotMatch(ui, /Link Existing Class|Link existing Class|Unlink/);
  assert.doesNotMatch(route, /if \(action === "link"\)/);
  assert.match(ui, /openClass\(String\(meeting\.classId\)\)/);
});

test("legacy recurrence fallback remains present after the Zoom import update", async () => {
  const materializer = await read("lib/regular-lesson-materialization.ts");
  assert.match(materializer, /COALESCE\(s\.start_date,c\.start_date\) AS start_date/);
  assert.match(materializer, /slotRows\.results\.length \? slotRows\.results : \[\{ \.\.\.classRule, id: null \}\]/);
});
