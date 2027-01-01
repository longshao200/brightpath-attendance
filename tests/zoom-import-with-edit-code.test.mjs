import { appRouteSource } from './support/app-source.mjs';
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
    { weekday: 4, startDate: "2026-10-08", startTime: "20:30", endTime: "22:30", endDate: null, endDateReliable: false },
    { weekday: 6, startDate: "2026-10-10", startTime: "20:30", endTime: "22:30", endDate: null, endDateReliable: false },
  ]);
});

test("Import prefill carries every schedule and stable account without guessing Teachers", async () => {
  const [editor, prefill] = await Promise.all([read("components/zoom-import.tsx"), read("lib/zoom-import-prefill.mjs")]);
  assert.match(prefill, /meeting\.weeklySchedules/);
  assert.match(prefill, /startDate: String\(schedule\.startDate/);
  assert.match(editor, /providerAccountKey,/);
  assert.match(prefill, /teacherIds: \[\]/);
  assert.doesNotMatch(editor, /teacherIds:.*meeting\.topic|english_name.*meeting\.topic/);
});

test("normal add_class owns imported mapping idempotency and Link Existing Class is gone", async () => {
  const [appRoute, importRoute, ui] = await Promise.all([appRouteSource(), read("app/api/zoom-import/route.ts"), read("components/zoom-import.tsx")]);
  const guard = appRoute.indexOf("${zoomImportOwnershipSelect} WHERE m.provider_account_key=? AND m.zoom_meeting_id=?");
  const write = appRoute.indexOf("INSERT INTO zoom_class_mappings", guard);
  assert.ok(guard >= 0 && write > guard);
  assert.match(appRoute, /const retried = await db\.prepare/);
  assert.match(importRoute, /export async function POST\(request: Request\)/);
  assert.match(importRoute, /action === "ignore"/);
  assert.doesNotMatch(importRoute, /action === "link"/);
  assert.doesNotMatch(ui, /Link Existing Class|Unlink/);
});

test("legacy recurrence fallback remains present after the Zoom import update", async () => {
  const materializer = await read("lib/regular-lesson-materialization.ts");
  assert.match(materializer, /COALESCE\(s\.start_date,c\.start_date\) AS start_date/);
  assert.match(materializer, /slotRows\.results\.length \? slotRows\.results : \[\{ \.\.\.classRule, id: null \}\]/);
});
