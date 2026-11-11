#!/usr/bin/env node
// TEST-ONLY Phase 2A portal-split spike runner. LOCAL ONLY.
// Builds three independent Workers, starts three independent `wrangler dev`
// processes (local workerd, no --remote, no deploy), and records PASS / FAIL /
// BLOCKED evidence for Service Binding, cookie, WebSocket and asset behaviour.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";

const spikeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(spikeRoot, "../..");
const runtime = join(spikeRoot, ".spike-runtime");
const bin = (name) => join(repoRoot, "node_modules/.bin", name);
// The generated dist wrangler.json files are written by @cloudflare/vite-plugin
// with its own pinned wrangler (4.92.0). The top-level wrangler (4.144.0) rejects
// the generated "legacy_env" field, so local dev uses the plugin's matching wrangler.
const pluginWrangler = join(repoRoot, "node_modules/@cloudflare/vite-plugin/node_modules/wrangler/bin/wrangler.js");
const skipBuild = process.argv.includes("--skip-build");

const PORTS = { api: 8800, teacher: 8801, admin: 8802 };
const HOSTS = { teacher: "teacher.brightpath.test", admin: "admin.brightpath.test", api: "localhost" };
const origin = (portal) => `https://${HOSTS[portal]}:${PORTS[portal]}`;

const results = [];
const processes = {};
let cert;

function record(id, title, status, evidence) {
  results.push({ id, title, status, evidence });
  console.log(`${status.padEnd(7)} ${id} ${title}`);
  if (status !== "PASS") console.log("        ", JSON.stringify(evidence));
}
async function check(id, title, fn) {
  try {
    const outcome = await fn();
    if (outcome && outcome.blocked) record(id, title, "BLOCKED", outcome.evidence);
    else record(id, title, "PASS", outcome ?? null);
  } catch (error) {
    record(id, title, "FAIL", { error: error?.message ?? String(error), ...(error?.evidence ? { observed: error.evidence } : {}) });
  }
}
function expect(condition, message, evidence) {
  if (!condition) { const error = new Error(message); error.evidence = evidence; throw error; }
}

// ---------------------------------------------------------------- build
function run(command, args, cwd) {
  const started = Date.now();
  const child = spawnSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, WRANGLER_SEND_METRICS: "false" }, timeout: 300_000 });
  return { status: child.status, seconds: (Date.now() - started) / 1000, output: `${child.stdout}\n${child.stderr}` };
}
function build() {
  const builds = {
    teacher: () => run(bin("vinext"), ["build"], join(spikeRoot, "teacher")),
    admin: () => run(bin("vinext"), ["build"], join(spikeRoot, "admin")),
    api: () => run(bin("vite"), ["build"], join(spikeRoot, "api")),
  };
  const outcome = {};
  for (const [name, fn] of Object.entries(builds)) {
    rmSync(join(spikeRoot, name, "dist"), { recursive: true, force: true });
    const result = fn();
    outcome[name] = result;
    record(`BUILD-${name.toUpperCase()}`, `${name} independent build (${name === "api" ? "Vite + Cloudflare plugin" : "vinext"})`, result.status === 0 ? "PASS" : "FAIL",
      { exitCode: result.status, seconds: result.seconds, tail: result.output.trim().split("\n").slice(-6) });
  }
  return Object.values(outcome).every((result) => result.status === 0);
}
const configPath = {
  api: () => join(spikeRoot, "api/dist/brightpath_portal_spike_api/wrangler.json"),
  teacher: () => join(spikeRoot, "teacher/dist/server/wrangler.json"),
  admin: () => join(spikeRoot, "admin/dist/server/wrangler.json"),
};

// ---------------------------------------------------------------- local TLS
function makeCertificate() {
  mkdirSync(runtime, { recursive: true });
  const key = join(runtime, "spike-key.pem"), crt = join(runtime, "spike-cert.pem");
  const san = "subjectAltName=DNS:teacher.brightpath.test,DNS:admin.brightpath.test,DNS:localhost,IP:127.0.0.1";
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=brightpath-portal-spike-local", "-addext", san], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`openssl failed: ${made.stderr}`);
  const spki = spawnSync("bash", ["-c", `openssl x509 -in '${crt}' -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`], { encoding: "utf8" }).stdout.trim();
  return { key, crt, pem: readFileSync(crt), spki };
}

