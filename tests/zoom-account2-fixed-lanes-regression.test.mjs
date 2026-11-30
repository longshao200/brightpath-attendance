import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Account 2 accepts Basic hosts while deterministically preferring licensed hosts", async () => {
  const lifecycle = await read("lib/zoom-one-off-booking.ts");
  assert.match(lifecycle, /user\.id\.trim\(\)\.length > 0/);
  assert.match(lifecycle, /right\.type === 2/);
  assert.doesNotMatch(lifecycle, /user\.type === undefined \|\| user\.type === 2/);
  assert.ok(lifecycle.indexOf("licensedPreference") < lifecycle.indexOf("localeCompare"));
});

test("Account 2 routing, creation, persistence and verification remain account-qualified", async () => {
  const [api, lifecycle] = await Promise.all([read("lib/zoom-api.ts"), read("lib/zoom-one-off-booking.ts")]);
  assert.match(api, /ZOOM_ACCOUNT_2_ACCOUNT_ID/);
  assert.match(api, /ZOOM_ACCOUNT_2_CLIENT_ID/);
  assert.match(api, /ZOOM_ACCOUNT_2_CLIENT_SECRET/);
  assert.match(lifecycle, /getZoomAccessToken\(providerAccountKey\)/);
  assert.match(lifecycle, /createZoomMeeting\(providerAccountKey/);
  assert.match(lifecycle, /provider_meeting_id=\?,provider_status='CREATING'/);
  assert.match(lifecycle, /verifyExactMeeting\(providerAccountKey/);
  assert.match(api, /ZOOM_ACCOUNT_2: \{ accountId: runtime\.ZOOM_ACCOUNT_2_ACCOUNT_ID, clientId: runtime\.ZOOM_ACCOUNT_2_CLIENT_ID, clientSecret: runtime\.ZOOM_ACCOUNT_2_CLIENT_SECRET \}/);
});

test("provider diagnostics expose outcomes and routes without credential values", async () => {
  const lifecycle = await read("lib/zoom-one-off-booking.ts");
  for (const field of ["providerAccountKey", "providerRoute", "token_acquisition", "host_discovery", "meeting_create", "meetingIdPresent", "verification", "lifecycle_complete"]) assert.match(lifecycle, new RegExp(field));
  const logger = lifecycle.slice(lifecycle.indexOf("function diagnostic"), lifecycle.indexOf("export function selectZoomBookingHost"));
  assert.doesNotMatch(logger, /token\b|clientSecret|authorization|credentials/);
});

test("schedule selects one account and gives each day one full-width lane", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /const \[boardAccount, setBoardAccount\]/);
  assert.match(ui, /role="radiogroup" aria-label="Zoom Account"/);
  assert.match(ui, /aria-checked=\{chosen\}/);
  assert.match(ui, /visibleItems = items\.filter/);
  assert.match(ui, /openSlot\(date, hour \* 60, boardAccount\)/);
  assert.match(ui, /grid-cols-\[68px_repeat\(7,minmax\(0,1fr\)\)\]/);
  assert.match(ui, /lg:min-w-0/);
  assert.doesNotMatch(ui, /title="Zoom Account 1">A1/);
  assert.doesNotMatch(ui, /title="Zoom Account 2">A2/);
  assert.doesNotMatch(ui, /data-resource-lane/);
});

test("full-width cards prioritize class, time, teacher and type without account copy", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  const card = ui.slice(ui.indexOf('data-zoom-card="true"'), ui.indexOf("</button>;", ui.indexOf('data-zoom-card="true"')));
  assert.match(card, /line-clamp-2/);
  assert.match(card, /whitespace-nowrap/);
  assert.ok(card.indexOf("lessonIdentity(row)") < card.indexOf("displayTime(row.start_time)"));
  assert.ok(card.indexOf("displayTime(row.start_time)") < card.indexOf("teacher_name"));
  assert.ok(card.indexOf("teacher_name") < card.indexOf("eventLabel(row)"));
  assert.doesNotMatch(card, /provider_account_label/);
});

test("Zoom cancellation stays scoped, terminal and exact", async () => {
  const [ui, schedule, app, lifecycle] = await Promise.all([
    read("components/zoom-schedule.tsx"), read("app/api/zoom-schedule/route.ts"), read("app/api/app/route.ts"), read("lib/zoom-one-off-booking.ts"),
  ]);
  assert.match(ui, /Cancel Lesson/);
  assert.doesNotMatch(ui, /Cancel Zoom Lesson/);
  assert.match(ui, /Boolean\(selected\.can_request_booking\)/);
  const pending = schedule.slice(schedule.indexOf('if (body.action === "cancel")'));
  assert.match(pending, /canAccessZoomClass\(String\(booking\.class_id\), "", user\)/);
  assert.match(pending, /provider_meeting_id[\s\S]*provider resources/);
  assert.match(pending, /status='CANCELLED',provider_status='CANCELLED'/);
  assert.doesNotMatch(pending, /removeZoomBookingMeeting|deleteZoomMeeting/);
  const cancel = app.slice(app.indexOf('case "cancel_lesson"'), app.indexOf('case "restore_lesson"'));
  assert.match(cancel, /removeZoomBookingMeeting\(zoomBooking\)/);
  assert.match(lifecycle, /deleteZoomMeeting\(providerAccountKey, token, Number\(meetingId\)\)/);
  assert.match(cancel, /occurrence\.replaces_lesson_id/);
  assert.match(cancel, /malaysiaLessonTiming[\s\S]*\.ended/);
  assert.match(cancel, /UPDATE lesson_instances SET status='ACTIVE'[\s\S]*status='REPLACED'/);
  assert.doesNotMatch(cancel, /INSERT INTO lesson_instances[\s\S]*'REGULAR', 'ACTIVE'/);
});
