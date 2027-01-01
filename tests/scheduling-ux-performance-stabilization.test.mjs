import { homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("empty-slot booking defaults to the board account and uses one compact account control", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /openSlot\(date, hour \* 60, boardAccount\)/);
  assert.match(ui, /providerAccountKey: isZoomProviderAccountSelectable\(providerAccountKey\) \? providerAccountKey : "", notes: "" \}\)\);/);
  assert.match(ui, /Zoom Account<Select value=\{form\.providerAccountKey\}/);
  assert.doesNotMatch(ui, /Zoom availability|accounts available|Selected Zoom account|occupied<\/p>/);
  assert.match(ui, /is unavailable at this time\. Choose another account/);
});

test("account identity renders without waiting for a schedule request and switching remains local", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /\?\? ZOOM_PROVIDER_ACCOUNTS/);
  assert.match(ui, /onClick=\{\(\) => setBoardAccount\(key\)\}/);
  assert.equal((ui.match(/loadSchedule\(`\/api\/zoom-schedule\?weekStart=/g) ?? []).length, 1);
  assert.doesNotMatch(ui, /setWeekStart[^\n]+setBoardAccount|setBoardAccount[^\n]+setWeekStart/);
});

test("schedule reads parallelize independent database metadata and remain provider-read-free", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  const scheduleRows = route.slice(route.indexOf("async function scheduleRows"), route.indexOf("async function replacementSourceRows"));
  assert.match(scheduleRows, /\[classes, lessons, bookings, teachers, classTeachers\] = await Promise\.all/);
  const get = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
  assert.doesNotMatch(get, /getZoomMeeting|listZoomMeetings|getZoomAccessToken|createZoomMeeting|api\.zoom\.us/i);
});

test("time axis reserves a single-line desktop label column without changing geometry", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /grid-cols-\[68px_repeat\(7,minmax\(0,1fr\)\)\]/);
  assert.match(ui, /whitespace-nowrap/);
  assert.match(ui, /displayTime\(`\$\{String\(hour % 24\)/);
  assert.match(ui, /zoomScheduleGeometry\(start, end\)/);
});

test("Teacher Create defaults self in the team and first schedule while admin stays unassigned", async () => {
  const page = await homePageSource();
  assert.match(page, /data\.user\.role === "TEACHER" && data\.user\.teacherId \? \[data\.user\.teacherId\] : \[\]/);
  assert.match(page, /teacherIds: defaultTeacherIds/);
  assert.match(page, /lockedTeacherId=\{data\.user\.role === "TEACHER" \? data\.user\.teacherId : null\}/);
  assert.match(page, /placeholder="\+ Add Teacher"/);
  assert.match(page, /preferredTeacherId && team\.includes\(preferredTeacherId\)/);
});

test("server retains account conflict validation and admin approval account choice", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /accountConflicts\(\[\.\.\.schedule\.items,\.\.\.schedule\.providerReservations\]/);
  assert.match(route, /is unavailable at this time/);
  assert.match(route, /body\.providerAccountKey \?\? booking\.provider_account_key/);
});
