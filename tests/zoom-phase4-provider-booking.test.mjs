import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { zoomScheduleLaneGeometry } from "../lib/zoom-schedule-board.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const lesson = (id, account, start, end, date = "2026-10-09") => ({ id, provider_account_key: account, lesson_date: date, start_time: start, end_time: end, status: "ACTIVE" });

test("every provider card stays in its fixed account lane", () => {
  for (const account of ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2"]) {
    const geometry = zoomScheduleLaneGeometry([lesson(account, account, "19:30", "21:30")]);
    assert.deepEqual(geometry.get(account), account === "ZOOM_ACCOUNT_1"
      ? { left: 4, width: "calc(50% - 6px)", lane: 1 }
      : { left: "calc(50% + 2px)", width: "calc(50% - 6px)", lane: 2 });
  }
  const geometry = zoomScheduleLaneGeometry([
    lesson("a1", "ZOOM_ACCOUNT_1", "19:30", "21:30"),
    lesson("a2", "ZOOM_ACCOUNT_2", "20:00", "21:00"),
  ]);
  assert.deepEqual(geometry.get("a1"), { left: 4, width: "calc(50% - 6px)", lane: 1 });
  assert.deepEqual(geometry.get("a2"), { left: "calc(50% + 2px)", width: "calc(50% - 6px)", lane: 2 });
  assert.deepEqual(zoomScheduleLaneGeometry([lesson("early", "ZOOM_ACCOUNT_1", "18:00", "19:00")]).get("early"), { left: 4, width: "calc(50% - 6px)", lane: 1 });
});

test("shared Teacher and Admin schedule prioritizes class details and exposes a radio-like account selector", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  const card = ui.slice(ui.indexOf('data-zoom-card="true"'), ui.indexOf("</button>;", ui.indexOf('data-zoom-card="true"')));
  assert.ok(card.indexOf("lessonIdentity(row)") < card.indexOf("displayTime(row.start_time)"));
  assert.ok(card.indexOf("displayTime(row.start_time)") < card.indexOf("teacher_name"));
  assert.ok(card.indexOf("teacher_name") < card.indexOf("eventLabel(row)"));
  assert.doesNotMatch(card, /provider_account_label/);
  assert.match(ui, /2 accounts/);
  assert.match(ui, /one meeting each/);
  assert.doesNotMatch(ui, /1 concurrent room/i);
  assert.match(ui, /role="radiogroup"/);
  assert.match(ui, /role="radio"/);
  assert.match(ui, /disabled=\{account\.busy\}/);
  assert.match(ui, /chosen \? "Selected" : "Available"/);
  assert.match(ui, /Selected Zoom account/);
  assert.match(ui, /selectedAvailability\.full/);
  assert.match(ui, /data-resource-lane/);
  assert.match(ui, /grid-cols-\[70px_repeat\(7/);
  assert.match(ui, /data-time-boundary/);
});

test("Teacher request persists one available account without creating a provider meeting", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  const submit = route.slice(route.indexOf('if (body.action === "submit")'), route.indexOf('if (body.action === "approve")'));
  const teacher = submit.slice(submit.lastIndexOf("await db.prepare(`INSERT INTO zoom_booking_requests"));
  assert.match(submit, /requestedAccount\(body\.providerAccountKey\)/);
  assert.match(submit, /accountConflicts[\s\S]*providerAccountKey/);
  assert.match(teacher, /provider_account_key/);
  assert.match(teacher, /'PENDING','DISABLED'/);
  assert.doesNotMatch(teacher, /createOrVerifyZoomBookingMeeting/);
  assert.match(route, /user\.role !== "MAIN_ADMIN"[\s\S]*Only the Main Admin can approve/);
});

test("approval and direct create recheck the selected account and book only after exact provider verification", async () => {
  const [route, lifecycle] = await Promise.all([read("app/api/zoom-schedule/route.ts"), read("lib/zoom-one-off-booking.ts")]);
  const approve = route.slice(route.indexOf('if (body.action === "approve")'), route.indexOf('if (body.action === "reject")'));
  assert.match(approve, /requestedAccount\(body\.providerAccountKey \?\? booking\.provider_account_key\)/);
  assert.match(approve, /accountConflicts/);
  assert.match(approve, /selected Zoom account is now busy/i);
  assert.match(approve, /createOrVerifyZoomBookingMeeting/);
  assert.ok(approve.indexOf("createOrVerifyZoomBookingMeeting") < approve.indexOf("status='BOOKED'"));
  assert.match(approve, /provider_meeting_id IS NOT NULL/);
  assert.match(lifecycle, /getZoomAccessToken\(providerAccountKey\)/);
  assert.match(lifecycle, /createZoomMeeting\(providerAccountKey/);
  assert.match(lifecycle, /verifyExactMeeting/);
  assert.match(lifecycle, /provider_meeting_id=\?,provider_status='CREATING'/);
  assert.match(lifecycle, /persistedMeetingId[\s\S]*verifyExactMeeting/);
  assert.match(lifecycle, /deleteZoomMeeting\(providerAccountKey, token, created\.data\.id\)/);
});

test("one-off cancellation deletes only persisted qualified identity and preserves exact Replacement restoration", async () => {
  const [lifecycle, app] = await Promise.all([read("lib/zoom-one-off-booking.ts"), read("app/api/app/route.ts")]);
  assert.match(lifecycle, /if \(!meetingId\) return \{ status: "SKIPPED"/);
  assert.match(lifecycle, /deleteZoomMeeting\(providerAccountKey, token, Number\(meetingId\)\)/);
  assert.match(lifecycle, /provider_status='CANCELLED'/);
  const cancel = app.slice(app.indexOf('case "cancel_lesson"'), app.indexOf('case "restore_lesson"'));
  assert.ok(cancel.indexOf("removeZoomBookingMeeting") < cancel.indexOf("UPDATE zoom_booking_requests SET status='CANCELLED'"));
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
