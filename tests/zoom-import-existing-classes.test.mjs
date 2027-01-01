import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { normalizeZoomMeeting, schedulesMatch } from "../lib/zoom-import.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const fixtures = JSON.parse(await read("tests/fixtures/zoom-recurrence-shapes.json"));
const recurring = { id: 987654321, host_id: "zoom-host", topic: "Form 4 Mathematics", type: 8, start_time: "2026-10-06T12:00:00Z", duration: 90, timezone: "Asia/Kuala_Lumpur", status: "waiting", recurrence: { type: 2, repeat_interval: 1, weekly_days: "3", end_times: 12 }, occurrences: [{ start_time: "2026-10-06T12:00:00Z", duration: 90, status: "available" }] };

test("weekly recurring Zoom meetings normalize into BrightPath Malaysia schedule fields", () => {
  const result = normalizeZoomMeeting(recurring, "Teacher Junwei");
  assert.deepEqual({ topic: result.topic, meetingId: result.meetingId, hostId: result.hostId, hostName: result.hostName, startDate: result.startDate, weeklyDay: result.weeklyDay, startTime: result.startTime, endTime: result.endTime, duration: result.duration, timezone: result.timezone, recurrenceType: result.recurrenceType, recurrenceInterval: result.recurrenceInterval }, { topic: "Form 4 Mathematics", meetingId: "987654321", hostId: "zoom-host", hostName: "Teacher Junwei", startDate: "2026-10-06", weeklyDay: 2, startTime: "20:00", endTime: "21:30", duration: 90, timezone: "Asia/Kuala_Lumpur", recurrenceType: 2, recurrenceInterval: 1 });
  assert.equal(result.supported, true);
  assert.equal(result.recurrenceSupportState, "SUPPORTED_WEEKLY");
  assert.deepEqual(result.weeklyDays, [2]);
  assert.equal(result.durationMinutes, 90);
  assert.equal(result.occurrences.length, 1);
  assert.equal(schedulesMatch(result, { weekly_day: 2, start_time: "20:00:00", end_time: "21:30:00" }), true);
});

test("occurrence schedules fill missing weekly fields without creating separate candidates", () => {
  const assisted = normalizeZoomMeeting(fixtures.occurrenceAssistedWeekly);
  assert.deepEqual({ state: assisted.recurrenceSupportState, date: assisted.startDate, day: assisted.weeklyDay, start: assisted.startTime, end: assisted.endTime, duration: assisted.durationMinutes }, { state: "SUPPORTED_WEEKLY", date: "2026-10-08", day: 4, start: "19:30", end: "20:30", duration: 60 });
  assert.equal(assisted.occurrences.length, 2);
  const inferred = normalizeZoomMeeting(fixtures.occurrencesOnlyWeekly);
  assert.equal(inferred.recurrenceSupportState, "SUPPORTED_WEEKLY");
  assert.deepEqual(inferred.weeklyDays, [5]);
});

test("provider timezone, local start values, start date, end time and duration remain coherent", () => {
  const malaysia = normalizeZoomMeeting(fixtures.weeklyDetail);
  assert.deepEqual({ timezone: malaysia.timezone, date: malaysia.startDate, start: malaysia.startTime, end: malaysia.endTime, duration: malaysia.durationMinutes }, { timezone: "Asia/Kuala_Lumpur", date: "2026-10-06", start: "20:00", end: "21:30", duration: 90 });
  const local = normalizeZoomMeeting({ ...fixtures.weeklyDetail, start_time: "2026-10-06T20:00:00", occurrences: [] });
  assert.deepEqual({ date: local.startDate, start: local.startTime, end: local.endTime }, { date: "2026-10-06", start: "20:00", end: "21:30" });
});

