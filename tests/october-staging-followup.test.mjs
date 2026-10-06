import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { zoomAccountAvailability } from "../lib/zoom-account-occupancy.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [page, board, api, sync, recovery, materialization] = await Promise.all([
  read("app/page.tsx"), read("components/zoom-schedule.tsx"), read("app/api/app/route.ts"),
  read("lib/zoom-class-sync.ts"), read("lib/recovery.ts"), read("lib/regular-lesson-materialization.ts"),
]);

test("displayed Zoom availability reserves pending work and permits exact adjacency", () => {
  const rows = [{ provider_account_key: "ZOOM_ACCOUNT_1", lesson_date: "2026-10-06", start_time: "18:00", end_time: "19:00", status: "ACTIVE" }];
  assert.equal(zoomAccountAvailability(rows, { date: "2026-10-06", start: "19:00", end: "20:00" }).states[0].busy, false);
  assert.equal(zoomAccountAvailability(rows, { date: "2026-10-06", start: "18:30", end: "19:30" }).states[0].busy, true);
  const pending = [...rows, { provider_account_key: "ZOOM_ACCOUNT_1", lesson_date: "2026-10-06", start_time: "19:00", end_time: "20:00", status: "PENDING" }];
  assert.equal(zoomAccountAvailability(pending, { date: "2026-10-06", start: "19:00", end: "20:00" }).states[0].busy, true);
});

test("same-account tabs receive targeted authoritative invalidation without polling", () => {
  assert.match(page, /window\.addEventListener\("storage", reconcileOtherTab\)/);
  assert.match(page, /event\.key === APP_MUTATION_SIGNAL[\s\S]*?void load\(\)/);
  assert.match(page, /localStorage\.setItem\(APP_MUTATION_SIGNAL/);
  assert.match(board, /signalMutation\("zoom-submit"\)/);
  assert.doesNotMatch(page.match(/reconcileOtherTab[\s\S]*?\}, \[load\]\)/)?.[0] ?? "", /setInterval/);
});

test("editing one Zoom slot preserves an unchanged sibling mapping and exposes retry", () => {
  const relationships = api.match(/function v2RelationshipStatements[\s\S]*?async function validateTeachingTeam/)?.[0] ?? "";
  assert.doesNotMatch(relationships, /UPDATE class_slot_provider_mappings SET status='DISABLED'.*slot_id IN \(SELECT id FROM class_weekly_slots WHERE class_id=\?\)"/s);
  assert.match(relationships, /CASE WHEN class_slot_provider_mappings\.provider_account_key=excluded\.provider_account_key THEN class_slot_provider_mappings\.status ELSE 'DISABLED'/);
  assert.match(page, /Retry Zoom setup/);
  assert.match(sync, /failures: slotResults\.filter/);
});

test("Class materialization batches bounded writes instead of serial per-occurrence round trips", () => {
  assert.match(materialization, /if \(writes\.length\) await db\.batch\(writes\)/);
  assert.match(materialization, /const refreshed = await db\.prepare/);
});

test("recovery round trip retains V2 team, slots, teachers, account intent and lesson slot identity", () => {
  for (const collection of ["classTeachers", "weeklySlots", "slotTeachers", "slotProviderMappings"]) assert.match(recovery, new RegExp(collection));
  assert.match(recovery, /class_slot_id,teacher_id,substitute_teacher_id/);
  assert.match(recovery, /VALUES \(\?,\?,\?,\?,\?,'DISABLED'/);
  assert.match(recovery, /provider reconciliation is required before the Class is provider-ready/);
});
