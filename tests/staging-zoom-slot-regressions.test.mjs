import { appRouteSource, homePageSource } from './support/app-source.mjs';
import { slotMeetingJoinSql } from '../lib/zoom-meeting-resolver.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { persistedClassZoomAccount } from "../lib/class-zoom-account.mjs";
import { applyLessonCancellation } from "../lib/lesson-cancellation-state.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [page, appRoute, schedule, component, permissions, sync, migration] = await Promise.all([
  homePageSource(), appRouteSource(), read("app/api/zoom-schedule/route.ts"),
  read("components/zoom-schedule.tsx"), read("lib/zoom-schedule-permissions.mjs"),
  read("lib/zoom-class-sync.ts"), read("drizzle-postgres/0017_zoom_slot_provider_ownership.sql"),
]);

test("role-aware application UI waits for the authoritative authenticated user payload", () => {
  assert.match(page, /user && data && !data\.user/);
  assert.match(page, /if \(user && data && !data\.user\) return pendingAccess/);
  assert.match(page, /Checking your session/);
  assert.ok(page.indexOf("if (user && data && !data.user)") < page.indexOf("const nav:"));
  assert.match(page, /if \(!user \|\| !data\)/);
});

test("Teacher and Main Admin Zoom controls are derived from server authorization", () => {
  assert.match(schedule, /canApprove: user\.role === "MAIN_ADMIN"/);
  assert.match(schedule, /if \(user\.role !== "MAIN_ADMIN"\).*Only the Main Admin can approve/);
  assert.match(schedule, /if \(user\.role !== "MAIN_ADMIN"\).*Only the Main Admin can reject/);
  assert.match(schedule, /Class access denied/);
  // Assert the current role-context contract, not the obsolete pre-ed77ca4
  // source shape `<ZoomSchedule initialContext={zoomContext} ...>`.
  assert.match(page, /<ZoomSchedule currentUser=\{user\} initialContext=\{zoomContext\}/);
  assert.match(component, /zoomSchedulePermissions\(currentUser\)/);
  assert.match(component, /if \(!permissions\.roleKnown\) return/);
  assert.match(permissions, /user && \(user\.role === "MAIN_ADMIN" \|\| user\.role === "TEACHER"\)/);
  assert.doesNotMatch(component, /data\.user\.role/);
  assert.match(schedule, /scheduleRows\(lessonDate, lessonDate, user\)/);
  assert.match(schedule, /scheduleRows\(String\(booking\.lesson_date\), String\(booking\.lesson_date\), user, false\)/);
});

test("create and retry preserve ordinary Zoom reconciliation without duplicating imported meetings", () => {
  const add = appRoute.slice(appRoute.indexOf('case "add_class"'), appRoute.indexOf('case "edit_class"'));
  assert.ok(add.indexOf("await db.batch([insertClass, ...relationshipWrites, ...importWrites])") < add.lastIndexOf("await reconcileZoomClassSlots"));
  const retry = add.slice(add.indexOf("if (retried)"), add.indexOf("for (const slot of slots"));
  // QA 2026-12-24: an imported meeting is scheduled from the saved rows like
  // Add Class (same meeting ID); it never falls back to the legacy path.
  assert.match(retry, /if \(importingExistingZoomMeeting\)[\s\S]*await reconcileZoomClassSlots\(classId, user\.id\)[\s\S]*zoomSync: importSync.status/);
  assert.doesNotMatch(retry.slice(0, retry.indexOf("const slotSync")), /safeReconcileZoomClassMeeting|createZoomMeeting/);
  assert.match(add, /hasV2ZoomSlots[\s\S]*await reconcileZoomClassSlots/);
});

