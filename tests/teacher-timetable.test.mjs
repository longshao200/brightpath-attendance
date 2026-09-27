import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const timetable = readFileSync(new URL("../components/teacher-timetable.tsx", import.meta.url), "utf8");
const model = readFileSync(new URL("../lib/timetable.ts", import.meta.url), "utf8");
const pdf = readFileSync(new URL("../app/api/timetable/pdf/route.ts", import.meta.url), "utf8");
const pdfLayout = readFileSync(new URL("../lib/timetable-pdf-layout.mjs", import.meta.url), "utf8");
const appApi = readFileSync(new URL("../app/api/app/route.ts", import.meta.url), "utf8");

test("days remain the compact left vertical axis", () => {
  assert.match(model, /TIMETABLE_DAYS = \["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"\]/);
  assert.match(timetable, /gridTemplateColumns: "84px 1fr"/);
  assert.match(timetable, /key=\{`\$\{day\}-label`\}/);
});

test("hour intervals form the horizontal header without half-hour labels", () => {
  assert.match(timetable, /gridTemplateColumns: `repeat\(\$\{hours\.length\}/);
  assert.match(timetable, />to<\/span>/);
  assert.doesNotMatch(timetable, /ticks\.map/);
});

test("duration and half-hour offsets map proportionally across the grid", () => {
  assert.match(timetable, /timeToMinutes\(lesson\.startTime\) - start/);
  assert.match(timetable, /timeToMinutes\(lesson\.endTime\) - timeToMinutes\(lesson\.startTime\)/);
  assert.match(timetable, /const slots = \(end - start\) \/ 30/);
});

test("lesson blocks are embedded grid cells with preserved types", () => {
  assert.match(timetable, /rounded-\[2px\] border px-2 py-1\.5/);
  assert.doesNotMatch(timetable, /hover:shadow|hover:-translate/);
  assert.match(timetable, /line-through decoration-slate-400/);
  for (const type of ["EXTRA", "REPLACEMENT", "CANCELLED"]) assert.match(timetable, new RegExp(type));
  assert.match(model, /row\.type \?\? "REGULAR"/);
  assert.match(model, /classRow\?\.display_name \?\?/);
  assert.match(model, /!== "REPLACED"/);
  assert.match(model, /export function timetableClassColorIndex/);
  assert.match(timetable, /CLASS_TONES\[timetableClassColorIndex/);
});

test("overlapping lessons receive visible parallel lanes", () => {
  assert.match(model, /export function positionTimetableOverlaps/);
  assert.match(model, /laneEnds\.findIndex/);
  assert.match(timetable, /top: lesson\.lane \* 84 \+ 1/);
  assert.match(timetable, /height: 82/);
  assert.match(timetable, /rowHeight = Math\.max\(86, lanes \* 84\)/);
  assert.match(pdfLayout, /laneEnds\.findIndex/);
  assert.match(pdf, /lesson\.lane \+ 1/);
  assert.match(pdfLayout, /laneCount \* PDF_LAYOUT\.laneHeight/);
});

test("selected week drives a buffered dynamic visible range", () => {
  assert.match(model, /export function visibleTimetableRange/);
  assert.match(model, /earliest - 60/);
  assert.match(model, /latest \+ 60/);
  assert.match(model, /24 \* 60/);
  assert.match(model, /DEFAULT_TIMETABLE_START/);
});

test("mobile uses an agenda rather than the wide desktop grid", () => {
  assert.match(timetable, /data-timetable-layout="desktop-grid"/);
  assert.match(timetable, /data-timetable-layout="mobile-agenda"/);
  assert.match(timetable, /space-y-3 md:hidden/);
});

test("lesson click opens the existing class lesson panel", () => {
  assert.match(timetable, /onClick=\{\(\) => openLesson\?\.\(lesson\)\}/);
  assert.match(page, /data\.attendanceLessons\.find\(\(row\) => String\(row\.occurrence_key\) === lesson\.key\)/);
  assert.match(page, /void openReportLesson\(attendanceLesson\)/);
});

test("admin selection and effective Teacher scope use one integration path", () => {
  assert.match(timetable, /role === "MAIN_ADMIN" && <label/);
  assert.match(timetable, /role === "MAIN_ADMIN" \? "Teacher Timetable" : "My Timetable"/);
  assert.match(page, /user\.role === "TEACHER" \? user\.teacherId : timetableTeacherId/);
  assert.equal((page.match(/<TeacherTimetable /g) ?? []).length, 1);
});

test("week toolbar and actionable PDF download states are preserved", () => {
  for (const label of ["Previous Week", "Next Week", "Today", "Custom Week", "Export PDF"]) assert.match(timetable, new RegExp(label));
  assert.match(timetable, /type="date"/);
  assert.match(timetable, /timetableWeekStart\(event\.target\.value\)/);
  assert.match(timetable, /Exporting…/);
  assert.match(timetable, /content-type.*application\/pdf/);
  assert.match(timetable, /if \(!blob\.size\)/);
  assert.match(timetable, /setExportError/);
});

test("PDF retains a readable, paginated landscape timetable using displayed lessons", () => {
  assert.match(pdf, /pageWidth: PAGE_WIDTH, pageHeight: PAGE_HEIGHT/);
  assert.match(pdfLayout, /pageWidth: 842, pageHeight: 595, pageMargin: 22/);
  assert.match(pdf, /text\("Weekly Timetable"/);
  assert.match(pdf, /buildPdfDays\(lessons/);
  assert.match(pdf, /pdfVisibleRange\(lessons\)/);
  assert.match(pdf, /timetableClassColorIndex/);
  assert.match(pdf, /lesson\.subject/);
  assert.match(pdf, /lesson\.className/);
  assert.match(pdf, /formatClock\(lesson\.startTime\).*formatClock\(lesson\.endTime\)/);
  assert.match(pdf, /lesson\.status === "CANCELLED"/);
  assert.match(pdf, /lesson\.type/);
  assert.doesNotMatch(pdfLayout, /MIN_BLOCK_WIDTH/);
  assert.match(pdfLayout, /right - left/);
  assert.match(pdf, /paginatePdfDays/);
  assert.match(pdf, /Page \$\{pageIndex \+ 1\} of \$\{pageDays\.length\}/);
  assert.match(pdf, /text\(lesson\.className.*8, true\)/);
  assert.match(pdf, /text\(lesson\.subject.*7, true\)/);
  assert.match(pdf, /Array\.isArray\(body\.lessons\)/);
  assert.match(pdf, /row\.teacherId === teacherId && row\.date >= weekStart && row\.date <= weekEnd/);
  assert.match(pdf, /"Content-Type":\s*"application\/pdf"/);
  assert.match(pdf, /brightpath-timetable-\$\{weekStart\}\.pdf/);
  assert.match(pdf, /new TextEncoder\(\)\.encode\(output\)/);
  assert.match(timetable, /JSON\.stringify\(\{ teacherId: selectedTeacher, teacherName, weekStart, weekEnd, lessons \}\)/);
});

test("starting attendance reuses an existing session rather than duplicating it", () => {
  assert.match(appApi, /case "start_session"/);
  assert.match(appApi, /existing: true/);
  assert.match(appApi, /SELECT s\.id, s\.lesson_instance_id/);
  assert.match(appApi, /INSERT INTO attendance_sessions/);
});