// ---------------------------------------------------------------- processes
function wranglerEnv() {
  return {
    ...process.env,
    HOME: join(runtime, "home"),
    XDG_CONFIG_HOME: join(runtime, "xdg"),
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_WRITE_LOGS: "false",
    WRANGLER_LOG_PATH: join(runtime, "logs"),
    WRANGLER_REGISTRY_PATH: join(runtime, "registry"),
    MINIFLARE_REGISTRY_PATH: join(runtime, "registry"),
    NO_PROXY: "localhost,127.0.0.1,teacher.brightpath.test,admin.brightpath.test",
    no_proxy: "localhost,127.0.0.1,teacher.brightpath.test,admin.brightpath.test",
    CI: "1",
  };
}
// Optional experiment: SPIKE_WRANGLER=toplevel runs the repo's top-level wrangler
// (4.144.0) on a copy of the generated config with only "legacy_env" removed and
// paths made absolute. The default uses the plugin's matching wrangler (4.92.0).
const useTopLevelWrangler = process.env.SPIKE_WRANGLER === "toplevel";
const upstreamProtocol = process.env.SPIKE_UPSTREAM_PROTOCOL ?? "https";
function devConfig(name) {
  if (!useTopLevelWrangler) return configPath[name]();
  const source = configPath[name]();
  const config = JSON.parse(readFileSync(source, "utf8"));
  delete config.legacy_env;
  for (const key of ["configPath", "userConfigPath", "topLevelName", "definedEnvironments"]) delete config[key];
  config.main = resolve(dirname(source), config.main);
  if (name === "api" && process.env.SPIKE_API_EXTRA_FLAGS) config.compatibility_flags = [...config.compatibility_flags, ...process.env.SPIKE_API_EXTRA_FLAGS.split(",")];
  if (config.assets?.directory) config.assets.directory = resolve(dirname(source), config.assets.directory);
  const target = join(runtime, `${name}.wrangler.json`);
  writeFileSync(target, JSON.stringify(config, null, 2));
  return target;
}
async function start(name) {
  const args = ["dev", "-c", devConfig(name), "--ip", "127.0.0.1", "--port", String(PORTS[name]), "--inspector-port", String(PORTS[name] + 100),
    "--local-protocol", "https", "--https-key-path", cert.key, "--https-cert-path", cert.crt,
    // Without this, local wrangler dev hands Workers an http:// URL and Origin for an https:// client (SB-05b).
    "--upstream-protocol", upstreamProtocol,
    "--persist-to", join(runtime, `state-${name}`), "--show-interactive-dev-session=false", "--log-level", "warn"];
  const child = spawn(useTopLevelWrangler ? bin("wrangler") : process.execPath, useTopLevelWrangler ? args : [pluginWrangler, ...args], { cwd: spikeRoot, env: wranglerEnv(), stdio: ["ignore", "pipe", "pipe"] });
  const log = [];
  child.stdout.on("data", (chunk) => log.push(String(chunk)));
  child.stderr.on("data", (chunk) => log.push(String(chunk)));
  processes[name] = { child, log };
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${name} exited: ${log.join("").slice(-2000)}`);
    try { await request(name === "api" ? "api" : name, "/__spike-ready"); return; } catch { await sleep(500); }
  }
  throw new Error(`${name} did not become ready: ${log.join("").slice(-2000)}`);
}
async function stop(name) {
  const entry = processes[name];
  if (!entry || entry.child.exitCode !== null) return;
  entry.child.kill("SIGTERM");
  for (let i = 0; i < 40 && entry.child.exitCode === null; i++) await sleep(250);
  if (entry.child.exitCode === null) entry.child.kill("SIGKILL");
}

// ---------------------------------------------------------------- HTTP client (verifies the local certificate)
function request(portal, path, { method = "GET", headers = {}, body, onResponse, host } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = https.request({
      host: "127.0.0.1", port: PORTS[portal], method, path, ca: cert.pem,
      servername: HOSTS[portal] === "localhost" ? "localhost" : HOSTS[portal],
      headers: { host: host ?? `${HOSTS[portal]}:${PORTS[portal]}`, ...headers },
    }, (res) => {
      if (onResponse) { onResponse(req, res, resolvePromise); return; }
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolvePromise({ status: res.statusCode, headers: res.headers, setCookie: res.headers["set-cookie"] ?? [], text, json, bytes: Buffer.concat(chunks) });
      });
    });
    req.on("error", reject);
    req.setTimeout(20_000, () => req.destroy(new Error("timeout")));
    if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}
const cookieValue = (setCookie, name) => setCookie.map((line) => line.split(";")[0]).find((pair) => pair.startsWith(`${name}=`));
async function login(portal, username) {
  const response = await request(portal, "/api/session/login", { method: "POST", headers: { "content-type": "application/json", origin: origin(portal) }, body: { username } });
  return { response, cookie: cookieValue(response.setCookie, "bp_spike_session") };
}

// ---------------------------------------------------------------- WebSocket client
function openSocket(portal, { cookie, originHeader = origin(portal), path = "/api/updates" } = {}) {
  return new Promise((resolvePromise) => {
    const messages = [];
    const socket = new WebSocket(`wss://${HOSTS[portal]}:${PORTS[portal]}${path}`, {
      ca: cert.pem, lookup: (_host, _options, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }]),
      headers: { ...(cookie ? { cookie } : {}), ...(originHeader ? { origin: originHeader } : {}) },
    });
    const state = { socket, messages, closed: null, opened: false, rejected: null };
    socket.on("message", (data) => messages.push(String(data)));
    socket.on("close", (code, reason) => { state.closed = { code, reason: String(reason) }; });
    socket.on("open", () => { state.opened = true; resolvePromise(state); });
    socket.on("unexpected-response", (_req, res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => { state.rejected = { status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }; resolvePromise(state); });
    });
    socket.on("error", (error) => { if (!state.opened && !state.rejected) { state.rejected = { error: error.message }; resolvePromise(state); } });
  });
}
async function waitFor(predicate, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (predicate()) return true; await sleep(50); }
  return predicate();
}

