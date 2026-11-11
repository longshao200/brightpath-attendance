// Phase 3B-1A Shared API Worker: static/contract checks kept in the main suite.
// The executable proof (both builds + Miniflare + local PostgreSQL golden comparison)
// is `npm run test:shared-api` and is not part of the CI shards.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { forwardToSharedApi } from "../apps/api/portal-binding.mjs";

const root = new URL("../", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const jsonc = (path) => JSON.parse(read(path).replace(/^\s*\/\/.*$/gm, ""));
const walk = (dir) => readdirSync(join(root, dir)).flatMap((name) => statSync(join(root, dir, name)).isDirectory() ? walk(`${dir}/${name}`) : [`${dir}/${name}`]);
const HANDLER_NAMES = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "dynamic"]);

// The 28 routes and methods of docs/architecture/backend-extraction-contract.md §2.
const EXPECTED = {
  "/api/app": ["GET", "POST"],
  "/api/auth/account-recovery": ["POST"],
  "/api/auth/activate": ["POST"],
  "/api/auth/forgot-password": ["POST"],
  "/api/auth/login": ["POST"],
  "/api/auth/logout": ["POST"],
  "/api/auth/me": ["GET"],
  "/api/auth/recover-admin": ["POST"],
  "/api/auth/reset-password": ["POST"],
  "/api/auth/reset-teacher": ["POST"],
  "/api/auth/teacher-view": ["DELETE", "POST"],
  "/api/google-calendar": ["GET", "PATCH"],
  "/api/google-calendar/callback": ["GET"],
  "/api/google-calendar/connect": ["GET"],
  "/api/google-calendar/disconnect": ["POST"],
  "/api/internal/zoom-connectivity": ["POST"],
  "/api/qr": ["GET", "POST"],
  "/api/qr-download": ["GET", "POST"],
  "/api/qr-settings": ["GET", "POST"],
  "/api/recovery": ["GET", "POST"],
  "/api/reports": ["GET"],
  "/api/reports/excel": ["GET"],
  "/api/reports/pdf": ["GET"],
  "/api/system-recovery": ["GET", "POST"],
  "/api/test-jobs": ["POST"],
  "/api/zoom-hosts": ["GET"],
  "/api/zoom-import": ["GET", "POST"],
  "/api/zoom-schedule": ["GET", "POST"],
};
const routeOf = (file, prefix) => file.slice(prefix.length).replace(/^app/, "").replace(/\/route\.ts$/, "");
const exportedNames = (source) => [...source.matchAll(/^export (?:async function|function|const) ([A-Za-z_]+)/gm)].map((m) => m[1]).filter((n) => HANDLER_NAMES.has(n));

test("the legacy app still has exactly the 28 contract routes with the contract methods", () => {
  const legacy = walk("app/api").filter((f) => f.endsWith("/route.ts"));
  const actual = Object.fromEntries(legacy.map((f) => [routeOf(f, ""), exportedNames(read(f)).filter((n) => n !== "dynamic").sort()]));
  assert.deepEqual(actual, EXPECTED);
});

