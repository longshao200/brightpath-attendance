import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const board=await readFile(new URL("../components/teacher-weekly-board.tsx",import.meta.url),"utf8");
// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page=(await readFile(new URL("../components/workspace/brightpath-workspace.tsx",import.meta.url),"utf8"))+"\n"+(await readFile(new URL("../components/admin/main-admin-workspace.tsx",import.meta.url),"utf8"));
const timetableModel=await readFile(new URL("../lib/timetable.ts",import.meta.url),"utf8");

test("daily workspace is isolated to Teacher Dashboard and Main Admin remains separate",()=>{
  assert.match(page,/view === "dashboard" && user\.role === "TEACHER" && <TeacherWeeklyBoard/);
  // The Main Admin Dashboard renders only through the Main Admin module slot.
  assert.match(page,/view === "dashboard" && user\.role === "MAIN_ADMIN" && admin\.dashboardView/);
  assert.match(board,/data-teacher-dashboard="daily-workspace"/);
  assert.match(page,/Active Students/);
  assert.match(page,/Recent Attendance/);
});

test("Today shows exactly one current-or-next operational focus",()=>{
  assert.match(board,/const focus = current \?\? next/);
  assert.match(board,/"Current Class" : "Next Class"/);
  assert.match(board,/Take Attendance/);
  assert.match(board,/Continue Attendance/);
  assert.match(board,/Open Class/);
});

test("empty Today copy is compact and non-promotional",()=>{
  assert.match(board,/"No more classes today" : "No class today"/);
  for(const banned of ["Today Focus","Your teaching day, at a glance","teaching journey","You're all set","All caught up","Malaysia Timetable"]) assert.doesNotMatch(board,new RegExp(banned));
});

test("Action Required is prioritized and limited to three by default",()=>{
  assert.match(board,/>Action Required</);
  assert.match(board,/"ATTENDANCE REQUIRED" \? 0/);
  assert.match(board,/isActionRequiredLesson\(lesson, primaryStatus/);
  assert.doesNotMatch(board,/lesson\.isSubstitute \|\| lesson\.type === "REPLACEMENT"/);
  assert.match(board,/actions\.slice\(0, allActions \? undefined : 3\)/);
  assert.match(board,/View all \(\$\{actions\.length\}\)/);
  assert.match(board,/No action required/);
});

test("primary states alone control card hierarchy",()=>{
  for(const status of ["NOW","UPCOMING","ATTENDANCE REQUIRED","COMPLETED","CANCELLED"]) assert.match(board,new RegExp(`"${status}"`));
  assert.match(board,/status === "NOW".*border-emerald-500/s);
  assert.match(board,/status === "ATTENDANCE REQUIRED".*border-orange-400/s);
  assert.match(board,/status === "COMPLETED".*text-slate-500/s);
  assert.match(board,/UPCOMING_TONES\[timetableClassColorIndex/);
});

test("lesson type and responsibility remain secondary",()=>{
  for(const badge of ["EXTRA","REPLACEMENT"]) assert.match(board,new RegExp(`"${badge}"`));
  assert.match(board,/data-secondary-badge/);
  assert.doesNotMatch(board,/Covered by|SUBSTITUTE|COVERED/);
  assert.match(board,/return "NOW"/);
});

test("Schedule Board keeps filters left and week navigation above the board",()=>{
  assert.match(board,/>Schedule Board</);
  assert.doesNotMatch(board,/>This Week</);
  assert.doesNotMatch(board,/>Weekly Teaching Board</);
  for(const label of ["Previous","Next","Action Needed","More filters"]) assert.match(board,new RegExp(label));
  assert.match(board,/aria-label="Week navigation"/);
  assert.match(board,/<button type="button" aria-label="Choose week or date" onClick=\{openDatePicker\}/);
  assert.match(board,/dateInputRef\.current[\s\S]*input\.showPicker\(\)/);
  assert.match(board,/ref=\{dateInputRef\}[\s\S]*type="date"/);
  assert.doesNotMatch(board,/CalendarDays|Pick a date/);
  assert.match(board,/formatWeekRange\(props\.weekStart, weekEnd\)/);
  assert.doesNotMatch(board,/Status guide|Choose date/);
  assert.doesNotMatch(board,/onClick=\{goToToday\}/);
  assert.match(board,/timetableWeekStart\(value\)/);
  assert.match(board,/data-today-column/);
  assert.match(board,/data-selected-column=\{isSelected\|\|undefined\}/);
  assert.match(board,/data-selected-day=\{isSelected\|\|undefined\}/);
  assert.match(board,/isSelected\?"border-sky-300 bg-sky-50\/60"/);
  assert.match(board,/const changeWeek = \(amount: -7 \| 7\).*setSelectedDate\(""\).*addTimetableDays\(props\.weekStart, amount\)/);
  assert.match(board,/timetableWeekStart\(now\.date\) === props\.weekStart \? now\.date : props\.weekStart/);
  assert.match(board,/today\?"TODAY · ":""/);
  assert.match(board,/This week:.*lessons/s);
});

test("Teacher Dashboard alone uses the wider centered desktop container",()=>{
  assert.match(page,/view === "dashboard" && user\.role === "TEACHER" \? "max-w-\[1440px\]" : "max-w-7xl"/);
});

test("desktop is seven columns while mobile is a day agenda",()=>{
  assert.match(board,/hidden grid-cols-7.*md:grid/);
  assert.match(board,/data-week-layout="desktop-grid"/);
  assert.match(board,/data-week-layout="mobile-agenda"/);
  assert.match(board,/md:hidden/);
  assert.match(board,/formatDay\(date,now\.date\)/);
});

test("lesson detail defers secondary data and exposes contextual actions",()=>{
  for(const label of ["Platform","Students","Status","Lesson note","Calendar"]) assert.match(board,new RegExp(`>${label}<`));
  assert.match(board,/Open Platform/);
  assert.match(board,/View Attendance/);
  assert.match(board,/Complete Attendance/);
});

test("dashboard composes merged authoritative occurrences through the shared bounded timetable model",()=>{
  // These contracts deliberately permit refactoring local variables and call layout.
  assert.match(board,/import\s*\{[^}]*buildTimetableDataset[^}]*\}\s*from\s*["']@\/lib\/timetable["']/s);
  assert.match(board,/upcoming\.forEach\([\s\S]*attendance\.forEach\(/);
  assert.match(board,/buildTimetableDataset\s*\([\s\S]{0,500}props\.weekStart[\s\S]{0,120}weekEnd\s*\)/);
  assert.match(timetableModel,/row\.type\s*\?\?\s*"REGULAR"/);
  assert.doesNotMatch(timetableModel,/isSubstitute:/);
  assert.doesNotMatch(timetableModel,/isCovered:/);
  assert.doesNotMatch(board,/\bfetch\s*\(|\bsetInterval\s*\(/);
});