// ---------------------------------------------------------------- tests
async function serviceBindingTests() {
  await check("SB-01", "Teacher portal GET /api/echo reaches shared API through Service Binding", async () => {
    const r = await request("teacher", "/api/echo");
    expect(r.status === 200 && r.json?.portal === "teacher", "unexpected echo", r.json ?? r.text);
    expect(r.headers["content-type"]?.startsWith("application/json"), "content-type lost", r.headers);
    expect(r.headers["x-spike-api"] === "shared-api", "API response header lost", r.headers);
    return { status: r.status, contentType: r.headers["content-type"], portal: r.json.portal, apiIsolateId: r.json.apiIsolateId };
  });
  await check("SB-02", "Admin portal reaches the same shared API Worker", async () => {
    const [t, a] = await Promise.all([request("teacher", "/api/echo"), request("admin", "/api/echo")]);
    expect(a.status === 200 && a.json?.portal === "admin", "admin echo failed", a.json ?? a.text);
    return { teacherApiIsolate: t.json.apiIsolateId, adminApiIsolate: a.json.apiIsolateId, sameIsolate: t.json.apiIsolateId === a.json.apiIsolateId,
      note: "Same API Worker name/binding target; isolate identity is informational (workerd may reuse or recycle isolates)." };
  });
  await check("SB-03", "POST JSON body and Content-Type are forwarded", async () => {
    const payload = { lesson: "dummy", n: 3, nested: { ok: true }, text: "陈 Mei" };
    const r = await request("teacher", "/api/echo", { method: "POST", headers: { "content-type": "application/json; charset=utf-8", origin: origin("teacher") }, body: payload });
    expect(r.json?.method === "POST" && JSON.stringify(r.json.body) === JSON.stringify(payload), "body mismatch", r.json);
    expect(r.json.contentType === "application/json; charset=utf-8", "request content-type mismatch", r.json.contentType);
    return { method: r.json.method, body: r.json.body, requestContentType: r.json.contentType };
  });
  await check("SB-04", "Query parameters are forwarded", async () => {
    const r = await request("admin", "/api/echo?week=2026-11-09&teacher=t%201&flag");
    expect(r.json?.query?.week === "2026-11-09" && r.json.query.teacher === "t 1" && r.json.query.flag === "", "query mismatch", r.json?.query);
    return r.json.query;
  });
  await check("SB-05", "Service Binding preserves the request URL the portal Worker received", async () => {
    const portalSaw = (await request("teacher", "/__spike/echo?x=1")).json;
    const apiSaw = (await request("teacher", "/api/echo?x=1")).json;
    const portalUrl = portalSaw.url.replace("/__spike/echo", "/api/echo");
    expect(apiSaw.url === portalUrl, "binding changed the URL", { portalSaw: portalSaw.url, apiSaw: apiSaw.url });
    return { clientRequested: `${origin("teacher")}/api/echo?x=1`, portalWorkerSaw: portalUrl, apiWorkerSaw: apiSaw.url };
  });
  await check("SB-05b", "Browser-facing scheme reaches the Workers unchanged (https stays https)", async () => {
    const portalSaw = (await request("teacher", "/__spike/echo")).json;
    expect(portalSaw.url.startsWith("https://"), "local ingress rewrote scheme before the portal Worker", { portalWorkerSaw: portalSaw.url, forwardedProto: portalSaw.forwardedProto, upstreamProtocolFlag: upstreamProtocol });
    return { portalWorkerSaw: portalSaw.url, upstreamProtocolFlag: upstreamProtocol };
  });
  await check("SB-06", "Host header seen by the API", async () => {
    const r = await request("teacher", "/api/echo");
    return { hostHeaderSentByClient: `${HOSTS.teacher}:${PORTS.teacher}`, hostHeaderSeenByApi: r.json?.hostHeader, urlHostSeenByApi: r.json?.host, forwardedHeaders: r.json?.forwardedHeaders };
  });
  await check("SB-07", "Service Binding forwards the Origin header the portal Worker received", async () => {
    const portalSaw = (await request("admin", "/__spike/echo", { headers: { origin: origin("admin") } })).json;
    const r = await request("admin", "/api/echo", { method: "POST", headers: { origin: origin("admin"), "content-type": "application/json" }, body: {} });
    expect(r.json?.origin && r.json.origin === portalSaw.origin, "binding changed Origin", { portalSaw: portalSaw.origin, apiSaw: r.json?.origin });
    return { clientSent: origin("admin"), portalWorkerSaw: portalSaw.origin, apiWorkerSaw: r.json.origin, originEqualsApiUrlOrigin: r.json.origin === new URL(r.json.url).origin };
  });
  await check("SB-08", "Cookie header is forwarded", async () => {
    const r = await request("teacher", "/api/echo", { headers: { cookie: "a=1; bp_spike_other=xyz" } });
    expect(r.json?.cookie === "a=1; bp_spike_other=xyz", "cookie lost", r.json?.cookie);
    return { cookie: r.json.cookie };
  });
  await check("SB-09", "Non-200 status, body and Content-Type are returned unchanged", async () => {
    const r = await request("teacher", "/api/status/418");
    expect(r.status === 418 && r.text === "status 418" && r.headers["content-type"] === "text/plain; charset=utf-8", "status passthrough failed", { status: r.status, text: r.text, ct: r.headers["content-type"] });
    const notFound = await request("admin", "/api/does-not-exist");
    expect(notFound.status === 404 && notFound.json?.error === "NOT_FOUND", "404 passthrough failed", notFound.json);
    return { status: r.status, body: r.text, contentType: r.headers["content-type"], notFound: notFound.status };
  });
  await check("SB-10", "Multiple Set-Cookie headers survive Service Binding proxying", async () => {
    const r = await request("teacher", "/api/test/multi-cookie");
    expect(r.setCookie.length === 2, "Set-Cookie headers merged or dropped", r.setCookie);
    return { setCookie: r.setCookie };
  });
  await check("SB-11", "Client-supplied internal portal headers are stripped and replaced", async () => {
    const r = await request("teacher", "/api/echo", { headers: { "x-brightpath-portal": "admin", "X-BrightPath-Role": "MAIN_ADMIN", "x-brightpath-actor": "spoof" } });
    expect(r.json?.portal === "teacher", "spoofed portal accepted", r.json);
    expect(JSON.stringify(r.json.internalHeaders) === JSON.stringify(["x-brightpath-portal"]), "spoofed internal header reached API", r.json.internalHeaders);
    const spoofLogin = await request("teacher", "/api/session/login", { method: "POST", headers: { "content-type": "application/json", "x-brightpath-portal": "admin" }, body: { username: "admin.fixture" } });
    expect(spoofLogin.status === 403, "spoofed portal header allowed Main Admin login on Teacher portal", spoofLogin.json);
    return { portalSeenByApi: r.json.portal, internalHeadersSeenByApi: r.json.internalHeaders, spoofedAdminLoginOnTeacher: spoofLogin.status };
  });
  await check("SB-12", "Uncaught API exception is returned to the portal as an error response", async () => {
    const r = await request("teacher", "/api/error");
    expect(r.status >= 500, "expected 5xx", { status: r.status, text: r.text.slice(0, 300) });
    return { status: r.status, contentType: r.headers["content-type"], bodyStart: r.text.slice(0, 160), proxyCaught: r.json?.error === "API_UNAVAILABLE" };
  });
  await check("SB-13a", "Portal-side cancellation of a streamed API response propagates over the Service Binding", async () => {
    const id = `probe-${Date.now()}`;
    const probe = await request("teacher", `/__spike/cancel-probe?id=${id}`);
    let state = null;
    for (let i = 0; i < 20; i++) { await sleep(250); state = (await request("teacher", `/api/debug/cancellation?id=${id}`)).json?.state; if (state && state !== "started") break; }
    expect(probe.status === 200 && (state === "cancelled" || state === "aborted-signal"), "API stream not cancelled by portal", { probe: probe.json, apiState: state });
    return { probe: probe.json, apiState: state };
  });
  await check("SB-13", "Browser/client disconnect propagates through local ingress, portal and binding to the API stream", async () => {
    const id = `cancel-${Date.now()}`;
    const firstChunk = await request("teacher", `/api/slow?id=${id}`, { onResponse: (req, res, done) => { res.once("data", (chunk) => { req.destroy(); res.destroy(); done({ status: res.statusCode, first: String(chunk) }); }); } });
    let state = null;
    for (let i = 0; i < 40; i++) { await sleep(250); state = (await request("teacher", `/api/debug/cancellation?id=${id}`)).json?.state; if (state && state !== "started") break; }
    expect(state === "cancelled" || state === "aborted-signal", "API did not observe cancellation", { firstChunk, apiState: state });
    return { firstChunk, apiState: state };
  });
  await check("SB-14", "Portal proxy refuses the other portal's API namespace before forwarding", async () => {
    const t = await request("teacher", "/api/admin/resource");
    const a = await request("admin", "/api/teacher/resource");
    expect(t.status === 404 && t.json?.error === "PORTAL_ROUTE_DENIED" && a.status === 404 && a.json?.error === "PORTAL_ROUTE_DENIED", "cross-portal API path forwarded", { teacher: t.json, admin: a.json });
    return { teacherToAdminApi: t.status, adminToTeacherApi: a.status };
  });
  await check("SB-15", "Shared API rejects direct requests without a portal identity", async () => {
    const r = await request("api", "/api/echo");
    expect(r.status === 400 && r.json?.error === "PORTAL_REQUIRED", "API accepted direct request", r.json ?? r.text);
    return { status: r.status, note: "Local wrangler dev always opens a port; production API must have no routes/workers.dev so only bindings reach it." };
  });
}