test("unsupported recurrence states provide specific safe reasons", () => {
  const cases = [
    [{ ...recurring, type: 3, recurrence: null, start_time: null }, "NO_FIXED_TIME", "Recurring meeting has no fixed schedule"],
    [{ ...recurring, recurrence: { type: 1 } }, "DAILY_UNSUPPORTED", "Daily recurrence is not supported yet"],
    [{ ...recurring, recurrence: { type: 3 } }, "MONTHLY_UNSUPPORTED", "Monthly recurrence is not supported yet"],
    [{ ...recurring, start_time: "not-a-date", occurrences: [] }, "MALFORMED_SCHEDULE", "Schedule information is malformed"],
    [{ ...recurring, recurrence: null, occurrences: [] }, "INSUFFICIENT_PROVIDER_DATA", "Schedule information unavailable"],
  ];
  for (const [meeting, state, reason] of cases) {
    const result = normalizeZoomMeeting(meeting);
    assert.equal(result.supported, false);
    assert.equal(result.recurrenceSupportState, state);
    assert.equal(result.unsupportedReason, reason);
  }
  const multiDay = normalizeZoomMeeting({ ...recurring, recurrence: { type: 2, repeat_interval: 1, weekly_days: "2,4" } });
  assert.equal(multiDay.supported, true);
  assert.deepEqual(multiDay.weeklyDays, [1, 3]);
  assert.deepEqual(multiDay.weeklySchedules.map(({ weekday }) => weekday), [1, 3]);

});

test("import preview is Main Admin only and never assigns a Teacher from the Zoom host", async () => {
  const [route, api, ui, prefill] = await Promise.all([read("app/api/zoom-import/route.ts"), read("lib/zoom-api.ts"), read("components/zoom-import.tsx"), read("lib/zoom-import-prefill.mjs")]);
  assert.match(route, /user\.role !== "MAIN_ADMIN" \|\| user\.actorRole !== "MAIN_ADMIN"/);
  assert.match(route, /getZoomAccessToken\(providerAccountKey\)/);
  assert.match(route, /listZoomMeetings\(providerAccountKey, token, host\.id, pageToken\)/);
  assert.match(api, /type=upcoming&page_size=100/);
  assert.match(prefill, /teacherIds: \[\]/);
  assert.doesNotMatch(ui, /teacherId:.*hostId|access_token|clientSecret/);
  assert.doesNotMatch(route, /access_token|clientSecret|ZOOM_CLIENT_SECRET/);
  assert.match(ui, /normal Create Class editor/);
  assert.doesNotMatch(ui, /teacherId: selected\.hostId/);
});

test("staging import diagnostics identify safe GET stages without logging credentials", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  for (const stage of ["user_authorization", "database_initialization", "zoom_oauth_token_acquisition", "list_zoom_users", "list_zoom_meetings", "get_zoom_meeting_details", "query_zoom_class_mappings", "query_classes", "query_teachers", "meeting_normalization"]) assert.match(route, new RegExp(`stage =? \\"${stage}\\"|\\"${stage}\\"`));
  assert.match(route, /runtime\.ENVIRONMENT !== "staging"/);
  assert.match(route, /errorName:/);
  assert.match(route, /errorMessage: diagnosticMessage\(error\)/);
  assert.match(route, /providerStatus: error\.status, providerCode: error\.zoomCode/);
  assert.match(route, /databaseCode/);
  const diagnosticBlock = route.slice(route.indexOf("function logGetFailure"), route.indexOf("async function importUser"));
  assert.doesNotMatch(diagnosticBlock, /ZOOM_CLIENT_SECRET|ZOOM_CLIENT_ID|ZOOM_ACCOUNT_ID|connectionString|access_token/);
  const shapeBlock = route.slice(route.indexOf("function logRecurrenceShape"), route.indexOf("async function importUser"));
  assert.match(shapeBlock, /maskedMeetingId/);
  assert.match(shapeBlock, /recurrenceWeeklyDays/);
  assert.match(shapeBlock, /occurrenceCount/);
  assert.doesNotMatch(shapeBlock, /join_url|start_url|passcode|password|topic|authorization|token/);
});

test("failed previews and successful empty previews have distinct states per account", async () => {
  const ui = await read("components/zoom-import.tsx");
  // Each account loads on its own request and settles independently.
  assert.match(ui, /json\(`\/api\/zoom-import\?account=\$\{encodeURIComponent\(key\)\}`\)/);
  assert.match(ui, /account\.status === "ERROR" && <div role="alert"/);
  assert.match(ui, /onClick=\{\(\) => void loadAccount\(account\.providerAccountKey\)\}>Retry/);
  // "No meetings" only once every account settled and none failed.
  assert.match(ui, /allSettled && !visibleMeetings\.length && !accountSections\.some\(\(account\) => account\.status === "ERROR"\)/);
  // A late reply from an earlier load never overwrites a newer one.
  assert.match(ui, /if \(generations\.current\[key\] !== generation\) return;/);
});

