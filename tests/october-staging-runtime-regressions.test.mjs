import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { attendanceSessionForOccurrence } from "../lib/attendance-occurrence.mjs";
import { timetableIntervalPixels, timetableVisibleRange } from "../lib/timetable-geometry.mjs";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const zoom = await readFile(new URL("../app/api/zoom-schedule/route.ts", import.meta.url), "utf8");

test("same-Class same-date schedules resolve only their exact attendance session", () => {
  const morning = { id: "lesson-a", occurrence_id: "lesson-a", class_id: "class-1", class_slot_id: "slot-a", lesson_date: "2026-10-06", start_time: "09:00", teacher_id: "teacher-a" };
  const afternoon = { id: "lesson-b", occurrence_id: "lesson-b", class_id: "class-1", class_slot_id: "slot-b", lesson_date: "2026-10-06", start_time: "14:00", teacher_id: "teacher-b" };
  const closedMorning = { id: "session-a", lesson_instance_id: "lesson-a", class_id: "class-1", status: "CLOSED" };
  assert.equal(attendanceSessionForOccurrence(morning, [closedMorning]), closedMorning);
  assert.equal(attendanceSessionForOccurrence(afternoon, [closedMorning]), undefined);
  assert.notEqual(morning.class_slot_id, afternoon.class_slot_id);
  assert.notEqual(morning.teacher_id, afternoon.teacher_id);
});

test("session creation and immediate projection never fall back to Class plus date", () => {
  const start = api.match(/case "start_session"[\s\S]*?case "session_roster"/)?.[0] ?? "";
  assert.match(start, /WHERE s\.lesson_instance_id=\?/);
  assert.doesNotMatch(start, /WHERE s\.class_id=\? AND li\.lesson_date=\?/);
  assert.doesNotMatch(page, /String\(row\.class_id\) === String\(session\.class_id\).*String\(row\.lesson_date\) === String\(session\.lesson_date\)/);
});

test("committed Create Class retries are recognized before Weekly Slot collision validation", () => {
  const create = api.match(/case "add_class"[\s\S]*?case "edit_class"/)?.[0] ?? "";
  assert.ok(create.indexOf('SELECT id FROM classes WHERE id=?') < create.indexOf('A Weekly Slot ID is already in use'));
  assert.match(create, /retried: true/);
  assert.doesNotMatch(page, /AbortSignal\.timeout/);
});

test("archived parents cannot leak lesson or booking descendants into active projections", () => {
  assert.match(api, /WHERE c\.status='ACTIVE' AND li\.lesson_date>=\?/);
  assert.match(zoom, /WHERE c\.status='ACTIVE'.*z\.lesson_date>=\?/s);
  assert.match(page, /\{removed && <StatusPill value="ARCHIVED" \/>\}/, "Classes card marks an archived Class; an active Class needs no badge");
});

test("an early accepted lesson expands the timetable without changing normal defaults", () => {
  assert.deepEqual(timetableVisibleRange([]), { start: 360, end: 1440 });
  const range = timetableVisibleRange([{ startTime: "01:11", endTime: "02:41" }]);
  assert.deepEqual(range, { start: 60, end: 1440 });
  const geometry = timetableIntervalPixels("01:11", "02:41", range.start, range.end, 2024);
  assert.ok(geometry.offset > 0);
  assert.ok(geometry.span > 100);
});

test("Live Attendance has stable identity context and a safe Class fallback", () => {
  const live = page.match(/function LiveSession[\s\S]*?function HistoryDetail/)?.[0] ?? "";
  assert.match(live, /session\.class_name \|\| "Class"/);
  assert.match(live, /formatLessonDate\(session\.lesson_date\)/);
  assert.match(live, /session\.start_time/);
  assert.doesNotMatch(live, /String\(session\.class_name\) · Live Attendance/);
});
