import { appRouteSource, homePageSource } from './support/app-source.mjs';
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
  const [ui, prefill] = await Promise.all([read("components/zoom-import.tsx"), read("lib/zoom-import-prefill.mjs")]);
  assert.match(ui, /Review \{checked\.length\}/);
  assert.match(ui, /forwardZoomImportReview\(meetings/);
  assert.match(prefill, /meeting\.weeklySchedules/);
  assert.match(prefill, /providerAccountKey,/);
  assert.doesNotMatch(ui, /method: "POST"|createZoomMeeting/);
});

test("preview is read-only and normal add_class owns exact provider mapping", async () => {
  const [ui, importRoute, appRoute, page] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/zoom-import/route.ts"), appRouteSource(), homePageSource()]);
  assert.doesNotMatch(ui, /method: "POST"|add_class|createZoomMeeting/);
  assert.match(ui, /forwardZoomImportReview\(meetings/);
  assert.match(importRoute, /export async function POST\(request: Request\)/);
  assert.match(importRoute, /if \(action === "ignore"\)/);
  assert.doesNotMatch(importRoute, /action === "link"/);
  assert.match(page, /createClassFromZoom=\{reviewZoomClasses\}/);
  assert.match(appRoute, /ZOOM_MEETING_ALREADY_USED/);
  assert.match(appRoute, /INSERT INTO zoom_class_mappings/);
});

test("Zoom import uses the read-only review flow and keeps Ignore caller-backed", async () => {
  const [ui, route] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/zoom-import/route.ts")]);
  assert.match(ui, /forwardZoomImportReview\(meetings/);
  assert.doesNotMatch(ui, /method: "POST"/);
  assert.match(route, /export async function POST\(request: Request\)/);
  assert.match(route, /if \(action === "ignore"\)/);
  assert.doesNotMatch(route, /action === "link"/);
});

test("booking drawer uses clicked slot date without a duplicate editable Date", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  const drawer = ui.slice(ui.indexOf("<Sheet open={drawer}"));
  assert.match(ui, /function openSlot\(date: string, minute: number, providerAccountKey: string\)/);
  assert.match(ui, /lessonDate: date/);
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
  assert.match(route, /accountConflicts\(\[\.\.\.schedule\.items,\.\.\.schedule\.providerReservations\], \{ date: lessonDate, start: startTime, end: endTime \}, providerAccountKey\)/);
  assert.match(route, /user\.role === "MAIN_ADMIN"[\s\S]*status: "BOOKED"/);
  assert.match(route, /status: "PENDING"/);
});
