import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { futureRegularDates } from "../lib/regular-lesson-dates.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [datesSource, materializer, zoomSync, appRoute] = await Promise.all([
  read("lib/regular-lesson-dates.mjs"), read("lib/regular-lesson-materialization.ts"),
  read("lib/zoom-class-sync.ts"), read("app/api/app/route.ts"),
]);
const lifecycle = await read("lib/zoom-class-lifecycle.mjs");

test("rolling window is eight inclusive occurrences and never includes the ninth", () => {
  const dates = futureRegularDates({ start_date: "2026-10-06", weekly_day: 2 }, "2026-10-06", 8);
  assert.deepEqual(dates, ["2026-10-06", "2026-10-13", "2026-10-20", "2026-10-27", "2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24"]);
  assert.ok(!dates.includes("2026-12-01"));
});

test("a finalized occurrence is skipped and the window replenishes to eight", () => {
  const dates = futureRegularDates({ start_date: "2026-10-06", weekly_day: 2 }, "2026-10-06", 8, new Set(["2026-10-06"]));
  assert.deepEqual(dates, ["2026-10-13", "2026-10-20", "2026-10-27", "2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24", "2026-12-01"]);
});

test("each Weekly Schedule computes its own independent eight-occurrence window", () => {
  const tuesday = futureRegularDates({ start_date: "2026-10-06", weekly_day: 2 }, "2026-10-06", 8);
  const saturday = futureRegularDates({ start_date: "2026-10-10", weekly_day: 6 }, "2026-10-06", 8);
  assert.equal(tuesday.length, 8);
  assert.equal(saturday.length, 8);
  assert.equal(tuesday[0], "2026-10-06");
  assert.equal(saturday[0], "2026-10-10");
});

test("materializer excludes terminal Regular dates, preserves history, and remains idempotent", () => {
  assert.match(materializer, /finalizedDates = new Set/);
  assert.match(materializer, /row\.status !== "ACTIVE" \|\| Boolean\(row\.has_finalized_attendance\)/);
  assert.match(materializer, /futureRegularDates\(rule, fromDate, occurrenceLimit, finalizedDates\)/);
  assert.match(materializer, /lesson_date>=\?/);
  assert.doesNotMatch(materializer, /DELETE FROM lesson_instances/);
  assert.match(materializer, /WHERE NOT EXISTS/);
  assert.match(materializer, /deterministicRegularLessonId/);
  assert.doesNotMatch(materializer, /type='EXTRA'/);
  assert.doesNotMatch(datesSource, /weeksAhead \* 7/);
});

test("Calendar sync consumes the same bounded materialized lesson IDs", () => {
  assert.match(materializer, /syncRegularLessons\(materialized\.lessonIds\)/);
  assert.match(materializer, /materializeFutureRegularLessons\(db, String\(classRow\.id\), fromDate, 8\)/);
});

test("Permanent Delete iterates every owned account-qualified meeting", () => {
  const cleanup = zoomSync.slice(zoomSync.indexOf("export async function removeZoomClassMeeting"), zoomSync.indexOf("export async function removeZoomClassOccurrence"));
  assert.match(cleanup, /removeOwnedZoomMappings\(\{/);
  assert.match(lifecycle, /mappings\.filter\(\(row\) => row\.disposition === "LINKED"/);
  assert.match(lifecycle, /Promise\.all\(Array\.from/);
  assert.match(cleanup, /String\(existing\.provider_account_key\)/);
  assert.match(cleanup, /deleteZoomMeeting\(providerAccountKey, token, Number\(existing\.zoom_meeting_id\)\)/);
  assert.match(zoomSync, /DELETE FROM zoom_class_mappings WHERE provider_account_key=\? AND zoom_meeting_id=\? AND class_id=\?/);
});

test("provider deletion is truthful, retryable, and mapping-safe", () => {
  assert.ok(lifecycle.indexOf("await deleteMeeting(resource)") < lifecycle.indexOf("await persistResult()"));
  assert.match(zoomSync, /isZoomResourceAbsent\(error\)/);
  assert.match(lifecycle, /if \(!\(await isAbsent\(error, resource\)\)\) throw error/);
  assert.match(lifecycle, /ok: false/);
  assert.match(lifecycle, /status: failed \? "FAILED"/);
  assert.match(zoomSync, /provider_account_key=\? AND zoom_meeting_id=\? AND class_id=\?/);
});

test("Permanent Delete always checks slot and legacy mappings while Archive remains distinct", () => {
  const archive = appRoute.slice(appRoute.indexOf('case "remove_class"'), appRoute.indexOf('case "restore_class"'));
  const permanent = appRoute.slice(appRoute.indexOf('case "permanent_delete_class"'), appRoute.indexOf('case "enrol_student"'));
  assert.match(archive, /removeZoomClassMeeting\(classId, "archive"\)/);
  assert.match(permanent, /removeZoomClassMeeting\(classId, "permanent_delete"\)/);
  assert.match(permanent, /if \(zoomCleanup\.status === "FAILED"\)/);
  assert.ok(permanent.indexOf("removeZoomClassMeeting") < permanent.indexOf("DELETE FROM zoom_class_mappings"));
  assert.match(lifecycle, /operation === "archive" \? markMissing\(resource\) : deleteMapping\(resource\)/);
  assert.match(zoomSync, /markMissing: async \(existing\)[\s\S]*ZOOM_ARCHIVE_CLEANED/);
  assert.match(zoomSync, /operation === "archive"[\s\S]*removeFutureZoomOccurrences/);
  assert.match(zoomSync, /reconciliation_state='PROVIDER_MISSING'/);
});