async function authTests() {
  const sessionAttributes = (line) => line.split(";").slice(1).map((part) => part.trim());
  await check("AUTH-01", "Teacher login on Teacher portal sets a host-only HttpOnly; Secure; SameSite=Lax; Path=/ cookie", async () => {
    const { response, cookie } = await login("teacher", "teacher.fixture");
    const line = response.setCookie.find((value) => value.startsWith("bp_spike_session="));
    expect(response.status === 200 && cookie && line, "login failed", { status: response.status, body: response.json, setCookie: response.setCookie });
    const attributes = sessionAttributes(line);
    expect(JSON.stringify(attributes) === JSON.stringify(["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]), "attributes changed", attributes);
    expect(!/domain=/i.test(line), "Domain attribute present", line);
    return { setCookie: line.replace(/=([0-9a-f-]{36})/, "=<session-id>") };
  });
  await check("AUTH-02", "Teacher portal rejects Main Admin login", async () => {
    const { response, cookie } = await login("teacher", "admin.fixture");
    expect(response.status === 403 && response.json?.error === "PORTAL_ROLE_MISMATCH" && !cookie, "admin accepted on teacher portal", response.json);
    return { status: response.status, error: response.json.error };
  });
  await check("AUTH-03", "Admin portal rejects Teacher login", async () => {
    const { response, cookie } = await login("admin", "teacher.fixture");
    expect(response.status === 403 && response.json?.error === "PORTAL_ROLE_MISMATCH" && !cookie, "teacher accepted on admin portal", response.json);
    return { status: response.status, error: response.json.error };
  });
  await check("AUTH-04", "Each portal authorizes only its own role's resource", async () => {
    const teacher = await login("teacher", "teacher.fixture");
    const admin = await login("admin", "admin.fixture");
    const t = await request("teacher", "/api/teacher/resource", { headers: { cookie: teacher.cookie } });
    const a = await request("admin", "/api/admin/resource", { headers: { cookie: admin.cookie } });
    const unauth = await request("admin", "/api/admin/resource");
    expect(t.status === 200 && a.status === 200 && unauth.status === 401, "resource authorization mismatch", { t: t.json, a: a.json, unauth: unauth.json });
    return { teacherResource: t.status, adminResource: a.status, adminResourceWithoutSession: unauth.status };
  });
  await check("AUTH-05", "A Teacher session cookie replayed on the Admin portal is rejected (session bound to portal)", async () => {
    const teacher = await login("teacher", "teacher.fixture");
    const replay = await request("admin", "/api/session", { headers: { cookie: teacher.cookie } });
    const replayResource = await request("admin", "/api/admin/resource", { headers: { cookie: teacher.cookie } });
    const own = await request("teacher", "/api/session", { headers: { cookie: teacher.cookie } });
    expect(replay.status === 401 && replayResource.status === 401 && own.status === 200, "cross-portal session accepted", { replay: replay.json, replayResource: replayResource.json });
    return { ownPortal: own.status, replayedOnAdmin: replay.status, replayedOnAdminResource: replayResource.status };
  });
  await check("AUTH-06", "Logout revokes the session in the shared API and clears the cookie", async () => {
    const teacher = await login("teacher", "teacher.fixture");
    const out = await request("teacher", "/api/session/logout", { method: "POST", headers: { cookie: teacher.cookie, origin: origin("teacher") } });
    const after = await request("teacher", "/api/session", { headers: { cookie: teacher.cookie } });
    const cleared = out.setCookie.find((line) => line.startsWith("bp_spike_session="));
    expect(out.status === 200 && out.json?.revoked === true && after.status === 401 && /Max-Age=0/.test(cleared ?? ""), "logout failed", { out: out.json, cleared, after: after.status });
    return { logout: out.status, revoked: out.json.revoked, clearingCookie: cleared, oldCookieAfterLogout: after.status };
  });
}

async function webSocketTests() {
  const teacher = await login("teacher", "teacher.fixture");
  const admin = await login("admin", "admin.fixture");
  await check("WS-01", "Unauthenticated WebSocket upgrade is rejected", async () => {
    const s = await openSocket("teacher");
    expect(!s.opened && s.rejected?.status === 401, "unauthenticated socket opened", s.rejected);
    return s.rejected;
  });
  await check("WS-02", "WebSocket upgrade with a foreign Origin is rejected", async () => {
    const s = await openSocket("teacher", { cookie: teacher.cookie, originHeader: origin("admin") });
    expect(!s.opened && s.rejected?.status === 403, "cross-origin socket opened", s.rejected);
    return s.rejected;
  });
  await check("WS-03", "Teacher portal WebSocket handshake, ready message, ping/pong, server push and client close", async () => {
    const s = await openSocket("teacher", { cookie: teacher.cookie });
    expect(s.opened, "handshake failed", s.rejected);
    await waitFor(() => s.messages.length >= 1);
    const ready = JSON.parse(s.messages[0]);
    s.socket.send("ping");
    await waitFor(() => s.messages.includes("pong"));
    const notify = await request("teacher", "/api/updates/notify", { method: "POST", headers: { cookie: teacher.cookie, origin: origin("teacher") } });
    await waitFor(() => s.messages.some((m) => m.includes("changed-by-teacher")));
    s.socket.close(1000, "client done");
    await waitFor(() => s.closed !== null);
    expect(ready.type === "ready" && ready.portal === "teacher" && s.messages.includes("pong") && notify.json?.delivered === 1 && s.closed, "round trip incomplete", { messages: s.messages, notify: notify.json, closed: s.closed });
    return { ready, messages: s.messages, delivered: notify.json.delivered, closed: s.closed };
  });
  await check("WS-04", "Admin portal WebSocket works and is isolated from Teacher channel", async () => {
    const t = await openSocket("teacher", { cookie: teacher.cookie });
    const a = await openSocket("admin", { cookie: admin.cookie });
    expect(t.opened && a.opened, "socket failed", { t: t.rejected, a: a.rejected });
    await waitFor(() => t.messages.length >= 1 && a.messages.length >= 1);
    await request("admin", "/api/updates/notify", { method: "POST", headers: { cookie: admin.cookie, origin: origin("admin") } });
    await waitFor(() => a.messages.some((m) => m.includes("changed-by-admin")));
    await sleep(300);
    const teacherSawAdmin = t.messages.some((m) => m.includes("changed-by-admin"));
    t.socket.close(); a.socket.close();
    expect(a.messages.some((m) => m.includes("changed-by-admin")) && !teacherSawAdmin, "isolation failed", { teacher: t.messages, admin: a.messages });
    return { adminMessages: a.messages, teacherMessages: t.messages };
  });
  await check("WS-05", "Teacher session cannot open the Admin portal live channel", async () => {
    const s = await openSocket("admin", { cookie: teacher.cookie });
    expect(!s.opened && s.rejected?.status === 401, "cross-portal socket opened", s.rejected);
    return s.rejected;
  });
  await check("WS-06a", "Client-driven renewal: a new connection before expiry gets a fresh lease (current client pattern: renew at 55s of 60s)", async () => {
    const first = await openSocket("teacher", { cookie: teacher.cookie });
    await waitFor(() => first.messages.length >= 1);
    await sleep(1500);
    const second = await openSocket("teacher", { cookie: teacher.cookie });
    await waitFor(() => second.messages.length >= 1);
    first.socket.close(1000, "Renewed");
    const a = JSON.parse(first.messages[0]), b = JSON.parse(second.messages[0]);
    second.socket.send("ping");
    const pong = await waitFor(() => second.messages.includes("pong"));
    second.socket.close();
    expect(second.opened && b.leaseUntil > a.leaseUntil && pong, "renewal failed", { a, b, pong });
    return { firstLeaseUntil: a.leaseUntil, renewedLeaseUntil: b.leaseUntil, renewedPong: pong };
  });
  await check("WS-06b", "Server backstop: Durable Object alarm closes an expired-lease socket and the close reaches the client through the binding", async () => {
    const before = (await request("teacher", "/api/debug/updates", { headers: { cookie: teacher.cookie } })).json;
    const s = await openSocket("teacher", { cookie: teacher.cookie });
    expect(s.opened, "handshake failed", s.rejected);
    const opened = Date.now();
    await waitFor(() => s.closed !== null, 9000);
    const after = (await request("teacher", "/api/debug/updates", { headers: { cookie: teacher.cookie } })).json;
    const closedAfterMs = Date.now() - opened;
    if (s.closed === null) s.socket.terminate();
    expect(s.closed?.code === 1008 && s.closed.reason === "Reauthenticate", "client did not observe lease close", { closed: s.closed, closedAfterMs, before, after });
    return { leaseMs: 3000, closed: s.closed, closedAfterMs, before, after };
  });
  await check("WS-08", "Server-initiated close from a Durable Object message handler reaches the client through the binding", async () => {
    const s = await openSocket("teacher", { cookie: teacher.cookie });
    await waitFor(() => s.messages.length >= 1);
    s.socket.send("close-please");
    await waitFor(() => s.closed !== null, 5000);
    if (s.closed === null) s.socket.terminate();
    expect(s.closed?.code === 1000 && s.closed.reason === "Client requested close", "server close not delivered", s.closed);
    return s.closed;
  });
  await check("WS-07", "Logout invalidates future live-channel connections", async () => {
    const temp = await login("teacher", "teacher.fixture");
    await request("teacher", "/api/session/logout", { method: "POST", headers: { cookie: temp.cookie, origin: origin("teacher") } });
    const s = await openSocket("teacher", { cookie: temp.cookie });
    expect(!s.opened && s.rejected?.status === 401, "revoked session opened socket", s.rejected);
    return { ...s.rejected, note: "Already-open sockets end at lease expiry (max lease), matching the current TeacherUpdates design." };
  });
}

// Control experiments WITHOUT a Service Binding: client -> local ingress -> API Worker (-> Durable Object).
// This is the current single-Worker production shape, so it separates binding effects from runtime/local effects.
async function controlTests() {
  const teacher = await login("teacher", "teacher.fixture");
  const direct = { "x-brightpath-portal": "teacher" };
  await check("CTRL-01", "Control (no binding): client disconnect cancels a streamed API response", async () => {
    const id = `direct-${Date.now()}`;
    const firstChunk = await request("api", `/api/slow?id=${id}`, { headers: direct, onResponse: (req, res, done) => { res.once("data", (chunk) => { req.destroy(); res.destroy(); done({ status: res.statusCode, first: String(chunk) }); }); } });
    let state = null;
    for (let i = 0; i < 20; i++) { await sleep(250); state = (await request("api", `/api/debug/cancellation?id=${id}`, { headers: direct })).json?.state; if (state && state !== "started") break; }
    expect(state === "cancelled" || state === "aborted-signal", "API did not observe direct disconnect", { firstChunk, apiState: state });
    return { firstChunk, apiState: state };
  });
  await check("CTRL-02", "Control (no binding): Durable Object lease close reaches a directly connected client", async () => {
    const seen = (await request("api", "/api/echo", { headers: direct })).json;
    const apiOrigin = new URL(seen.url).origin;
    const messages = [];
    const state = await new Promise((done) => {
      const socket = new WebSocket(`wss://localhost:${PORTS.api}/api/updates`, { ca: cert.pem, headers: { ...direct, cookie: teacher.cookie, origin: apiOrigin } });
      const out = { opened: false, closed: null, rejected: null, socket };
      socket.on("open", () => { out.opened = true; });
      socket.on("message", (data) => messages.push(String(data)));
      socket.on("close", (code, reason) => { out.closed = { code, reason: String(reason) }; done(out); });
      socket.on("unexpected-response", (_req, res) => { out.rejected = res.statusCode; done(out); });
      setTimeout(() => { socket.terminate(); done(out); }, 9000);
    });
    expect(state.opened && state.closed?.code === 1008, "direct client did not observe lease close", { opened: state.opened, closed: state.closed, rejected: state.rejected, apiOrigin, messages });
    return { apiOrigin, messages, closed: state.closed };
  });
}

async function staticTests() {
  await check("ST-01", "Each portal serves only its own pages", async () => {
    const t = await request("teacher", "/"), a = await request("admin", "/");
    expect(t.status === 200 && t.text.includes("BrightPath Teacher Portal") && !t.text.includes("Main Admin Portal"), "teacher page wrong", t.text.slice(0, 200));
    expect(a.status === 200 && a.text.includes("BrightPath Main Admin Portal") && !a.text.includes("Teacher Portal (spike)</h1>"), "admin page wrong", a.text.slice(0, 200));
    return { teacher: t.status, admin: a.status, teacherContentType: t.headers["content-type"] };
  });
  await check("ST-02", "Deep links render directly on first request (refresh-safe)", async () => {
    const t = await request("teacher", "/classes/dummy-42"), a = await request("admin", "/teachers/dummy-7");
    expect(t.status === 200 && t.text.includes('data-id="dummy-42"') && a.status === 200 && a.text.includes('data-id="dummy-7"'), "deep link failed", { t: t.status, a: a.status });
    return { teacherDeepLink: t.status, adminDeepLink: a.status };
  });
  await check("ST-03", "Routes of the other portal are not served", async () => {
    const t = await request("teacher", "/teachers/dummy-7"), a = await request("admin", "/classes/dummy-42");
    expect(t.status === 404 && a.status === 404, "cross-portal route served", { t: t.status, a: a.status });
    return { teacherServesAdminRoute: t.status, adminServesTeacherRoute: a.status };
  });
  await check("ST-04", "Static assets are served by the owning portal only", async () => {
    const own = await request("teacher", "/teacher-mark.png"), other = await request("admin", "/teacher-mark.png");
    const html = (await request("teacher", "/")).text;
    const script = html.match(/\/assets\/[^"']+\.js/)?.[0];
    const js = script ? await request("teacher", script) : null;
    const jsOnAdmin = script ? await request("admin", script) : null;
    expect(own.status === 200 && own.headers["content-type"] === "image/png" && other.status === 404, "public asset ownership failed", { own: own.status, other: other.status });
    expect(js?.status === 200 && /javascript/.test(js.headers["content-type"] ?? ""), "client bundle not served", { script, status: js?.status });
    return { pngOwn: own.status, pngOnOtherPortal: other.status, clientBundle: script, bundleStatus: js.status, bundleOnOtherPortal: jsOnAdmin?.status };
  });
  await check("ST-05", "Image endpoint is owned by each portal (not proxied to API)", async () => {
    const t = await request("teacher", "/_vinext/image?url=%2Fteacher-mark.png&w=64&q=75", { headers: { accept: "image/png" } });
    const crossAsset = await request("admin", "/_vinext/image?url=%2Fteacher-mark.png&w=64&q=75");
    const a = await request("admin", "/_vinext/image?url=%2Fadmin-mark.png&w=64&q=75");
    expect(t.status === 200 && /^image\//.test(t.headers["content-type"] ?? "") && a.status === 200 && crossAsset.status === 404, "image endpoint ownership failed", { t: t.status, a: a.status, crossAsset: crossAsset.status });
    return { teacherImage: t.status, teacherImageType: t.headers["content-type"], adminImage: a.status, adminRequestingTeacherAsset: crossAsset.status, transform: "passthrough (no IMAGES binding in spike)" };
  });
}

async function browserTests() {
  let playwright;
  try { playwright = await import("playwright"); } catch (error) { record("BR-00", "Browser tooling", "BLOCKED", { error: error.message }); return; }
  const userData = join(runtime, "chromium-profile");
  rmSync(userData, { recursive: true, force: true });
  let context;
  try {
    context = await playwright.chromium.launchPersistentContext(userData, {
      headless: true,
      // The repo's Playwright expects a newer browser build than the preinstalled one.
      executablePath: existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined,
      args: [
        "--host-resolver-rules=MAP teacher.brightpath.test 127.0.0.1,MAP admin.brightpath.test 127.0.0.1",
        `--ignore-certificate-errors-spki-list=${cert.spki}`,
        "--no-proxy-server",
      ],
    });
  } catch (error) { record("BR-00", "Launch Chromium with pinned local certificate", "BLOCKED", { error: error.message }); return; }
  const page = await context.newPage();
  const failed = [];
  page.on("requestfailed", (req) => failed.push(`${req.url()} ${req.failure()?.errorText}`));
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const api = (path, init) => page.evaluate(async ([p, i]) => { const r = await fetch(p, { credentials: "same-origin", ...i }); return { status: r.status, body: await r.text() }; }, [path, init ?? {}]);
  try {
    await check("BR-01", "Browser: Teacher deep link loads over HTTPS, hydrates, reload keeps the route", async () => {
      const response = await page.goto(`${origin("teacher")}/classes/dummy-42`);
      await page.waitForSelector('[data-hydrated="yes"]', { timeout: 15000 });
      await page.reload();
      await page.waitForSelector('[data-hydrated="yes"]', { timeout: 15000 });
      const id = await page.getAttribute('[data-route="classes-detail"]', "data-id");
      expect(response.status() === 200 && id === "dummy-42" && pageErrors.length === 0, "deep link/hydration failed", { status: response.status(), id, pageErrors, failed });
      return { status: response.status(), id, hydrated: true, failedRequests: failed.length };
    });
    await check("BR-02", "Browser: Admin deep link loads, hydrates and loads its own image", async () => {
      const response = await page.goto(`${origin("admin")}/teachers/dummy-7`);
      await page.waitForSelector('[data-hydrated="yes"]', { timeout: 15000 });
      await page.goto(`${origin("admin")}/`);
      const imageOk = await page.evaluate(() => { const img = document.querySelector("img"); return img?.complete && img.naturalWidth === 16; });
      expect(response.status() === 200 && imageOk, "admin page failed", { status: response.status(), imageOk, failed });
      return { status: response.status(), imageLoaded: imageOk };
    });
    await check("CK-01", "Browser: Teacher session cookie is host-only with the intended attributes", async () => {
      await page.goto(`${origin("teacher")}/`);
      const r = await api("/api/session/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "teacher.fixture" }) });
      const cookies = (await context.cookies()).filter((c) => c.name === "bp_spike_session");
      const teacherCookie = cookies.find((c) => c.domain === "teacher.brightpath.test");
      const visibleToScript = await page.evaluate(() => document.cookie.includes("bp_spike_session"));
      expect(r.status === 200 && cookies.length === 1 && teacherCookie && teacherCookie.httpOnly && teacherCookie.secure && teacherCookie.sameSite === "Lax" && teacherCookie.path === "/" && !visibleToScript, "cookie attributes wrong", cookies);
      return { domain: teacherCookie.domain, hostOnly: !teacherCookie.domain.startsWith("."), httpOnly: teacherCookie.httpOnly, secure: teacherCookie.secure, sameSite: teacherCookie.sameSite, path: teacherCookie.path, readableByScript: visibleToScript };
    });
    await check("CK-02", "Browser: Teacher cookie is not sent to the Admin portal", async () => {
      await page.goto(`${origin("admin")}/`);
      const echo = JSON.parse((await api("/api/echo")).body);
      const session = await api("/api/session");
      expect(!String(echo.cookie ?? "").includes("bp_spike_session") && session.status === 401, "teacher cookie leaked to admin host", { cookie: echo.cookie, session: session.status });
      return { cookieSeenByApiViaAdmin: echo.cookie, adminSession: session.status };
    });
    await check("CK-03", "Browser: both portals hold independent sessions in one browser profile", async () => {
      const login = await api("/api/session/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "admin.fixture" }) });
      const adminSession = JSON.parse((await api("/api/session")).body);
      await page.goto(`${origin("teacher")}/`);
      const teacherSession = JSON.parse((await api("/api/session")).body);
      const domains = (await context.cookies()).filter((c) => c.name === "bp_spike_session").map((c) => c.domain).sort();
      expect(login.status === 200 && adminSession.user?.role === "MAIN_ADMIN" && teacherSession.user?.role === "TEACHER" && JSON.stringify(domains) === JSON.stringify(["admin.brightpath.test", "teacher.brightpath.test"]), "sessions not independent", { adminSession, teacherSession, domains });
      return { cookieDomains: domains, adminRole: adminSession.user.role, teacherRole: teacherSession.user.role };
    });
    await check("CK-04", "Browser negative control: a parent-Domain cookie WOULD be shared (proves CK-02 can detect sharing)", async () => {
      await page.goto(`${origin("teacher")}/`);
      const control = await api("/api/test/control-parent-domain-cookie", { method: "POST" });
      await page.goto(`${origin("admin")}/`);
      const echo = JSON.parse((await api("/api/echo")).body);
      const shared = String(echo.cookie ?? "").includes("bp_spike_control=shared");
      const controlCookie = (await context.cookies()).find((c) => c.name === "bp_spike_control");
      await context.clearCookies({ name: "bp_spike_control" });
      expect(control.status === 200 && shared, "control cookie was not shared; host-only evidence would be inconclusive", { control, echoCookie: echo.cookie, controlCookie });
      return { controlCookieDomain: controlCookie?.domain, sentToAdmin: shared };
    });
    await check("CK-05", "Browser: Teacher logout does not affect the Admin session", async () => {
      await page.goto(`${origin("teacher")}/`);
      const out = await api("/api/session/logout", { method: "POST" });
      const teacherAfter = await api("/api/session");
      await page.goto(`${origin("admin")}/`);
      const adminAfter = await api("/api/session");
      const remaining = (await context.cookies()).filter((c) => c.name === "bp_spike_session").map((c) => c.domain);
      expect(out.status === 200 && teacherAfter.status === 401 && adminAfter.status === 200 && JSON.stringify(remaining) === JSON.stringify(["admin.brightpath.test"]), "logout isolation failed", { teacherAfter: teacherAfter.status, adminAfter: adminAfter.status, remaining });
      return { teacherAfterLogout: teacherAfter.status, adminAfterTeacherLogout: adminAfter.status, remainingCookieDomains: remaining };
    });
    await check("BR-WS-01", "Browser: Admin page WebSocket via /api/updates (real Origin + cookie) round-trips", async () => {
      await page.goto(`${origin("admin")}/`);
      const outcome = await page.evaluate(() => new Promise((done) => {
        const messages = [];
        const socket = new WebSocket(`wss://${location.host}/api/updates`);
        socket.onmessage = (event) => { messages.push(String(event.data)); if (messages.length === 1) socket.send("ping"); if (event.data === "pong") socket.close(1000, "browser done"); };
        socket.onclose = (event) => done({ messages, code: event.code, wasClean: event.wasClean });
        socket.onerror = () => messages.push("error");
        setTimeout(() => done({ messages, timeout: true }), 8000);
      }));
      expect(outcome.messages[0]?.includes('"ready"') && outcome.messages.includes("pong") && outcome.code === 1000, "browser websocket failed", outcome);
      return outcome;
    });
    await check("BR-WS-02", "Browser: logged-out Teacher page WebSocket is refused", async () => {
      await page.goto(`${origin("teacher")}/`);
      const outcome = await page.evaluate(() => new Promise((done) => {
        const socket = new WebSocket(`wss://${location.host}/api/updates`);
        socket.onopen = () => done({ opened: true });
        socket.onclose = (event) => done({ opened: false, code: event.code });
        setTimeout(() => done({ timeout: true }), 8000);
      }));
      expect(outcome.opened === false, "unauthenticated browser socket opened", outcome);
      return { ...outcome, note: "Browsers do not expose the HTTP 401 body; Node test WS-01 records the status." };
    });
  } finally {
    await context.close();
  }
}

async function topologyTests() {
  await check("IND-01", "Teacher portal keeps serving while the Admin portal process is stopped", async () => {
    await stop("admin");
    const page = await request("teacher", "/classes/dummy-42");
    const api = await request("teacher", "/api/echo");
    let adminDown = false;
    try { await request("admin", "/"); } catch { adminDown = true; }
    expect(adminDown && page.status === 200 && api.status === 200, "teacher depends on admin", { adminDown, page: page.status, api: api.status });
    return { adminProcessStopped: adminDown, teacherPage: page.status, teacherApi: api.status };
  });
  await check("SB-16", "Shared API unavailable: portal pages still render and /api returns a controlled error", async () => {
    await stop("api");
    await sleep(1000);
    const page = await request("teacher", "/");
    const api = await request("teacher", "/api/echo");
    expect(page.status === 200 && api.status >= 500, "unexpected behaviour with API down", { page: page.status, api: api.status, body: api.text.slice(0, 300) });
    return { teacherPage: page.status, apiStatus: api.status, apiBody: api.json ?? api.text.slice(0, 200), proxyCaught: api.json?.error === "API_UNAVAILABLE" };
  });
}

// ---------------------------------------------------------------- main
async function main() {
  rmSync(runtime, { recursive: true, force: true });
  mkdirSync(runtime, { recursive: true });
  const started = new Date().toISOString();
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).stdout.trim();
  if (!skipBuild && !build()) throw new Error("build failed");
  for (const name of ["api", "teacher", "admin"]) if (!existsSync(configPath[name]())) throw new Error(`missing build output for ${name}`);
  cert = makeCertificate();
  try {
    await start("api");
    await Promise.all([start("teacher"), start("admin")]);
    record("IND-00", "Three independent wrangler dev processes started locally", "PASS", Object.fromEntries(Object.entries(processes).map(([name, { child }]) => [name, { pid: child.pid, port: PORTS[name] }])));
    await serviceBindingTests();
    await authTests();
    await webSocketTests();
    await controlTests();
    await staticTests();
    await browserTests();
    await topologyTests();
  } finally {
    for (const name of Object.keys(processes)) await stop(name);
  }
  const summary = results.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
  const evidence = { sourceHead: head, started, finished: new Date().toISOString(), node: process.version, wrangler: (useTopLevelWrangler ? spawnSync(bin("wrangler"), ["--version"], { encoding: "utf8", env: wranglerEnv() }) : spawnSync(process.execPath, [pluginWrangler, "--version"], { encoding: "utf8", env: wranglerEnv() })).stdout.trim().split("\n").pop(),
    wranglerMode: useTopLevelWrangler ? "toplevel (sanitized generated config)" : "vite-plugin pinned wrangler",
    upstreamProtocol: upstreamProtocol, summary, results };
  writeFileSync(join(runtime, "evidence.json"), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(summary), `evidence: ${join(runtime, "evidence.json")}`);
  process.exitCode = summary.FAIL || summary.BLOCKED ? 1 : 0;
}

main().catch(async (error) => {
  console.error(error);
  for (const name of Object.keys(processes)) await stop(name);
  process.exitCode = 1;
});
