import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { navigationLabel, navigationTitle } from "../lib/role-navigation.mjs";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page = (await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/admin/main-admin-workspace.tsx", import.meta.url), "utf8"));

test("Teacher Student discovery uses the shared database while enrolment stays Class-scoped", () => {
  const search = api.match(/case "search_students"[\s\S]*?case "schedule_lesson"/)?.[0] ?? "";
  assert.match(search, /s\.normalized_english_name LIKE \? OR s\.phone=\?/);
  assert.match(search, /await ensureClassAccess\(user, classId\)/);
  assert.doesNotMatch(search, /created_by_account_id|c\.teacher_id/);
});

test("Class Detail child actions preserve and restore the same Class context", () => {
  assert.match(page, /const \[returnClassId, setReturnClassId\]/);
  assert.match(page, /function restoreClassContext\(\)/);
  const detail = page.match(/\{selectedClass && \([\s\S]*?\{editClass && \(/)?.[0] ?? "";
  for (const action of ["schedule", "scheduleReplacement", "edit", "remove", "manage", "openLive", "editAttendance", "viewHistory", "viewStudent", "editStudent"]) {
    assert.match(detail, new RegExp(`${action}=\\{[\\s\\S]*?setReturnClassId\\(String\\(selectedClass\\.id\\)\\)`));
  }
  assert.match(page, /Back to Class Detail/);
  assert.match(page, /setHistoryContextClassId\(String\(selectedClass\.id\)\)/);
});

test("Enrol Student loads the current roster and can create a Student directly into the current Class", () => {
  assert.match(page, /function ManageEnrolmentDialog[\s\S]*addStudent/);
  assert.match(page, /<UserRoundPlus \/> Create New Student/);
  assert.match(page, /initialClassId=\{dialog === "student" \? returnClassId \?\? "" : ""\}/);
  assert.match(page, /const \[studentClassId, setStudentClassId\] = useState\(initialClassId\)/);
});

test("Student Detail edit returns to Student Detail and then back to its Class when applicable", () => {
  assert.match(page, /const \[returnStudentId, setReturnStudentId\]/);
  assert.match(page, /setReturnStudentId\(String\(selectedStudent\.id\)\)/);
  assert.match(page, /if \(!saved\) setSelectedStudent\(findStudent\(returnStudentId\) \?\? editStudent\)/);
  assert.match(page, /restoreClassContext\(\)/);
});

test("Teacher action icons and mobile dialogs remain consistent", () => {
  assert.match(page, /<Eye \/> View/);
  assert.match(page, /<Pencil \/> Edit/);
  assert.match(page, /<UserRoundPlus\/> Enrol Student/);
  assert.match(page, /<UserRoundPlus \/> Create New Student/);
  assert.match(page, /<BookPlus \/> Add Class/);
  assert.match(page, /max-h-\[92vh\] overflow-y-auto rounded-2xl sm:max-w-2xl/);
  assert.match(page, /label: "Students"/);
  // Teacher navigation labels moved to lib/role-navigation.mjs (Frontend Modularization Phase 1).
  const teacher = { role: "TEACHER" };
  assert.equal(navigationLabel("classes", teacher), "My Classes");
  assert.equal(navigationLabel("attendance", teacher), "My Attendance");
  assert.equal(navigationTitle("classes", teacher), "My Classes");
  assert.equal(navigationTitle("attendance", teacher), "My Attendance");
});
