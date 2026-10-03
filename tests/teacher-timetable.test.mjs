import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { positionTimetableIntervals, timetableIntervalGeometry, timetableVisibleRange } from "../lib/timetable-geometry.mjs";

const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const timetable = readFileSync(new URL("../components/teacher-timetable.tsx", import.meta.url), "utf8");
const model = readFileSync(new URL("../lib/timetable.ts", import.meta.url), "utf8");
const pdfExport = readFileSync(new URL("../lib/timetable-pdf-export.ts", import.meta.url), "utf8");

const lesson = (key, startTime, endTime) => ({ key, startTime, endTime });

test("weekly timetable uses Monday-Sunday horizontal date columns and a vertical time axis", () => {
  assert.match(model, /TIMETABLE_DAYS = \["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"\]/);
  assert.match(timetable, /gridTemplateColumns: `\$\{TIME_COLUMN_WIDTH\}px repeat\(7, \$\{DAY_COLUMN_WIDTH\}px\)`/);
  assert.match(timetable, /data-timetable-date-header/);
  assert.match(timetable, /data-timetable-time-axis/);
  assert.match(timetable, /dates\.map\(\(\{ day, date \}\)/);
  assert.doesNotMatch(timetable, /mobile-agenda|gridTemplateColumns: `repeat\(\$\{hours\.length\}/);
});

test("the approved timetable range is 6 AM through midnight", () => {
  assert.deepEqual(timetableVisibleRange([]), { start: 360, end: 1440 });
  assert.deepEqual(timetableVisibleRange([lesson("late", "23:00", "23:30")]), { start: 360, end: 1440 });
  assert.match(timetable, /HOUR_HEIGHT = 76/);
  assert.match(timetable, /gridHeight = \(\(end - start\) \/ 60\) \* HOUR_HEIGHT/);
});

test("start and duration produce proportional vertical geometry with 30-minute precision", () => {
  const twoHours = timetableIntervalGeometry("19:00", "21:00", 360, 1440);
  assert.equal(twoHours.offset, 13 / 18);
  assert.equal(twoHours.span, 2 / 18);
  const halfHour = timetableIntervalGeometry("11:30", "12:30", 360, 1440);
  assert.equal(halfHour.offset, 5.5 / 18);
  assert.equal(halfHour.span, 1 / 18);
  assert.match(timetable, /top: geometry\.offset \* gridHeight/);
  assert.match(timetable, /height: Math\.max\(22, geometry\.span \* gridHeight - 2\)/);
});

test("overlapping lessons retain deterministic, visible side-by-side lanes", () => {
  const positioned = positionTimetableIntervals([lesson("b", "09:00", "10:00"), lesson("a", "09:00", "11:00"), lesson("c", "10:00", "10:30")]);
  assert.deepEqual(positioned.map(({ key, lane, laneCount }) => ({ key, lane, laneCount })), [
    { key: "b", lane: 0, laneCount: 2 }, { key: "a", lane: 1, laneCount: 2 }, { key: "c", lane: 0, laneCount: 2 },
  ]);
  assert.match(timetable, /left: `calc\(\$\{lesson\.lane \* laneWidth\}% \+ 1px\)`/);
  assert.match(timetable, /width: `calc\(\$\{laneWidth\}% - 2px\)`/);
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
  assert.match(timetable, /data-timetable-toolbar className="sticky top-0 z-40/);
  assert.match(timetable, /bg-white/);
  assert.ok(timetable.indexOf('role === "MAIN_ADMIN"') < timetable.indexOf("Previous"));
  for (const label of ["Previous", "Next", "Today", "Jump to date", "Export PDF"]) assert.match(timetable, new RegExp(label));
  assert.match(timetable, /ResizeObserver/);
  assert.match(timetable, /--timetable-toolbar-height/);
});

test("date header stacks below the measured toolbar and sticky time/corner layers are ordered", () => {
  assert.match(timetable, /data-timetable-date-header className="sticky z-30/);
  assert.match(timetable, /top: "var\(--timetable-toolbar-height\)"/);
  assert.match(timetable, /data-timetable-time-axis className="sticky left-0 z-20[^\n]*bg-slate-50/);
  assert.match(timetable, /data-timetable-corner className="sticky left-0 z-40[^\n]*bg-slate-100/);
  assert.match(timetable, /absolute z-10 overflow-hidden/);
  assert.doesNotMatch(timetable, /overflow-y-(auto|scroll)|max-h-|h-screen/);
});

test("date jump focuses the complete selected day column without changing card geometry", () => {
  assert.match(timetable, /setFocusDate\(value\); setWeekStart\(timetableWeekStart\(value\)\)/);
  assert.match(timetable, /data-selected-day-header=\{date === focusDate \|\| undefined\}/);
  assert.match(timetable, /data-selected-day-body=\{date === focusDate \|\| undefined\}/);
  assert.match(timetable, /data-selected-day-body[^\n]*browser-selected-date bg-sky-50\/40/);
  assert.equal((timetable.match(/data-selected-day-header=/g) ?? []).length, 1);
  assert.equal((timetable.match(/data-selected-day-body=/g) ?? []).length, 1);
});

test("timetable week picker uses a controlled accessible popover dismissal lifecycle", () => {
  assert.match(timetable, /<Popover open=\{datePickerOpen\} onOpenChange=\{setDatePickerOpen\}>/);
  assert.match(timetable, /<PopoverTrigger asChild><button type="button" aria-label="Jump to date" aria-expanded=\{datePickerOpen\}/);
  assert.match(timetable, /<PopoverContent role="dialog" aria-label="Jump to date"/);
  assert.match(timetable, /const chooseDate = \(value: string\).*setFocusDate\(value\).*setWeekStart\(timetableWeekStart\(value\)\).*setDatePickerOpen\(false\)/);
  assert.match(timetable, /const goToday = \(\) => \{ const today = new Date\(\)\.toLocaleDateString\("en-CA", \{ timeZone: "Asia\/Kuala_Lumpur" \}\).*setFocusDate\(today\).*setWeekStart\(timetableWeekStart\(today\)\).*setDatePickerOpen\(false\)/);
  assert.match(timetable, /const changeWeek = \(amount: -7 \| 7\) => \{ setFocusDate\(null\); setDatePickerOpen\(false\); setWeekStart\(addTimetableDays\(weekStart, amount\)\); \}/);
  assert.doesNotMatch(timetable, /document\.addEventListener|window\.addEventListener/);
});

test("responsive layout keeps the same wide weekly grid with horizontal scrolling", () => {
  assert.match(timetable, /className="overflow-x-auto/);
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
  assert.match(pdfExport, /\[data-timetable-date-header\]/);
  assert.match(pdfExport, /position: relative !important/);
  assert.match(pdfExport, /querySelectorAll<HTMLElement>\("\[data-browser-date-focus\]"\)/);
  assert.match(pdfExport, /removeAttribute\("data-selected-day-header"\)/);
  assert.match(pdfExport, /removeAttribute\("data-selected-day-body"\)/);
  assert.match(pdfExport, /toCanvas\(exportNode/);
  assert.doesNotMatch(pdfExport, /timetableIntervalGeometry|positionTimetable|buildPdfDays/);
});

test("PDF remains filtered, week-labelled, static A4 output with a single captured header", () => {
  assert.match(timetable, /teacherName: String\(teacherName\)/);
  assert.match(timetable, /weekLabel: rangeLabel\(weekStart, weekEnd\)/);
  assert.match(timetable, /platformLabel: platformFilter === "ALL"/);
  assert.match(pdfExport, /Weekly Timetable/);
  assert.match(pdfExport, /orientation: "landscape"/);
  assert.match(pdfExport, /format: "a4"/);
  assert.equal((timetable.match(/data-timetable-date-header/g) ?? []).length, 1);
});
