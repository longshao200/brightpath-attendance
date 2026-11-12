import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildGoogleLessonEvent, googleEventIdForLesson, isGoogleSyncableLesson } from "../lib/google-calendar-event.mjs";

const regular = {
  id: "lesson-1", class_id: "class-1", teacher_id: "teacher-1", type: "REGULAR", status: "ACTIVE",
  lesson_date: "2026-10-02", start_time: "19:00", end_time: "20:30", class_name: "S2C", subject: "ADD MATH",
};
const extra = { ...regular, id: "lesson-2", type: "EXTRA", class_name: "S1C", subject: "English" };
const syncSource = await readFile(new URL("../lib/google-calendar-sync.ts", import.meta.url), "utf8");
const reconcileSource = await readFile(new URL("../lib/google-calendar-reconcile.mjs", import.meta.url), "utf8");
const apiSource = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const pageSource = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const migration = await readFile(new URL("../drizzle-postgres/0005_google_calendar_lesson_links.sql", import.meta.url), "utf8");

test("REGULAR, EXTRA and REPLACEMENT build one-event payloads while cancelled lessons do not sync", () => {
  assert.equal(isGoogleSyncableLesson(regular), true);
  assert.equal(isGoogleSyncableLesson(extra), true);
  assert.equal(isGoogleSyncableLesson({ ...regular, type: "REPLACEMENT" }), true);
  assert.equal(isGoogleSyncableLesson({ ...regular, status: "CANCELLED" }), false);
  assert.equal(isGoogleSyncableLesson({ ...regular, status: "COMPLETED" }), false);
  assert.equal(buildGoogleLessonEvent(regular).summary, "S2C - ADD MATH");
  assert.equal(buildGoogleLessonEvent(extra).summary, "S1C - English [EXTRA]");
});

test("event payload uses Malaysia local times, safe content, and private BrightPath IDs", () => {
  const event = buildGoogleLessonEvent(regular);
  assert.deepEqual(event.start, { dateTime: "2026-10-02T19:00:00", timeZone: "Asia/Kuala_Lumpur" });
  assert.deepEqual(event.end, { dateTime: "2026-10-02T20:30:00", timeZone: "Asia/Kuala_Lumpur" });
  assert.match(event.description, /Class: S2C\nSubject: ADD MATH\nType: REGULAR/);
  assert.deepEqual(event.extendedProperties.private, {
    brightpath_lesson_instance_id: "lesson-1",
    brightpath_class_id: "class-1",
    brightpath_teacher_id: "teacher-1",
  });
  assert.doesNotMatch(JSON.stringify(event), /student|access_token|refresh_token/i);
});

test("overnight event ends on the following Malaysia calendar date", () => {
  const event = buildGoogleLessonEvent({ ...regular, start_time: "23:30", end_time: "01:00" });
  assert.equal(event.end.dateTime, "2026-10-03T01:00:00");
});

test("mapping reservation is idempotent and existing events use PATCH", () => {
  assert.match(syncSource, /ON CONFLICT\(lesson_instance_id, provider, teacher_id, google_calendar_id\) DO NOTHING/);
  assert.match(syncSource, /reserved\.meta\.changes !== 1/);
  assert.equal(googleEventIdForLesson("550E8400-E29B-41D4-A716-446655440000"), "brightpath550e8400e29b41d4a716446655440000");
  assert.match(reconcileSource, /method: "POST"/);
  assert.match(reconcileSource, /hasStatus\(error, 409\)/);
  assert.match(reconcileSource, /method: "PATCH"/);
  assert.match(reconcileSource, /encodeURIComponent\(existingEventId\)/);
  assert.match(migration, /UNIQUE INDEX "lesson_calendar_links_lesson_provider_unique"/);
});

test("expired tokens refresh server-side and preserve an omitted refresh token", () => {
  assert.match(syncSource, /grant_type: "refresh_token"/);
  assert.match(syncSource, /refresh_token=COALESCE\(\?, refresh_token\)/);
  assert.match(syncSource, /TOKEN_REFRESH_FAILED/);
  assert.doesNotMatch(pageSource, /access_token|refresh_token/);
});

test("safe Google status and scope diagnostics are persisted without provider details", () => {
  assert.match(syncSource, /GOOGLE_SCOPE_REQUIRED/);
  assert.match(syncSource, /GOOGLE_CALENDAR_API_DISABLED/);
  assert.match(syncSource, /GOOGLE_API_\$\{error\.status\}/);
  assert.match(syncSource, /googleHttpStatus/);
  assert.doesNotMatch(syncSource, /error\.message|response\.body/);
});

test("lesson saves remain durable and report only safe calendar sync feedback", () => {
  assert.match(apiSource, /await syncLessonToGoogle\(lessonId\)/);
  assert.match(apiSource, /Lesson saved, but Google Calendar sync failed\./);
  assert.match(syncSource, /sync_status='FAILED'/);
  assert.match(syncSource, /return \{ status: "FAILED", errorCode \}/);
});

test("checked Extra lesson sync is registered as Worker background work", () => {
  const extra = apiSource.slice(apiSource.indexOf('if (type === "EXTRA")'), apiSource.indexOf("const weekday", apiSource.indexOf('if (type === "EXTRA")')));
  assert.match(extra, /if \(calendarSyncEnabled\) waitUntil\(syncLessonToGoogle\(lessonId, \{ operation: "schedule_extra" \}\)\.then/);
  assert.doesNotMatch(extra, /void syncLessonToGoogle/);
});

test("assigned Teacher connection is used for both Teacher and Main Admin actions", () => {
  assert.match(syncSource, /teacher_calendar_connections WHERE teacher_id=\? AND provider='GOOGLE'/);
  assert.match(syncSource, /\.bind\(teacherId\)/);
  assert.doesNotMatch(syncSource, /requireUser|actorRole|viewingAsTeacher/);
});

test("disconnected Teachers skip without a failed mapping and Google calls stay server-side", () => {
  assert.match(syncSource, /else if \(!connection\)[\s\S]*status: "NOT_CONNECTED"/);
  assert.match(syncSource, /https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars/);
  assert.doesNotMatch(pageSource, /googleapis\.com\/calendar\/v3|Bearer /);
});
