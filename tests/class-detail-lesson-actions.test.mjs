import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("substitute actions require an additional active saved Teaching Team member", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /data\.classTeachers\.some\([\s\S]*member\.class_id[\s\S]*member\.teacher_id[\s\S]*teacher\.status === "ACTIVE"/);
  assert.match(page, /if \(!eligibleTeam && !row\.substitute_teacher_id\) return null/);
  assert.match(page, /aria-label=\{row\.substitute_teacher_id \? "Change substitute" : "Assign substitute"\}[\s\S]*<UsersRound/);
  assert.doesNotMatch(page, />Assign Substitute<\/Button>/);
});

test("substitute picker is scoped to persisted Class Teaching Team and the API rejects outsiders", async () => {
  const [page, route] = await Promise.all([read("app/page.tsx"), read("app/api/app/route.ts")]);
  assert.match(page, /savedTeamIds = new Set\(data\.classTeachers\.filter/);
  assert.match(page, /savedTeamIds\.has\(String\(teacher\.id\)\)/);
  assert.match(route, /FROM class_teachers ct JOIN teachers t ON t\.id=ct\.teacher_id/);
  assert.match(route, /SUBSTITUTE_NOT_IN_TEACHING_TEAM/);
  assert.match(route, /UPDATE lesson_instances SET substitute_teacher_id=\?/);
  assert.doesNotMatch(route, /UPDATE class_(?:teachers|slot_teachers) SET substitute/);
});

test("Class Detail uses icon-only editing and authoritative occurrence provider identity", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /size="icon" variant="outline" title="Edit lesson" aria-label="Edit lesson"/);
  assert.match(page, /row\.provider_meeting_id\|\|row\.provider_account_key\|\|slot\?\.platform_type==="ZOOM"/);
  assert.match(page, /zoom\?setZoomRescheduleTarget\(row\):editScheduled\(row\)/);
});

test("non-Zoom Extra and Replacement edits preserve occurrence identity and relationship fields", async () => {
  const [page, route] = await Promise.all([read("app/page.tsx"), read("app/api/app/route.ts")]);
  assert.match(page, /action: editLesson \? "edit_scheduled_lesson"/);
  assert.match(page, /occurrenceId: editLesson\?\.occurrence_id \?\? editLesson\?\.id/);
  assert.match(route, /Only an active Extra or Replacement Lesson can be edited/);
  assert.match(route, /UPDATE lesson_instances SET lesson_date=\?,start_time=\?,end_time=\?,reason=\?/);
  assert.doesNotMatch(route, /edit_scheduled_lesson[\s\S]{0,1200}replaces_lesson_id=/);
});

test("Zoom edit confirms before exact cancellation and cannot transition after failure", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /Cancel and reschedule\?/);
  assert.match(page, />Back</);
  assert.match(page, /The recovery draft is saved before cancellation/);
  assert.match(page, /await post\(\{\s*action:\s*"cancel_lesson",\s*classId:\s*classRow\.id,\s*occurrenceId/);
  assert.match(page, /catch\s*\(err\)\s*\{\s*setZoomRescheduleError/);
  assert.match(page, /const draft: ZoomRescheduleDraft = \{ draftId:/);
  assert.match(page, /navigate: rescheduleZoomLesson/);
});

test("cancelled Zoom lesson produces a user-scoped recoverable prefilled draft", async () => {
  const [page, schedule] = await Promise.all([read("app/page.tsx"), read("components/zoom-schedule.tsx")]);
  assert.match(page, /persistThenCancelZoomReschedule\(/);
  assert.match(page, /storage: sessionStorage[\s\S]*userId: String\(data\.user\.id\)/);
  for (const field of ["classId", "teacherId", "type", "originalLessonId", "lessonDate", "startTime", "endTime", "providerAccountKey"]) assert.match(page, new RegExp(`${field}:`));
  assert.match(schedule, /setDrawer\(true\)/);
  assert.match(schedule, />Continue</);
  assert.match(schedule, /Cancelled · Draft saved/);
});

test("reschedule submission is retry-safe and traceable without reusing meeting identity", async () => {
  const [schedule, route] = await Promise.all([read("components/zoom-schedule.tsx"), read("app/api/zoom-schedule/route.ts")]);
  assert.match(schedule, /bookingId: draft\.draftId \?\? crypto\.randomUUID\(\)/);
  assert.match(schedule, /zoomRescheduleSubmissionFields\(submittedReschedule\)/);
  assert.match(schedule, /setActiveRescheduleDraft\(null\)/);
  assert.doesNotMatch(schedule, /providerMeetingId: rescheduleDraft/);
  assert.match(route, /ZOOM_RESCHEDULE_SOURCE_INVALID/);
  assert.match(route, /bookingSourceAudit[\s\S]*rescheduledFromBookingId, rescheduledFromOccurrenceId/);
  assert.doesNotMatch(route, /Rescheduled from booking \$\{/);
  assert.match(route, /if \(retriedRequest\)/);
  assert.match(schedule, />Continue</);
  assert.match(schedule, /Rescheduled Zoom lesson saved\./);
});
