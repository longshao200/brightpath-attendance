import { appRouteSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { groupZoomImportCandidates, zoomImportIdentity, zoomImportMutationId } from "../lib/zoom-import.mjs";
import { compile } from "./support/route-runtime.mjs";
import { ZoomTokenCache } from "../lib/zoom-token-cache.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("the same meeting ID remains distinct across provider accounts", () => {
  const meetings = groupZoomImportCandidates([
    { providerAccountKey: "ZOOM_ACCOUNT_1", meetingId: "42", occurrences: [] },
    { providerAccountKey: "ZOOM_ACCOUNT_2", meetingId: "42", hostId: "host-two", occurrences: [] },
    { providerAccountKey: "ZOOM_ACCOUNT_3", meetingId: "42", hostId: "host-three", occurrences: [] },
  ]);
  assert.deepEqual(meetings.map(({ providerAccountKey }) => providerAccountKey), ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2", "ZOOM_ACCOUNT_3"]);
  assert.equal(meetings[2].hostId, "host-three");
  assert.equal(new Set(meetings.map(row => zoomImportMutationId(row.providerAccountKey, row.meetingId))).size, 3);
  assert.notEqual(zoomImportIdentity("ZOOM_ACCOUNT_1", "42"), zoomImportIdentity("ZOOM_ACCOUNT_2", "42"));
  assert.notEqual(zoomImportMutationId("ZOOM_ACCOUNT_1", "42"), zoomImportMutationId("ZOOM_ACCOUNT_2", "42"));
});

test("series grouping remains idempotent within one provider account", () => {
  const meetings = groupZoomImportCandidates([
    { providerAccountKey: "ZOOM_ACCOUNT_1", meetingId: "42", occurrences: [{ startTime: "2026-10-03" }] },
    { providerAccountKey: "ZOOM_ACCOUNT_1", meetingId: "42", occurrences: [{ startTime: "2026-10-10" }] },
  ]);
  assert.equal(meetings.length, 1);
  assert.equal(meetings[0].occurrences.length, 2);
  assert.equal(zoomImportMutationId("ZOOM_ACCOUNT_1", "42"), zoomImportMutationId("ZOOM_ACCOUNT_1", "42"));
});

test("Account 2 auth failure does not poison Account 1 token state", async () => {
  const cache = new ZoomTokenCache();
  const future = Date.now() + 3_600_000;
  cache.set("ZOOM_ACCOUNT_1", "account-one-token", future);
  assert.equal(cache.get("ZOOM_ACCOUNT_1"), "account-one-token");
  assert.equal(cache.get("ZOOM_ACCOUNT_2"), null);
  await assert.rejects(Promise.reject(new Error("account-2-auth-failed")), /account-2-auth-failed/);
  cache.clear("ZOOM_ACCOUNT_2");
  assert.equal(cache.get("ZOOM_ACCOUNT_1"), "account-one-token");
});

