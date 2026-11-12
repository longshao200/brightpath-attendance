import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Main Admin creates provider-backed Extra or Replacement directly after account capacity validation", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  const submit = route.slice(route.indexOf('if (body.action === "submit")'), route.indexOf('if (body.action === "approve")'));
  assert.ok(submit.indexOf("accountConflicts") < submit.indexOf('user.role === "MAIN_ADMIN"'));
  assert.match(submit, /createOrVerifyZoomBookingMeeting/);
  assert.match(submit, /'EXTRA','ACTIVE'/);
  // Zoom-source Replacements use the occurrence workflow; non-Zoom sources publish through the guarded helper.
  assert.match(submit, /finishReplacementBooking\(providerBooking,user,201\)/);
  assert.match(submit, /newMeetingReplacementStatements\(\{ lessonId, classId, teacherId/);
  assert.match(route, /function newMeetingReplacementStatements[\s\S]*'REPLACEMENT','ACTIVE'/);
  assert.match(submit, /status: "BOOKED"/);
});

test("Teacher submission remains PENDING and original coverage changes only when booked", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  const submit = route.slice(route.indexOf('if (body.action === "submit")'), route.indexOf('if (body.action === "approve")'));
  const pendingInsert = submit.lastIndexOf("INSERT INTO zoom_booking_requests");
  assert.ok(pendingInsert > submit.indexOf('user.role === "MAIN_ADMIN"'));
  assert.match(submit.slice(pendingInsert), /'PENDING','DISABLED'/);
  assert.match(submit.slice(pendingInsert), /providerAccountKey/);
  assert.doesNotMatch(submit.slice(pendingInsert), /status='REPLACED'/);
});

test("role-aware Zoom UI uses create wording for Admin and request wording for Teacher", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /canApprove \? "Create Zoom Lesson" : "Request Zoom Slot"/);
  assert.match(ui, /canApprove \? "Create Zoom Lesson" : "Submit Request"/);
  assert.doesNotMatch(ui, /Submit booking/);
});

test("cancelled Zoom Extra/Replacement are terminal; only Regular restores and cancellation releases capacity", async () => {
  const [route, page] = await Promise.all([read("app/api/app/route.ts"), read("components/workspace/brightpath-workspace.tsx")]);
  const cancel = route.slice(route.indexOf('case "cancel_lesson"'), route.indexOf('case "restore_lesson"'));
  const restore = route.slice(route.indexOf('case "restore_lesson"'), route.indexOf('case "start_session"'));
  assert.match(cancel, /UPDATE zoom_booking_requests SET status='CANCELLED'/);
  assert.match(cancel, /removeZoomBookingMeeting/);
  assert.match(restore, /isZoom && occurrence\.type !== 'REGULAR'/);
  assert.match(page, /\(state === "CANCELLED" \|\| \(state === "REPLACED" && !linkedReplacement\(row\)\)\) && \(row\.type === "REGULAR" \|\| row\.platform_type !== "ZOOM"\)/);
});

test("cancelling a future Replacement reactivates the same exact Regular identity only", async () => {
  const route = await read("app/api/app/route.ts");
  const cancel = route.slice(route.indexOf('case "cancel_lesson"'), route.indexOf('case "restore_lesson"'));
  assert.match(cancel, /SELECT id,lesson_date,start_time,end_time FROM lesson_instances WHERE id=\? AND class_id=\? AND type='REGULAR'/);
  assert.match(cancel, /malaysiaLessonTiming[\s\S]*\.ended/);
  assert.match(cancel, /UPDATE lesson_instances SET status='ACTIVE'[\s\S]*status='REPLACED'/);
  assert.doesNotMatch(cancel, /INSERT INTO lesson_instances[\s\S]*'REGULAR', 'ACTIVE'/);
});

test("archive is explicit provider deletion that preserves mapping evidence for restore", async () => {
  const [sync, lifecycle] = await Promise.all([read("lib/zoom-class-sync.ts"), read("lib/zoom-class-lifecycle.mjs")]);
  assert.match(lifecycle, /operation === "archive" \? markMissing\(resource\) : deleteMapping\(resource\)/);
  assert.match(sync, /reconciliation_state='PROVIDER_MISSING'/);
  assert.match(sync, /deleteMapping: \(existing\) => db\.prepare\("DELETE FROM zoom_class_mappings/);
  assert.doesNotMatch(sync.slice(sync.indexOf("export async function inspectZoomClassMeeting"), sync.indexOf("export async function reconcileZoomClassMeeting")), /deleteZoomMeeting/);
});
