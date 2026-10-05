import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalizeZoomMeeting } from "../lib/zoom-import.mjs";
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Weekly Schedules have additive per-schedule start dates with legacy fallback", async () => {
  const [schema, migration, materializer, route] = await Promise.all([
    read("db/schema.ts"), read("drizzle/0011_weekly_schedule_start_date.sql"),
    read("lib/regular-lesson-materialization.ts"), read("app/api/app/route.ts"),
  ]);
  assert.match(schema, /startDate: text\("start_date"\)/);
  assert.match(migration, /ADD COLUMN `start_date` text/);
  assert.match(materializer, /COALESCE\(s\.start_date,c\.start_date\) AS start_date/);
  assert.match(route, /rule\.start_date \?\? classRow\.start_date/);
  assert.match(route, /UPDATE class_weekly_slots SET status='DISABLED'/);
});

test("Class editor uses natural scheduling terminology and permits one optional Teacher", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /Weekly Schedule/);
  assert.match(page, /Start Date \*/);
  assert.match(page, /Add another weekly time/);
  assert.match(page, /__unassigned/);
  assert.doesNotMatch(page, />Slot \{index \+ 1\}</);
  assert.doesNotMatch(page, /Provider automation is not configured/);
});

test("multi-day Zoom recurrence becomes one candidate with several Weekly Schedules", () => {
  const meeting = normalizeZoomMeeting({
    id: 99881, type: 8, topic: "2026 S3C History 【Douglas / Ruby】",
    timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-08T20:30:00",
    duration: 120, recurrence: { type: 2, repeat_interval: 1, weekly_days: "5,7" },
    occurrences: [
      { start_time: "2026-10-08T20:30:00", duration: 120 },
      { start_time: "2026-10-10T20:30:00", duration: 120 },
    ],
  });
  assert.equal(meeting.supported, true);
  assert.deepEqual(meeting.weeklyDays, [4, 6]);
  assert.equal(meeting.weeklySchedules.length, 2);
  assert.deepEqual(meeting.weeklySchedules.map(({ weekday, startDate }) => [weekday, startDate]), [[4, "2026-10-08"], [6, "2026-10-10"]]);
});

test("Zoom linking reuses matching Weekly Schedules and atomically adds missing ones", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  assert.match(route, /currentSlots\.results\.find/);
  assert.match(route, /INSERT INTO class_weekly_slots/);
  assert.match(route, /await db\.batch\(statements\)/);
  assert.match(route, /existing\) return Response\.json\(\{ ok: true, unchanged: true/);
});

test("single occurrence cancellation, Replacement context, and Extra Date remain focused", async () => {
  const [route, page] = await Promise.all([read("app/api/app/route.ts"), read("app/page.tsx")]);
  assert.match(route, /UPDATE lesson_instances SET status='CANCELLED'/);
  assert.match(route, /status='REPLACED'/);
  assert.match(route, /type === "EXTRA"/);
  assert.match(page, /Replacement Date \*/);
  assert.match(page, /type="date" required value=\{lessonDate\}/);
  assert.match(page, /This will cancel only this lesson/);
});
