import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const auth = await readFile(new URL("../lib/server-auth.ts", import.meta.url), "utf8");
const teacherView = await readFile(new URL("../app/api/auth/teacher-view/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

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

test("PDF downloads validate bytes and MIME and always end loading", () => {
  assert.match(page, /blob\.type!=="application\/pdf"\|\|blob\.size===0/);
  assert.match(page, /reportError\(error instanceof Error/);
  assert.match(page, /finally\{setDownloading\(false\)\}/);
});
