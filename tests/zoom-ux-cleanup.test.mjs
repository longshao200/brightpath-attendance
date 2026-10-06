import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("booking drawer uses clicked slot date without a duplicate editable Date", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  const drawer = ui.slice(ui.indexOf("<Sheet open={drawer}"));
  assert.match(ui, /function openSlot\(date: string, minute: number, providerAccountKey: string\)/);
  assert.match(ui, /lessonDate: date/);
  assert.match(ui, /JSON\.stringify\(\{ action: "submit", \.\.\.form, providerAccountKey: selectedAccountKey \}\)/);
  assert.match(drawer, />Selected slot</);
  assert.match(drawer, /type="date"/);
  assert.match(drawer, /value=\{form\.startTime\}/);
  assert.match(drawer, /value=\{form\.endTime\}/);
});

test("Replacement source and actor-specific semantics remain independent of selected slot", async () => {
  const [ui, route] = await Promise.all([read("components/zoom-schedule.tsx"), read("app/api/zoom-schedule/route.ts")]);
  assert.match(ui, />Replacement for<Select value=\{form\.originalLessonId\}/);
  assert.match(ui, /data\?\.canApprove \? "Create Zoom Lesson" : "Request Zoom Slot"/);
  assert.match(ui, /data\?\.canApprove \? "Create Zoom Lesson" : "Submit Request"/);
  assert.match(route, /const classId = clean\(body\.classId\), type = clean\(body\.type\), lessonDate = clean\(body\.lessonDate\)/);
  assert.match(route, /accountConflicts\(schedule\.items, \{ date: lessonDate, start: startTime, end: endTime \}, providerAccountKey\)/);
  assert.match(route, /user\.role === "MAIN_ADMIN"[\s\S]*status: "BOOKED"/);
  assert.match(route, /status: "PENDING"/);
});
