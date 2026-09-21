import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const qr = await readFile(new URL("../app/api/qr/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const schema = await readFile(new URL("../db/schema.ts", import.meta.url), "utf8");

test("Teacher may non-destructively remove only an assigned Class", () => {
  const action = api.match(/case "remove_class"[\s\S]*?case "restore_class"/)?.[0] ?? "";
  assert.match(action, /ensureClassLifecycleAccess\(user, classId\)/);
  assert.match(action, /status='REMOVED'/);
  assert.match(action, /Close the open Attendance Session/);
  assert.doesNotMatch(action, /DELETE FROM/);
  assert.match(api, /user\.role === "TEACHER" && row\.teacher_id !== user\.teacherId/);
});

test("Teacher and Main Admin can restore authorized removed Classes", () => {
  const action = api.match(/case "restore_class"[\s\S]*?case "permanent_delete_class"/)?.[0] ?? "";
  assert.match(action, /ensureClassLifecycleAccess\(user, classId\)/);
  assert.match(action, /status='ACTIVE'/);
  assert.match(action, /status IN \('REMOVED','ARCHIVED'\)/);
  assert.match(page, /RestoreClassDialog/);
  assert.match(page, /Restore Class/);
  assert.match(page, /This Class will return to active Classes/);
});

test("removed Classes are excluded from active operation and retained for history", () => {
  assert.match(api, /WHERE c\.status='ACTIVE'/);
  assert.match(api, /WHERE c\.status IN \('REMOVED','ARCHIVED'\)/);
  assert.match(api, /removedClasses: syncActiveRosterCount\(removedClasses\.results/);
  assert.match(qr, /c\.status='ACTIVE'/);
  assert.match(page, /Archived Classes/);
  assert.match(page, /View History/);
});

test("Permanent Delete supports managed Classes with one clear confirmation", () => {
  const action = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
  const dialog = page.match(/function PermanentDeleteClassDialog[\s\S]*?function PermanentDeleteStudentDialog/)?.[0] ?? "";
  assert.match(action, /ensureClassLifecycleAccess\(user, classId\)/);
  assert.match(action, /\["ACTIVE", "REMOVED", "ARCHIVED"\]/);
  assert.doesNotMatch(action, /confirmationText|const expected = "DELETE"/);
  assert.match(dialog, /Permanent Delete Class\?/);
  assert.match(dialog, /This action cannot be undone/);
  assert.doesNotMatch(dialog, /Type <strong>|confirmationText|const expected = "DELETE"/);
  assert.doesNotMatch(dialog, /Current Students|Active Enrolments|Historical Student relationships/);
});

test("Classes page owns lifecycle filters and the compact More Actions menu", () => {
  assert.match(page, /classStatusFilter/);
  assert.match(page, /\["active", "removed", "all"\]/);
  assert.match(page, /More Actions for/);
  assert.match(page, /DropdownMenuItem[\s\S]*Edit Class/);
  assert.match(page, /DropdownMenuItem[\s\S]*Archive Class/);
  assert.match(page, /DropdownMenuItem[\s\S]*Restore Class/);
  assert.match(page, /DropdownMenuItem[\s\S]*Permanent Delete/);
  assert.match(page, /Open Class Detail/);
});

test("Permanent Delete cleans safe Class links but preserves historical Attendance", () => {
  const action = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
  assert.match(action, /AS attendance_records/);
  assert.match(action, /AS open_sessions/);
  assert.match(action, /AS closed_sessions/);
  assert.match(action, /AS lessons/);
  assert.match(action, /AS enrolments/);
  assert.match(action, /preserve Attendance History/);
  assert.match(action, /DELETE FROM attendance_records/);
  assert.match(action, /DELETE FROM attendance_sessions WHERE class_id=\? AND status='VOID'/);
  assert.match(action, /DELETE FROM lesson_instances/);
  assert.match(action, /DELETE FROM enrolments/);
  assert.match(action, /DELETE FROM classes/);
});

test("Class status supports REMOVED without deleting historical entities", () => {
  assert.match(schema, /\["ACTIVE", "REMOVED", "ARCHIVED"\]/);
  assert.match(page, /Attendance History and Reports were preserved/);
  assert.match(api, /AS total_student_count/);
  assert.match(api, /AS session_count/);
  assert.match(api, /AS record_count/);
});
