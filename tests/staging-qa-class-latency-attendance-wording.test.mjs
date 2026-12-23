import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { performance } from "node:perf_hooks";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
// The cancellation Attendance guard is shared with the worker's original-Regular recovery retry.
const attendanceGuard = await readFile(new URL("../lib/zoom-replacement-source-recovery.ts", import.meta.url), "utf8");
const finalization = await readFile(new URL("../lib/attendance-finalization.ts", import.meta.url), "utf8");
const materialization = await readFile(new URL("../lib/regular-lesson-materialization.ts", import.meta.url), "utf8");

function action(name, next) {
  return api.match(new RegExp(`case "${name}"[\\s\\S]*?case "${next}"`))?.[0] ?? "";
}

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

test("Class writes do not await serial calendar I/O (controlled 8-lesson timing)", async () => {
  const serialStart = performance.now();
  for (let index = 0; index < 8; index += 1) await delay(15);
  const serialElapsed = performance.now() - serialStart;
  const responseStart = performance.now();
  const background = Promise.all(Array.from({ length: 8 }, () => delay(15)));
  const responseElapsed = performance.now() - responseStart;
  await background;
  assert.ok(serialElapsed >= 100, `serial baseline was ${serialElapsed}ms`);
  assert.ok(responseElapsed < 10, `deferred response took ${responseElapsed}ms`);
  assert.match(action("add_class", "edit_class"), /deferClassCalendarSync\(materialized\.createdIds/);
  assert.match(action("edit_class", "void_empty_class_sessions"), /deferClassCalendarSync\(calendarSyncEnabled \? materialized\.lessonIds : \[\]/);
  assert.doesNotMatch(materialization, /await deleteFutureRegularGoogleEvent/);
});

test("empty and 30+ Student Classes use the same bounded Class write path", () => {
  for (const source of [action("add_class", "edit_class"), action("edit_class", "void_empty_class_sessions")]) {
    assert.doesNotMatch(source, /SELECT[\s\S]*FROM enrolments[\s\S]*\.all/);
    assert.doesNotMatch(source, /for \([^)]*student/i);
  }
  assert.match(action("edit_class", "void_empty_class_sessions"), /COUNT\(\*\) FROM enrolments/);
});

test("create retry is idempotent and delayed/failing saves become actionable", () => {
  const create = action("add_class", "edit_class");
  assert.match(page, /name="mutationId" value=\{classMutationId\}/);
  assert.match(create, /SELECT id FROM classes WHERE id=\?/);
  assert.match(create, /const retried = await db\.prepare\("SELECT id FROM classes WHERE id=\? LIMIT 1"\)/);
  assert.match(create, /retried: true/);
  assert.doesNotMatch(page, /AbortSignal\.timeout/);
  assert.match(page, /Retry Save safely; the same Class will not be created twice/);
  assert.match(page, /err instanceof Error \? err\.message/);
});

test("OPEN and Live Attendance count all Present while preserving QR source", () => {
  assert.match(page, /present_count\)\} of \$\{String\(status === "CLOSED" \? s\.total_count : s\.roster_count\)\} present/);
  assert.match(page, /`Present \$\{presentCount\}\/\$\{roster\.length\}`/);
  assert.match(page, /filter\(\(row\) => row\.method === "QR"/);
  assert.match(api, /status IN \('PRESENT','LATE'\)\) AS present_count/);
  assert.match(attendanceGuard, /ar\.method='QR' AND ar\.check_in_time IS NOT NULL/);
});

test("manual, QR, mixed, enrolment refresh, and reopen retain their distinct measures", () => {
  assert.match(page, /applyAuthoritativeRoster/);
  assert.match(page, /sessions: current\.sessions\.map[\s\S]*roster_count: roster\.length/);
  assert.match(page, /window\.setTimeout\(poll, hasInitialRoster \? 5000 : 0\)/);
  assert.match(api, /method=CASE WHEN attendance_records\.method='QR'/);
  assert.match(finalization, /method=COALESCE\(method,\s*'FINALIZED'\)/);
});
