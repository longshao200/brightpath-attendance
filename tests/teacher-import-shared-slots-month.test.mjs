import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Teacher Zoom Import uses organization accounts while global Ignore stays admin-only", async () => {
  const [route, ui, schedule] = await Promise.all([read("app/api/zoom-import/route.ts"), read("components/zoom-import.tsx"), read("components/zoom-schedule.tsx")]);
  assert.match(route, /user\.role !== "MAIN_ADMIN" && \(user\.role !== "TEACHER" \|\| !user\.teacherId\)/);
  assert.match(route, /permissions: \{ canIgnore: user\.role === "MAIN_ADMIN", canLink: true, canCreate: true \}/);
  assert.match(route, /if \(user\.role !== "MAIN_ADMIN"\).*Only the Main Admin can ignore/);
  assert.match(route, /canManageClass\(db, user, classId\)/);
  assert.match(route, /provider_account_key=\? AND zoom_meeting_id=\?/);
  assert.match(route, /maySeeLinkedClass/);
  assert.match(ui, /data\.permissions\?\.canIgnore/);
  assert.match(schedule, /<ZoomImport notify=\{notify\} onChanged=\{load\}\/>/);
});

test("new shared slots are explicit and legacy null assignments retain compatibility", async () => {
  const [migration, route, materializer, page] = await Promise.all([
    read("drizzle-postgres/0018_weekly_slot_assignment_mode.sql"),
    read("app/api/app/route.ts"),
    read("lib/regular-lesson-materialization.ts"),
    read("app/page.tsx"),
  ]);
  assert.match(migration, /DEFAULT 'LEGACY'/);
  assert.match(migration, /'LEGACY', 'FIXED', 'TEAM'/);
  assert.match(route, /source\.assignmentMode === "TEAM" \? "TEAM" : "FIXED"/);
  assert.match(route, /assignmentMode === "TEAM" && teacherIds\.length/);
  assert.match(materializer, /s\.assignment_mode='TEAM' THEN NULL/);
  assert.match(materializer, /s\.assignment_mode='LEGACY' THEN c\.teacher_id/);
  assert.match(page, /<SelectItem value="__team">Teaching Team<\/SelectItem>/);
  assert.doesNotMatch(page.slice(page.indexOf("function WeeklyScheduleEditor"), page.indexOf("type View")), /__unassigned|>Unassigned</);
});

test("shared occurrence claiming is exact, team-scoped, atomic and lifecycle guarded", async () => {
  const route = await read("app/api/app/route.ts");
  const claim = route.slice(route.indexOf('case "claim_shared_occurrence"'), route.indexOf('case "cancel_lesson"'));
  assert.match(claim, /ws\.assignment_mode='TEAM'/);
  assert.match(claim, /ct\.teacher_id=\?/);
  assert.match(claim, /deterministicRegularLessonId\(classId,lessonDate,classSlotId\)/);
  assert.match(claim, /teacher_id IS NULL/);
  assert.match(claim, /status='ACTIVE'/);
  assert.match(claim, /attendance_sessions.*status IN \('OPEN','CLOSED'\)/s);
  assert.match(claim, /SHARED_OCCURRENCE_ALREADY_CLAIMED/);
  assert.match(claim, /syncLessonToGoogle\(String\(occurrence\.id\)/);
});

test("shared and fixed operational access stays occurrence-specific", async () => {
  const [route, page] = await Promise.all([read("app/api/app/route.ts"), read("app/page.tsx")]);
  const access = route.slice(route.indexOf("async function ensureLessonAttendanceAccess"), route.indexOf("async function ensureClassLifecycleAccess"));
  assert.doesNotMatch(access, /FROM class_teachers/);
  assert.match(access, /FROM class_slot_teachers/);
  assert.match(route, /user\.role === "TEACHER" && occurrenceId[\s\S]*ensureLessonAttendanceAccess\(user,occurrenceId\)/);
  assert.match(page, /"Take Lesson"/);
  assert.match(page, /"All Lessons"/);
  assert.match(page, /Assigned teacher only/);
});

test("Class Student List month reaches API, applicable schedule filter, PDF title and filename", async () => {
  const [page, route] = await Promise.all([read("app/page.tsx"), read("app/api/reports/pdf/route.ts")]);
  assert.match(page, /aria-label="Class Student List month"/);
  assert.match(page, /&month=\$\{encodeURIComponent\(reportMonth\)\}/);
  assert.match(route, /Select a valid roster month/);
  assert.match(route, /COALESCE\(applicable\.start_date,c\.start_date\)<=\?/);
  assert.match(route, /ws\.start_date<=\?/);
  assert.match(route, /Roster: Current roster \(not a historical snapshot\)/);
  assert.match(route, /Class Student List - \$\{monthLabel\}/);
  assert.match(route, /\$\{month\}\.pdf/);
});
