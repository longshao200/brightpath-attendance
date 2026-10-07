import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { strictZoomOverlap, withZoomAccountLabel, zoomAccountAvailability } from "../lib/zoom-account-occupancy.mjs";
import { groupZoomImportCandidates, normalizeZoomMeeting, zoomImportIdentity, zoomImportMutationId } from "../lib/zoom-import.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const interval = { date: "2026-10-03", start: "19:00", end: "20:00" };
const item = (account, overrides = {}) => ({ provider_account_key: account, lesson_date: interval.date, start_time: "19:00", end_time: "21:00", status: "ACTIVE", ...overrides });

test("two-account schedule calculates 0/2, 1/2 and FULL independently", () => {
  assert.deepEqual(zoomAccountAvailability([], interval), { states: [{ key: "ZOOM_ACCOUNT_1", label: "Zoom Account 1", busy: false, conflicts: [] }, { key: "ZOOM_ACCOUNT_2", label: "Zoom Account 2", busy: false, conflicts: [] }], occupied: 0, available: 2, full: false, capacity: 2 });
  const one = zoomAccountAvailability([item("ZOOM_ACCOUNT_1")], interval);
  assert.equal(one.occupied, 1); assert.equal(one.available, 1); assert.equal(one.states[0].busy, true); assert.equal(one.states[1].busy, false);
  const full = zoomAccountAvailability([item("ZOOM_ACCOUNT_1"), item("ZOOM_ACCOUNT_2")], interval);
  assert.equal(full.occupied, 2); assert.equal(full.available, 0); assert.equal(full.full, true);
});

test("booked Extra and Replacement occupy only their explicit account", () => {
  const availability = zoomAccountAvailability([item("ZOOM_ACCOUNT_1", { type: "EXTRA", status: "BOOKED" }), item("ZOOM_ACCOUNT_2", { type: "REPLACEMENT", status: "BOOKED" })], interval);
  assert.equal(availability.states[0].conflicts.length, 1);
  assert.equal(availability.states[1].conflicts.length, 1);
});

test("pending requests reserve their selected account while terminal and unassigned rows do not", () => {
  const rows = [item("ZOOM_ACCOUNT_1", { status: "CANCELLED" }), item("ZOOM_ACCOUNT_2", { status: "REPLACED" }), item("ZOOM_ACCOUNT_1", { status: "PENDING" }), item(null, { status: "BOOKED" })];
  const availability = zoomAccountAvailability(rows, interval);
  assert.equal(availability.occupied, 1);
  assert.equal(availability.states[0].busy, true);
  assert.equal(availability.states[1].busy, false);
  assert.equal(withZoomAccountLabel(rows[3]).provider_account_label, "Account not assigned");
});

test("strict interval overlap allows back-to-back lessons", () => {
  assert.equal(strictZoomOverlap("09:00", "10:00", "10:00", "11:00"), false);
  assert.equal(strictZoomOverlap("09:00", "10:30", "10:00", "11:00"), true);
});

test("schedule payload derives Regular identity from mapping and one-off identity from booked resource", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /COALESCE\(pm\.provider_account_key,m\.provider_account_key\)/);
  assert.match(route, /CASE WHEN li\.type='REGULAR' THEN COALESCE\(pm\.provider_account_key,m\.provider_account_key\) ELSE booking\.provider_account_key END/);
  assert.match(route, /booking\.approved_lesson_id=li\.id AND booking\.status='BOOKED'/);
  assert.match(route, /items: items\.map\(withZoomAccountLabel\)/);
  const scheduleRead = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
  assert.doesNotMatch(scheduleRead, /getZoomMeeting|listZoomMeetings|getZoomAccessToken|createZoomMeeting/);
});

test("combined weekly UI preserves orientation, guards and safe account labels", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /grid-cols-\[68px_repeat\(7/);
  assert.match(ui, /sticky top-0 z-30/);
  assert.match(ui, /data-schedule-scroll-viewport/);
  assert.match(ui, /loadVersion/); assert.match(ui, /mutationInFlight/);
  assert.match(ui, /Zoom Account 1|provider_account_label/);
  assert.doesNotMatch(ui, /Zoom availability/); assert.match(ui, /Zoom Account<Select/);
  assert.doesNotMatch(ui, /ZOOM_CLIENT_SECRET|ZOOM_ACCOUNT_ID|access_token/);
});

