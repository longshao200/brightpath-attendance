import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";
import { capacityConflict, intervalsOverlap, validateZoomBookingInput } from "../lib/zoom-scheduling.mjs";
import { displayTime, minutes, monthDay, weekday, weekRangeDate } from "../lib/zoom-schedule-formatters.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Zoom conflict engine uses strict overlap and supports configurable capacity", () => {
  assert.equal(intervalsOverlap("19:00", "20:00", "20:00", "21:00"), false);
  assert.equal(intervalsOverlap("19:00", "20:00", "19:30", "21:00"), true);
  const occupied = [{ date: "2026-10-01", start: "19:00", end: "20:00" }];
  assert.equal(capacityConflict(occupied, { date: "2026-10-01", start: "19:30", end: "20:30" }, 1).length, 1);
  assert.equal(capacityConflict(occupied, { date: "2026-10-01", start: "20:00", end: "21:00" }, 1).length, 0);
  assert.equal(capacityConflict(occupied, { date: "2026-10-01", start: "19:30", end: "20:30" }, 2).length, 0);
});

test("booking validation accepts supported half-hour-compatible ranges and rejects invalid data", () => {
  assert.doesNotThrow(() => validateZoomBookingInput({ type: "REPLACEMENT", lessonDate: "2026-10-01", startTime: "19:30", endTime: "21:00" }));
  assert.throws(() => validateZoomBookingInput({ type: "REGULAR", lessonDate: "2026-10-01", startTime: "19:30", endTime: "21:00" }));
  assert.throws(() => validateZoomBookingInput({ type: "EXTRA", lessonDate: "2026-10-01", startTime: "21:00", endTime: "20:00" }));
});

test("schema is additive and records access, booking lifecycle, internal lesson link, and disabled provider", async () => {
  const [sqlite, postgres] = await Promise.all([read("drizzle/0006_zoom_scheduling.sql"), read("drizzle-postgres/0010_zoom_scheduling.sql")]);
  for (const migration of [sqlite, postgres]) {
    assert.match(migration, /zoom_scheduling_enabled/);
    assert.match(migration, /zoom_booking_requests/);
    assert.match(migration, /PENDING.*BOOKED.*REJECTED.*CANCELLED/s);
    assert.match(migration, /provider_status/);
    assert.match(migration, /DISABLED/);
    assert.match(migration, /approved_lesson_id/);
    assert.doesNotMatch(migration, /DROP TABLE|DROP COLUMN/i);
  }
});

test("server route enforces access, ownership, shared schedule, approval, rejection and cancellation capacity rules", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /zoom_scheduling_enabled/);
  assert.match(route, /user\.role === "MAIN_ADMIN"/);
  assert.match(route, /Zoom Schedule access denied/);
  assert.match(route, /platform_type='ZOOM'/);
  assert.match(route, /row\.type !== "REGULAR"/);
  assert.match(route, /\["CANCELLED", "REJECTED", "REPLACED"\]/);
  assert.match(route, /status: "PENDING"/);
  assert.match(route, /Only the Main Admin can approve/);
  assert.match(route, /Only the Main Admin can reject/);
  assert.match(route, /status='BOOKED'/);
  assert.match(route, /status='REJECTED'/);
  assert.match(route, /teacherId !== classRow\.teacher_id/);
  assert.doesNotMatch(route, /zoom-api|ZOOM_CLIENT|oauth|api\.zoom\.us/i);
});

