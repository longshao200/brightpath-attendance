import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const qr = await readFile(new URL("../app/api/qr/route.ts", import.meta.url), "utf8");

const creation = api.match(/case "add_student"[\s\S]*?case "archive_student"/)?.[0] ?? "";
const editing = api.match(/case "edit_student"[\s\S]*?case "add_teacher"/)?.[0] ?? "";

test("Student creation accepts shared personal, family, School, and Level fields", () => {
  assert.doesNotMatch(creation, /DUPLICATE_STUDENT|normalized_english_name\s*=|guardian_name\s*=|guardian_contact\s*=|school\s*=|level\s*=/);
  assert.match(creation, /INSERT INTO students/);
  assert.match(creation, /normalizeStudentName\(name\)/);
});

test("matching Student fields do not block later edits", () => {
  assert.doesNotMatch(editing, /DUPLICATE_STUDENT|WHERE id!=\?/);
  assert.match(editing, /UPDATE students SET english_full_name=\?, normalized_english_name=\?/);
});

test("Add Student has no duplicate-warning or forced-reuse workflow", () => {
  const dialog = page.match(/function RecordDialog[\s\S]*?function Dashboard/)?.[0] ?? page;
  assert.doesNotMatch(dialog, /DUPLICATE_STUDENT|This student may already exist|existing central Student|enrolDuplicate/);
  assert.match(dialog, /busy \? "Saving…" : "Save"/);
});

test("each created Student receives a fresh internal ID used by the insert", () => {
  assert.match(creation, /const studentId = id\(\)/);
  assert.match(creation, /INSERT INTO students[\s\S]*\.bind\(studentId,/);
  assert.match(creation, /Response\.json\(\{ ok: true, id: studentId/);
});

test("QR selection uses the active Class roster and preserves legacy unique-name lookup", () => {
  assert.match(qr, /e\.class_id=\? AND e\.status='ACTIVE' AND st\.status='ACTIVE'/);
  assert.match(qr, /selectionValue\(token/);assert.match(qr,/st\.normalized_english_name===normalizeStudentName\(entered\)/);
});

test("QR duplicate-name ambiguity stops before attendance can be recorded", () => {
  const ambiguity = qr.indexOf("candidates.length!==1");
  const insert = qr.indexOf("INSERT INTO attendance_records");
  assert.ok(ambiguity >= 0 && insert > ambiguity);
  assert.match(qr.slice(ambiguity, insert), /ask your teacher to record attendance/);
  assert.match(qr.slice(ambiguity, insert), /status:409/);
});
