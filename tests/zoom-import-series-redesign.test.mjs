import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { groupZoomImportCandidates, normalizeZoomMeeting, zoomImportMutationId } from "../lib/zoom-import.mjs";
import { constructZoomClassPrefill } from "../lib/zoom-import-prefill.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const normalized = (id, topic, occurrence) => ({ meetingId: String(id), topic, occurrences: [{ startTime: occurrence, duration: 60 }] });

test("exact recurring parent identity collapses occurrences into one candidate", () => {
  const rows = groupZoomImportCandidates([
    normalized(2152, "Math", "2026-10-03T11:00:00Z"),
    normalized(2152, "Math", "2026-10-10T11:00:00Z"),
    normalized(2152, "Math", "2026-10-17T11:00:00Z"),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].meetingId, "2152");
  assert.equal(rows[0].occurrences.length, 3);
});

test("different IDs and same-title one-offs remain separate", () => {
  const rows = groupZoomImportCandidates([normalized(1, "Same title", "2026-10-03T11:00:00Z"), normalized(2, "Same title", "2026-10-10T11:00:00Z")]);
  assert.deepEqual(rows.map((row) => row.meetingId), ["1", "2"]);
});

test("occurrence-specific identity resolves to exact parent meeting", () => {
  const row = normalizeZoomMeeting({ id: "occurrence-1", parent_meeting_id: 2152, topic: "Math", type: 8, timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-03T19:00:00", duration: 120, recurrence: { type: 2, repeat_interval: 1, weekly_days: "7" } });
  assert.equal(row.meetingId, "2152");
  assert.equal(row.occurrenceMeetingId, "occurrence-1");
});

test("stable meeting-derived mutation identity makes import retries idempotent", () => {
  const first = zoomImportMutationId("2152");
  assert.equal(first, zoomImportMutationId("2152"));
  assert.notEqual(first, zoomImportMutationId("2153"));
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("Import prefill leaves Teaching Team ownership to the normal Class editor", async () => {
  const [ui, page, prefill] = await Promise.all([read("components/zoom-import.tsx"), homePageSource(), read("lib/zoom-import-prefill.mjs")]);
  assert.match(prefill, /teacherIds: \[\]/);
  assert.doesNotMatch(ui, /teacherId: meeting\.hostId|bulkTeacherId/);
  assert.match(page, /<TeacherPicker label="Teaching Team"/);
});

test("normal save maps the existing meeting before materialization without duplicate provider creation", async () => {
  const [ui, appRoute] = await Promise.all([read("components/zoom-import.tsx"), appRouteSource()]);
  assert.match(ui, /importSource:/);
  assert.doesNotMatch(ui, /createZoomMeeting|skipZoomProviderSetup/);
  assert.match(appRoute, /const importingExistingZoomMeeting = usesImportedMeeting/);
  assert.match(appRoute, /const importWrites = importingExistingZoomMeeting/);
  assert.match(appRoute, /await db\.batch\(\[insertClass, \.\.\.relationshipWrites, \.\.\.importWrites\]\)/);
  assert.match(appRoute, /materializeFutureRegularLessons\(db, classId, malaysia\.date, 8\)/);
});

test("legacy creation resolves the provider host while V2 uses schedule-level accounts", async () => {
  const [sync, page, hosts] = await Promise.all([read("lib/zoom-class-sync.ts"), homePageSource(), read("app/api/zoom-hosts/route.ts")]);
  const legacy = sync.slice(sync.indexOf("export async function reconcileZoomClassMeeting"), sync.indexOf("export async function safeReconcileZoomClassMeeting"));
  assert.match(legacy, /getZoomAccessToken\(providerAccountKey\)[\s\S]*?resolveZoomMeetingHost\(providerAccountKey, token, \{ savedHostId \}\)[\s\S]*?createZoomMeeting\(providerAccountKey, token, host\.id/);
  assert.match(hosts, /resolveZoomMeetingHost\(ZOOM_ACCOUNT_1, await getZoomAccessToken\(ZOOM_ACCOUNT_1\)\)/);
  assert.doesNotMatch(page, /name="zoomHostId" required/);
  assert.match(page, /ZOOM_SELECTABLE_PROVIDER_ACCOUNTS\.map/);
  assert.match(hosts, /Only the Main Admin can select a Zoom host/);
});

test("one-time Zoom meeting becomes one date-bounded Weekly Slot on its local date", () => {
  // 16:30 UTC on Saturday is 00:30 Sunday in Kuala Lumpur.
  const meeting = normalizeZoomMeeting({ id: 4401, type: 2, topic: "2026 S3C History Revision", host_id: "host-a", timezone: "Asia/Kuala_Lumpur", start_time: "2026-12-05T16:30:00Z", duration: 90 }, "Host A", "ZOOM_ACCOUNT_2");
  assert.equal(meeting.supported, true);
  assert.equal(meeting.oneTime, true);
  assert.equal(meeting.recurrenceSupportState, "SUPPORTED_ONE_TIME");
  assert.equal(meeting.unsupportedReason, null);
  assert.deepEqual([meeting.startDate, meeting.weeklyDays, meeting.startTime, meeting.endTime], ["2026-12-06", [0], "00:30", "02:00"]);
  assert.deepEqual(meeting.weeklySchedules, [{ weekday: 0, startDate: "2026-12-06", startTime: "00:30", endTime: "02:00", endDate: "2026-12-06", endDateReliable: false, oneTime: true }]);
  let next = 0;
  const draft = constructZoomClassPrefill(meeting, () => `slot-${++next}`);
  assert.equal(draft.mutationId, zoomImportMutationId("ZOOM_ACCOUNT_2", "4401"));
  assert.equal(constructZoomClassPrefill(meeting).mutationId, draft.mutationId);
  assert.deepEqual(draft.importSource, { providerAccountKey: "ZOOM_ACCOUNT_2", meetingId: "4401", hostId: "host-a", topic: "2026 S3C History Revision" });
  assert.equal(draft.weeklySlots.length, 1);
  assert.deepEqual(
    (({ weekday, startDate, endDate, zoomExpiryDate, startTime, endTime, platformType, providerAccountKey, status }) => ({ weekday, startDate, endDate, zoomExpiryDate, startTime, endTime, platformType, providerAccountKey, status }))(draft.weeklySlots[0]),
    { weekday: 0, startDate: "2026-12-06", endDate: "2026-12-06", zoomExpiryDate: "", startTime: "00:30", endTime: "02:00", platformType: "ZOOM", providerAccountKey: "ZOOM_ACCOUNT_2", status: "ACTIVE" },
  );
});

test("Replacement, Extra, instant, malformed and overnight one-time meetings stay unsupported", () => {
  const base = { type: 2, timezone: "Asia/Kuala_Lumpur", start_time: "2026-12-05T19:00:00", duration: 60 };
  for (const topic of ["S2C Maths · Replacement", "S2C Maths · Extra"]) {
    const row = normalizeZoomMeeting({ ...base, id: 1, topic });
    assert.equal(row.supported, false); assert.equal(row.oneTime, false); assert.equal(row.oneOff, true); assert.deepEqual(row.weeklySchedules, []);
  }
  assert.equal(normalizeZoomMeeting({ ...base, id: 2, type: 1, topic: "Instant" }).supported, false);
  assert.equal(normalizeZoomMeeting({ ...base, id: 3, topic: "No duration", duration: 0 }).recurrenceSupportState, "MALFORMED_SCHEDULE");
  assert.equal(normalizeZoomMeeting({ ...base, id: 4, topic: "Bad zone", timezone: "Not/AZone" }).recurrenceSupportState, "MALFORMED_SCHEDULE");
  const overnight = normalizeZoomMeeting({ ...base, id: 5, topic: "Overnight", start_time: "2026-12-05T23:30:00" });
  assert.equal(overnight.supported, false); assert.equal(overnight.recurrenceSupportState, "MALFORMED_SCHEDULE");
});

test("recurring imports are unchanged next to one-time support", () => {
  const single = normalizeZoomMeeting({ id: 501, type: 8, topic: "Math", timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-03T19:00:00", duration: 60, recurrence: { type: 2, repeat_interval: 1, weekly_days: "7" } });
  assert.equal(single.oneTime, false); assert.equal(single.recurrenceSupportState, "SUPPORTED_WEEKLY");
  assert.deepEqual(single.weeklySchedules.map(({ weekday, startDate, endDate }) => [weekday, startDate, endDate]), [[6, "2026-10-03", null]]);
  assert.equal(constructZoomClassPrefill(single).weeklySlots[0].endDate, "");
  const multi = normalizeZoomMeeting({ id: 502, type: 8, topic: "History", timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-08T20:30:00", duration: 120, recurrence: { type: 2, repeat_interval: 1, weekly_days: "5,7" } });
  assert.equal(multi.oneTime, false); assert.equal(constructZoomClassPrefill(multi).weeklySlots.length, 2);
  const rows = groupZoomImportCandidates([single, multi, normalizeZoomMeeting({ id: 503, type: 2, topic: "Math", timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-03T19:00:00", duration: 60 })]);
  assert.deepEqual(rows.map((row) => [row.meetingId, row.oneTime]), [["501", false], ["502", false], ["503", true]]);
});

test("one-time import is verified against the exact date and never creates a meeting", async () => {
  const sync = await read("lib/zoom-class-sync.ts");
  // A one-time meeting still imports only as one slot on its exact date; a
  // weekly meeting takes every Zoom row on its account (QA 2026-12-24).
  assert.match(sync, /const oneTimeFits = imported\.length === 1 &&[\s\S]*String\(slot\.startDate\) === String\(preview\.startDate\) && String\(slot\.endDate \?\? ""\) === String\(preview\.startDate\)/);
  assert.match(sync, /\(preview\.oneTime && !oneTimeFits\)/);
  assert.doesNotMatch(await read("app/api/zoom-import/route.ts"), /createZoomMeeting/);
});
