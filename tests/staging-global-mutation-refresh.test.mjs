import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("scheduling mutations use one authoritative dependency-aware refresh path", () => {
  const post = page.match(/async function post[\s\S]*?async function openReportLesson/)?.[0] ?? "";
  for (const action of ["add_class", "edit_class", "schedule_lesson", "cancel_lesson", "assign_substitute", "remove_substitute", "remove_class", "restore_class", "permanent_delete_class"]) {
    assert.match(post, new RegExp(`schedulingActions[\\s\\S]*?${action}`));
  }
  assert.match(post, /schedulingActions\.has\(String\(payload\.action\)\)[\s\S]*?await load\(version\)/);
});

test("authoritative loads rebind selected entities by identity and deletion closes stale detail", () => {
  assert.match(page, /setSelectedClass\(\(current\) => current[\s\S]*?find\(\(row(?:: Record<string, unknown>)?\) => String\(row\.id\) === String\(current\.id\)\) \?\? null/);
  assert.match(page, /setSelectedStudent\(\(current\) => current[\s\S]*?result\.students\.find/);
  assert.match(page, /setSelectedTeacher\(\(current\) => current[\s\S]*?result\.teachers\.find/);
});

test("substitute picker reports responsible Teacher and truthful interval availability", () => {
  const dialog = page.match(/function AssignSubstituteDialog[\s\S]*?function ClassDetail/)?.[0] ?? "";
  assert.match(dialog, /Responsible Teacher/);
  assert.match(dialog, /Current Substitute/);
  assert.match(dialog, /New Substitute Teacher/);
  assert.match(dialog, /responsibleTeacherName/);
  assert.match(dialog, /currentSubstituteId/);
  assert.match(dialog, /String\(row\.start_time\) < String\(lesson\.end_time\)/);
  assert.match(dialog, /String\(lesson\.start_time\) < String\(row\.end_time\)/);
  assert.match(dialog, /Busy — another BrightPath lesson/);
  assert.match(dialog, /Google Calendar availability is not shown unless it can be verified/);
});

test("mutations never force a full-page reload", () => {
  assert.doesNotMatch(page, /(?:window\.)?location\.reload\s*\(/);
});
