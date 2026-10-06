import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { strictZoomOverlap, withZoomAccountLabel, zoomAccountAvailability } from "../lib/zoom-account-occupancy.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const interval = { date: "2026-10-03", start: "19:00", end: "20:00" };
const item = (account, overrides = {}) => ({ provider_account_key: account, lesson_date: interval.date, start_time: "19:00", end_time: "21:00", status: "ACTIVE", ...overrides });

test("two-account schedule calculates 0/2, 1/2 and FULL independently", () => {
  assert.deepEqual(zoomAccountAvailability([], interval), { states: [{ key: "ZOOM_ACCOUNT_1", label: "Zoom Account 1", busy: false, conflicts: [] }, { key: "ZOOM_ACCOUNT_2", label: "Zoom Account 2", busy: false, conflicts: [] }], occupied: 0, available: 2, full: false, capacity: 2 });
  const one = zoomAccountAvailability([item("ZOOM_ACCOUNT_1")], interval);
  assert.equal(one.occupied, 1); assert.equal(one.available, 1); assert.equal(one.states[0].busy, true); assert.equal(one.states[1].busy, false);
  const full = zoomAccountAvailability([item("ZOOM_ACCOUNT_1"), item("ZOOM_ACCOUNT_2")], interval);
  assert.equal(full.occupied, 2); assert.equal(full.available, 0); assert.equal(full.full, true);
});

test("booked Extra and Replacement occupy only their explicit account", () => {
  const availability = zoomAccountAvailability([item("ZOOM_ACCOUNT_1", { type: "EXTRA", status: "BOOKED" }), item("ZOOM_ACCOUNT_2", { type: "REPLACEMENT", status: "BOOKED" })], interval);
  assert.equal(availability.states[0].conflicts.length, 1);
  assert.equal(availability.states[1].conflicts.length, 1);
});

test("cancelled, replaced, pending and unassigned rows never create definite account occupancy", () => {
  const rows = [item("ZOOM_ACCOUNT_1", { status: "CANCELLED" }), item("ZOOM_ACCOUNT_2", { status: "REPLACED" }), item("ZOOM_ACCOUNT_1", { status: "PENDING" }), item(null, { status: "BOOKED" })];
  assert.equal(zoomAccountAvailability(rows, interval).occupied, 0);
  assert.equal(withZoomAccountLabel(rows[3]).provider_account_label, "Account not assigned");
});

test("strict interval overlap allows back-to-back lessons", () => {
  assert.equal(strictZoomOverlap("09:00", "10:00", "10:00", "11:00"), false);
  assert.equal(strictZoomOverlap("09:00", "10:30", "10:00", "11:00"), true);
});

test("schedule payload derives Regular identity from mapping and one-off identity from booked resource", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /COALESCE\(pm\.provider_account_key,m\.provider_account_key\)/);
  assert.match(route, /CASE WHEN li\.type='REGULAR' THEN COALESCE\(pm\.provider_account_key,m\.provider_account_key\) ELSE booking\.provider_account_key END/);
  assert.match(route, /booking\.approved_lesson_id=li\.id AND booking\.status='BOOKED'/);
  assert.match(route, /items: items\.map\(withZoomAccountLabel\)/);
  const scheduleRead = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
  assert.doesNotMatch(scheduleRead, /getZoomMeeting|getZoomAccessToken|createZoomMeeting/);
});

test("combined weekly UI preserves orientation, guards and safe account labels", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /grid-cols-\[68px_repeat\(7/);
  assert.match(ui, /sticky top-0 z-30/);
  assert.match(ui, /data-schedule-scroll-viewport/);
  assert.match(ui, /loadVersion/); assert.match(ui, /mutationInFlight/);
  assert.match(ui, /Zoom Account 1|provider_account_label/);
  assert.doesNotMatch(ui, /Zoom availability/); assert.match(ui, /Zoom Account<Select/);
  assert.doesNotMatch(ui, /ZOOM_CLIENT_SECRET|ZOOM_ACCOUNT_ID|access_token/);
});
