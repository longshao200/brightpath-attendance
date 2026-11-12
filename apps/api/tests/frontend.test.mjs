// Phase 3B-2 portal FRONTEND Workers (apps/teacher, apps/admin), LOCAL ONLY: the built
// frontends run in Miniflare with their static assets and ONLY the Shared API Service
// Binding (exactly what their Staging configs declare). They serve the existing UI pages,
// forward /api/* (incl. the WebSocket upgrade) unchanged, and carry the portal identity
// only through the bound entrypoint.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOSTS, IDS, PASSWORD, PERSONAS, postgresAvailable, requester, startPostgres, startTopology } from "./harness.mjs";

describe("portal frontend Workers (built output, local Miniflare)", { skip: postgresAvailable() ? false : "BLOCKED: local PostgreSQL 16 server binaries unavailable" }, () => {
  let pg, topo, send;
  before(async () => { pg = await startPostgres(); try { topo = await startTopology(pg, { frontends: true }); } catch (error) { pg.stop(); pg = null; throw error; } send = requester(topo.mf); });
  after(async () => { await topo?.dispose(); pg?.stop(); });

  test("each frontend serves the existing UI pages and static assets", async () => {
    for (const host of [HOSTS.teacherFrontend, HOSTS.adminFrontend]) {
      const page = await send(host, "/");
      assert.equal(page.status, 200, host);
      assert.match(page.headers.get("content-type") ?? "", /text\/html/);
      assert.match(await page.text(), /BrightPath Tuition Centre/);
      for (const path of ["/activate", "/reset-teacher", "/qr", "/reports"]) assert.equal((await send(host, path)).status, 200, `${host}${path}`);
    }
    // Static files are bound as ASSETS (Cloudflare serves them before the Worker; Miniflare's
    // hostname routes bypass that asset router locally, so the binding is checked directly).
    for (const name of ["teacher-frontend", "admin-frontend"]) {
      const { ASSETS } = await topo.mf.getBindings(name);
      const icon = await ASSETS.fetch("https://assets.invalid/favicon.svg");
      assert.equal(icon.status, 200, name);
      assert.match(await icon.text(), /<svg/);
    }
  });

  test("Teacher frontend serves its own Teacher Portal composition and no Main Admin recovery page", async () => {
    const page = await (await send(HOSTS.teacherFrontend, "/")).text();
    assert.match(page, /Teacher Portal/, "signed-out Teacher entry renders the Teacher Portal sign-in");
    assert.doesNotMatch(page, /Main Admin Portal/);
    assert.equal((await send(HOSTS.teacherFrontend, "/recover-admin")).status, 404, "Main Admin recovery is outside the Teacher route tree");
    assert.equal((await send(HOSTS.adminFrontend, "/recover-admin")).status, 200, "Admin portal keeps Main Admin recovery");
  });

  test("Admin frontend serves its own Main Admin Portal composition", async () => {
    const page = await (await send(HOSTS.adminFrontend, "/")).text();
    assert.match(page, /Main Admin Portal/, "signed-out Admin entry renders the Main Admin Portal sign-in");
    assert.doesNotMatch(page, /Teacher Portal/);
    assert.match(await (await send(HOSTS.adminFrontend, "/reports")).text(), /Main Admin Portal|Checking your session/);
  });

  test("/api/* is forwarded to the Shared API with the portal fixed by the bound entrypoint", async () => {
    const teacherMe = await send(HOSTS.teacherFrontend, "/api/auth/me", { cookies: PERSONAS.teacherOne, headers: { "x-brightpath-portal": "ADMIN", "x-brightpath-role": "MAIN_ADMIN" } });
    assert.equal(teacherMe.status, 200);
    assert.equal((await teacherMe.json()).user.role, "TEACHER");
    assert.equal(teacherMe.headers.get("x-shared-api-portal"), "TEACHER", "Teacher frontend -> TeacherPortalApi");
    assert.match(teacherMe.headers.get("x-shared-api-stripped") ?? "", /x-brightpath-portal/, "forged identity headers stripped");
    assert.equal((await send(HOSTS.teacherFrontend, "/api/auth/me", { cookies: PERSONAS.admin })).status, 401, "ADMIN session refused on the Teacher frontend");
    const adminMe = await send(HOSTS.adminFrontend, "/api/auth/me", { cookies: PERSONAS.admin });
    assert.equal(adminMe.status, 200);
    assert.equal(adminMe.headers.get("x-shared-api-portal"), "ADMIN");
    assert.equal((await send(HOSTS.adminFrontend, "/api/auth/me", { cookies: PERSONAS.teacherOne })).status, 401, "TEACHER session refused on the Admin frontend");
    const roster = await send(HOSTS.teacherFrontend, "/api/app", { method: "POST", cookies: PERSONAS.teacherOne, headers: { "content-type": "application/json" }, body: { action: "class_roster", classId: IDS.classOne } });
    assert.equal(roster.status, 200);
  });

  test("login through a frontend sets a host-only session cookie for that frontend's portal", async () => {
    const login = await send(HOSTS.teacherFrontend, "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: { username: "Fixture Teacher Two", password: PASSWORD } });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().find((value) => value.startsWith("brightpath_session="));
    assert.ok(cookie && !/Domain=/i.test(cookie) && /HttpOnly/.test(cookie), cookie);
    assert.equal(pg.query("fixture_api", "SELECT portal_audience FROM auth_sessions WHERE account_id='fx-account-t2' ORDER BY created_at DESC LIMIT 1"), "TEACHER");
    const refused = await send(HOSTS.adminFrontend, "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: { username: "Fixture Teacher Two", password: PASSWORD } });
    assert.equal(refused.status, 403);
  });

  test("the /api/updates WebSocket upgrade passes through the frontend to the Shared API", async () => {
    const response = await topo.mf.dispatchFetch(`https://${HOSTS.teacherFrontend}/api/updates`, { headers: { upgrade: "websocket", cookie: PERSONAS.teacherOne.join("; "), origin: `https://${HOSTS.teacherFrontend}` } });
    assert.equal(response.status, 101);
    const socket = response.webSocket; const messages = [];
    socket.addEventListener("message", (event) => messages.push(String(event.data)));
    socket.accept();
    const end = Date.now() + 5000; while (!messages.length && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    assert.equal(JSON.parse(messages[0]).type, "ready");
    socket.close(1000, "done");
    const crossOrigin = await topo.mf.dispatchFetch(`https://${HOSTS.teacherFrontend}/api/updates`, { headers: { upgrade: "websocket", cookie: PERSONAS.teacherOne.join("; "), origin: "https://evil.invalid" } });
    assert.equal(crossOrigin.status, 403);
  });

  test("frontends hold no database, R2, Durable Object or provider bindings and make no outbound requests", async () => {
    for (const name of ["teacher-frontend", "admin-frontend"]) {
      const bindings = await topo.mf.getBindings(name);
      assert.deepEqual(Object.keys(bindings).sort(), ["API", "ASSETS"], name);
    }
    assert.deepEqual(topo.outbound.api, []);
  });
});

// Phase 4/5 portal separation, BUILT output (no database needed): the Teacher frontend
// bundle contains no Main Admin-only screen code. Markers are strings that exist only in
// components/admin/main-admin-workspace.tsx (and the API routes it calls).
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const ADMIN_ONLY_MARKERS = [
  // Teachers management, Recovery Center, Enter/Return Teacher View
  "Copy / Regenerate Link", "Return to Main Admin", "Enter Teacher View for", "/api/system-recovery", "/api/auth/teacher-view", "preview_permanent_delete_teacher", "reset_teacher_password", "Full System Restore",
  // Main Admin Dashboard (summary tiles, All Lessons, Recent Attendance, week picker)
  "Active Students", "Recent Attendance", "All Lessons", "Closed attendance sessions will appear here automatically", "Date in week",
];
function builtText(dist) {
  const out = [];
  const walk = (dir) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.(m?js|html|json)$/.test(name)) out.push(readFileSync(path, "utf8")); } };
  walk(dist);
  return out.join("\n");
}
const builtDist = (app) => join(repoRoot, app, "dist");
describe("portal frontend bundles (built output)", { skip: ["apps/teacher", "apps/admin"].every((app) => existsSync(builtDist(app))) ? false : "BLOCKED: run npm run build:teacher-frontend and build:admin-frontend first" }, () => {
  test("Teacher frontend bundle excludes every Main Admin-only screen", () => {
    const teacher = builtText(builtDist("apps/teacher"));
    assert.match(teacher, /Sign in to BrightPath/, "Teacher bundle contains the shared workspace");
    for (const marker of ADMIN_ONLY_MARKERS) assert.equal(teacher.includes(marker), false, `Teacher bundle contains ${marker}`);
  });
  test("Admin frontend bundle keeps every Main Admin screen", () => {
    const admin = builtText(builtDist("apps/admin"));
    for (const marker of ADMIN_ONLY_MARKERS) assert.equal(admin.includes(marker), true, `Admin bundle is missing ${marker}`);
  });
});
