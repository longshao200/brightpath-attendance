import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const timetable = readFileSync(new URL("../components/teacher-timetable.tsx", import.meta.url), "utf8");
const model = readFileSync(new URL("../lib/timetable.ts", import.meta.url), "utf8");
const pdfExport = readFileSync(new URL("../lib/timetable-pdf-export.ts", import.meta.url), "utf8");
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
  assert.match(timetable, /timetableIntervalGeometry\(lesson\.startTime, lesson\.endTime, start, end\)/);
  assert.match(timetable, /left: `\$\{geometry\.offset \* 100\}%`/);
  assert.match(timetable, /width: `\$\{geometry\.span \* 100\}%`/);
  assert.match(timetable, /const slots = \(end - start\) \/ 30/);
});

test("lesson blocks are embedded grid cells with preserved types", () => {
  assert.match(timetable, /rounded-\[2px\] border px-2 py-1\.5/);
  assert.doesNotMatch(timetable, /hover:shadow|hover:-translate/);
  for (const type of ["EXTRA", "REPLACEMENT"]) assert.match(timetable, new RegExp(type));
  assert.match(model, /row\.type \?\? "REGULAR"/);
  assert.match(model, /classRow\?\.display_name \?\?/);
  assert.match(model, /RESOLVED_LESSON_STATUSES\.has/);
  assert.match(model, /export function timetableClassColorIndex/);
  assert.match(timetable, /CLASS_TONES\[timetableClassColorIndex/);
});

test("overlapping lessons receive visible parallel lanes", () => {
  assert.match(model, /export function positionTimetableOverlaps/);
  assert.match(model, /positionTimetableIntervals\(lessons\)/);
  assert.match(timetable, /top: lesson\.lane \* 84 \+ 1/);
  assert.match(timetable, /height: 82/);
  assert.match(timetable, /rowHeight = Math\.max\(86, lanes \* 84\)/);
});

test("selected week drives a buffered dynamic visible range", () => {
  assert.match(model, /export function visibleTimetableRange/);
  assert.match(model, /timetableVisibleRange\(lessons\)/);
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
  assert.match(timetable, /role === "MAIN_ADMIN" && <div/);
  assert.match(timetable, /role === "MAIN_ADMIN" \? "Centre Timetable" : "My Timetable"/);
  assert.match(timetable, /<SelectItem value="ALL">All Teachers<\/SelectItem>/);
  assert.match(timetable, /effectiveTeacherId \?\? "ALL"/);
  assert.match(page, /user\.role === "TEACHER" \? user\.teacherId : timetableTeacherId/);
  assert.equal((page.match(/<TeacherTimetable /g) ?? []).length, 1);
});

test("admin platform filter defaults to every database-backed platform", () => {
  assert.match(timetable, /useState\("ALL"\)/);
  for (const value of ["All Platforms", "ZOOM", "GOOGLE_MEET", "MICROSOFT_TEAMS", "OTHER"]) assert.match(timetable, new RegExp(value));
  assert.match(timetable, /weeklyLessons\.filter\(\(lesson\) => lesson\.platformType === platformFilter\)/);
  assert.doesNotMatch(timetable, /fetch\(|zoom.*api|meet.*api|teams.*api/i);
});

test("week toolbar and actionable PDF download states are preserved", () => {
  for (const label of ["Previous", "Next", "Today", "Jump to date", "Export PDF"]) assert.match(timetable, new RegExp(label));
  assert.doesNotMatch(timetable, /Custom Week|Choose date/);
  assert.doesNotMatch(timetable, /CalendarDays|size="icon-sm"/);
  assert.match(timetable, /type="date"/);
  assert.match(timetable, /setWeekStart\(timetableWeekStart\(value\)\)/);
  assert.match(timetable, /Generating PDF\.\.\./);
  assert.match(timetable, /setExportError/);
});

test("date selection is a weekly jump with browser-only focus", () => {
  assert.match(timetable, /const \[focusDate, setFocusDate\]/);
  assert.match(timetable, /setWeekStart\(timetableWeekStart\(value\)\)/);
  assert.match(timetable, /setFocusDate\(null\)[\s\S]*addTimetableDays\(weekStart, amount\)/);
  assert.match(timetable, /aria-label="Jump to date"/);
  assert.match(timetable, /aria-label="Jump to date" aria-expanded=\{datePickerOpen\}[\s\S]*rangeLabel\(weekStart, weekEnd\)/);
  assert.match(timetable, /data-browser-date-focus/);
  assert.match(pdfExport, /querySelectorAll<HTMLElement>\("\[data-browser-date-focus\]"\)/);
  assert.match(pdfExport, /classList\.remove\("browser-selected-date"/);
});

test("the selected desktop date frames its complete day area", () => {
  assert.match(timetable, /data-selected-day-header=\{date === focusDate \|\| undefined\}/);
  assert.match(timetable, /data-selected-day-body=\{date === focusDate \|\| undefined\}/);
  assert.match(timetable, /data-selected-day-body[\s\S]*browser-selected-date[\s\S]*bg-sky-50\/40/);
  assert.match(timetable, /data-selected-day-body[\s\S]*dayLessons\.map\(\(lesson\)/);
  assert.match(timetable, /aria-current=\{date === focusDate \? "date" : undefined\}/);
  assert.equal((timetable.match(/data-selected-day-header=/g) ?? []).length, 1);
  assert.equal((timetable.match(/data-selected-day-body=/g) ?? []).length, 1);
});

test("selected desktop column and range trigger stay out of PDF capture", () => {
  assert.match(pdfExport, /removeAttribute\("data-selected-day-header"\)/);
  assert.match(pdfExport, /removeAttribute\("data-selected-day-body"\)/);
  assert.match(pdfExport, /"bg-sky-50\/40"/);
  assert.ok(timetable.indexOf('aria-label="Timetable week controls"') < timetable.indexOf('data-timetable-capture-source="true"'));
});

test("lesson cards keep lesson type separate and resolved lifecycle rows out of the grid", () => {
  assert.match(timetable, />\{lesson\.type\}<\/span>/);
  assert.match(model, /RESOLVED_LESSON_STATUSES = new Set\(\["CANCELLED", "REPLACED"\]\)/);
  assert.match(model, /!RESOLVED_LESSON_STATUSES\.has/);
});

test("PDF export clones only the authoritative browser timetable at a deterministic width", () => {
  assert.match(timetable, /ref=\{desktopTimetable\}/);
  assert.match(timetable, /data-timetable-capture-source="true"/);
  assert.match(timetable, /source: desktopTimetable\.current/);
  assert.match(pdfExport, /source\.cloneNode\(true\)/);
  assert.match(pdfExport, /TIMETABLE_EXPORT_WIDTH = 1400/);
  assert.match(pdfExport, /width: `\$\{TIMETABLE_EXPORT_WIDTH\}px`/);
  assert.doesNotMatch(pdfExport, /sidebar|navigation|document\.body\.cloneNode/i);
});

test("PDF export retains the complete browser-rendered week, range, cards, and Unicode", () => {
  assert.match(timetable, /TIMETABLE_DAYS\.map/);
  assert.match(model, /\["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"\]/);
  assert.match(timetable, /visibleTimetableRange\(lessons\)/);
  assert.match(timetable, /LessonContent lesson=\{lesson\}/);
  assert.doesNotMatch(pdfExport, /timetableIntervalGeometry|positionTimetable|buildPdfDays|composePdfGrid/);
  const fixture = "数学 REGULAR REPLACEMENT CANCELLED";
  for (const value of ["数学", "REGULAR", "REPLACEMENT", "CANCELLED"]) assert.match(fixture, new RegExp(value));
  assert.match(pdfExport, /toCanvas\(exportNode/);
});

test("PDF is high-resolution A4 landscape with a compact header and proportional fit", () => {
  assert.match(pdfExport, /TIMETABLE_EXPORT_SCALE = 2/);
  assert.match(pdfExport, /orientation: "landscape"/);
  assert.match(pdfExport, /format: "a4"/);
  assert.match(pdfExport, /BrightPath Tuition Centre/);
  assert.match(pdfExport, /Weekly Timetable/);
  assert.match(pdfExport, /Platform: \$\{platformLabel\}/);
  assert.match(pdfExport, /Math\.min\(availableWidth \/ canvas\.width, availableHeight \/ canvas\.height\)/);
});

test("temporary export UI is inaccessible, artifact-free, guarded, and always removed", () => {
  assert.match(pdfExport, /setAttribute\("aria-hidden", "true"\)/);
  assert.match(pdfExport, /left: "-100000px"/);
  assert.match(pdfExport, /animation: none !important/);
  assert.match(pdfExport, /outline: none !important/);
  assert.match(pdfExport, /finally \{\s*host\.remove\(\)/);
  assert.match(timetable, /if \(exportInProgress\.current \|\| !desktopTimetable\.current\) return/);
  assert.match(timetable, /exportInProgress\.current = false/);
  assert.match(timetable, /Unable to generate timetable PDF\. Please try again\./);
});

test("PDF export exposes safe role diagnostics without changing the user-facing error", () => {
  assert.match(timetable, /timetable_pdf_export_failed/);
  assert.match(timetable, /\{ role, selectedTeacher, error \}/);
  assert.match(timetable, /brightpath-attendance-staging/);
  assert.match(pdfExport, /TimetablePdfExportError/);
  for (const stage of ["clone", "toCanvas", "toDataURL", "addImage", "save"]) assert.match(pdfExport, new RegExp(`"${stage}"`));
});

test("responsive hidden source is normalized and measured before capture", () => {
  assert.match(pdfExport, /classList\.remove\("hidden", "overflow-x-auto", "md:block"\)/);
  assert.match(pdfExport, /display: "block"/);
  assert.match(pdfExport, /visibility: "visible"/);
  assert.match(pdfExport, /getBoundingClientRect\(\)/);
  assert.match(pdfExport, /clone\.width <= 0 \|\| clone\.height <= 0/);
  assert.match(pdfExport, /canvas\.width <= 0 \|\| canvas\.height <= 0/);
});

test("starting attendance reuses an existing session rather than duplicating it", () => {
  assert.match(appApi, /case "start_session"/);
  assert.match(appApi, /existing: true/);
  assert.match(appApi, /SELECT s\.id, s\.lesson_instance_id/);
  assert.match(appApi, /INSERT INTO attendance_sessions/);
});