test("normal Class save atomically guards and persists exact imported provider identity", async () => {
  const [route, migration] = await Promise.all([appRouteSource(), read("drizzle-postgres/0012_zoom_provider_account_identity.sql")]);
  assert.match(migration, /PRIMARY KEY \("provider_account_key","zoom_meeting_id"\)/);
  assert.match(route, /zoomImportOwnershipSelect\} WHERE m\.provider_account_key=\? AND m\.zoom_meeting_id=\?/);
  assert.match(route, /ZOOM_MEETING_ALREADY_USED/);
  assert.match(route, /const importWrites = importingExistingZoomMeeting/);
  assert.match(route, /await db\.batch\(\[insertClass, \.\.\.relationshipWrites, \.\.\.importWrites\]\)/);
});

test("Import has no separate Link endpoint or schedule mutation path", async () => {
  const [route, page] = await Promise.all([read("app/api/zoom-import/route.ts"), homePageSource()]);
  assert.match(route, /export async function POST\(request: Request\)/);
  assert.match(route, /action === "ignore"/);
  assert.doesNotMatch(route, /action === "link"|INSERT INTO class_weekly_slots/);
  assert.match(page, /classPrefill/);
  assert.match(page, /weeklySlots: savedSlots/);
});

test("reviewed imports reuse the normal Class Model V2 editor and add_class save", async () => {
  const [ui, page, appRoute, prefill] = await Promise.all([read("components/zoom-import.tsx"), homePageSource(), appRouteSource(), read("lib/zoom-import-prefill.mjs")]);
  assert.match(prefill, /weeklySlots = \(Array\.isArray\(meeting\.weeklySchedules\)/);
  assert.match(ui, /providerAccountKey,/);
  assert.match(page, /<RecordDialog[\s\S]*classPrefill=/);
  assert.match(page, /action" value="add_class"/);
  assert.match(appRoute, /weeklySlotInputs\(body\.weeklySlots\)/);
  assert.match(appRoute, /EXACT_DUPLICATE_CLASS/);
});

test("raw Zoom meetings remain outside the authoritative Class Schedule", async () => {
  const [appRoute, timetable] = await Promise.all([appRouteSource(), read("lib/timetable.ts")]);
  const get = appRoute.slice(appRoute.indexOf("export async function GET"), appRoute.indexOf("export async function POST"));
  assert.doesNotMatch(get, /zoom-import|listZoomMeetings/);
  assert.match(get, /buildEffectiveOccurrences\(classes\.results/);
  assert.doesNotMatch(timetable, /zoom_class_mappings|ZoomMeeting/);
});

test("distinct imported Zoom Meeting IDs do not hit the ordinary same-name Class duplicate guard", async () => {
  const route = await appRouteSource();
  const add = route.slice(route.indexOf('case "add_class"'), route.indexOf('case "edit_class"'));
  assert.match(add, /m\.provider_account_key=\? AND m\.zoom_meeting_id=\?/);
  assert.match(add, /ZOOM_MEETING_ALREADY_USED/);
  assert.match(add, /if \(!importingExistingZoomMeeting && duplicate && body\.allowDuplicate !== true\)/);
  assert.match(add, /code: "EXACT_DUPLICATE_CLASS"/);
});

test("zoom-import GET accepts one selectable account after authorization and rejects unknown ones", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  const get = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
  assert.ok(get.indexOf("await importUser(request)") < get.indexOf('searchParams.get("account")'), "authorization runs first");
  assert.match(get, /if \(requestedAccount !== null && !providerAccount\(requestedAccount\)\) return Response\.json\(\{ error: "Unknown Zoom account\." \}, \{ status: 400/);
  assert.match(get, /const providerKeys = requestedAccount !== null \? \[requestedAccount as ZoomProviderAccountKey\] : ZOOM_SELECTABLE_PROVIDER_ACCOUNTS\.map/);
});