test("weekly board has seven days, empty plus affordance, drawer context, compact statuses and admin review", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /from "@\/lib\/zoom-schedule-formatters\.mjs"/);
  assert.doesNotMatch(ui, /new Date\(`2000-01-01T/);
  assert.match(ui, /Array\.from\(\{ length: 7 \}/);
  assert.match(ui, /const HOURS = Array\.from\(\{ length: END_HOUR - START_HOUR \}/);
  assert.match(ui, /HOURS\.map\(\(hour\) => <button/);
  assert.match(ui, /sticky top-0/);
  assert.match(ui, /HOUR_HEIGHT = 44/);
  assert.match(ui, /eventTone\(row\)/);
  assert.match(ui, /Selected slot/);
  assert.match(ui, /Lesson details/);
  assert.match(ui, /Book Zoom Slot/);
  assert.match(ui, /SheetContent/);
  assert.match(ui, /initialContext/);
  assert.match(ui, /classId: initialContext\?\.classId/);
  assert.match(ui, /teacherId: initialContext\?\.teacherId/);
  assert.match(ui, /type: initialContext\?\.type/);
  assert.match(ui, /CANCELLED/);
  assert.match(ui, /PENDING/);
  assert.match(ui, /review\("approve"\)/);
  assert.match(ui, /review\("reject"\)/);
  assert.match(ui, /const start = minutes\(row\.start_time\)/);
  assert.match(ui, /const end = minutes\(row\.end_time\)/);
  assert.match(ui, /start === null \|\| end === null \|\| end <= start/);
  assert.match(ui, /request\(`\/api\/zoom-schedule\?weekStart=\$\{weekStart\}`\)/);
  assert.doesNotMatch(ui, />Available</);
});

test("Zoom Schedule safely normalizes supported times and rejects malformed values", () => {
  assert.equal(displayTime("8:00"), "8:00 am");
  assert.equal(displayTime("08:00"), "8:00 am");
  assert.equal(displayTime("8:30"), "8:30 am");
  assert.equal(displayTime("16:00"), "4:00 pm");
  assert.equal(minutes("8:30"), 510);
  for (const value of [null, undefined, "", "not-a-time", "24:00", "8:99"]) {
    assert.doesNotThrow(() => displayTime(value));
    assert.equal(displayTime(value), "—");
    assert.equal(minutes(value), null);
  }
});

test("Zoom Schedule date labels use safe fallbacks for malformed API values", () => {
  for (const value of [null, undefined, "", "not-a-date", "2026-02-30"]) {
    assert.doesNotThrow(() => weekRangeDate(value));
    assert.equal(weekRangeDate(value), "—");
    assert.equal(weekday(value), "—");
    assert.equal(monthDay(value), "—");
  }
});

test("initial Zoom Schedule render succeeds and leaves the teacher API load reachable", async () => {
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const vite = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false }, resolve: { alias: { "@": root } } });
  try {
    const { ZoomSchedule } = await vite.ssrLoadModule("/components/zoom-schedule.tsx");
    assert.doesNotThrow(() => renderToString(createElement(ZoomSchedule, { initialContext: null, clearContext() {}, notify() {} })));
  } finally {
    await vite.close();
  }

  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /useEffect\(\(\) => \{ const kickoff = window\.setTimeout\(\(\) => void load\(\), 0\)/);
  assert.match(ui, /request\(`\/api\/zoom-schedule\?weekStart=\$\{weekStart\}`\)/);
});

test("Class Detail routes Zoom scheduling while preserving the legacy non-Zoom dialog", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /selectedClass\.platform_type === "ZOOM"/);
  assert.match(page, /setZoomContext\(\{ classId:/);
  assert.match(page, /type: "REPLACEMENT", originalOccurrenceDate/);
  assert.match(page, /setScheduleLessonTarget\(\{ classRow: selectedClass \}\)/);
  assert.match(page, /<ScheduleLessonDialog/);
  assert.match(page, /<ZoomSchedule/);
  assert.match(page, /zoomSchedulingEnabled/);
});

test("Create Class, Attendance, Reports and Calendar integrations remain independent", async () => {
  const [page, appRoute, zoomRoute] = await Promise.all([read("app/page.tsx"), read("app/api/app/route.ts"), read("app/api/zoom-schedule/route.ts")]);
  const orderedFields = ["Class Name *", "Subject *", "Start Date *", "Weekly Day", "Start Time *", "End Time *", "Platform *", "Notes"];
  let cursor = page.indexOf('<input type="hidden" name="action" value="add_class"');
  for (const field of orderedFields) { const next = page.indexOf(field, cursor); assert.ok(next > cursor, `${field} stays in Create Class order`); cursor = next; }
  assert.match(appRoute, /case "schedule_lesson"/);
  assert.match(appRoute, /case "start_session"/);
  assert.match(page, /view === "reports"/);
  assert.match(page, /Google Calendar/);
  assert.doesNotMatch(zoomRoute, /google-calendar|syncLessonToGoogle|waitUntil/);
});
