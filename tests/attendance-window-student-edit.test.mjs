import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appApi = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const qrApi = await readFile(new URL("../app/api/qr/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("QR uses the full effective lesson window", () => {
  assert.doesNotMatch(appApi, /timeMinutes\(startTime\) - 60/);
  assert.match(appApi, /malaysiaLessonWindow\(lessonDate, startTime, endTime\)/);
  assert.match(qrApi, /lessonTiming/);
  assert.match(qrApi, /This lesson has ended\. QR attendance is no longer available\./);
});

test("missed lessons use the same Attendance Session manual flow", () => {
  assert.match(appApi, /attendanceMode === "MANUAL"/);
  assert.match(appApi, /Manual Attendance fallback is available after the effective lesson has ended/);
  assert.match(page, /Attendance Not Recorded/);
  assert.match(page, /Manual Attendance/);
  assert.match(page, /Manual Attendance before finalizing/);
});

test("Student edits preserve identity and enforce scoped backend access", () => {
  assert.match(appApi, /ensureStudentAccess\(user, studentId\)/);
  assert.match(appApi, /case "edit_student"/);
  assert.match(appApi, /UPDATE students SET english_full_name=/);
  assert.doesNotMatch(appApi.match(/case "edit_student"[\s\S]*?case "add_teacher"/)?.[0] ?? "", /INSERT INTO students/);
  assert.match(page, /aria-label="Edit Student"/);
  assert.match(page, /function StudentDetail/);
  assert.match(page, /DialogTitle>\{String\(student\.english_full_name\)\}/);
});
