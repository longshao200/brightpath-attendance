import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const auth = await readFile(new URL("../lib/server-auth.ts", import.meta.url), "utf8");
const teacherView = await readFile(new URL("../app/api/auth/teacher-view/route.ts", import.meta.url), "utf8");
// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page = (await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/admin/main-admin-workspace.tsx", import.meta.url), "utf8"));

test("Main Admin Teacher View is signed, HttpOnly, and server-enforced", () => {
  assert.match(auth, /sha256\(`\$\{token\}:\$\{teacherId\}:teacher-view`\)/);
  assert.match(auth, /HttpOnly; Secure; SameSite=Lax/);
  assert.match(teacherView, /user\.actorRole !== "MAIN_ADMIN"/);
  assert.match(teacherView, /status='ACTIVE'/);
  assert.match(auth, /role: effectiveTeacher \? "TEACHER" : actorRole/);
  assert.match(auth, /teacherId: effectiveTeacher\?\.id/);
});

test("Teacher View has persistent identity and passwordless return controls", () => {
  assert.match(page, /Enter Teacher View/);
  assert.match(page, /Viewing as \{user\.viewingAsTeacher\.name\}/);
  assert.match(page, /Return to Main Admin/);
  assert.match(page, /method: "DELETE"/);
});
// Superseded report/source assertion: verified by monthly-reports-runtime and report-date-filter-runtime.
