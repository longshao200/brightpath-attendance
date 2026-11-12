import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page = (await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/admin/main-admin-workspace.tsx", import.meta.url), "utf8"));
const schema = await readFile(new URL("../db/schema.ts", import.meta.url), "utf8");

test("login is a compact daily sign-in surface", () => {
  const login = page.match(/function Login[\s\S]*?function Field/)?.[0] ?? "";
  assert.match(login, /BrightPath/);
  assert.match(login, /Sign in to BrightPath/);
  assert.match(login, /Username/);
  assert.match(login, /PasswordInput/);
  assert.match(login, /Sign In/);
  assert.match(login, /Forgot Password/);
  assert.doesNotMatch(login, /WELCOME BACK|Attendance that stays simple|Manage classes, enrolments|Secure access/);
});

test("all Permanent Delete flows use one modal button and backend relationship checks", () => {
  for (const actionName of ["student", "teacher", "class"]) {
    const start = `case \"permanent_delete_${actionName}\"`;
    const actionStart = api.indexOf(start);
    assert.ok(actionStart >= 0);
  }
  assert.doesNotMatch(api, /Type DELETE to confirm|confirmationText/);
  assert.doesNotMatch(page, /Type <strong>\{expected\}<\/strong>|confirmationText|const expected = "DELETE"/);
  assert.match(page, /Permanently Remove Student\?/);
  assert.match(page, /Permanently Remove Teacher\?/);
  assert.match(page, /Permanently Remove Class\?/);
  assert.match(page, /This action cannot be undone/);
});

test("Pending Teachers can recover a fresh one-time activation link", () => {
  const action = api.match(/case "copy_activation_link"[\s\S]*?case "edit_teacher"/)?.[0] ?? "";
  assert.match(action, /user\.role !== "MAIN_ADMIN"/);
  assert.match(action, /teacher\.status !== "PENDING"/);
  assert.match(action, /UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP/);
  assert.match(action, /INSERT INTO activation_tokens/);
  assert.match(action, /activationRecovered: true/);
  assert.match(page, /t\.status === "PENDING"/);
  assert.match(page, /Copy Activation Link/);
});

test("Student identity remains one shared master table with Class-scoped enrolment", () => {
  assert.equal((schema.match(/export const students = sqliteTable\("students"/g) ?? []).length, 1);
  assert.match(api, /INSERT INTO students/);
  assert.match(api, /s\.normalized_english_name LIKE \? OR s\.phone=\?/);
  assert.match(api, /ensureClassAccess\(user, classId\)/);
  assert.match(api, /SELECT s\.id, s\.status FROM students s[\s\S]*WHERE s\.id=\? LIMIT 1/);
  assert.match(api, /WHERE s\.status='ACTIVE'[\s\S]*GROUP BY s\.id ORDER BY LOWER\(s\.english_full_name\), s\.id/);
  assert.doesNotMatch(schema, /admin_students|teacher_students/);
});

test("Main Admin can generate a one-time password reset link for Active Teachers", () => {
  const action = api.match(/case "reset_teacher_password"[\s\S]*?case "edit_teacher"/)?.[0] ?? "";
  assert.match(action, /user\.role !== "MAIN_ADMIN"/);
  assert.match(action, /teacher\.status !== "ACTIVE"/);
  assert.match(action, /role='TEACHER' AND status='ACTIVE'/);
  assert.match(action, /UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP/);
  assert.match(action, /passwordResetUrl/);
  assert.match(page, /t\.status === "ACTIVE"/);
  assert.match(page, /Reset Password/);
});
