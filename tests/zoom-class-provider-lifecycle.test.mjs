import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { lessonIdentity } from "../lib/lesson-identity.mjs";
import { validateZoomWeeklyMeeting, zoomWeeklyRecurrence } from "../lib/zoom-recurrence.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("non-Zoom creation skips the provider while a Zoom Class requests one recurring meeting", async () => {
  const [route, sync, api] = await Promise.all([read("app/api/app/route.ts"), read("lib/zoom-class-sync.ts"), read("lib/zoom-api.ts")]);
  const add = route.slice(route.indexOf('case "add_class"'), route.indexOf('case "edit_class"'));
  // An Import is scheduled through the same slot sync as Add Class (QA 2026-12-24).
  assert.match(add, /const zoomSync = hasV2ZoomSlots\s*\?\s*await reconcileZoomClassSlots/);
  assert.match(add, /platform\.platformType === "ZOOM"/);
  assert.match(add, /safeReconcileZoomClassMeeting/);
  assert.match(add, /hasV2ZoomSlots/);
  assert.match(sync, /createZoomMeeting\(providerAccountKey, token, host\.id, providerInput\(classRow\)\)/);
  const legacy = sync.slice(sync.indexOf("export async function reconcileZoomClassMeeting"));
  assert.doesNotMatch(legacy, /\?\? users\[0\]/);
  // Legacy Class meeting, V2 slot meeting, and the receipt-guarded cross-account migration.
  assert.equal((sync.match(/createZoomMeeting\(/g) ?? []).length, 3);
  const migration = sync.slice(sync.indexOf("async function migrateZoomClassAccount"), sync.indexOf("/** One shared provider resource"));
  assert.ok(migration.indexOf('phase: "CREATING"') < migration.indexOf("createZoomMeeting(to, token, host.id"));
  assert.doesNotMatch(sync, /await deleteSlotMeeting\(current\)/);
  assert.match(api, /type: input\.recurrence \? 8 : 2/);
  assert.match(sync, /recurrence: zoomWeeklyRecurrence\(classRow\.weekly_day\)/);
  assert.match(sync, /timezone: MALAYSIA_TIMEZONE/);
});

test("weekly recurrence is one fixed-time meeting with 50 provider occurrences", () => {
  assert.deepEqual(zoomWeeklyRecurrence(6), { type: 2, repeatInterval: 1, weeklyDays: "7", endTimes: 50 });
});

test("provider GET verification accepts the next five Malaysia Saturdays", () => {
  const meeting = {
    id: 123, type: 8, timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-03T11:02:00",
    recurrence: { type: 2, repeat_interval: 1, weekly_days: "7", end_times: 50 },
    occurrences: ["2026-10-03T03:02:00Z", "2026-10-10T03:02:00Z", "2026-10-17T03:02:00Z", "2026-10-24T03:02:00Z", "2026-10-31T03:02:00Z"]
      .map((start_time) => ({ start_time, status: "available" })),
  };
  const result = validateZoomWeeklyMeeting(meeting, { startDate: "2026-10-03", weeklyDays: "7", currentDate: "2026-10-03" });
  assert.equal(result.valid, true);
  assert.deepEqual(result.expectedDates, ["2026-10-03", "2026-10-10", "2026-10-17", "2026-10-24", "2026-10-31"]);
});

test("provider verification rejects a 2xx response that only exposes one occurrence", () => {
  const result = validateZoomWeeklyMeeting({ type: 8, timezone: "Asia/Kuala_Lumpur", recurrence: { type: 2, repeat_interval: 1, weekly_days: "7" }, occurrences: [{ start_time: "2026-10-03T03:02:00Z" }] }, { startDate: "2026-10-03", weeklyDays: "7", currentDate: "2026-10-03" });
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("occurrence_count"));
  assert.ok(result.errors.includes("occurrence_dates"));
});

test("explicit exact-ID reconciliation records provider deletion without deleting the Class", async () => {
  const [sync, route] = await Promise.all([read("lib/zoom-class-sync.ts"), read("app/api/app/route.ts")]);
  assert.match(sync, /verifiedMeeting\(providerAccountKey, token, Number\(existing\.zoom_meeting_id\), classRow\)/);
  assert.match(sync, /reconciliation_state='PROVIDER_MISSING'/);
  assert.doesNotMatch(sync.slice(sync.indexOf("export async function inspectZoomClassMeeting"), sync.indexOf("export async function reconcileZoomClassMeeting")), /DELETE FROM classes|DELETE FROM attendance/);
  assert.match(route, /case "reconcile_zoom_class_provider"/);
});

test("missing projection recreation replaces the mapping identity and remains idempotent", async () => {
  const sync = await read("lib/zoom-class-sync.ts");
  assert.match(sync, /reconciliation_state === "PROVIDER_MISSING"/);
  assert.match(sync, /UPDATE zoom_class_mappings SET zoom_meeting_id=\?/);
  assert.ok(sync.indexOf("if (existing?.zoom_meeting_id)") < sync.indexOf("createZoomMeeting(providerAccountKey, token"));
});

