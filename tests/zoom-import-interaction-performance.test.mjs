import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { mapWithConcurrency } from "../lib/bounded-concurrency.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Zoom import editors render inside the selected meeting card and support switching and cancel", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /\{editor\(meeting\)\}/);
  assert.ok(ui.indexOf("{editor(meeting)}") < ui.indexOf("</article>"));
  assert.match(ui, /String\(selected\.meetingId\) !== String\(meeting\.meetingId\)/);
  assert.match(ui, /function cancel\(\)/);
  assert.match(ui, /setSelected\(null\); setMode\(null\)/);
  assert.match(ui, /editorFocusRef\.current\?\.focus\(\)/);
});

test("create and link editors expose required fields and visible mutation states", async () => {
  const ui = await read("components/zoom-import.tsx");
  for (const label of ["Class name", "Subject", "Teacher", "Start date", "Weekly day", "Start time", "End time", "Platform", "Create and link", "Confirm link", "Saving…"]) assert.match(ui, new RegExp(label));
  assert.match(ui, /disabled=\{busy \|\| !confirmValid\}/);
  assert.match(ui, /if \(!selected \|\| !mode \|\| busy \|\| !confirmValid\) return/);
  assert.match(ui, /setEditorError\(message\)/);
  assert.match(ui, /Your entries have been kept; you can retry/);
  assert.match(ui, /markMeeting\(selected, "LINKED"/);
  assert.doesNotMatch(ui, /await Promise\.all\(\[load\(\), onChanged\(\)\]\)/);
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
  assert.match(route, /getZoomMeeting\(token, Number\(listedMeeting\.id\)\)/);
  assert.match(route, /catch \(error\)[\s\S]*logGetFailure\("get_zoom_meeting_details"[\s\S]*return \{ host, meeting: listedMeeting \}/);
});

test("Zoom import remains on-demand and unrelated views do not load providers", async () => {
  const [page, importUi, appRoute] = await Promise.all([read("app/page.tsx"), read("components/zoom-import.tsx"), read("app/api/app/route.ts")]);
  assert.match(importUi, /onClick=\{\(\) => \{ setOpen\(true\); void load\(\); \}\}/);
  assert.doesNotMatch(page, /api\/zoom-import/);
  assert.doesNotMatch(appRoute.slice(appRoute.indexOf("export async function GET"), appRoute.indexOf("export async function POST")), /getZoomAccessToken|listZoomUsers|listZoomMeetings|getZoomMeeting/);
  assert.match(page, /view !== "settings"/);
});
