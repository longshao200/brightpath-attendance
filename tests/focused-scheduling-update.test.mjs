import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deriveZoomSubject, normalizeZoomMeeting, zoomMeetingImportKind } from "../lib/zoom-import.mjs";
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

test("Class editor uses natural scheduling terminology and offers a fixed Teacher or Teaching Team", async () => {
  const page = await read("components/workspace/brightpath-workspace.tsx");
  assert.match(page, /Weekly Schedule/);
  assert.match(page, /Start Date \*/);
  assert.match(page, /Add another weekly time/);
  assert.match(page, /__team/);
  assert.doesNotMatch(page, />Slot \{index \+ 1\}</);
  assert.doesNotMatch(page, /Provider automation is not configured/);
});

test("Create and Edit Class share the numbered, compact three-section presentation", async () => {
  const page = await read("components/workspace/brightpath-workspace.tsx");
  assert.match(page, />1<\/span><h3 className="font-semibold text-slate-900">Basic Information/);
  assert.match(page, />2<\/span><h3 className="font-semibold text-slate-900">Teachers/);
  assert.match(page, />3<\/span><h3 className="font-semibold text-slate-900">Weekly Schedule/);
  assert.match(page, /lg:grid-cols-\[1\.05fr_1\.2fr_\.85fr_\.85fr_1\.2fr_1fr_auto\]/);
  assert.match(page, /sm:max-w-6xl/);
  assert.doesNotMatch(page, /weekly time<\/p>/);
});

test("Zoom one-off classification and conservative Subject detection are explicit", () => {
  assert.equal(zoomMeetingImportKind("2026 S2C 数学补习【黄老师】 · Replacement"), "REPLACEMENT");
  assert.equal(zoomMeetingImportKind("2026 S2C Physics · Extra"), "EXTRA");
  assert.equal(deriveZoomSubject("2026 S2C 高二文商数学补习【黄老师】 · Replacement"), "数学");
  assert.equal(deriveZoomSubject("2026 S2C Revision【黄老师】"), null);
  const replacement = normalizeZoomMeeting({ id: 2027, type: 2, topic: "2026 S2C 数学补习 · Replacement", timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-05T16:00:00", duration: 60 });
  assert.equal(replacement.importKind, "REPLACEMENT");
  assert.equal(replacement.oneOff, true);
  assert.equal(replacement.unsupportedReason, null);
  assert.equal(replacement.startDate, "2026-10-05");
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

test("Zoom import defers all Class persistence to the normal add Class lifecycle", async () => {
  const [ui, appRoute, importRoute] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/app/route.ts"), read("app/api/zoom-import/route.ts")]);
  assert.match(ui, /forwardZoomImportReview\(meetings/);
  assert.doesNotMatch(ui, /method: "POST"|Link existing Class|Unlink/);
  assert.match(appRoute, /case "add_class"/);
  assert.match(appRoute, /const importWrites = importingExistingZoomMeeting/);
  assert.match(importRoute, /export async function POST\(request: Request\)/);
  assert.match(importRoute, /action === "ignore"/);
  assert.doesNotMatch(importRoute, /action === "link"/);
});

test("single occurrence cancellation, Replacement context, and Extra Date remain focused", async () => {
  const [route, page] = await Promise.all([read("app/api/app/route.ts"), read("components/workspace/brightpath-workspace.tsx")]);
  assert.match(route, /UPDATE lesson_instances SET status='CANCELLED'/);
  assert.match(route, /status='REPLACED'/);
  assert.match(route, /type === "EXTRA"/);
  assert.match(page, /Replacement Date \*/);
  assert.match(page, /type="date" required value=\{lessonDate\}/);
  const cancel = page.match(/function CancelLessonDialog[\s\S]*?function ReplacedLessonDialog/)?.[0] ?? "";
  assert.match(cancel, /canCreateReplacement \? null : "cancel"/);
  assert.match(cancel, /Cancel Lesson/);
  assert.doesNotMatch(cancel, /Cancel Only/);
});
