import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const action = api.match(/case "bulk_permanent_remove_students"[\s\S]*?case "permanent_delete_student"/)?.[0] ?? "";
const dialog = page.match(/function BulkPermanentlyRemoveStudentsDialog[\s\S]*?export default function Home/)?.[0] ?? "";

test("Main Admin and Teacher can permanently remove Students without creator ownership", () => {
  assert.match(action, /user\.role !== "MAIN_ADMIN" && user\.role !== "TEACHER"/);
  assert.doesNotMatch(action, /created_by_account_id|createdByAccountId|teacher_id|ensureStudentAccess/);
});

test("bulk permanent removal cleans dependencies and Students in one authoritative batch", () => {
  const attendance = action.indexOf("DELETE FROM attendance_records");
  const enrolments = action.indexOf("DELETE FROM enrolments");
  const students = action.indexOf("DELETE FROM students");
  assert.ok(attendance >= 0 && attendance < enrolments && enrolments < students);
  assert.match(action, /await db\.batch\(statements\)/);
  assert.match(action, /existing\.results\.length !== studentIds\.length/);
  assert.match(action, /Nothing was removed/);
  assert.match(action, /studentsPermanentlyRemoved: true/);
  assert.doesNotMatch(action, /UPDATE students SET status='ARCHIVED'/);
});

test("contextual toolbar preserves normal actions and separates its destructive action", () => {
  const toolbar = page.match(/role="toolbar" aria-label="Selected Student actions"[\s\S]*?Permanently Remove<\/Button>/)?.[0] ?? "";
  assert.match(toolbar, /\{selectedStudentIds\.length\} selected/);
  assert.match(toolbar, /Enrol to Class/);
  assert.match(toolbar, /Remove from Class/);
  assert.match(toolbar, /"Archiving…":"Archive"/);
  assert.match(toolbar, /aria-hidden="true"/);
  assert.match(toolbar, /variant="destructive"/);
  assert.match(toolbar, /Permanently Remove/);
});

test("confirmation clearly describes irreversible identity and dependency cleanup", () => {
  assert.match(dialog, /Permanently Remove \{count\} Student/);
  assert.match(dialog, /action is irreversible/);
  assert.match(dialog, /selected Student identities will be permanently removed/);
  assert.match(dialog, /related enrolment, attendance, and application data will be cleaned according to current dependency rules/);
  assert.match(dialog, />Cancel</);
  assert.match(dialog, /"Permanently Remove"/);
});

test("successful removal immediately reconciles the list and clears selection without polling", () => {
  assert.match(page, /students: current\.students\.filter\(\(row\) => !removedIds\.has\(String\(row\.id\)\)\)/);
  assert.match(page, /classStudents: current\.classStudents\.filter/);
  assert.match(page, /historyRecords: current\.historyRecords\.filter/);
  assert.match(page, /setSelectedStudentIds\(\[\]\)/);
  assert.match(page, /targetedActions = new Set\([^\n]*"bulk_permanent_remove_students"/);
  const mutation = page.match(/async function permanentlyRemoveSelectedStudents[\s\S]*?function clearHistoryFilters/)?.[0] ?? "";
  assert.doesNotMatch(mutation, /load\(|setInterval\(/);
});
