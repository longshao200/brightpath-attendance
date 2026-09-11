import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("Permanent Delete Teacher is Main Admin only, removed only and button-confirmed", () => {
  const action = api.match(/case "permanent_delete_teacher"[\s\S]*?case "add_class"/)?.[0] ?? "";
  assert.match(action, /user\.role !== "MAIN_ADMIN"/);
  assert.match(action, /teacher\.status !== "DISABLED"/);
  assert.doesNotMatch(action, /confirmationText|const expected = "DELETE"/);
});

test("Teacher history blocks permanent deletion with accurate dependency checks", () => {
  const action = api.match(/case "permanent_delete_teacher"[\s\S]*?case "add_class"/)?.[0] ?? "";
  assert.match(action, /previous_teacher_id=\?/);
  assert.match(action, /attendance_sessions WHERE teacher_id=\?/);
  assert.match(action, /attendance_records ar JOIN attendance_sessions/);
  assert.match(action, /lesson_instances WHERE teacher_id=\?/);
  assert.doesNotMatch(action, /students WHERE created_by_account_id|created_students/);
  assert.match(action, /Keep the Teacher removed instead/);
});

test("Unrelated removed Teacher identity is deleted in foreign-key-safe order", () => {
  const action = api.match(/case "permanent_delete_teacher"[\s\S]*?case "add_class"/)?.[0] ?? "";
  const sessions = action.indexOf("DELETE FROM auth_sessions");
  const logs = action.indexOf("DELETE FROM audit_logs");
  const studentCreator = action.indexOf("UPDATE students SET created_by_account_id=NULL");
  const accounts = action.indexOf("DELETE FROM accounts");
  const tokens = action.indexOf("DELETE FROM activation_tokens");
  const teacher = action.indexOf("DELETE FROM teachers");
  assert.ok(sessions >= 0 && sessions < accounts);
  assert.ok(logs >= 0 && logs < accounts);
  assert.ok(studentCreator >= 0 && studentCreator < accounts);
  assert.ok(accounts < teacher && tokens < teacher);
  assert.match(action, /teacherPermanentlyDeleted: true/);
});

test("Teacher daily lifecycle uses Remove wording and a non-destructive backend action", () => {
  const remove = api.match(/case "delete_teacher"[\s\S]*?case "permanent_delete_teacher"/)?.[0] ?? "";
  assert.match(remove, /case "remove_teacher"/);
  assert.match(remove, /UPDATE teachers SET status='DISABLED'/);
  assert.doesNotMatch(remove, /DELETE FROM teachers/);
  assert.match(page, /Remove Teacher\?/);
  assert.match(page, /action: "remove_teacher"/);
  assert.doesNotMatch(page, /Archive Teacher|Teacher archived|> Archive</);
});

test("Inactive Teachers use a BrightPath custom Permanent Delete modal", () => {
  const dialog = page.match(/function PermanentDeleteTeacherDialog[\s\S]*?function TeacherDetail/)?.[0] ?? "";
  assert.match(page, /function PermanentDeleteTeacherDialog/);
  assert.match(dialog, /Permanent Delete Teacher\?/);
  assert.match(dialog, /This action cannot be undone/);
  assert.doesNotMatch(dialog, /Type <strong>|confirmationText|const expected = "DELETE"/);
  assert.doesNotMatch(dialog, />Classes<|>Sessions<|>Records</);
  assert.match(page, /action: "permanent_delete_teacher"/);
  assert.match(page, /setDeleteTeacherTarget\(t\)/);
  assert.doesNotMatch(page, /window\.(confirm|prompt)\s*\(/);
});
