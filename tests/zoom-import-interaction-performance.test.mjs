import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { mapWithConcurrency } from "../lib/bounded-concurrency.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Zoom import cards open the shared Create Class editor instead of an inline editor", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /Create BrightPath Class/);
  assert.match(ui, /forwardZoomImportReview\(meetings/);
  assert.doesNotMatch(ui, /function editor|Link existing Class|Confirm link/);
});

test("multiple selections enter review-before-save and never background-create Classes", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /Review \{checked\.length\}/);
  assert.match(ui, /Each Class will be reviewed and saved separately/);
  assert.doesNotMatch(ui, /method: "POST"|async function importCandidate|bulkImport/);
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
  const [page, importUi, appRoute] = await Promise.all([read("components/workspace/brightpath-workspace.tsx"), read("components/zoom-import.tsx"), read("app/api/app/route.ts")]);
  assert.match(importUi, /onClick=\{\(\) => \{ setOpen\(true\); void load\(\); \}\}/);
  assert.doesNotMatch(page, /api\/zoom-import/);
  assert.doesNotMatch(appRoute.slice(appRoute.indexOf("export async function GET"), appRoute.indexOf("export async function POST")), /getZoomAccessToken|listZoomUsers|listZoomMeetings|getZoomMeeting/);
  assert.match(page, /view !== "settings"/);
});
