import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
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
  const [page, importUi, appRoute] = await Promise.all([homePageSource(), read("components/zoom-import.tsx"), appRouteSource()]);
  assert.match(importUi, /onClick=\{\(\) => \{ setOpen\(true\); void load\(\); \}\}/);
  assert.doesNotMatch(page, /api\/zoom-import/);
  assert.doesNotMatch(appRoute.slice(appRoute.indexOf("export async function GET"), appRoute.indexOf("export async function POST")), /getZoomAccessToken|listZoomUsers|listZoomMeetings|getZoomMeeting/);
  assert.match(page, /view !== "settings"/);
});

test("Import shares detail reads per account and request, retaining ordered rows and safe fallbacks", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  const loader = route.slice(route.indexOf("async function loadProviderAccount"), route.indexOf("// Temporary fixture-only GET diagnostic"));
  const calls = [], failures = [], summaries = [];
  const row = (id, extra = {}) => ({ id, host_id: "host", type: 8, ...extra });
  const deps = {
    mapWithConcurrency, ZOOM_REQUEST_CONCURRENCY: 5,
    env: { ENVIRONMENT: "staging" }, console: { info: (_, data) => summaries.push(data) },
    getZoomAccessToken: async key => key,
    resolveZoomMeetingHost: async () => ({ host: { id: "host", display_name: "Teacher" } }),
    listZoomMeetings: async (_, token, host, page) => ({ data: page
      ? { meetings: [row(13, { recurring_meeting_id: "7" }), row(14, { parent_meeting_id: 8 }), row(9), row(10), row(7)] }
      : { meetings: [row(7), row(12, { parent_meeting_id: 7 }), row(8), row(2, { type: 2 })], nextPageToken: "next" } }),
    getZoomMeeting: async (key, token, id) => {
      calls.push([key, id]);
      await new Promise(resolve => setImmediate(resolve));
      if (id === 8) throw new Error("provider unavailable");
      if (id === 9) return { data: row(id, { host_id: "wrong" }) };
      if (id === 10) return { data: row(99) };
      return { data: row(id, { occurrences: [key, "second"] }) };
    },
    logRecurrenceShape() {}, logGetFailure: stage => failures.push(stage),
    normalizeZoomMeeting: meeting => meeting,
  };
  const load = new Function(...Object.keys(deps), stripTypeScriptTypes(loader) + "\nreturn loadProviderAccount;")(...Object.values(deps));
  for (const key of ["A", "B", "A"]) {
    const result = await load(key);
    assert.deepEqual(result.map(m => m.id), [7, 7, 8, 2, 7, 14, 7]);
    for (const m of result.filter(m => m.id === 7)) assert.deepEqual(m.occurrences, [key, "second"]);
    assert.deepEqual(calls.splice(0), [7, 8, 9, 10].map(id => [key, id]));
    assert.deepEqual(failures.splice(0), ["get_zoom_meeting_details"]);
    const summary = summaries.shift();
    assert.equal(summary.eligibleRows, 8);
    assert.equal(summary.detailRequests, 4);
    assert.equal(summary.avoidedRequests, 4);
  }
});

test("Import excludes legacy credentials before OAuth and records failed and successful account timings", async () => {
  const route = await read("app/api/zoom-import/route.ts");
  const registry = await import("../lib/zoom-provider-accounts.mjs");
  const calls = [], logs = [];
  const deps = {
    ...registry, mapWithConcurrency, ZOOM_REQUEST_CONCURRENCY: 5,
    env: { ENVIRONMENT: "staging" }, console: { info: (event, data) => logs.push({event, data}) },
    importUser: async () => ({ role: "MAIN_ADMIN", actorRole: "MAIN_ADMIN" }),
    getDb: () => ({ prepare() { return { bind() { return this; }, all: async () => ({ results: [] }) }; } }),
    zoomImportOwnershipSelect: "select", groupZoomImportCandidates: rows => rows,
    getZoomAccessToken: async key => {
      calls.push(key);
      if (key === "ZOOM_ACCOUNT_2") await new Promise(resolve => setTimeout(resolve, 200));
      if (key === "ZOOM_ACCOUNT_3") throw new Error("private error");
      return "private token";
    },
    resolveZoomMeetingHost: async () => ({ host: { id: "private host" } }),
    listZoomMeetings: async () => ({ data: { meetings: [] } }),
  };
  const source = [
    route.slice(route.indexOf("const clean ="), route.indexOf("const safeError")),
    route.slice(route.indexOf("async function loadProviderAccount"), route.indexOf("// Temporary fixture-only GET diagnostic")),
    route.slice(route.indexOf("export async function GET")).replaceAll("export async", "async"),
  ].join("\n");
  const api = new Function(...Object.keys(deps), stripTypeScriptTypes(source) + "\nreturn {GET, POST};")(...Object.values(deps));
  const url = "https://example.test/api/zoom-import";
  const result = await (await api.GET(new Request(url))).json();
  assert.deepEqual(calls, ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_4", "ZOOM_ACCOUNT_3"]);
  assert.deepEqual(result.accounts.map(a => a.providerAccountKey), calls);
  assert.equal(result.partial, true);
  const summaries = logs.filter(x => x.event === "zoom_import_detail_summary").map(x => x.data);
  assert.equal(summaries.length, 3);
  assert.equal(summaries.find(a => a.providerAccountKey === "ZOOM_ACCOUNT_3").failedStage, "token");
  for (const a of summaries) {
    assert.equal(a.totalMs, a.tokenMs + a.hostMs + a.listMs + a.detailMs + a.normalizationMs);
  }
  assert.ok(logs.some(x => x.event === "zoom_import_request_summary" && x.data.databaseMs >= 0));
  assert.doesNotMatch(JSON.stringify(logs), /private/);
  const res = await api.POST(new Request(url, { method: "POST", body: JSON.stringify({
    providerAccountKey: "ZOOM_ACCOUNT_2", action: "ignore", hostId: "host", meetingId: "123",
  }) }));
  assert.equal(res.status, 400);
  const app = await appRouteSource();
  const guard = app.slice(app.indexOf("if (importSource && (!importedSlot"), app.indexOf("const usesImportedMeeting"));
  const validate = new Function("ZOOM_PROVIDER_ACCOUNTS", "importedProviderAccountKey",
    "const importSource = {}, importedSlot = {}, importedMeetingId = '123';" + guard);
  assert.throws(() => validate(registry.ZOOM_PROVIDER_ACCOUNTS, "ZOOM_ACCOUNT_2"), e => e.status === 400);
  validate(registry.ZOOM_PROVIDER_ACCOUNTS, "ZOOM_ACCOUNT_4");
});