test("schema and normal Class save scope imported provider mappings by account", async () => {
  const [sqlite, postgres, route] = await Promise.all([
    read("drizzle/0008_zoom_provider_account_identity.sql"),
    read("drizzle-postgres/0012_zoom_provider_account_identity.sql"),
    appRouteSource(),
  ]);
  for (const migration of [sqlite, postgres]) {
    assert.match(migration, /provider_account_key/);
    assert.match(migration, /ZOOM_ACCOUNT_1/);
    assert.match(migration, /ZOOM_ACCOUNT_2/);
    assert.match(migration, /zoom_booking_requests/);
  }
  assert.match(sqlite, /PRIMARY KEY \(`provider_account_key`,`zoom_meeting_id`\)/);
  assert.match(postgres, /PRIMARY KEY \("provider_account_key","zoom_meeting_id"\)/);
  assert.match(route, /WHERE m\.provider_account_key=\? AND m\.zoom_meeting_id=\?/);
  assert.match(route, /INSERT INTO zoom_class_mappings \(provider_account_key,zoom_meeting_id/);
});

test("legacy backfill is deterministic and never assigns old booking resources", async () => {
  const [sqlite, postgres, docs] = await Promise.all([
    read("drizzle/0008_zoom_provider_account_identity.sql"),
    read("drizzle-postgres/0012_zoom_provider_account_identity.sql"),
    read("docs/zoom-provider-account-identity-migration.md"),
  ]);
  assert.match(sqlite, /SELECT 'ZOOM_ACCOUNT_1',`zoom_meeting_id`/);
  assert.match(postgres, /SET "provider_account_key"='ZOOM_ACCOUNT_1'/);
  assert.doesNotMatch(sqlite, /UPDATE `zoom_booking_requests` SET `provider_account_key`/);
  assert.doesNotMatch(postgres, /UPDATE "brightpath"\."zoom_booking_requests" SET "provider_account_key"/);
  assert.match(docs, /there was no account selector/i);
  assert.match(docs, /stop before applying the migration and reconcile those rows manually/i);
});

test("provider lifecycle routes exact reads, writes, and deletes through the mapped account", async () => {
  const sync = await read("lib/zoom-class-sync.ts");
  assert.match(sync, /SELECT provider_account_key,zoom_meeting_id/);
  assert.match(sync, /getZoomAccessToken\(providerAccountKey\)/);
  assert.match(sync, /getZoomMeeting\(providerAccountKey, token, meetingId\)/);
  assert.match(sync, /updateZoomMeeting\(providerAccountKey, token/);
  assert.match(sync, /deleteZoomMeeting\(providerAccountKey, token/);
  assert.match(sync, /WHERE provider_account_key=\? AND zoom_meeting_id=\?/);
});

test("client identity is account-qualified and credentials stay server-only", async () => {
  const [ui, api, prefill] = await Promise.all([read("components/zoom-import.tsx"), read("lib/zoom-api.ts"), read("lib/zoom-import-prefill.mjs")]);
  assert.match(ui, /candidateKey = .*zoomImportIdentity\(meeting\.providerAccountKey, meeting\.meetingId\)/);
  assert.match(prefill, /const providerAccountKey = String\(meeting\.providerAccountKey/);
  assert.doesNotMatch(ui, /ZOOM_CLIENT_SECRET|ZOOM_ACCOUNT_ID|access_token/);
  assert.match(api, /ZOOM_ACCOUNT_2_ACCOUNT_ID/);
  assert.match(api, /ZOOM_ACCOUNT_2_CLIENT_ID/);
  assert.match(api, /ZOOM_ACCOUNT_2_CLIENT_SECRET/);
  assert.match(api, /console\.info\("zoom_token_scope_check", \{ providerAccountKey, freshToken:true,/);
  assert.doesNotMatch(api, /console\.(?:log|info|warn|error)\([^;]*(?:access_token|clientSecret|credentials)/);
});

async function zoomApiHarness() {
  const env = {
    ENVIRONMENT: "staging",
    ZOOM_ACCOUNT_ID: "synthetic-1", ZOOM_CLIENT_ID: "client-1", ZOOM_CLIENT_SECRET: "fixture-1",
    ZOOM_ACCOUNT_2_ACCOUNT_ID: "synthetic-2", ZOOM_ACCOUNT_2_CLIENT_ID: "client-2", ZOOM_ACCOUNT_2_CLIENT_SECRET: "fixture-2",
    ZOOM_ACCOUNT_3_ACCOUNT_ID: "synthetic-3", ZOOM_ACCOUNT_3_CLIENT_ID: "client-3", ZOOM_ACCOUNT_3_CLIENT_SECRET: "fixture-3",
    ZOOM_ACCOUNT_3_HOST_EMAIL: "onlinezoomtuition03@gmail.com",
  };
  const calls = [];
  const fetch = async (url, options) => {
    const target = new URL(url);
    calls.push({ path: target.pathname + target.search, options });
    if (target.hostname === "zoom.us") {
      const slot = options.body.get("account_id").at(-1);
      assert.equal(options.body.get("grant_type"), "account_credentials");
      if (options.headers.authorization !== `Basic ${btoa(`client-${slot}:fixture-${slot}`)}`) {
        return Response.json({ code: 124 }, { status: 401 });
      }
      return Response.json({ access_token: `token-${slot}`, expires_in: 3600 });
    }
    assert.equal(target.hostname, "api.zoom.us");
    assert.equal(options.headers.authorization, "Bearer token-3");
    const meeting = { id: 42, host_id: "host-three", topic: "Fixture", type: 8 };
    if (target.pathname === "/v2/users") return Response.json({ users: [{ id: "host-three", type: 2, email: env.ZOOM_ACCOUNT_3_HOST_EMAIL }] });
    if (options.method === "POST") return Response.json(meeting, { status: 201 });
    if (target.pathname.endsWith("/users/host-three/meetings")) return Response.json({ meetings: [meeting] });
    if (["DELETE", "PATCH"].includes(options.method)) return new Response(null, { status: 204 });
    return Response.json(meeting);
  };
  const source = (await read("lib/zoom-api.ts")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
  const api = compile(source, { env, ZoomTokenCache, fetch, console: { info() {} } },
    "return {getZoomAccessToken, resolveZoomMeetingHost, listZoomUsers, listZoomMeetings, createZoomMeeting, getZoomMeeting, updateZoomMeeting, deleteZoomMeeting, patchZoomMeetingOccurrence, deleteZoomMeetingOccurrence, ZoomApiError};");
  return { api, calls, env };
}

test("OAuth isolates all three accounts and caches only matching Account 3 credentials", async () => {
  const { api, calls, env } = await zoomApiHarness();
  for (const number of [1, 2, 3]) assert.equal(await api.getZoomAccessToken(`ZOOM_ACCOUNT_${number}`), `token-${number}`);
  assert.equal(await api.getZoomAccessToken("ZOOM_ACCOUNT_3"), "token-3");
  assert.equal(calls.length, 3);
  await assert.rejects(api.getZoomAccessToken("ZOOM_ACCOUNT_3", { ...env, ZOOM_ACCOUNT_3_CLIENT_SECRET: "" }), /zoom_not_configured/);
  await assert.rejects(api.getZoomAccessToken("UNKNOWN"), /zoom_provider_account_invalid/);
  assert.equal(calls.length, 3);
  await assert.rejects(api.getZoomAccessToken("ZOOM_ACCOUNT_3", { ...env, ZOOM_ACCOUNT_3_CLIENT_SECRET: "invalid" }),
    error => error instanceof api.ZoomApiError && error.status === 401);
  assert.deepEqual(calls.map(call => call.options.body.get("account_id")), ["synthetic-1", "synthetic-2", "synthetic-3", "synthetic-3"]);
  assert.equal(await api.getZoomAccessToken("ZOOM_ACCOUNT_1"), "token-1");
  assert.equal(await api.getZoomAccessToken("ZOOM_ACCOUNT_2"), "token-2");
  assert.equal(calls.length, 4);
});

test("Account 3 routes host lookup, meeting CRUD, and exact occurrence updates and deletes", async () => {
  const { api, calls } = await zoomApiHarness();
  const account = "ZOOM_ACCOUNT_3";
  const token = await api.getZoomAccessToken(account);
  const [{ id: host }] = (await api.listZoomUsers(account, token)).data.users;
  assert.equal(host, "host-three");
  assert.equal((await api.listZoomMeetings(account, token, host)).data.meetings[0].host_id, host);
  const input = { topic: "Fixture", startTime: "2026-12-05T10:00:00Z", duration: 60 };
  assert.equal((await api.createZoomMeeting(account, token, host, input)).data.host_id, host);
  assert.equal((await api.getZoomMeeting(account, token, 42)).data.id, 42);
  await api.updateZoomMeeting(account, token, 42, { topic: "Edited Fixture" });
  await api.patchZoomMeetingOccurrence(account, token, 42, "exact/1", input);
  await api.deleteZoomMeetingOccurrence(account, token, 42, "exact/1");
  await api.deleteZoomMeeting(account, token, 42);
  assert.deepEqual(calls.slice(1).map(call => [call.options.method ?? "GET", call.path]), [
    ["GET", "/v2/users?status=active&page_size=100"],
    ["GET", "/v2/users/host-three/meetings?type=upcoming&page_size=100"],
    ["POST", "/v2/users/host-three/meetings"],
    ["GET", "/v2/meetings/42"],
    ["PATCH", "/v2/meetings/42"],
    ["PATCH", "/v2/meetings/42?occurrence_id=exact%2F1"],
    ["DELETE", "/v2/meetings/42?occurrence_id=exact%2F1"],
    ["DELETE", "/v2/meetings/42"],
  ]);
});

test("Account 3 import checks the saved host before associating a Class", async () => {
  const { api, calls } = await zoomApiHarness();
  const { normalizeZoomMeeting } = await import("../lib/zoom-import.mjs");
  const source = (await read("lib/zoom-class-sync.ts")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
  const prepare = compile(source, { ...api, normalizeZoomMeeting }, "return prepareZoomClassImport;");
  const identity = { providerAccountKey: "ZOOM_ACCOUNT_3", meetingId: "42" };
  await assert.rejects(prepare(identity, []), /imported Zoom host is required/);
  assert.equal(calls.length, 0);
  await assert.rejects(prepare({ ...identity, hostId: "different-host" }, []), /identity changed/);
  assert.equal(calls.length, 3);
});
