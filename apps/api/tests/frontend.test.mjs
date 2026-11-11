// Phase 3B-2 portal FRONTEND Workers (apps/teacher, apps/admin), LOCAL ONLY: the built
// frontends run in Miniflare with their static assets and ONLY the Shared API Service
// Binding (exactly what their Staging configs declare). They serve the existing UI pages,
// forward /api/* (incl. the WebSocket upgrade) unchanged, and carry the portal identity
// only through the bound entrypoint.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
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
