import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const timetable = readFileSync(new URL("../components/teacher-timetable.tsx", import.meta.url), "utf8");
const pdf = readFileSync(new URL("../app/api/timetable/pdf/route.ts", import.meta.url), "utf8");

test("timetable has days vertically and time horizontally", () => {
  assert.match(timetable, /const DAYS = \["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"\]/);
  assert.match(timetable, /gridTemplateColumns: "112px 1fr"/);
  assert.match(timetable, /backgroundSize: `\$\{100 \/ slots\}% 100%`/);
  assert.match(timetable, /timeToMinutes\(lesson\.endTime\) - timeToMinutes\(lesson\.startTime\)/);
});

test("admin and effective teacher timetable experiences stay separate", () => {
  assert.match(page, /role=\{user\.role\}/);
  assert.match(page, /user\.role === "TEACHER" \? user\.teacherId : timetableTeacherId/);
  assert.match(timetable, /role === "MAIN_ADMIN" && <label/);
  assert.match(timetable, /role === "MAIN_ADMIN" \? "Teacher Timetable" : "My Timetable"/);
});

test("PDF is landscape and consumes the displayed week lessons", () => {
  assert.match(pdf, /PAGE_WIDTH = 842, PAGE_HEIGHT = 595/);
  assert.match(pdf, /Array\.isArray\(body\.lessons\)/);
  assert.match(pdf, /row\.teacherId === teacherId && row\.date >= weekStart && row\.date <= weekEnd/);
});
