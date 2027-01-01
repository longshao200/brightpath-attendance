import { homePageSource } from './support/app-source.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("one ZoomSchedule invocation merges import and lesson-action props", async () => {
  const page = await homePageSource();
  assert.equal((page.match(/<ZoomSchedule\b/g) ?? []).length, 1);
  const invocation = page.slice(page.indexOf("<ZoomSchedule"), page.indexOf("/>", page.indexOf("<ZoomSchedule")) + 2);
  for (const prop of ["currentUser", "initialContext", "clearContext", "notify", "createClassFromZoom", "openClassDetail", "createReplacement", "openAttendance"]) assert.match(invocation, new RegExp(`${prop}=`));
});

test("one ZoomSchedule definition accepts both merged feature contracts", async () => {
  const component = await read("components/zoom-schedule.tsx");
  assert.equal((component.match(/export function ZoomSchedule\b/g) ?? []).length, 1);
  const signature = component.slice(component.indexOf("export function ZoomSchedule"), component.indexOf(") {", component.indexOf("export function ZoomSchedule")) + 3);
  for (const prop of ["createClassFromZoom", "openClassDetail", "createReplacement", "openAttendance"]) assert.match(signature, new RegExp(prop));
});

test("Regular cancellation resolves and submits the exact occurrence identity", async () => {
  const component = await read("components/zoom-schedule.tsx");
  const cancellation = component.slice(component.indexOf("async function cancelSelected"), component.indexOf("async function saveSubstitute"));
  assert.match(cancellation, /const occurrence = await exactOccurrence\(selected\)/);
  assert.match(cancellation, /occurrenceId: occurrence\.occurrence_id/);
  assert.doesNotMatch(cancellation, /startsWith\("regular:"\) \? ""/);
  assert.match(component, /cancellationHasChoice/);
  assert.match(component, /<strong>Replacement<\/strong>/);
  assert.doesNotMatch(component, /Cancel &amp; Create Replacement|Cancel Only/);
  assert.match(cancellation, /createReplacement\?\.\(occurrence/);
});

test("attendance and cancelled-Regular actions remain available", async () => {
  const [component, route] = await Promise.all([read("components/zoom-schedule.tsx"), read("app/api/zoom-schedule/route.ts")]);
  assert.match(route, /attendance_state: zoomAttendanceState\(/);
  assert.match(route, /attendanceSessionForOccurrence\(regular, attendanceSessions\)/);
  assert.match(component, /Continue Attendance/);
  assert.match(component, /View Attendance/);
  assert.match(component, /openAttendance\?\.\(selected\)/);
  assert.match(component, /Book a new lesson manually in Zoom Schedule/);
  assert.match(component, /Restore Lesson/);
  assert.match(component, /String\(selected\.booking_type \?\? selected\.type\) === "REGULAR"/);
  assert.match(component, /Cancel ongoing lesson/);
  assert.match(component, /selectedAttendanceOpen &&[\s\S]*selectedCompleted &&/);
});

test("Import review and exact Class navigation remain wired", async () => {
  const [component, importer] = await Promise.all([read("components/zoom-schedule.tsx"), read("components/zoom-import.tsx")]);
  assert.match(component, /openCreateClass=\{createClassFromZoom\}/);
  assert.match(component, /openClassDetail=\{openClassDetail\}/);
  assert.match(importer, /Create BrightPath Class/);
  assert.match(importer, /openClassDetail\?\.\(String\(meeting\.classId\)\)/);
  assert.doesNotMatch(importer, /Link existing Class|Unlink/);
});
