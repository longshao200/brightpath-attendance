import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");

test("Class Detail presents one unified lesson and attendance timeline", () => {
  assert.match(page, /Lessons & Attendance/);
  assert.match(page, /rowsByOccurrence/);
  assert.doesNotMatch(page, />\s*Attendance Actions\s*</);
  assert.doesNotMatch(page, />\s*Upcoming Lessons\s*</);
  assert.doesNotMatch(page, /What needs attention now or next/);
});

test("timeline actions follow real lesson and Session state", () => {
  assert.match(page, /state\s*===\s*"NOT_RECORDED"/);
  assert.match(page, /Manual Attendance/);
  assert.match(page, /state\s*===\s*"AVAILABLE"/);
  assert.match(page, /Start QR/);
  assert.match(page, /state\s*===\s*"OPEN"\s*&&\s*session/);
  assert.match(page, /Continue Attendance/);
  assert.match(page, /attendance_state\) !== "CLOSED"/);
  assert.match(page, /history\.slice\(0,8\)/);
  assert.match(page, /View Attendance/);
});

test("starting Attendance safely returns an existing Session instead of duplicating", () => {
  assert.match(api, /existing: true/);
  assert.match(api, /WHERE s\.lesson_instance_id=\?/);
  assert.doesNotMatch(api, /WHERE s\.class_id=\? AND li\.lesson_date=\? AND li\.type=\?/);
  assert.match(page, /result\.existing && result\.session/);
  assert.match(page, /No duplicate was created/);
});

test("replacement obligations suppress the replaced Regular occurrence", () => {
  assert.match(api, /replacementKeys/);
  assert.match(api, /occurrence_status: replacementKeys\.has\(recurrenceKey\) \? "REPLACED" : "ACTIVE"/);
  assert.match(page, /Replaces:/);
});
