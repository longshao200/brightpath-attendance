import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Zoom import cards offer Create Class review and remove Link/Unlink concepts", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /type="checkbox"/);
  assert.match(ui, /Create BrightPath Class/);
  assert.match(ui, /Already used by BrightPath/);
  assert.match(ui, /Open Class Detail/);
  assert.doesNotMatch(ui, /Link existing Class|Unlink|Confirm link/);
});

test("single and multiple candidates use editable review drafts", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /Review \{checked\.length\}/);
  assert.match(ui, /openCreateClass\(drafts\)/);
  assert.match(ui, /meeting\.weeklySchedules/);
  assert.match(ui, /providerAccountKey,/);
  assert.doesNotMatch(ui, /method: "POST"|createZoomMeeting/);
});

test("preview is read-only and normal add_class owns exact provider mapping", async () => {
  const [ui, importRoute, appRoute] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/zoom-import/route.ts"), read("app/api/app/route.ts")]);
  assert.doesNotMatch(ui, /method: "POST"|add_class|createZoomMeeting/);
  assert.doesNotMatch(importRoute, /export async function POST/);
  assert.match(appRoute, /ZOOM_MEETING_ALREADY_IMPORTED/);
  assert.match(appRoute, /INSERT INTO zoom_class_mappings/);
});

test("Zoom import POST remains the caller-backed mapping mutation", async () => {
  const [ui, route] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/zoom-import/route.ts")]);
  const action = ui.slice(ui.indexOf("async function action"), ui.indexOf("function markMeeting"));
  assert.match(action, /json\("\/api\/zoom-import", \{ method: "POST"/);
  assert.match(route, /export async function POST\(request: Request\)/);
  assert.match(route, /if \(action === "ignore"\)/);
  assert.match(route, /if \(action === "link"\)/);
});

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
  assert.match(ui, /canApprove \? "Create Zoom Lesson" : "Request Zoom Slot"/);
  assert.match(ui, /canApprove \? "Create Zoom Lesson" : "Submit Request"/);
  assert.match(route, /const classId = clean\(body\.classId\), type = clean\(body\.type\), lessonDate = clean\(body\.lessonDate\)/);
  assert.match(route, /accountConflicts\(schedule\.items, \{ date: lessonDate, start: startTime, end: endTime \}, providerAccountKey\)/);
  assert.match(route, /user\.role === "MAIN_ADMIN"[\s\S]*status: "BOOKED"/);
  assert.match(route, /status: "PENDING"/);
});