test("slot reconciliation persists real meeting identity and stays idempotent", () => {
  assert.match(sync, /class_slot_id/);
  assert.match(sync, /if \(current\?\.zoom_meeting_id\)[\s\S]*getZoomMeeting[\s\S]*updateZoomMeeting/);
  assert.ok(sync.indexOf('const original = (await getZoomMeeting',sync.indexOf("reconcileZoomClassSlots")) < sync.indexOf("const created = await createZoomMeeting",sync.indexOf("reconcileZoomClassSlots")));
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

test("Class Edit restores exact V2 and imported Zoom accounts without sibling or mixed-platform fallback", () => {
  const mappings = [
    { slot_id: "slot-a", provider: "ZOOM", provider_account_key: "ZOOM_ACCOUNT_2" },
    { slot_id: "slot-b", provider: "ZOOM", provider_account_key: "ZOOM_ACCOUNT_1" },
  ];
  const exact = (slotId, platformType = "ZOOM") => persistedClassZoomAccount({ classId: "class-1", slotId, platformType, hasWeeklySlots: true, mappings, legacyMappings: [] });
  assert.equal(exact("slot-a"), "ZOOM_ACCOUNT_2");
  assert.equal(exact("slot-b"), "ZOOM_ACCOUNT_1");
  assert.equal(exact("slot-a", "MICROSOFT_TEAMS"), "");
  assert.equal(exact("missing-slot"), "");
  assert.equal(persistedClassZoomAccount({ classId: "class-1", slotId: "legacy", platformType: "ZOOM", hasWeeklySlots: false, mappings: [], legacyMappings: [{ class_id: "class-1", provider_account_key: "ZOOM_ACCOUNT_2", mapping_count: 1 }], allowLegacyFallback: true }), "ZOOM_ACCOUNT_2");
  assert.equal(persistedClassZoomAccount({ classId: "class-1", slotId: "legacy", platformType: "ZOOM", hasWeeklySlots: true, mappings, legacyMappings: [{ class_id: "class-1", provider_account_key: "ZOOM_ACCOUNT_2", mapping_count: 1 }], allowLegacyFallback: true }), "");
  assert.equal(persistedClassZoomAccount({ classId: "class-1", slotId: "legacy", platformType: "ZOOM", hasWeeklySlots: false, mappings: [], legacyMappings: [{ class_id: "class-1", provider_account_key: "ZOOM_ACCOUNT_2", mapping_count: 2 }], allowLegacyFallback: true }), "");
  assert.ok(appRoute.includes("slotMeetingJoinSql('s.id', 'detail')"));
  assert.ok(slotMeetingJoinSql('s.id', 'detail').includes("zcm.class_slot_id=s.id"));
  assert.match(appRoute, /unique_mapping\.disposition='LINKED'\)=1/);
  assert.match(appRoute, /NOT EXISTS \(SELECT 1 FROM class_weekly_slots s WHERE s\.class_id=c\.id\)/);
  assert.match(page, /persistedClassZoomAccount\(/);
});

test("unique legacy meeting identity is bound only to the original marked slot in the same write batch", () => {
  const edit = appRoute.slice(appRoute.indexOf('case "edit_class"'), appRoute.indexOf('case "retry_zoom_class_setup"'));
  assert.match(page, /legacyMappingSource: Boolean\(legacyAccountKey\)/);
  assert.match(edit, /filter\(\(slot\) => slot\.legacyMappingSource && slot\.platformType === "ZOOM"\)/);
  assert.match(edit, /class_slot_id IS NULL[\s\S]*unique_mapping[\s\S]*NOT EXISTS \(SELECT 1 FROM class_weekly_slots existing_slot/);
  assert.match(edit, /relationshipWrites\.push\(db\.prepare\(`UPDATE zoom_class_mappings SET class_slot_id=\?/);
  assert.match(edit, /await db\.batch\(\[updateClass, \.\.\.relationshipWrites\]\)/);
  assert.match(sync, /existing\.results\.find\(\(row\) => String\(row\.class_slot_id\) === slotId\)/);
});

test("confirmed cancellation updates only the exact occurrence and restores its Replacement source", () => {
  const original = {
    upcoming: [{ occurrence_id: "extra-a", status: "ACTIVE" }, { occurrence_id: "extra-b", status: "ACTIVE" }, { occurrence_id: "regular-a", status: "REPLACED" }],
    attendanceLessons: [{ occurrence_id: "extra-a", attendance_state: "UPCOMING" }, { occurrence_id: "regular-a", attendance_state: "REPLACED" }],
  };
  const next = applyLessonCancellation(original, {
    cancelledOccurrence: { id: "extra-a" },
    reactivatedOccurrence: { id: "regular-a" },
  });
  assert.equal(next.upcoming[0].occurrence_status, "CANCELLED");
  assert.equal(next.upcoming[1].status, "ACTIVE");
  assert.equal(next.upcoming[2].attendance_state, "UPCOMING");
  assert.equal(next.attendanceLessons[0].attendance_state, "CANCELLED");
  assert.equal(original.upcoming[0].status, "ACTIVE");
});

test("slot edits retire only stale mappings and failures remain truthful and retryable", () => {
  assert.match(sync, /existing\.results\.filter\(\(row\) => !sharedMappings\.has\(row\) && !wantedIds\.has/);
  assert.match(sync, /deleteSlotMeeting\(stale\)/);
  const slots=sync.slice(sync.indexOf("export async function reconcileZoomClassSlots"),sync.indexOf("function safeLog"));
  assert.doesNotMatch(slots, /SET status='DISABLED'/);
  assert.match(slots, /failureReason: syncFailure\(error\)\.message/);
  assert.match(appRoute, /UPDATE class_slot_provider_mappings SET status='DISABLED'/);
});

test("Zoom Schedule joins provider identity by slot and routes to one account board", () => {
  assert.ok(schedule.includes("slotMeetingJoinSql('ws.id', 'schedule')"));
  assert.ok(slotMeetingJoinSql('ws.id', 'schedule').includes("m.class_slot_id=ws.id"));
  assert.ok(schedule.includes("slotMeetingJoinSql('li.class_slot_id', 'schedule')"));
  assert.ok(slotMeetingJoinSql('li.class_slot_id', 'schedule').includes("m.class_slot_id=li.class_slot_id"));
  assert.match(schedule, /pm\.provider_account_key/);
});
