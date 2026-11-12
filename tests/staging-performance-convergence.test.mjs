import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isRetiredScheduleOccurrence } from "../lib/class-detail-lessons.mjs";

test("future schedule-change retirements leave the operational Class Detail without hiding audit cases", () => {
  const today = "2026-10-06";
  assert.equal(isRetiredScheduleOccurrence({ type: "REGULAR", attendance_state: "CANCELLED", reason: "Class schedule changed", lesson_date: "2026-10-13" }, today), true);
  assert.equal(isRetiredScheduleOccurrence({ type: "REGULAR", attendance_state: "CANCELLED", reason: "Teacher cancelled lesson", lesson_date: "2026-10-13" }, today), false);
  assert.equal(isRetiredScheduleOccurrence({ type: "EXTRA", attendance_state: "CANCELLED", reason: "Class schedule changed", lesson_date: "2026-10-13" }, today), false);
  assert.equal(isRetiredScheduleOccurrence({ type: "REGULAR", attendance_state: "CANCELLED", reason: "Class schedule changed", lesson_date: "2026-10-05" }, today), false);
});

test("Zoom Schedule polling cannot supersede an active load and stalled reads expose retry", async () => {
  const source = await readFile(new URL("../components/zoom-schedule.tsx", import.meta.url), "utf8");
  assert.match(source, /if\(!afterMutation&&active\?\.week===weekStart&&active\.version===loadVersion\.current\)return active\.promise/);
  assert.match(source, /SCHEDULE_LOAD_LIMIT_MS = 20_000/);
  assert.match(source, /Zoom Schedule took too long to load\. Retry the schedule\./);
  assert.match(source, /"Retry schedule"/);
});

test("authoritative app loads discard older overlapping responses", async () => {
  const source = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
  assert.match(source, /const sequence = \+\+loadSequence\.current/);
  assert.match(source, /sequence !== loadSequence\.current/);
  assert.match(source, /setSelectedClass\(\(current\)[\s\S]*?result\.classes/);
});

test("authoritative refresh reports real phases and parallelizes independent V2 relationship reads", async () => {
  const source = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
  assert.match(source, /\[accessibleSlots, accessibleClassTeachers, accessibleSlotTeachers, accessibleSlotProviderMappings, accessibleLegacyZoomMappings, teacherZoomAccess, substituteDuties, calendarLinks, calendarConnections\] = await Promise\.all/);
  assert.match(source, /"Server-Timing": `base;dur=\$\{Math\.round/);
  assert.match(source, /relationships;dur=/);
  assert.match(source, /projection;dur=/);
});
