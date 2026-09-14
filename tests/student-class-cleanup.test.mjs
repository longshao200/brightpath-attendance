import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const schema = await readFile(new URL("../db/schema.ts", import.meta.url), "utf8");

test("archiving a Student ends active enrolments and only clears disposable OPEN drafts", () => {
  const archive = api.match(/case "archive_student"[\s\S]*?case "permanent_delete_student"/)?.[0] ?? "";
  const edit = api.match(/case "edit_student"[\s\S]*?case "add_teacher"/)?.[0] ?? "";
  for (const action of [archive, edit]) {
    assert.match(action, /UPDATE enrolments SET status='INACTIVE'/);
    assert.match(action, /ended_at=COALESCE\(ended_at, CURRENT_TIMESTAMP\)/);
    assert.match(action, /status='PENDING' AND method IS NULL AND check_in_time IS NULL/);
    assert.match(action, /attendance_sessions WHERE status='OPEN'/);
  }
});

test("removing one Class enrolment updates the live roster without touching history", () => {
  const action = api.match(/case "remove_enrolment"[\s\S]*?case "search_students"/)?.[0] ?? "";
  assert.match(action, /UPDATE enrolments SET status='INACTIVE'/);
  assert.match(action, /class_id=\? AND student_id=\?/);
  assert.match(action, /status='PENDING' AND method IS NULL AND check_in_time IS NULL/);
  assert.doesNotMatch(action, /DELETE FROM attendance_records WHERE class_id=\? AND student_id=\?(?![\s\S]*status='PENDING')/);
});

test("Class dependency summaries separate current operation from history", () => {
  assert.match(api, /AS student_count/);
  assert.match(api, /AS active_enrolment_count/);
  assert.match(api, /AS total_student_count/);
  assert.match(api, /AS open_session_count/);
  const dialog = page.match(/function PermanentDeleteClassDialog[\s\S]*?function PermanentDeleteStudentDialog/)?.[0] ?? "";
  assert.doesNotMatch(dialog, /Current Students|Active Enrolments|Historical Student relationships|Open Sessions/);
  assert.match(dialog, /This Class still has an OPEN Attendance Session/);
});

test("an empty OPEN Session has an explicit safe Void path", () => {
  const action = api.match(/case "void_empty_class_sessions"[\s\S]*?case "remove_class"/)?.[0] ?? "";
  assert.match(action, /ensureClassLifecycleAccess\(user, classId\)/);
  assert.match(action, /st\.status='ACTIVE'/);
  assert.match(action, /ar\.status!='PENDING' OR ar\.method IS NOT NULL OR ar\.check_in_time IS NOT NULL/);
  assert.match(action, /status='VOID'/);
  assert.match(action, /status='CANCELLED'/);
  assert.match(page, /Void Empty Session/);
  assert.match(schema, /"OPEN", "CLOSED", "VOID"/);
});

test("Permanent Delete Student blocks relationships and deletes only an unrelated identity", () => {
  const action = api.match(/case "permanent_delete_student"[\s\S]*?case "edit_student"/)?.[0] ?? "";
  assert.doesNotMatch(action, /user\.role !== "MAIN_ADMIN"/);
  assert.match(action, /attendance_records/);
  assert.match(action, /AS enrolments/);
  assert.match(action, /Cannot permanently delete this Student/);
  assert.match(action, /Remove the Student from active Classes instead/);
  assert.doesNotMatch(action, /confirmationText|const expected = "DELETE"/);
  assert.doesNotMatch(action, /DELETE FROM attendance_records/);
  assert.doesNotMatch(action, /DELETE FROM enrolments/);
  assert.match(action, /DELETE FROM students/);
  assert.match(page, /PermanentDeleteStudentDialog/);
  assert.match(page, /setDeleteStudentTarget\(s\)/);
  const dialog = page.match(/function PermanentDeleteStudentDialog[\s\S]*?function PermanentDeleteTeacherDialog/)?.[0] ?? "";
  assert.match(dialog, /Permanent Delete Student\?/);
  assert.match(dialog, /This action cannot be undone/);
  assert.doesNotMatch(dialog, /Type <strong>|confirmationText|const expected = "DELETE"/);
  assert.doesNotMatch(dialog, /Active Enrolments|All Enrolments|Attendance Records/);
});

test("Class Permanent Delete blocks Attendance history but cleans safe relationships", () => {
  const action = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
  assert.match(action, /attendance_records/);
  assert.match(action, /attendance_sessions/);
  assert.match(action, /lesson_instances/);
  assert.match(action, /enrolments/);
  assert.match(action, /Cannot permanently delete this Class/);
  assert.match(action, /preserve Attendance History/);
  assert.match(action, /DELETE FROM enrolments WHERE class_id=\?/);
  assert.doesNotMatch(action, /DELETE FROM students/);
});
