// Phase 2A portal-split spike: pure contracts of the test-only portal proxy,
// session cookie format and local-only Worker configuration. The full local
// Workers/browser evidence run is `npm run spike:portal` (not part of CI).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PORTAL_HEADER, isApiPath, portalDeniesPath, proxyToApi, sanitizedPortalHeaders } from "../spikes/portal-split/shared/portal-proxy.mjs";
import { SESSION_COOKIE, clearedSessionCookie, readCookie, sessionCookie } from "../spikes/portal-split/shared/session-cookie.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const jsonc = (path) => JSON.parse(read(path).replace(/^\s*\/\/.*$/gm, ""));

test("portal headers: every client-supplied x-brightpath-* header is removed and the trusted portal is set", () => {
  const headers = sanitizedPortalHeaders({ "X-BrightPath-Portal": "admin", "x-brightpath-role": "MAIN_ADMIN", "x-brightpath-actor": "spoof", cookie: "a=1", origin: "https://teacher.example" }, "teacher");
  assert.equal(headers.get(PORTAL_HEADER), "teacher");
  assert.deepEqual([...headers.keys()].filter((name) => name.startsWith("x-brightpath-")), ["x-brightpath-portal"]);
  assert.equal(headers.get("cookie"), "a=1");
  assert.equal(headers.get("origin"), "https://teacher.example");
  assert.throws(() => sanitizedPortalHeaders({}, "main_admin"), /Unknown portal/);
});

test("portal routing: only /api paths are proxied and each portal refuses the other portal's namespace", () => {
  assert.equal(isApiPath("/api"), true);
  assert.equal(isApiPath("/api/echo"), true);
  assert.equal(isApiPath("/apis"), false);
  assert.equal(isApiPath("/_vinext/image"), false);
  assert.equal(portalDeniesPath("teacher", "/api/admin/resource"), true);
  assert.equal(portalDeniesPath("teacher", "/api/teacher/resource"), false);
  assert.equal(portalDeniesPath("admin", "/api/teacher/resource"), true);
  assert.equal(portalDeniesPath("admin", "/api/admin/resource"), false);
});

test("proxyToApi forwards URL, method, body, cookies and Origin unchanged with a trusted portal identity", async () => {
  const seen = [];
  const api = { async fetch(request) { seen.push({ url: request.url, method: request.method, body: await request.text(), cookie: request.headers.get("cookie"), origin: request.headers.get("origin"), portal: request.headers.get(PORTAL_HEADER), role: request.headers.get("x-brightpath-role") }); const headers = new Headers({ "content-type": "text/plain" }); headers.append("set-cookie", "a=1; Path=/"); headers.append("set-cookie", "b=2; Path=/"); return new Response("teapot", { status: 418, headers }); } };
  const request = new Request("https://teacher.example/api/echo?x=1&y=two", { method: "POST", body: JSON.stringify({ n: 1 }), headers: { "content-type": "application/json", cookie: "bp=1", origin: "https://teacher.example", "x-brightpath-portal": "admin", "x-brightpath-role": "MAIN_ADMIN" } });
  const response = await proxyToApi(request, api, "teacher");
  assert.deepEqual(seen, [{ url: "https://teacher.example/api/echo?x=1&y=two", method: "POST", body: "{\"n\":1}", cookie: "bp=1", origin: "https://teacher.example", portal: "teacher", role: null }]);
  assert.equal(response.status, 418);
  assert.equal(await response.text(), "teapot");
  assert.deepEqual(response.headers.getSetCookie(), ["a=1; Path=/", "b=2; Path=/"]);
});

test("proxyToApi refuses cross-portal paths without calling the API and maps binding failures to 502", async () => {
  let calls = 0;
  const denied = await proxyToApi(new Request("https://teacher.example/api/admin/resource"), { fetch: async () => { calls++; return new Response("x"); } }, "teacher");
  assert.equal(denied.status, 404);
  assert.equal((await denied.json()).error, "PORTAL_ROUTE_DENIED");
  assert.equal(calls, 0);
  const failed = await proxyToApi(new Request("https://admin.example/api/echo"), { fetch: async () => { throw new Error("binding exploded"); } }, "admin");
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { error: "API_UNAVAILABLE", portal: "admin", detail: "binding exploded" });
});

test("spike session cookie is host-only with HttpOnly; Secure; SameSite=Lax; Path=/", () => {
  const cookie = sessionCookie("0b0c4a5e-1111-4222-8333-444455556666");
  assert.equal(cookie, `${SESSION_COOKIE}=0b0c4a5e-1111-4222-8333-444455556666; HttpOnly; Secure; SameSite=Lax; Path=/`);
  assert.doesNotMatch(cookie, /domain=/i);
  assert.match(clearedSessionCookie(), /^bp_spike_session=; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=0$/);
  assert.doesNotMatch(clearedSessionCookie(), /domain=/i);
  assert.throws(() => sessionCookie("x; Domain=brightpath.test"), /Invalid session value/);
  assert.equal(readCookie("a=1; bp_spike_session=abc; b=2", SESSION_COOKIE), "abc");
  assert.equal(readCookie("bp_spike_session_other=abc", SESSION_COOKIE), null);
});

test("spike Worker configurations are local-only and isolated from existing deployments", () => {
  const configs = { api: jsonc("spikes/portal-split/api/wrangler.jsonc"), teacher: jsonc("spikes/portal-split/teacher/wrangler.jsonc"), admin: jsonc("spikes/portal-split/admin/wrangler.jsonc") };
  const existing = [jsonc("wrangler.staging.jsonc").name, jsonc("wrangler.test.jsonc").name];
  for (const [name, config] of Object.entries(configs)) {
    assert.equal(config.name, `brightpath-portal-spike-${name}`);
    assert.ok(!existing.includes(config.name), name);
    assert.equal(config.workers_dev, false, name);
    assert.equal(config.preview_urls, false, name);
    for (const key of ["routes", "route", "account_id", "hyperdrive", "d1_databases", "r2_buckets", "kv_namespaces", "triggers"]) assert.equal(config[key], undefined, `${name}.${key}`);
  }
  for (const portal of ["teacher", "admin"]) assert.deepEqual(configs[portal].services, [{ binding: "API", service: "brightpath-portal-spike-api" }]);
  assert.deepEqual(configs.api.durable_objects.bindings.map((binding) => binding.class_name), ["SpikeSessions", "SpikeUpdates"]);
  const scripts = JSON.parse(read("package.json")).scripts;
  assert.equal(scripts["spike:portal"], "node spikes/portal-split/scripts/run-spike.mjs");
  for (const [script, command] of Object.entries(scripts)) if (/deploy/.test(script)) assert.doesNotMatch(command, /spikes\//, script);
  const runner = read("spikes/portal-split/scripts/run-spike.mjs");
  assert.match(runner, /const args = \["dev", "-c"/);
  assert.doesNotMatch(runner, /"(deploy|publish|--remote)"/);
});
