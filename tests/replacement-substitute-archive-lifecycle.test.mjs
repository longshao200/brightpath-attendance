import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = fs.readFileSync("app/api/app/route.ts", "utf8");
const page = fs.readFileSync("app/page.tsx", "utf8");
const zoomRoute = fs.readFileSync("app/api/zoom-schedule/route.ts", "utf8");
const sync = fs.readFileSync("lib/zoom-class-sync.ts", "utf8");
const lifecycle = fs.readFileSync("lib/zoom-class-lifecycle.mjs", "utf8");
const substitute = api.slice(api.indexOf('case "assign_substitute"'), api.indexOf('case "remove_substitute"'));
const archive = api.slice(api.indexOf('case "remove_class"'), api.indexOf('case "restore_class"'));
const restore = api.slice(api.indexOf('case "restore_class"'), api.indexOf('case "permanent_delete_class"'));

test("Replacement uses the occurrence's responsible Teacher for substitute selection", () => {
  assert.match(page, /responsibleTeacherId = String\(teamSlot \? lesson\.teacher_id \?\? "" : lesson\.teacher_id \?\? classRow\.teacher_id\)/);
  assert.match(page, /String\(teacher\.id\) !== responsibleTeacherId/);
  assert.match(substitute, /substituteTeacherId === String\(lesson\.teacher_id\)/);
  assert.match(substitute, /SUBSTITUTE_SELF_ASSIGNMENT/);
  assert.match(substitute, /status='ACTIVE'/);
});

test("Replacement substitute remains occurrence-specific and preserves provider and source identity", () => {
  assert.match(substitute, /UPDATE lesson_instances SET substitute_teacher_id=\?, substitute_reason=\?/);
  assert.doesNotMatch(substitute, /UPDATE class_weekly_slots|INSERT INTO class_teachers|UPDATE zoom_booking_requests|provider_meeting_id|provider_account_key|replaces_lesson_id/);
  assert.match(substitute, /syncLessonToGoogle\(occurrenceId, \{ operation: "assign_substitute" \}\)/);
  assert.match(zoomRoute, /COALESCE\(st\.english_name,t\.english_name\) AS teacher_name/);
  assert.match(zoomRoute, /t\.english_name AS regular_teacher_name/);
});

test("Class Detail offers Assign, Change and Remove Substitute for active occurrence types", () => {
  assert.match(page, /if \(removed \|\| \["CANCELLED", "REPLACED", "CLOSED", "OPEN"\]\.includes\(state\) \|\| malaysiaLessonTiming/);
  assert.match(page, /Change Substitute/);
  assert.match(page, /Remove Substitute/);
  assert.match(page, /aria-label=\{row\.substitute_teacher_id \? "Change substitute" : "Assign substitute"\}/);
  assert.match(page, /eligibleTeam&&<Button size="icon"/);
  assert.doesNotMatch(page, /Cancel Zoom Lesson/);
});

test("Archive and Restore dialogs are single-flight and cannot close while busy", () => {
  const dialogs = page.slice(page.indexOf("function RemoveClassDialog"), page.indexOf("function PermanentDeleteClassDialog"));
  assert.equal((dialogs.match(/const submitting = useRef\(false\)/g) ?? []).length, 2);
  assert.equal((dialogs.match(/if \(submitting\.current\) return/g) ?? []).length, 2);
  assert.match(dialogs, /Archiving…/);
  assert.match(dialogs, /Restoring…/);
  assert.equal((dialogs.match(/!open && !busy && close/g) ?? []).length, 2);
});

test("multi-account Archive is concurrent, retryable and reports account-specific failure", () => {
  assert.match(sync, /removeOwnedZoomMappings\(\{/);
  assert.match(lifecycle, /Promise\.all\(owned\.map/);
  assert.match(lifecycle, /providerAccountKey: String\(resource\.provider_account_key\).*classSlotId/);
  assert.match(sync, /isZoomResourceAbsent\(error\)/);
  assert.match(sync, /providerStatus: error\.status, providerCode: error\.zoomCode/);
  assert.match(archive, /Zoom Account 1/);
  assert.match(archive, /Zoom Account 2/);
  assert.match(archive, /ZOOM_ARCHIVE_INCOMPLETE/);
  assert.ok(archive.indexOf("removeZoomClassMeeting") < archive.indexOf("status='ARCHIVED'"));
});

test("multi-account Restore reports exact failures and activates only after original-series verification", () => {
  assert.match(restore, /verifyZoomClassRestore/);
  assert.match(restore, /zoomFailures: zoomSync\.failures/);
  assert.match(restore, /ZOOM_RESTORE_BLOCKED/);
  assert.match(restore, /ZOOM_RESTORE_INCOMPLETE/);
  assert.ok(restore.indexOf("zoomSync.status === \"FAILED\"") < restore.indexOf("UPDATE classes SET status='ACTIVE'"));
  assert.match(sync, /reconciliation_state !== "PROVIDER_MISSING"/);
  assert.match(sync, /UPDATE zoom_class_mappings SET zoom_meeting_id=\?/);
});

test("Archive and Restore SQL failures never fall through to generic save copy", () => {
  const catchBlock = api.slice(api.lastIndexOf("} catch (error)"));
  assert.match(catchBlock, /operation === "remove_class"/);
  assert.match(catchBlock, /Zoom cleanup is incomplete/);
  assert.match(catchBlock, /operation === "restore_class"/);
  assert.match(catchBlock, /Provider reconciliation is incomplete/);
});
