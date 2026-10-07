import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { zoomSchedulePermissions } from "../lib/zoom-schedule-permissions.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [component, route, page, regularSync] = await Promise.all([
  read("components/zoom-schedule.tsx"),
  read("app/api/zoom-schedule/route.ts"),
  read("app/page.tsx"),
  read("lib/zoom-class-sync.ts"),
]);

test("missing authenticated user has neutral permissions and never throws", () => {
  for (const user of [undefined, null, {}, { role: "UNKNOWN" }]) {
    assert.doesNotThrow(() => zoomSchedulePermissions(user));
    assert.deepEqual(zoomSchedulePermissions(user).roleKnown, false);
    assert.equal(zoomSchedulePermissions(user).canApprove, false);
    assert.equal(zoomSchedulePermissions(user).canRequest, false);
    assert.equal(zoomSchedulePermissions(user).canCancelRequest("teacher-1"), false);
  }
});

test("Teacher, Main Admin, and unrelated Teacher controls remain truthful", () => {
  const teacher = zoomSchedulePermissions({ role: "TEACHER", teacherId: "teacher-1" });
  assert.equal(teacher.canRequest, true);
  assert.equal(teacher.canApprove, false);
  assert.equal(teacher.canCancelRequest("teacher-1"), true);
  assert.equal(teacher.canCancelRequest("teacher-2"), false);
  const admin = zoomSchedulePermissions({ role: "MAIN_ADMIN", teacherId: null });
  assert.equal(admin.canRequest, true);
  assert.equal(admin.canApprove, true);
  assert.equal(admin.canCancelRequest("teacher-1"), false);
});

test("Zoom Schedule receives the authoritative user and owns a nested neutral state", () => {
  assert.match(page, /<ZoomSchedule currentUser=\{user\}/);
  assert.match(component, /zoomSchedulePermissions\(currentUser\)/);
  assert.match(component, /if \(!permissions\.roleKnown\) return/);
  assert.match(component, /Loading Zoom Schedule access/);
  assert.doesNotMatch(component, /data\.user\.role|currentUser\.role/);
});

test("Extra and Replacement drawer selectors do not depend on an unsafe role read", () => {
  assert.match(component, /<SelectItem value="EXTRA">Extra Lesson<\/SelectItem>/);
  assert.match(component, /<SelectItem value="REPLACEMENT">Replacement<\/SelectItem>/);
  assert.match(component, /bookableClasses\.map/);
  assert.match(component, /bookableClasses\.find[\s\S]*teacher_name/);
  assert.match(component, /replacementSourceLessons\.map/);
  assert.match(component, /Zoom Account<Select/);
});

test("every occupancy query receives the authenticated user", () => {
  assert.match(route, /scheduleRows\(start, end, user\)/);
  assert.match(route, /scheduleRows\(lessonDate, lessonDate, user\)/);
  assert.match(route, /scheduleRows\(String\(booking\.lesson_date\), String\(booking\.lesson_date\), user\)/);
  assert.doesNotMatch(route, /scheduleRows\(lessonDate, lessonDate\)/);
});

test("request authorization and regular Class provider reconciliation are unchanged", () => {
  assert.match(route, /Only the Main Admin can approve Zoom bookings/);
  assert.match(route, /Only the Main Admin can reject Zoom bookings/);
  assert.match(route, /Only the requesting Teacher can cancel this Zoom request/);
  assert.match(route, /Zoom Class not found or access denied/);
  assert.match(regularSync, /export async function reconcileZoomClassSlots/);
  assert.match(regularSync, /createZoomMeeting\(account, token, host\.id, input\)/);
});
