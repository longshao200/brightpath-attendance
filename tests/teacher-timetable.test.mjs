import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const timetable = readFileSync(new URL("../components/teacher-timetable.tsx", import.meta.url), "utf8");
const model = readFileSync(new URL("../lib/timetable.ts", import.meta.url), "utf8");
const pdf = readFileSync(new URL("../app/api/timetable/pdf/route.ts", import.meta.url), "utf8");

test("days remain the compact left vertical axis", () => {
  assert.match(timetable, /const DAYS = \["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"\]/);
  assert.match(timetable, /gridTemplateColumns: "72px 1fr"/);
  assert.match(timetable, /key=\{`\$\{day\}-label`\}/);
});

test("hour intervals form the horizontal header without half-hour labels", () => {
  assert.match(timetable, /gridTemplateColumns: `repeat\(\$\{hours\.length\}/);
  assert.match(timetable, /<span className="text-slate-400">to<\/span>/);
  assert.doesNotMatch(timetable, /ticks\.map/);
});

test("duration and half-hour offsets map proportionally across the grid", () => {
  assert.match(timetable, /timeToMinutes\(lesson\.startTime\) - start/);
  assert.match(timetable, /timeToMinutes\(lesson\.endTime\) - timeToMinutes\(lesson\.startTime\)/);
  assert.match(timetable, /const slots = \(end - start\) \/ 30/);
});

test("lesson blocks are restrained grid cells with preserved types", () => {
  assert.match(timetable, /rounded-\[4px\] border/);
  assert.doesNotMatch(timetable, /shadow-sm/);
  for (const type of ["REGULAR", "EXTRA", "REPLACEMENT", "CANCELLED"]) assert.match(timetable, new RegExp(type));
  assert.match(model, /classRow\?\.display_name \?\?/);
});

test("overlapping lessons receive visible parallel lanes", () => {
  assert.match(model, /export function positionTimetableOverlaps/);
  assert.match(model, /laneEnds\.findIndex/);
  assert.match(timetable, /top: lesson\.lane \* 58/);
  assert.match(timetable, /rowHeight = Math\.max\(66, lanes \* 58\)/);
  assert.match(pdf, /44 \/ lesson\.laneCount/);
});

test("selected week drives a buffered dynamic visible range", () => {
  assert.match(timetable, /export function visibleTimeRange/);
  assert.match(timetable, /earliest - 60/);
  assert.match(timetable, /latest \+ 60/);
  assert.match(timetable, /DEFAULT_START/);
});

test("mobile uses an agenda rather than the wide desktop grid", () => {
  assert.match(timetable, /data-timetable-layout="desktop-grid"/);
  assert.match(timetable, /data-timetable-layout="mobile-agenda"/);
  assert.match(timetable, /space-y-3 md:hidden/);
});

test("lesson click opens the existing class lesson panel", () => {
  assert.match(timetable, /onClick=\{\(\) => openLesson\?\.\(lesson\)\}/);
  assert.match(page, /openLesson=\{\(lesson\) => \{ const classRow = findClass\(lesson\.classId\)/);
});

test("PDF retains landscape day-left and interval-top orientation using displayed lessons", () => {
  assert.match(pdf, /PAGE_WIDTH = 842, PAGE_HEIGHT = 595/);
  assert.match(pdf, /const DAYS = \["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"\]/);
  assert.match(pdf, /text\("to"/);
  assert.match(pdf, /Array\.isArray\(body\.lessons\)/);
  assert.match(pdf, /row\.teacherId === teacherId && row\.date >= weekStart && row\.date <= weekEnd/);
});