test("the Shared API app registers exactly the 28 routes, each a one-line re-export of the real handler", () => {
  const files = walk("apps/api/app").filter((f) => f.endsWith("/route.ts"));
  assert.equal(files.length, 28);
  const registry = {};
  for (const file of files) {
    const route = routeOf(file, "apps/api/");
    const code = read(file).replace(/^\s*\/\/.*$/gm, "").trim();
    const match = code.match(/^export \{ ([A-Za-z, ]+) \} from "@\/(app\/api\/[a-z/-]*?\/?route)";$/);
    assert.ok(match, `${file} must be a single re-export`);
    assert.equal(`/${match[2].replace(/^app/, "").replace(/\/route$/, "")}`.replace(/^\/\//, "/"), route, file);
    const source = read(`${match[2]}.ts`);
    assert.deepEqual(match[1].split(", ").sort(), exportedNames(source).sort(), `${file} re-exports every handler (and route config) of ${match[2]}.ts`);
    registry[route] = match[1].split(", ").filter((n) => n !== "dynamic").sort();
  }
  assert.deepEqual(registry, EXPECTED);
});

test("the Shared API entry wraps the unchanged production Worker in TeacherPortalApi / AdminPortalApi", () => {
  const entry = read("apps/api/worker/entry.ts");
  assert.match(entry, /import productionWorker from "\.\.\/\.\.\/\.\.\/worker\/index";/);
  assert.match(entry, /export class TeacherPortalApi extends PortalEntrypoint \{\n  fetch\(request: Request\) \{ return handleForPortal\("TEACHER"/);
  assert.match(entry, /export class AdminPortalApi extends PortalEntrypoint \{\n  fetch\(request: Request\) \{ return handleForPortal\("ADMIN"/);
  assert.match(entry, /runWithPortal\(portal, allowLegacySessions, \(\) => productionWorker\.fetch\(request, env, ctx\)\)/);
  assert.match(entry, /const allowLegacySessions = \(env as unknown as AudienceEnv\)\.PORTAL_ACCEPT_LEGACY_SESSIONS === "true";/, "the LEGACY transition flag defaults to off");
  assert.match(entry, /scheduled: productionWorker\.scheduled,/);
  assert.match(entry, /error: "Not found\." \}, \{ status: 404 \}/);
  assert.doesNotMatch(entry, /export \{ TeacherUpdates|export class TeacherUpdates/, "the Durable Object class stays owned by the legacy Worker");
  assert.doesNotMatch(entry, /error\.message|String\(error\)/, "internal exception details are never returned");
  assert.match(read("worker/index.ts"), /request\.headers\.get\("x-brightpath-mutation-id"\)/);
});

test("client portal-identity headers are stripped; mutation id and request data are kept", () => {
  const source = read("apps/api/worker/portal-context.ts");
  const pattern = new RegExp(source.match(/PORTAL_IDENTITY_HEADER = \/(.+)\/i;/)[1], "i");
  for (const name of ["x-brightpath-portal", "X-BrightPath-Portal", "x-brightpath-audience", "x-brightpath-actor", "x-brightpath-role", "x-brightpath-portal-override"]) assert.ok(pattern.test(name), name);
  for (const name of ["x-brightpath-mutation-id", "cookie", "origin", "content-type", "x-brightpath-portalx"]) assert.ok(!pattern.test(name), name);
});

test("portal-side forwarding returns the upstream response unchanged, including multiple Set-Cookie", async () => {
  const seen = [];
  const headers = new Headers({ "content-type": "application/pdf", "content-disposition": "attachment; filename=\"r.pdf\"" });
  headers.append("set-cookie", "a=1; Path=/; HttpOnly; Secure; SameSite=Lax");
  headers.append("set-cookie", "b=2; Path=/; HttpOnly; Secure; SameSite=Lax");
  const upstream = new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 207, headers });
  const request = new Request("https://teacher.example/api/reports/pdf?x=1", { method: "POST", body: "{}", headers: { cookie: "brightpath_session=t", origin: "https://teacher.example", "x-brightpath-mutation-id": "m" } });
  const response = await forwardToSharedApi(request, { fetch: async (r) => { seen.push(r); return upstream; } });
  assert.equal(seen[0], request, "the original Request object is forwarded");
  assert.equal(response, upstream, "the upstream Response object is returned");
  assert.deepEqual(response.headers.getSetCookie(), ["a=1; Path=/; HttpOnly; Secure; SameSite=Lax", "b=2; Path=/; HttpOnly; Secure; SameSite=Lax"]);
});

test("a failed binding becomes a generic 502 with a correlation ID; the exception is logged, not returned", async () => {
  const logged = [];
  const response = await forwardToSharedApi(new Request("https://admin.example/api/app"), { fetch: async () => { throw new TypeError("connect ECONNREFUSED internal-host password=secret"); } }, { error: (...args) => logged.push(args) });
  const body = await response.json();
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.match(body.correlationId, /^[0-9a-f-]{36}$/);
  assert.equal(response.headers.get("x-brightpath-correlation-id"), body.correlationId);
  assert.deepEqual(Object.keys(body).sort(), ["correlationId", "error"]);
  assert.doesNotMatch(JSON.stringify(body), /ECONNREFUSED|password|internal-host/);
  assert.deepEqual(logged, [["shared_api_binding_failed", { correlationId: body.correlationId, errorType: "TypeError" }]]);
});

test("the Shared API configuration is local-only and isolated from real deployments", () => {
  const config = jsonc("apps/api/wrangler.jsonc");
  assert.equal(config.name, "brightpath-shared-api-local");
  assert.ok(![jsonc("wrangler.staging.jsonc").name, jsonc("wrangler.test.jsonc").name].includes(config.name));
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  for (const key of ["routes", "route", "account_id", "hyperdrive", "d1_databases", "r2_buckets", "durable_objects", "migrations", "triggers", "vars", "secrets", "services"]) assert.equal(config[key], undefined, key);
  const scripts = JSON.parse(read("package.json")).scripts;
  assert.equal(scripts["build:shared-api"], "node scripts/build-shared-api.mjs");
  assert.equal(scripts["test:shared-api"], "node apps/api/scripts/run-tests.mjs");
  for (const [name, command] of Object.entries(scripts)) if (/deploy/.test(name)) assert.doesNotMatch(command, /apps\/api/, name);
  for (const file of ["apps/api/scripts/run-tests.mjs", "scripts/build-shared-api.mjs", "apps/api/tests/harness.mjs"]) assert.doesNotMatch(read(file), /"(deploy|publish|--remote)"|wrangler (deploy|publish)/, file);
  assert.match(read("apps/api/tests/harness.mjs"), /outboundService: block\("api"\)/);
});
