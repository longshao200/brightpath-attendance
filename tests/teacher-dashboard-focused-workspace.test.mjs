import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const board = await readFile(new URL("../components/teacher-weekly-board.tsx", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("focused workspace is mounted only for Teacher dashboards and Main Admin markup is preserved", () => {
  assert.match(page, /view === "dashboard" && user\.role === "TEACHER" && <TeacherWeeklyBoard/);
  assert.match(page, /view === "dashboard" && user\.role === "MAIN_ADMIN" && \(/);
  assert.match(board, /data-teacher-dashboard="focused-workspace"/);
  assert.match(page, /Active Students/);
  assert.match(page, /Recent Attendance/);
});

test("Today Focus chooses one current-or-next lesson", () => {
  assert.match(board, /const focus = active \?\? next/);
  assert.match(board, /HAPPENING NOW/);
  assert.match(board, /NEXT CLASS/);
  assert.match(board, /const focus = active \?\? next/);
});

test("primary operational states have distinct hierarchy", () => {
  for (const state of ["NOW", "ATTENDANCE REQUIRED", "COMPLETED", "UPCOMING", "CANCELLED"]) assert.match(board, new RegExp(`"${state}"`));
  assert.match(board, /status === "NOW".*border-emerald-400/s);
  assert.match(board, /status === "ATTENDANCE REQUIRED".*border-orange-300/s);
  assert.match(board, /status === "COMPLETED".*bg-slate-50/s);
  assert.match(board, /UPCOMING_TONES\[timetableClassColorIndex/);
  assert.match(board, /status === "CANCELLED".*bg-slate-50/s);
});

test("lesson type and substitute responsibility remain secondary", () => {
  for (const badge of ["EXTRA", "REPLACEMENT", "SUBSTITUTE", "COVERED"]) assert.match(board, new RegExp(`"${badge}"`));
  assert.match(board, /data-secondary-badge/);
  assert.match(board, /lesson\.isSubstitute/);
  assert.match(board, /lesson\.isCovered/);
  assert.match(board, /by \{lesson\.substituteTeacherName\}/);
});

test("Needs Attention prioritizes overdue attendance and limits its default list", () => {
  assert.match(board, /statusFor\(lesson.*=== "ATTENDANCE REQUIRED" \? 0/s);
  assert.match(board, /attention\.slice\(0, attentionExpanded \? undefined : 3\)/);
  assert.match(board, /All caught up\./);
  assert.match(board, /View all/);
});

test("weekly board highlights Today and offers bounded navigation", () => {
  assert.match(board, /data-today-column/);
  assert.match(board, /aria-label="Previous Week"/);
  assert.match(board, />Today<\/Button>/);
  assert.match(board, /aria-label="Next Week"/);
  assert.match(board, /addTimetableDays\(props\.weekStart, -7\)/);
  assert.match(board, /addTimetableDays\(props\.weekStart, 7\)/);
});

test("mobile renders an agenda rather than the seven-column grid", () => {
  assert.match(board, /data-week-layout="desktop-grid"/);
  assert.match(board, /data-week-layout="mobile-agenda"/);
  assert.match(board, /md:hidden/);
  assert.match(board, /isToday \? "Today" : tomorrow \? "Tomorrow"/);
});

test("dashboard consumes one merged bounded authoritative occurrence dataset", () => {
  assert.match(board, /buildTimetableDataset\(mergeOccurrences/);
  assert.match(board, /One authoritative, bounded occurrence collection/);
  assert.doesNotMatch(board, /fetch\(/);
});

test("bootstrap failures preserve session UI unless the response is a real 401", () => {
  const load = page.match(/const load = useCallback[\s\S]*?\}, \[dashboardWeekStart\]\);/)?.[0] ?? "";
  assert.match(load, /err instanceof ApiError && err\.status === 401/);
  assert.match(load, /setUser\(null\)/);
  assert.match(load, /else \{\s*setBootstrapUnavailable\(true\)/);
  assert.match(page, /Your signed-in session has been preserved/);
});
