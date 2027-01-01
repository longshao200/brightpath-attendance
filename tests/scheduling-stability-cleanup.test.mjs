import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { weekdayFromCalendarDate } from "../lib/calendar-date.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("calendar dates derive weekdays deterministically without timezone conversion", () => {
  const dates = [
    ["2026-10-05", 1], ["2026-10-06", 2], ["2026-10-07", 3],
    ["2026-10-08", 4], ["2026-10-10", 6], ["2026-10-11", 0],
  ];
  for (const [date, day] of dates) assert.equal(weekdayFromCalendarDate(date), day);
  assert.throws(() => weekdayFromCalendarDate("2026-02-30"), /valid Start Date/);
});

test("Create and Edit Class derive read-only Day from each authoritative Start Date", async () => {
  const page = await homePageSource();
  assert.match(page, /readOnly value=\{WEEKDAYS\[slot\.weekday\]\}/);
  assert.match(page, /changeStartDate\(slots, slot\.id, event\.target\.value\)/);
  assert.match(page, /weekday: weekdayFromCalendarDate\(startDate\), startDate/);
  assert.match(page, /weekday: weekdayFromCalendarDate\(String\(classRow\.start_date\)\)/);
  assert.doesNotMatch(page, /Day<Select value=\{String\(slot\.weekday\)\}/);
});

test("server normalizes contradictory V2 weekdays and Zoom prefill carries date-derived schedules", async () => {
  const [route, importer, prefill] = await Promise.all([
    appRouteSource(), read("lib/zoom-import.mjs"), read("lib/zoom-import-prefill.mjs"),
  ]);
  assert.match(route, /const weekday = deriveClassWeekday\(startDate\)/);
  assert.doesNotMatch(route, /const weekday = Number\(source\.weekday\)/);
  assert.match(importer, /startDate: dateForWeekday\(weekday\)/);
  assert.match(prefill, /weekday: Number\(schedule\.weekday\)/);
  assert.match(prefill, /startDate: String\(schedule\.startDate/);
});

test("Replacement mutation retries are idempotent and current reservations do not block approval", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /const retriedRequest = await db\.prepare/);
  assert.match(route, /retried: true/);
  assert.match(route, /\n        approvalOriginalLesson\(booking\),\n/);
  assert.match(route, /if \(!original\) return Response\.json\(\{ error: "The original lesson is no longer eligible/);
  assert.match(route, /const originalLessonId = String\(booking\.original_lesson_id \?\? source\.originalLessonId/);
  assert.match(route, /eligibleOriginalLesson\(String\(booking\.class_id\), originalLessonId, String\(booking\.id\)\)/);
  assert.match(route, /bookZoomReplacement\(booking,user\.id,async\(\)=>\{const checked=checkedOriginal;checkedOriginal=null;return checked\?\?approvalOriginalLesson\(booking\);\}/);
  assert.match(route, /booking\.id!=\?/);
  assert.match(route, /provider_status IN \('DISABLED','FAILED','PROVIDER_MISSING'\)/);
  assert.match(route, /provider_meeting_id IS NOT NULL/);
});

test("one live Replacement reserves a source while rejection and cancellation release it", async () => {
  const [postgres, sqlite, route] = await Promise.all([
    read("drizzle-postgres/0016_replacement_source_reservation.sql"),
    read("drizzle/0012_replacement_source_reservation.sql"),
    read("app/api/zoom-schedule/route.ts"),
  ]);
  for (const migration of [postgres, sqlite]) {
    assert.match(migration, /UNIQUE INDEX/);
    assert.match(migration, /lesson_type.*REPLACEMENT/s);
    assert.match(migration, /status.*PENDING.*BOOKED/s);
  }
  assert.match(route, /SET status='REJECTED'/);
  assert.match(route, /SET status='CANCELLED'/);
});

test("pending actions and API authorization are separated by reviewer and requester roles", async () => {
  const [ui, route] = await Promise.all([read("components/zoom-schedule.tsx"), read("app/api/zoom-schedule/route.ts")]);
  assert.match(ui, /canApprove && selected\.status === "PENDING"/);
  assert.match(ui, /review\("reject"\)/);
  assert.match(ui, /review\("approve"\)/);
  assert.match(ui, /selected\.status === "PENDING" && !canApprove && Boolean\(selected\.can_request_booking\)/);
  assert.match(route, /Only the Main Admin can approve Zoom bookings/);
  assert.match(route, /Only the Main Admin can reject Zoom bookings/);
  assert.match(route, /canAccessZoomClass\(String\(booking\.class_id\), "", user\)/);
});

test("Class Detail uses compact secondary Zoom diagnostics without the oversized status card", async () => {
  const page = await homePageSource();
  const detail = page.match(/function ClassDetail[\s\S]*?function ReportsPanel/)?.[0] ?? "";
  assert.match(detail, /Zoom · \{zoomProviderState/);
  assert.match(detail, /Check Zoom status/);
  assert.doesNotMatch(detail, /text-xs font-medium text-slate-500">Zoom Meeting/);
    for (const label of ["Edit Class", "Archive Class", "Permanent Delete", "Lessons & Attendance", "Current Students", "Cancel Lesson", "Add Schedule"]) assert.match(detail, new RegExp(label));
});

test("PostgreSQL start-date migration is additive, journaled, nullable, and drift-checked", async () => {
  const [sql, journal, runner, schema] = await Promise.all([
    read("drizzle-postgres/0015_weekly_schedule_start_date.sql"),
    read("drizzle-postgres/meta/_journal.json"),
    read("scripts/migrate-postgres-staging.mjs"),
    read("db/schema.postgres.ts"),
  ]);
  assert.equal(sql.trim(), 'ALTER TABLE "brightpath"."class_weekly_slots" ADD COLUMN "start_date" date;');
  assert.match(journal, /0015_weekly_schedule_start_date/);
  assert.match(schema, /startDate: date\("start_date", \{ mode: "string" \}\)/);
  assert.match(runner, /Migration\/schema drift detected/);
  assert.match(runner, /column\.data_type !== "date" \|\| column\.is_nullable !== "YES"/);
});
