import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Zoom import cards retain selection, Link and Ignore but no per-card create action", async () => {
  const ui = await read("components/zoom-import.tsx");
  const cards = ui.slice(ui.indexOf("data.meetings.filter"), ui.indexOf("{editor(meeting)}"));
  assert.match(cards, /type="checkbox"/);
  assert.match(cards, />Link existing Class<\/Button>/);
  assert.match(cards, />Ignore<\/Button>/);
  assert.doesNotMatch(cards, />Create Class<\/Button>|Create and link/);
});

test("single and multiple candidate creation stays in the bulk workflow", async () => {
  const ui = await read("components/zoom-import.tsx");
  const importCandidate = ui.slice(ui.indexOf("async function importCandidate"), ui.indexOf("async function bulkImport"));
  assert.match(ui, /Assign selected to Teacher/);
  assert.match(ui, /Import \{checked\.length\} Classes/);
  assert.match(ui, /subjects\[candidateKey\(meeting\)\]\?\.trim\(\)/);
  assert.match(ui, /for \(const meeting of candidates\)/);
  assert.match(importCandidate, /meeting\.weeklySchedules[\s\S]*\.map\(\(schedule\) =>/);
  assert.match(importCandidate, /weeklySlots,/);
  assert.match(importCandidate, /assignmentMode: "FIXED", teacherIds: \[assignedTeacherId\]/, "every generated Weekly Schedule uses the selected Teacher");
  assert.match(importCandidate, /teacherIds: assignedTeacherId \? \[assignedTeacherId\] : \[\]/, "the Class Teaching Team uses the selected Teacher");
  assert.doesNotMatch(importCandidate, /teacherId: assignedTeacherId/);
  assert.match(importCandidate, /skipZoomProviderSetup: true/);
  assert.doesNotMatch(ui, /createZoomMeeting/);
});

test("Link and Ignore retain exact provider identity and do not create Classes", async () => {
  const [ui, route] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/zoom-import/route.ts")]);
  const action = ui.slice(ui.indexOf("async function action"), ui.indexOf("function markMeeting"));
  assert.match(action, /meetingId: meeting\.meetingId/);
  assert.match(action, /action: actionName/);
  assert.doesNotMatch(action, /add_class|createZoomMeeting/);
  assert.match(route, /zoom_meeting_id=\?/);
  assert.match(route, /This BrightPath Class already has a Zoom meeting/);
  assert.match(route, /'IGNORED','MATCHED'/);
  assert.match(route, /Already imported/);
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
  assert.match(ui, /rescheduledFromBookingId: rescheduleDraft\?\.sourceBookingId/);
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
