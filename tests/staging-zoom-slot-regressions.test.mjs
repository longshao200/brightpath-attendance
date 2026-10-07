import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [page, appRoute, schedule, component, permissions, sync, migration] = await Promise.all([
  read("app/page.tsx"), read("app/api/app/route.ts"), read("app/api/zoom-schedule/route.ts"),
  read("components/zoom-schedule.tsx"), read("lib/zoom-schedule-permissions.mjs"),
  read("lib/zoom-class-sync.ts"), read("drizzle-postgres/0017_zoom_slot_provider_ownership.sql"),
]);

test("role-aware application UI waits for the authoritative authenticated user payload", () => {
  assert.match(page, /user && data && !data\.user/);
  assert.match(page, /Loading your access/);
  assert.ok(page.indexOf("if (user && data && !data.user)") < page.indexOf("const nav:"));
  assert.match(page, /if \(!user \|\| !data\)/);
});

test("Teacher and Main Admin Zoom controls are derived from server authorization", () => {
  assert.match(schedule, /canApprove: user\.role === "MAIN_ADMIN"/);
  assert.match(schedule, /if \(user\.role !== "MAIN_ADMIN"\).*Only the Main Admin can approve/);
  assert.match(schedule, /if \(user\.role !== "MAIN_ADMIN"\).*Only the Main Admin can reject/);
  assert.match(schedule, /Only the requesting Teacher can cancel this Zoom request/);
  // Assert the current role-context contract, not the obsolete pre-ed77ca4
  // source shape `<ZoomSchedule initialContext={zoomContext} ...>`.
  assert.match(page, /<ZoomSchedule currentUser=\{user\} initialContext=\{zoomContext\}/);
  assert.match(component, /zoomSchedulePermissions\(currentUser\)/);
  assert.match(component, /if \(!permissions\.roleKnown\) return/);
  assert.match(permissions, /user && \(user\.role === "MAIN_ADMIN" \|\| user\.role === "TEACHER"\)/);
  assert.doesNotMatch(component, /data\.user\.role/);
  assert.match(schedule, /scheduleRows\(lessonDate, lessonDate, user\)/);
  assert.match(schedule, /scheduleRows\(String\(booking\.lesson_date\), String\(booking\.lesson_date\), user\)/);
});

test("create and retry preserve ordinary Zoom reconciliation without duplicating imported meetings", () => {
  const add = appRoute.slice(appRoute.indexOf('case "add_class"'), appRoute.indexOf('case "edit_class"'));
  assert.ok(add.indexOf("await db.batch([insertClass, ...relationshipWrites, ...importWrites])") < add.lastIndexOf("await reconcileZoomClassSlots"));
  const retry = add.slice(add.indexOf("if (retried)"), add.indexOf("for (const slot of slots"));
  assert.match(retry, /if \(importingExistingZoomMeeting\)[\s\S]*zoomSync: "MATCHED"/);
  assert.doesNotMatch(retry.slice(0, retry.indexOf("const slotSync")), /reconcileZoomClassSlots|safeReconcileZoomClassMeeting/);
  assert.match(add, /hasV2ZoomSlots[\s\S]*await reconcileZoomClassSlots/);
});

test("slot reconciliation persists real meeting identity and stays idempotent", () => {
  assert.match(sync, /class_slot_id/);
  assert.match(sync, /if \(current\?\.zoom_meeting_id && current\.reconciliation_state !== "PROVIDER_MISSING"\)[\s\S]*updateZoomMeeting/);
  assert.ok(sync.indexOf('current.reconciliation_state !== "PROVIDER_MISSING"') < sync.indexOf("const created = await createZoomMeeting", sync.indexOf("reconcileZoomClassSlots")));
  assert.match(sync, /external_resource_id=\?,status='ACTIVE'/);
  assert.match(sync, /INSERT INTO zoom_class_mappings \(provider_account_key,zoom_meeting_id,class_id,class_slot_id/);
});

test("multiple slots and accounts have independent provider ownership", () => {
  assert.match(sync, /wantedIds/);
  assert.match(sync, /existing\.results\.find\(\(row\) => String\(row\.class_slot_id\) === slotId\)/);
  assert.match(sync, /current\.provider_account_key !== account/);
  assert.match(migration, /linked_slot_unique/);
  assert.doesNotMatch(migration, /\("class_id"\) WHERE "disposition"='LINKED';/);
});

test("slot edits retire only stale mappings and failures remain truthful and retryable", () => {
  assert.match(sync, /existing\.results\.filter\(\(row\) => !wantedIds\.has/);
  assert.match(sync, /deleteSlotMeeting\(stale\)/);
  assert.match(sync, /UPDATE class_slot_provider_mappings SET status='DISABLED'/);
  assert.match(sync, /reconciliation_state='SCHEDULE_MISMATCH'/);
  assert.match(appRoute, /UPDATE class_slot_provider_mappings SET status='DISABLED'/);
});

test("Zoom Schedule joins provider identity by slot and routes to one account board", () => {
  assert.match(schedule, /m\.class_slot_id=ws\.id/);
  assert.match(schedule, /m\.class_slot_id=li\.class_slot_id/);
  assert.match(schedule, /pm\.provider_account_key/);
});
