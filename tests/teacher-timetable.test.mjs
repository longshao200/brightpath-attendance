import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { positionTimetableIntervals, timetableDateHeaderOffset, timetableGridTemplate, timetableIntervalGeometry, timetableIntervalPixels, timetableVisibleRange } from "../lib/timetable-geometry.mjs";

const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const timetable = readFileSync(new URL("../components/teacher-timetable.tsx", import.meta.url), "utf8");
const model = readFileSync(new URL("../lib/timetable.ts", import.meta.url), "utf8");
const pdfExport = readFileSync(new URL("../lib/timetable-pdf-export.ts", import.meta.url), "utf8");

const lesson = (key, startTime, endTime) => ({ key, startTime, endTime });

test("weekly timetable uses Monday-Sunday rows and horizontal time columns", () => {
  assert.match(model, /TIMETABLE_DAYS = \["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"\]/);
  assert.equal(timetableGridTemplate(84, 1584, 1), "84px repeat(1, 1584px)");
  assert.match(timetable, /const gridTemplateColumns = timetableGridTemplate\(DAY_COLUMN_WIDTH, timeGridWidth, 1\)/);
  assert.match(timetable, /data-timetable-time-header/);
  assert.match(timetable, /gridTemplateColumns: `repeat\(\$\{hours\.length\}, \$\{HOUR_COLUMN_WIDTH\}px\)`/);
  assert.match(timetable, /dates\.map\(\(\{ day, date \}\) =>/);
  assert.match(timetable, /data-timetable-day-axis/);
  assert.doesNotMatch(timetable, /data-timetable-date-header|data-timetable-time-axis|mobile-agenda/);
});

test("the timetable keeps the standard range but expands for accepted early lessons", () => {
  assert.deepEqual(timetableVisibleRange([]), { start: 360, end: 1440 });
  assert.deepEqual(timetableVisibleRange([lesson("late", "23:00", "23:30")]), { start: 360, end: 1440 });
  assert.deepEqual(timetableVisibleRange([lesson("early", "01:11", "02:41")]), { start: 60, end: 1440 });
  const early = timetableIntervalPixels("01:11", "02:41", 60, 1440, 2024);
  assert.equal(early.offset, 11 * 2024 / 1380);
  assert.equal(early.span, 90 * 2024 / 1380);
  assert.ok(early.span > 100, "the early lesson remains a readable 90-minute card");
  assert.match(timetable, /HOUR_COLUMN_WIDTH = 88/);
  assert.match(timetable, /hours\.length \* HOUR_COLUMN_WIDTH/);
});

test("start and duration produce proportional horizontal geometry with 30-minute precision", () => {
  const twoHours = timetableIntervalGeometry("19:00", "21:00", 360, 1440);
  assert.equal(twoHours.offset, 13 / 18);
  assert.equal(twoHours.span, 2 / 18);
  const halfHour = timetableIntervalGeometry("11:30", "12:30", 360, 1440);
  assert.equal(halfHour.offset, 5.5 / 18);
  assert.equal(halfHour.span, 1 / 18);
  assert.deepEqual(timetableIntervalPixels("06:00", "06:30", 360, 1440, 1368), { offset: 0, span: 38 });
  const afternoon = timetableIntervalPixels("17:00", "18:30", 360, 1440, 1368);
  assert.ok(Math.abs(afternoon.offset - 836) < Number.EPSILON * 836);
  assert.equal(afternoon.span, 114);
  assert.match(timetable, /left: geometry\.offset \+ 1/);
  assert.match(timetable, /width: Math\.max\(22, geometry\.span - 2\)/);
});

test("overlapping lessons retain deterministic stacked lanes and expand their day row", () => {
  const positioned = positionTimetableIntervals([lesson("b", "09:00", "10:00"), lesson("a", "09:00", "11:00"), lesson("c", "10:00", "10:30")]);
  assert.deepEqual(positioned.map(({ key, lane, laneCount }) => ({ key, lane, laneCount })), [
    { key: "b", lane: 0, laneCount: 2 }, { key: "a", lane: 1, laneCount: 2 }, { key: "c", lane: 0, laneCount: 2 },
  ]);
  assert.match(timetable, /const rowHeight = Math\.max\(86, lanes \* LANE_HEIGHT\)/);
  assert.match(timetable, /top: lesson\.lane \* LANE_HEIGHT \+ 1/);
  assert.match(timetable, /height: LANE_HEIGHT - 2/);
});

test("cards retain approved class, subject, teacher, type, and platform information", () => {
  for (const expression of [/lesson\.className/, /lesson\.subject/, /lesson\.teacherName/, />\{lesson\.type\}<\/span>/, /compactPlatformLabel\(lesson\.platformType\)/]) assert.match(timetable, expression);
  for (const label of ["REGULAR", "EXTRA", "REPLACEMENT", "ZOOM", "MEET", "TEAMS", "OTHER"]) assert.match(timetable + model, new RegExp(label));
  assert.doesNotMatch(timetable, /provider.*id|attendance metadata/i);
});

test("admin and teacher share the grid while retaining role scope and default filters", () => {
  assert.match(timetable, /role === "TEACHER" \? effectiveTeacherId/);
  assert.match(timetable, /selectedTeacher === "ALL" \? null/);
  assert.match(timetable, /<SelectItem value="ALL">All Teachers<\/SelectItem>/);
  assert.match(timetable, /<SelectItem value="ALL">All Platforms<\/SelectItem>/);
  assert.match(timetable, /weeklyLessons\.filter\(\(lesson\) => lesson\.platformType === platformFilter\)/);
  assert.match(page, /user\.role === "TEACHER" \? user\.teacherId : timetableTeacherId/);
  assert.equal((page.match(/<TeacherTimetable /g) ?? []).length, 1);
  assert.doesNotMatch(timetable, /fetch\(|zoom.*api|meet.*api|teams.*api/i);
});

test("one opaque sticky toolbar contains filters and week navigation for applicable roles", () => {
  assert.match(timetable, /data-timetable-toolbar className="sticky left-0 top-0 z-50/);
  assert.match(timetable, /bg-white/);
  assert.ok(timetable.indexOf('role === "MAIN_ADMIN"') < timetable.indexOf("Previous"));
  for (const label of ["Previous", "Next", "Today", "Jump to date", "ExportFileButton"]) assert.match(timetable, new RegExp(label));
  assert.match(timetable, /ResizeObserver/);
  assert.match(timetable, /--timetable-toolbar-height/);
});

test("week range uses the controlled Radix popover lifecycle inside the sticky toolbar", () => {
  assert.match(timetable, /import \{ Popover, PopoverContent, PopoverTrigger \} from "@\/components\/ui\/popover"/);
  assert.match(timetable, /<Popover open=\{datePickerOpen\} onOpenChange=\{setDatePickerOpen\}>/);
  assert.match(timetable, /<PopoverTrigger asChild>/);
  assert.match(timetable, /<PopoverContent aria-label="Jump to date"/);
  assert.doesNotMatch(timetable, /onClick=\{\(\) => setDatePickerOpen\(\(open\) => !open\)\}/);
  assert.match(timetable, /const chooseDate = \(value: string\) => \{ if \(!value\) return; setFocusDate\(value\); setWeekStart\(timetableWeekStart\(value\)\); setDatePickerOpen\(false\); \}/);
  assert.match(timetable, /const goToday = \(\) => \{[^\n]*setDatePickerOpen\(false\); \}/);
  assert.match(timetable, /const changeWeek = \(amount: -7 \| 7\) => \{ setFocusDate\(null\); setDatePickerOpen\(false\); setWeekStart/);
});

test("time header stacks below the measured toolbar and sticky day/corner layers are ordered", () => {
  assert.equal(timetableDateHeaderOffset(73.2), 74);
  assert.equal(timetableDateHeaderOffset(0), 0);
  assert.match(timetable, /data-timetable-time-header className="sticky z-30/);
  assert.match(timetable, /top: "var\(--timetable-toolbar-height\)"/);
  assert.match(timetable, /data-timetable-day-axis[^\n]*className=\{`sticky left-0 z-20/);
  assert.match(timetable, /data-timetable-corner className="sticky left-0 z-40[^\n]*bg-slate-100/);
  assert.match(timetable, /absolute z-10 overflow-hidden/);
  assert.match(timetable, /data-timetable-scroll-container className="max-h-\[calc\(100vh-5rem\)\] overflow-auto/);
  assert.equal((timetable.match(/overflow-auto/g) ?? []).length, 1);
  assert.doesNotMatch(timetable, /translateY|scrollIntoView/);
});

test("the timetable has one scroll origin, starts at 6 AM, and has no duplicated toolbar spacer", () => {
  assert.match(timetable, /viewport\.scrollTop = 0/);
  assert.match(timetable, /viewport\.scrollLeft = 0/);
  assert.equal((timetable.match(/scrollTop =/g) ?? []).length, 1);
  assert.doesNotMatch(timetable, /data-timetable-toolbar[^\n]*\bmb-/);
  assert.doesNotMatch(timetable, /toolbarHeight[^\n]*(geometry|gridHeight|scrollTop)/);
  assert.match(timetable, /const hours = Array\.from\(\{ length: \(end - start\) \/ 60 \}/);
  assert.match(timetable, /timeGridWidth = hours\.length \* HOUR_COLUMN_WIDTH/);
});

test("Timetable does not inherit Zoom Schedule's afternoon initial scroll", () => {
  const zoomSchedule = readFileSync(new URL("../components/zoom-schedule.tsx", import.meta.url), "utf8");
  assert.match(zoomSchedule, /scrollTop = \(14 - START_HOUR\) \* HOUR_HEIGHT/);
  assert.doesNotMatch(timetable, /14 - START_HOUR|scheduleViewport|START_HOUR/);
});

test("date jump focuses the complete selected day row without changing card geometry", () => {
  assert.match(timetable, /setFocusDate\(value\); setWeekStart\(timetableWeekStart\(value\)\)/);
  assert.match(timetable, /data-selected-day-header=\{date === focusDate \|\| undefined\}/);
  assert.match(timetable, /data-selected-day-body=\{date === focusDate \|\| undefined\}/);
  assert.match(timetable, /data-selected-day-body[^\n]*browser-selected-date bg-sky-50\/40/);
  assert.match(timetable, /data-timetable-day-axis data-browser-date-focus/);
  assert.equal((timetable.match(/data-selected-day-header=/g) ?? []).length, 1);
  assert.equal((timetable.match(/data-selected-day-body=/g) ?? []).length, 1);
});

test("responsive layout keeps the same wide weekly grid inside the unified scroll viewport", () => {
  assert.match(timetable, /data-timetable-scroll-container/);
  assert.match(timetable, /data-timetable-layout="weekly-time-grid"/);
  assert.match(timetable, /min-w-max/);
  assert.doesNotMatch(timetable, /md:hidden|mobile-agenda/);
});

test("PDF clones the authoritative full grid and neutralizes browser-only state and sticky offsets", () => {
  assert.match(timetable, /ref=\{desktopTimetable\}/);
  assert.match(timetable, /data-timetable-capture-source="true"/);
  assert.match(pdfExport, /source\.cloneNode\(true\)/);
  assert.match(pdfExport, /exportNode\.scrollTop = 0/);
  assert.match(pdfExport, /exportNode\.scrollLeft = 0/);
  assert.match(pdfExport, /\[data-timetable-time-header\]/);
  assert.match(pdfExport, /\[data-timetable-day-axis\]/);
  assert.match(pdfExport, /position: relative !important/);
  assert.match(pdfExport, /querySelectorAll<HTMLElement>\("\[data-browser-date-focus\]"\)/);
  assert.match(pdfExport, /removeAttribute\("data-selected-day-header"\)/);
  assert.match(pdfExport, /removeAttribute\("data-selected-day-body"\)/);
  assert.match(pdfExport, /toCanvas\(exportNode/);
  assert.doesNotMatch(pdfExport, /timetableIntervalGeometry|positionTimetable|buildPdfDays/);
});

test("PDF remains filtered, week-labelled, static A4 output with a single horizontal-time header", () => {
  assert.match(timetable, /teacherName: String\(teacherName\)/);
  assert.match(timetable, /weekLabel: rangeLabel\(weekStart, weekEnd\)/);
  assert.match(timetable, /platformLabel: platformFilter === "ALL"/);
  assert.match(pdfExport, /Weekly Timetable/);
  assert.match(pdfExport, /orientation: "landscape"/);
  assert.match(pdfExport, /format: "a4"/);
  assert.match(pdfExport, /TIMETABLE_EXPORT_WIDTH = 1800/);
  assert.equal((timetable.match(/data-timetable-time-header/g) ?? []).length, 1);
});