test("provider mapping is written after creation and existing identity prevents duplicates", async () => {
  const sync = await read("lib/zoom-class-sync.ts");
  assert.ok(sync.indexOf("const created = await createZoomMeeting") < sync.indexOf('INSERT INTO zoom_class_mappings'));
  assert.ok(sync.indexOf("if (existing?.zoom_meeting_id)") < sync.indexOf("createZoomMeeting(providerAccountKey, token"));
  assert.match(sync, /updateZoomMeeting\(providerAccountKey, token, Number\(existing\.zoom_meeting_id\)/);
  assert.match(sync, /UPDATE zoom_class_mappings SET zoom_meeting_id=\?/);
  assert.match(sync, /deleteZoomMeeting\(providerAccountKey, token, created\.data\.id\)\.catch/);
});

test("provider failures preserve BrightPath writes and expose retry status", async () => {
  const [route, page] = await Promise.all([read("app/api/app/route.ts"), read("app/page.tsx")]);
  const add = route.slice(route.indexOf('case "add_class"'), route.indexOf('case "edit_class"'));
  assert.ok(add.indexOf("INSERT INTO classes") < add.indexOf("const zoomSync = hasV2ZoomSlots"));
  assert.match(route, /case "retry_zoom_class_setup"/);
  assert.match(page, /Zoom Meeting/);
  assert.match(page, /Select Zoom host to create meeting/);
  assert.match(page, /Retry Zoom setup/);
  assert.match(page, /Class created\. Zoom setup failed\. Retry from Class details\./);
});

test("edit updates one mapped meeting and failure does not revert the Class", async () => {
  const route = await read("app/api/app/route.ts");
  const edit = route.slice(route.indexOf('case "edit_class"'), route.indexOf('case "retry_zoom_class_setup"'));
  assert.ok(edit.indexOf("UPDATE classes SET") < edit.indexOf("safeReconcileZoomClassMeeting"));
  assert.doesNotMatch(edit, /createZoomMeeting/);
  assert.match(edit, /zoomSync: zoomSync\.status/);
});

test("archive and permanent remove preserve providers while restore verifies original series", async () => {
  const route = await read("app/api/app/route.ts");
  const archive = route.slice(route.indexOf('case "remove_class"'), route.indexOf('case "restore_class"'));
  const restore = route.slice(route.indexOf('case "restore_class"'), route.indexOf('case "permanent_delete_class"'));
  const remove = route.slice(route.indexOf('case "permanent_delete_class"'), route.indexOf('case "enrol_student"'));
  assert.doesNotMatch(archive, /removeZoomClassMeeting|removeFutureZoomClassBookings/);
  assert.match(restore, /verifyZoomClassRestore\(classId, user\.id\)/);
  assert.doesNotMatch(restore, /safeReconcileZoomClassMeeting|reconcileZoomClassSlots/);
  assert.doesNotMatch(remove, /removeZoomClassMeeting|removeZoomBookingMeeting/);
  assert.doesNotMatch(remove, /DELETE FROM zoom_class_mappings/);
});

test("Zoom Schedule uses database subject for regular, extra, replacement and pending cards without provider reads", async () => {
  const [route, component] = await Promise.all([read("app/api/zoom-schedule/route.ts"), read("components/zoom-schedule.tsx")]);
  const pageRead = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
  assert.match(route, /c\.name AS class_name,c\.subject/);
  assert.match(route, /class_name: classRow\.name, subject: classRow\.subject/);
  assert.match(component, /title=\{lessonIdentity\(row\)\}/);
  assert.match(component, /line-clamp-2 block text-\[10px\]/);
  assert.match(component, /selected\.subject \?\? "No subject"/);
  assert.doesNotMatch(pageRead, /getZoomMeeting|listZoomMeetings|getZoomAccessToken/);
  assert.match(route, /body\.action === "meeting_link"[\s\S]*getZoomMeeting\(account, token, Number\(resource\.zoom_meeting_id\)\)/);
});

test("normal application and Zoom Schedule reads never reconcile every provider meeting", async () => {
  const [schedule, appRoute] = await Promise.all([read("app/api/zoom-schedule/route.ts"), read("app/api/app/route.ts")]);
  const scheduleRead = schedule.slice(schedule.indexOf("export async function GET"), schedule.indexOf("export async function POST"));
  assert.doesNotMatch(scheduleRead, /getZoomMeeting|inspectZoomClassMeeting/);
  assert.match(schedule, /body\.action === "meeting_link"[\s\S]*getZoomMeeting\(account, token, Number\(resource\.zoom_meeting_id\)\)/);
  const loading = appRoute.slice(appRoute.indexOf('if (request.method === "GET")'), appRoute.indexOf('if (request.method !== "POST")'));
  assert.doesNotMatch(loading, /getZoomMeeting|inspectZoomClassMeeting/);
});

test("lesson identity supports Chinese and long subjects without deriving from Zoom topic", () => {
  assert.equal(lessonIdentity({ class_name: "S2C", subject: "华文" }), "S2C · 华文");
  const long = lessonIdentity({ class_name: "S2C", subject: "Advanced Mathematical Problem Solving and Applied Statistics" });
  assert.equal(long, "S2C · Advanced Mathematical Problem Solving and Applied Statistics");
  assert.equal(lessonIdentity({ class_name: "S2C", subject: "" }), "S2C");
});

test("Extra and Replacement approval remains lesson-level and does not create recurring meetings", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /lesson_type='REPLACEMENT'|booking\.lesson_type === "REPLACEMENT"/);
  const extra = await read("lib/zoom-extra-booking-lifecycle.ts");
  assert.match(extra, /'EXTRA','ACTIVE'/);
  assert.match(extra, /patchZoomMeetingOccurrence/);
  assert.doesNotMatch(route + extra, /createZoomMeeting/);
});

test("Create Class from Zoom links the imported meeting without creating a duplicate provider meeting", async () => {
  const [ui, route] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/app/route.ts")]);
  assert.match(ui, /importSource:/);
  assert.match(route, /const importingExistingZoomMeeting = usesImportedMeeting/);
  assert.match(route, /const importWrites = importingExistingZoomMeeting/);
  assert.match(route, /await db\.batch\(\[insertClass, \.\.\.relationshipWrites, \.\.\.importWrites\]\)/);
});