test("same recurring parent ID remains distinct between provider accounts", () => {
  const rows = groupZoomImportCandidates([{ providerAccountKey: "ZOOM_ACCOUNT_1", meetingId: "55", occurrences: [{ startTime: "2026-10-03" }] }, { providerAccountKey: "ZOOM_ACCOUNT_2", meetingId: "55", occurrences: [{ startTime: "2026-10-03" }] }]);
  assert.equal(rows.length, 2);
  assert.notEqual(zoomImportIdentity("ZOOM_ACCOUNT_1", "55"), zoomImportIdentity("ZOOM_ACCOUNT_2", "55"));
  assert.notEqual(zoomImportMutationId("ZOOM_ACCOUNT_1", "55"), zoomImportMutationId("ZOOM_ACCOUNT_2", "55"));
});

test("repeated occurrences collapse within one account and one-offs stay unsupported", () => {
  const recurring = normalizeZoomMeeting({ id: 88, type: 8, topic: "Math", timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-03T19:00:00", duration: 60, recurrence: { type: 2, repeat_interval: 1, weekly_days: "7" } }, "Host", "ZOOM_ACCOUNT_1");
  const grouped = groupZoomImportCandidates([{ ...recurring, occurrences: [{ startTime: "2026-10-03" }] }, { ...recurring, occurrences: [{ startTime: "2026-10-10" }] }]);
  assert.equal(grouped.length, 1); assert.equal(grouped[0].occurrences.length, 2);
  assert.equal(normalizeZoomMeeting({ id: 99, type: 2, start_time: "2026-10-03T19:00:00", duration: 60 }).supported, false);
});

test("import fetches both accounts independently and returns partial status", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  assert.match(route, /\[ZOOM_ACCOUNT_1, ZOOM_ACCOUNT_2\]/);
  assert.match(route, /Promise\.allSettled/);
  assert.match(route, /status: providerResults\[index\]\.status === "fulfilled" \? "LOADED" : "ERROR"/);
  assert.match(route, /error: "Unable to load provider meetings\."/);
  assert.doesNotMatch(route, /createZoomMeeting|deleteZoomMeeting/);
});

test("one import workspace groups by account and retains bulk, Link and Ignore behavior", async () => {
  const [ui, appRoute, importRoute] = await Promise.all([
    read("components/zoom-import.tsx"),
    read("app/api/app/route.ts"),
    read("app/api/zoom-import/route.ts"),
  ]);
  assert.match(ui, /accountSections\.map/);
  assert.match(ui, /Zoom Account 1/); assert.match(ui, /Zoom Account 2/);
  assert.match(ui, /Assign selected to Teacher/); assert.match(ui, /Subject \*/);
  const createCandidate = ui.slice(ui.indexOf("async function importCandidate"), ui.indexOf("async function bulkImport"));
  assert.match(createCandidate, /mutationId: zoomImportMutationId\(meeting\.providerAccountKey, meeting\.meetingId\)/);
  assert.match(createCandidate, /skipZoomProviderSetup: true/);
  assert.match(createCandidate, /await action\("link", meeting, String\(created\.id\)\)/);
  assert.match(appRoute, /const retried = await db\.prepare\("SELECT id FROM classes WHERE id=\? LIMIT 1"\)/);
  assert.match(appRoute, /hasV2ZoomSlots && !importingExistingZoomMeeting/);
  assert.match(importRoute, /WHERE provider_account_key=\? AND zoom_meeting_id=\?/);
  assert.match(ui, />Link existing Class<\/Button>/); assert.match(ui, />Ignore<\/Button>/);
  assert.doesNotMatch(ui, />Create Class<\/Button>|createZoomMeeting/);
});

test("Link and Ignore remain exact, account-qualified and incompatible-link safe", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  assert.match(route, /WHERE provider_account_key=\? AND zoom_meeting_id=\?/);
  assert.match(route, /This BrightPath Class already has a Zoom meeting/);
  assert.match(route, /INSERT INTO zoom_class_mappings \(provider_account_key,zoom_meeting_id/);
  assert.doesNotMatch(route, /UPDATE classes SET|deleteZoomMeeting|createZoomMeeting/);
});
