import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const board = await readFile(new URL("../components/teacher-weekly-board.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const recovery = await readFile(new URL("../lib/recovery-snapshots.ts", import.meta.url), "utf8").catch(() => "");

test("Dashboard Open Class resolves classId, closes lesson detail, and preserves lesson context", () => {
  assert.match(board, /openClass: \(lesson: TimetableLesson\) => void/);
  assert.match(board, /setSelected\(null\); props\.openClass\(lesson\)/);
  assert.match(page, /function openDashboardClass\(lesson: \{ classId: string; key: string \}\)/);
  assert.match(page, /findClass\(lesson\.classId\)/);
  assert.match(page, /lesson-\$\{lesson\.key\}/);
});

test("Dashboard Open Class fails safely for an unresolved class", () => {
  assert.match(board, /disabled=\{!canOpenClass\(focus\)\}/);
  assert.match(board, /disabled=\{!canOpenClass\(selected\)\}/);
  assert.match(page, /This Class is no longer available/);
});

test("permanent removal uses short copy with authorized removal and retained recovery identity", () => {
  const dialog = page.match(/function PermanentDeleteClassDialog[\s\S]*?function PermanentDeleteStudentDialog/)?.[0] ?? "";
  const action = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
  assert.match(dialog, /Permanently Remove Class\?/);
  assert.match(dialog, /A recovery copy will remain available to Main Admin for 90 days/);
  assert.doesNotMatch(dialog, /normal Class Restore|BrightPath-mapped Google events|future Calendar behavior|system architecture/);
  assert.match(action, /ensureClassLifecycleAccess\(user, classId\)/);
  assert.match(action, /UPDATE classes SET status='ARCHIVED'.*WHERE id=\?/);
  assert.doesNotMatch(action, /DELETE FROM (classes|attendance_sessions|attendance_records|lesson_instances)\b/);
  assert.match(action + recovery, /recovery|snapshot/i);
});

test("substitute UI lists eligible Active Teachers and excludes only an assigned responsible teacher", () => {
  assert.match(page, /eligibleTeam = data\.classTeachers\.some/);
  assert.match(page, /aria-label=\{row\.substitute_teacher_id \? "Change substitute" : "Assign substitute"\}/);
  assert.doesNotMatch(page, />Assign Substitute<\/Button>/);
  assert.match(page, />Responsible Teacher<\/dt><dd className="font-semibold">\{responsibleTeacherName\}<\/dd>/);
  assert.match(page, /responsibleTeacherName = !responsibleTeacherId \? "Unclaimed Teaching Team lesson" : String\(data\.teachers\.find\(\(teacher\) => String\(teacher\.id\) === responsibleTeacherId\)\?\.english_name \?\? lesson\.teacher_name \?\? classRow\.teacher_name/);
  assert.match(page, /currentSubstituteId = String\(lesson\.substitute_teacher_id \?\? ""\)/);
  assert.match(page, /currentSubstituteId \? String\(data\.teachers\.find\(\(teacher\) => String\(teacher\.id\) === currentSubstituteId\)\?\.english_name \?\? lesson\.substitute_teacher_name/);
  assert.match(page, /currentSubstituteId && <div><dt className="text-xs text-slate-500">Current Substitute<\/dt><dd className="font-semibold">\{currentSubstituteName\}<\/dd><\/div>/);
  assert.match(page, /currentSubstituteId \? "New Substitute Teacher \*" : "Substitute Teacher \*"/);
  assert.match(page, /teacher\.status === "ACTIVE"/);
  assert.match(page, /responsibleTeacherId = String\(teamSlot \? lesson\.teacher_id \?\? "" : lesson\.teacher_id \?\? classRow\.teacher_id\)/);
  assert.match(page, /String\(teacher\.id\) !== responsibleTeacherId/);
  assert.match(page, /<SelectItem key=\{String\(teacher\.id\)\}/);
});

test("substitute conflicts are clear and block assignment", () => {
  assert.match(api, /SUBSTITUTE_CONFLICT/);
  assert.match(api, /return Response\.json\([^;]*SUBSTITUTE_CONFLICT[^;]*\{ status: 409 \}/s);
  assert.match(page, /Teacher has another lesson during this time\./);
});

test("existing substitutes can be changed or removed without weakening finalized history", () => {
  assert.match(page, /Substitute:<\/span> \{String\(row\.substitute_teacher_name/);
  assert.match(page, /row\.substitute_teacher_id \? "Change substitute" : "Assign substitute"/);
  assert.match(page, />Remove Substitute</);
  assert.match(page, /row\.substitute_teacher_id&&<Button/);
  assert.match(api, /status='CLOSED'/);
  assert.match(api, /OPEN or CLOSED Attendance cannot (?:change|remove) Substitute/);
});

test("Class header separates Auto Sync preference from operational failure", () => {
  assert.match(page, /enabled \? "Auto Sync On" : "Auto Sync Off"/);
  assert.match(page, /operationalStatus === "SYNC_FAILED"/);
  assert.match(page, />Sync Failed</);
  assert.doesNotMatch(page, /Sync Issue/);
  assert.match(api, /THEN 'SYNC_FAILED'/);
  assert.match(page, /Sync future lessons to Google Calendar/);
  assert.match(page, /CalendarStatusBadge enabled=\{Boolean\(classRow\.calendar_sync_enabled\)\}/);
});
