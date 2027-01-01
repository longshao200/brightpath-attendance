import { appRouteSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
test("shared Teacher and Admin schedule prioritizes class details and exposes a radio-like account selector", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  const card = ui.slice(ui.indexOf('data-zoom-card="true"'), ui.indexOf("</button>;", ui.indexOf('data-zoom-card="true"')));
  assert.ok(card.indexOf("lessonIdentity(row)") < card.indexOf("displayTime(row.start_time)"));
  assert.ok(card.indexOf("displayTime(row.start_time)") < card.indexOf("<TeacherChips members={members}"));
  assert.ok(card.indexOf("<TeacherChips members={members}") < card.indexOf("eventLabel(row)"));
  assert.doesNotMatch(card, /provider_account_label/);
  assert.doesNotMatch(ui, />2 accounts</);
  assert.doesNotMatch(ui, /one meeting each/);
  assert.match(ui, /aria-label="Zoom Account"/);
  assert.doesNotMatch(ui, /1 concurrent room/i);
  assert.match(ui, /role="radiogroup"/);
  assert.match(ui, /role="radio"/);
  assert.match(ui, /aria-checked=\{chosen\}/);
  assert.match(ui, /Zoom Account<Select value=\{form\.providerAccountKey\}/);
  assert.doesNotMatch(ui, /Selected Zoom account/);
  assert.match(ui, /selectedAvailability\.full/);
  assert.doesNotMatch(ui, /data-resource-lane/);
  assert.match(ui, /grid-cols-\[68px_repeat\(7,minmax\(0,1fr\)\)\]/);
  assert.match(ui, /data-time-boundary/);
});

test("Teacher request persists one available account without creating a provider meeting", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  const submit = route.slice(route.indexOf('if (body.action === "submit")'), route.indexOf('if (body.action === "approve")'));
  const teacher = submit.slice(submit.lastIndexOf("await db.batch([db.prepare(`INSERT INTO zoom_booking_requests"));
  assert.match(submit, /requestedAccount\(body\.providerAccountKey\)/);
  assert.match(submit, /accountConflicts[\s\S]*providerAccountKey/);
  assert.match(teacher, /provider_account_key/);
  assert.match(teacher, /'PENDING','DISABLED'/);
  assert.doesNotMatch(teacher, /createOrVerifyZoomBookingMeeting/);
  assert.match(route, /user\.role !== "MAIN_ADMIN"[\s\S]*Only the Main Admin can approve/);
});

test("approval and direct create recheck the selected account and book only after exact provider verification", async () => {
  const [route, lifecycle, extra] = await Promise.all([read("app/api/zoom-schedule/route.ts"), read("lib/zoom-one-off-booking.ts"), read("lib/zoom-extra-booking-lifecycle.ts")]);
  const approve = route.slice(route.indexOf('if (body.action === "approve")'), route.indexOf('if (body.action === "reject")'));
  assert.match(approve, /requestedAccount\(body\.providerAccountKey \?\? booking\.provider_account_key\)/);
  assert.match(approve, /accountConflicts/);
  assert.match(approve, /selected Zoom account is now busy/i);
  assert.match(approve, /finishReplacementBooking/);
  assert.match(approve, /finishExtraBooking/);
  assert.match(extra, /patchZoomMeetingOccurrence/);
  assert.ok(extra.indexOf("await runZoomOccurrenceV3") < extra.indexOf("await publish(db, booking, verified)"));
  assert.doesNotMatch(extra, /createZoomMeeting/);
  assert.match(lifecycle, /getZoomAccessToken\(providerAccountKey\)/);
  assert.match(lifecycle, /createZoomMeeting\(providerAccountKey/);
  assert.match(lifecycle, /verifyExactMeeting/);
  assert.match(lifecycle, /provider_meeting_id=\?,provider_status='CREATING'/);
  assert.match(lifecycle, /persistedMeetingId[\s\S]*verifyExactMeeting/);
  assert.match(lifecycle, /deleteZoomMeeting\(providerAccountKey, token, created\.data\.id\)/);
});

test("one-off cancellation deletes only persisted qualified identity and preserves exact Replacement restoration", async () => {
  const [lifecycle, app] = await Promise.all([read("lib/zoom-one-off-booking.ts"), appRouteSource()]);
  assert.match(lifecycle, /if \(!meetingId\) return \{ status: "SKIPPED"/);
  assert.match(lifecycle, /deleteZoomMeeting\(providerAccountKey, token, Number\(meetingId\)\)/);
  assert.match(lifecycle, /provider_status='CANCELLED'/);
  const cancel = app.slice(app.indexOf('case "cancel_lesson"'), app.indexOf('case "restore_lesson"'));
  assert.ok(cancel.indexOf("confirmZoomReplacementCancellation") < cancel.indexOf("UPDATE zoom_booking_requests SET status='CANCELLED'"));
  const activeCancellation=cancel.slice(cancel.indexOf('const cancellationStatement ='));
  assert.ok(activeCancellation.indexOf("removeZoomBookingMeeting") < activeCancellation.indexOf("UPDATE zoom_booking_requests SET status='CANCELLED'"));
  assert.match(cancel, /occurrence\.replaces_lesson_id/);
  assert.match(cancel, /malaysiaLessonTiming[\s\S]*\.ended/);
  assert.match(cancel, /UPDATE lesson_instances SET status='ACTIVE'[\s\S]*status='REPLACED'/);
  assert.doesNotMatch(cancel, /INSERT INTO lesson_instances[\s\S]*'REGULAR', 'ACTIVE'/);
});

test("normal schedule stays provider-read-free and recurring mapping lifecycle remains separate", async () => {
  const [schedule, lifecycle, classLifecycle] = await Promise.all([
    read("app/api/zoom-schedule/route.ts"),
    read("lib/zoom-one-off-booking.ts"),
    read("lib/zoom-class-sync.ts"),
  ]);
  const get = schedule.slice(schedule.indexOf("export async function GET"), schedule.indexOf("export async function POST"));
  assert.doesNotMatch(get, /getZoomAccessToken|getZoomMeeting|listZoomMeetings|createZoomMeeting/);
  assert.doesNotMatch(lifecycle, /zoom_class_mappings/);
  assert.match(classLifecycle, /zoom_class_mappings/);
});
