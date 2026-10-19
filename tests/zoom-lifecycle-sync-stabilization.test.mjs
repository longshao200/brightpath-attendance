import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { intervalsOverlap } from "../lib/zoom-scheduling.mjs";
import { strictZoomOverlap, zoomAccountAvailability } from "../lib/zoom-account-occupancy.mjs";

const sync = fs.readFileSync("lib/zoom-class-sync.ts", "utf8");
const lifecycle = fs.readFileSync("lib/zoom-class-lifecycle.mjs", "utf8");
const route = fs.readFileSync("app/api/app/route.ts", "utf8");
const zoomRoute = fs.readFileSync("app/api/zoom-schedule/route.ts", "utf8");
const schedule = fs.readFileSync("components/zoom-schedule.tsx", "utf8");
const archive = route.slice(route.indexOf('case "remove_class"'), route.indexOf('case "restore_class"'));
const restore = route.slice(route.indexOf('case "restore_class"'), route.indexOf('case "permanent_delete_class"'));

test("half-open boundaries are shared by Extra, Replacement and approval capacity", () => {
  for (const overlap of [intervalsOverlap, strictZoomOverlap]) {
    assert.equal(overlap("06:00", "07:00", "07:00", "08:00"), false);
    assert.equal(overlap("06:00", "07:00", "05:00", "06:00"), false);
    assert.equal(overlap("06:00", "07:00", "06:30", "07:30"), true);
    assert.equal(overlap("06:00", "07:00", "06:00", "07:00"), true);
    assert.equal(overlap("06:00", "07:00", "05:30", "06:30"), true);
  }
  const existing = [{ provider_account_key: "ZOOM_ACCOUNT_1", lesson_date: "2026-10-06", start_time: "06:00", end_time: "07:00", status: "ACTIVE" }];
  assert.equal(zoomAccountAvailability(existing, { date: "2026-10-06", start: "07:00", end: "08:00" }).states[0].busy, false);
  assert.equal(zoomAccountAvailability(existing, { date: "2026-10-06", start: "06:30", end: "07:30" }).states[0].busy, true);
  assert.match(zoomRoute, /accountConflicts\(\[\.\.\.schedule\.items,\.\.\.schedule\.providerReservations\]/);
});

test("Archive processes every mapping concurrently, preserves evidence and reports partial failure", () => {
  assert.match(sync, /removeOwnedZoomMappings\(\{/);
  assert.match(lifecycle, /mappings\.filter\(\(row\) => row\.disposition === "LINKED"/);
  assert.match(lifecycle, /Promise\.all\(Array\.from/);
  assert.match(sync, /reconciliation_state='PROVIDER_MISSING'/);
  const cleanup = sync.slice(sync.indexOf("export async function removeZoomClassMeeting"), sync.indexOf("async function occurrenceMapping"));
  assert.doesNotMatch(sync.slice(sync.indexOf("async function mappings"), sync.indexOf("async function activeClass")), /LIMIT 1/);
  assert.match(cleanup, /removeFutureZoomOccurrences/);
  assert.ok(archive.indexOf("removeZoomClassMeeting") < archive.indexOf("UPDATE classes SET status='ARCHIVED'"));
  assert.match(archive, /ZOOM_ARCHIVE_INCOMPLETE/);
});

test("Restore verifies all V2 slots and preserves per-slot provider identity", () => {
  assert.match(restore, /hasZoomSlots[\s\S]*verifyZoomClassRestore/);
  assert.match(sync, /Promise\.all\(desired\.results\.map/);
  assert.match(sync, /class_slot_id=\?/);
  assert.match(sync, /reconciliation_state === "PROVIDER_MISSING"/);
});

test("Regular occurrence cancellation and restore are slot-qualified and provider-truthful", () => {
  assert.match(route, /class_slot_id, type, status, lesson_date, start_time/);
  assert.match(route, /ZOOM_OCCURRENCE_CANCEL_FAILED/);
  assert.match(route, /restoreZoomClassOccurrence[\s\S]*ZOOM_OCCURRENCE_RESTORE_FAILED/);
  assert.match(sync, /deleteZoomMeetingOccurrence/);
  assert.match(sync, /createFreshZoomRestoreMeeting/);
  const singleRestore = sync.slice(sync.indexOf("export async function restoreZoomClassOccurrence"));
  assert.doesNotMatch(singleRestore, /updateZoomMeeting|createZoomMeeting|providerInput/);
});

test("Zoom Schedule polls only its targeted endpoint while visible and refreshes on focus", () => {
  assert.match(schedule, /window\.setInterval\(refreshVisibleSchedule, 5000\)/);
  assert.match(schedule, /document\.visibilityState === "visible"/);
  assert.match(schedule, /subscribeTeacherUpdates/);
  assert.match(schedule, /!liveUpdatesConnected\.current/);
  assert.match(schedule, /loadSchedule\(`\/api\/zoom-schedule\?weekStart=/);
  assert.match(schedule, /if\(!afterMutation&&active\?\.week===weekStart&&active\.version===loadVersion\.current\)return active\.promise/);
  assert.doesNotMatch(schedule, /setInterval[\s\S]{0,300}\/api\/app/);
  assert.ok((schedule.match(/await load\(/g) ?? []).length >= 4);
});
