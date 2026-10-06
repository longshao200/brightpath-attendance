import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Zoom import cards offer Create Class review or exact Class Detail navigation", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /type="checkbox"/);
  assert.match(ui, /Create BrightPath Class/);
  assert.match(ui, /Open Class Detail/);
  assert.doesNotMatch(ui, /Link existing Class|Unlink|>Ignore<|Confirm link/);
});

test("single and multiple candidates always enter review before normal Save Class", async () => {
  const [ui, page] = await Promise.all([read("components/zoom-import.tsx"), read("app/page.tsx")]);
  assert.match(ui, /Review \{selectedMeetings\.length\}/);
  assert.match(ui, /reviewClasses\(meetings\)/);
  assert.match(page, /constructZoomClassPrefill/);
  assert.match(page, /function RecordDialog/);
  assert.doesNotMatch(ui, /method: "POST"|action: "add_class"|skipZoomProviderSetup/);
});

test("provider identity is submitted only by normal Create Class save", async () => {
  const [ui, route, page] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/app/route.ts"), read("app/page.tsx")]);
  assert.doesNotMatch(ui, /method: "POST"|Link existing Class/);
  assert.match(page, /zoomImportSource: classPrefill\.zoomImportSource/);
  assert.match(route, /ZOOM_MEETING_ALREADY_USED/);
  assert.match(route, /INSERT INTO zoom_class_mappings/);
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
