import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Class Schedule consumes finalized Zoom lessons from the authoritative effective-occurrence model", async () => {
  const [appRoute, zoomRoute] = await Promise.all([
    read("app/api/app/route.ts"),
    read("app/api/zoom-schedule/route.ts"),
  ]);
  const appGet = appRoute.slice(appRoute.indexOf("export async function GET"), appRoute.indexOf("export async function POST"));
  const approval = zoomRoute.slice(zoomRoute.indexOf('if (body.action === "approve")'), zoomRoute.indexOf('if (body.action === "reject")'));

  assert.match(appGet, /FROM lesson_instances li JOIN classes c/);
  assert.match(appGet, /c\.platform_type/);
  assert.match(appGet, /buildEffectiveOccurrences\(classes\.results[^;]+upcomingInstances\.results/);
  assert.match(appGet, /zoom_booking_requests z WHERE z\.approved_lesson_id=li\.id AND z\.status='BOOKED'/);
  assert.doesNotMatch(appGet, /FROM zoom_booking_requests[^\n]+UNION|items\.push/);

  assert.match(approval, /'EXTRA','ACTIVE'/);
  assert.match(approval, /newMeetingReplacementStatements\(\{ lessonId, classId: String\(booking\.class_id\)/);
  assert.match(zoomRoute, /function newMeetingReplacementStatements[\s\S]*'REPLACEMENT','ACTIVE'/);
  assert.match(approval, /approved_lesson_id=\?/);
  assert.match(approval, /status='BOOKED'/);
});

test("Teacher pending and rejected Zoom requests remain resource bookings rather than Class Schedule lessons", async () => {
  const zoomRoute = await read("app/api/zoom-schedule/route.ts");
  const submission = zoomRoute.slice(zoomRoute.indexOf('if (body.action === "submit")'), zoomRoute.indexOf('if (body.action === "approve")'));
  const rejection = zoomRoute.slice(zoomRoute.indexOf('if (body.action === "reject")'));

  assert.match(submission, /INSERT INTO zoom_booking_requests/);
  const teacherPending = submission.slice(submission.lastIndexOf("INSERT INTO zoom_booking_requests"));
  assert.match(teacherPending, /'PENDING','DISABLED'/);
  assert.doesNotMatch(teacherPending, /INSERT INTO lesson_instances/);
  assert.match(rejection, /status='REJECTED'/);
  assert.doesNotMatch(rejection, /INSERT INTO lesson_instances/);
});

test("Class Schedule deduplicates shared projections and marks only Zoom lesson cards", async () => {
  const [component, model] = await Promise.all([
    read("components/teacher-timetable.tsx"),
    read("lib/timetable.ts"),
  ]);

  assert.match(component, /new Map<string, Record<string, unknown>>\(\)/);
  assert.match(component, /rows\.set\(String\(row\.occurrence_key\), row\)/g);
  assert.match(model, /platformType: String\(row\.platform_type \?\? classRow\?\.platform_type \?\? "OTHER"\)/);
  assert.match(component, /compactPlatformLabel\(lesson\.platformType\)/);
  assert.match(component, /platformType === "ZOOM"/);
  assert.doesNotMatch(component, /lesson\.platformType !== "ZOOM"/);
});

test("regular, Extra and Replacement occurrences retain the existing timetable pipeline", async () => {
  const [appRoute, model] = await Promise.all([
    read("app/api/app/route.ts"),
    read("lib/timetable.ts"),
  ]);

  assert.match(appRoute, /type: "REGULAR"/);
  assert.match(appRoute, /const occurrences[^;]+instances\.map/);
  assert.match(model, /row\.type \?\? "REGULAR"/);
  assert.match(model, /String\(row\.occurrence_status \?\? row\.status \?\? "ACTIVE"\) !== "REPLACED"/);
});
