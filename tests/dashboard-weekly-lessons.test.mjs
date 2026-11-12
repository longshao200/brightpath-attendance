import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page = (await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/admin/main-admin-workspace.tsx", import.meta.url), "utf8"));

test("Dashboard reuses effective lesson occurrences without duplicates", () => {
  assert.match(page, /dashboardOccurrenceMap/);
  assert.match(page, /data\.upcoming\.forEach/);
  assert.match(page, /data\.attendanceLessons\.forEach/);
  assert.match(api, /buildEffectiveOccurrences/);
  assert.match(api, /replacementKeys\.has\(recurrenceKey\)/);
});

test("Dashboard uses Malaysia Monday-to-Sunday weekly navigation", () => {
  assert.match(page, /function malaysiaWeek/);
  assert.match(page, /function weekForDate/);
  assert.match(page, /function WeekPickerDialog/);
  assert.match(page, /Asia\/Kuala_Lumpur/);
  assert.match(page, /Previous Week/);
  assert.match(page, /aria-label="Select Week"/);
  assert.match(page, /Current Week/);
  assert.match(page, /Select Week/);
  assert.match(page, /Next Week/);
  assert.match(api, /searchParams\.get\("weekStart"\)/);
  assert.match(api, /selectedWeekStart/);
});

test("Dashboard is role-aware and schedule focused", () => {
  assert.match(page, /"All Lessons"/);
  assert.match(page, /"My Lessons"/);
  assert.match(page, /All Teachers/);
  assert.match(page, /label: "Students"/);
  assert.match(page, /Lessons This Week/);
  assert.match(page, /Recent Attendance/);
  assert.match(page, /liveSessions\.length > 0/);
});

test("selected week keeps all effective occurrence states", () => {
  const dashboard = page.match(/const dashboardLessons =[\s\S]*?const dashboardLessonGroups/)?.[0] ?? "";
  assert.match(dashboard, /dashboardWeek\.start/);
  assert.doesNotMatch(dashboard, /filter\(\(row\) => !\["CANCELLED", "REPLACED"\]/);
  assert.match(page, /state==="CANCELLED"\|\|state==="REPLACED"/);
});

test("Lesson actions follow the shared attendance state", () => {
  assert.match(page, /Attendance Not Recorded/);
  assert.match(page, /Manual Attendance/);
  assert.match(page, /Start QR/);
  assert.match(page, /Continue Attendance/);
  assert.match(page, /View Attendance/);
  assert.match(page, /setSelectedClass\(classRow\)/);
});

test("Teacher scope remains enforced by backend class filtering", () => {
  assert.match(api, /const teacherFilter = user\.role === "TEACHER"/);
  assert.match(api, /WHERE c\.status='ACTIVE'\$\{teacherFilter\}/);
  assert.match(api, /t\.english_name AS teacher_name/);
});
