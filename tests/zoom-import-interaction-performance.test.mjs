import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { mapWithConcurrency } from "../lib/bounded-concurrency.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Import review opens the normal Create Class workflow without an import-specific editor", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /reviewClasses\(meetings\)/);
  assert.match(ui, /Create BrightPath Class/);
  assert.match(ui, /Review \{selectedMeetings\.length\}/);
  assert.doesNotMatch(ui, /Link existing Class|Confirm link|BrightPath Zoom Class|async function importCandidate/);
});

test("associated provider series opens exact Class Detail", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /Already used by BrightPath/);
  assert.match(ui, /openClass\(String\(meeting\.classId\)\)/);
  assert.match(ui, /Open Class Detail/);
  assert.doesNotMatch(ui, /Unlink/);
});

test("bounded mapper preserves order and never exceeds its provider request limit", async () => {
  let active = 0, peak = 0;
  const result = await mapWithConcurrency(Array.from({ length: 17 }, (_, index) => index), 5, async (value) => {
    active += 1; peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active -= 1;
    return value * 2;
  });
  assert.equal(peak, 5);
  assert.deepEqual(result, Array.from({ length: 17 }, (_, index) => index * 2));
});

test("recurring detail hydration is bounded and an individual failure falls back safely", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  assert.match(route, /ZOOM_REQUEST_CONCURRENCY = 5/);
  assert.match(route, /mapWithConcurrency\(listedEntries, ZOOM_REQUEST_CONCURRENCY/);
  assert.match(route, /getZoomMeeting\(providerAccountKey, token, Number\(parentMeetingId\)\)/);
  assert.match(route, /catch \(error\)[\s\S]*logGetFailure\("get_zoom_meeting_details"[\s\S]*return \{ host, meeting: listedMeeting \}/);
});

test("Zoom import remains on-demand and unrelated views do not load providers", async () => {
  const [page, importUi, appRoute] = await Promise.all([read("app/page.tsx"), read("components/zoom-import.tsx"), read("app/api/app/route.ts")]);
  assert.match(importUi, /onClick=\{\(\) => \{ setOpen\(true\); void load\(\); \}\}/);
  assert.doesNotMatch(page, /api\/zoom-import/);
  assert.doesNotMatch(appRoute.slice(appRoute.indexOf("export async function GET"), appRoute.indexOf("export async function POST")), /getZoomAccessToken|listZoomUsers|listZoomMeetings|getZoomMeeting/);
  assert.match(page, /view !== "settings"/);
});
