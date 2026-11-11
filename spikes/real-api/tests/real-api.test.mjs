// TEST-ONLY Phase 3A proof: REAL BrightPath route handlers executing inside the
// independent API-only Worker, reached through named Service Binding entrypoints.
// Run with `npm run proof:real-api` (builds first). Not part of the CI shards.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { IDS, TOKENS, cookie, postgresAvailable, startPostgres, startTopology, writeEvidence } from "./harness.mjs";

const evidence = {};
const admin = [cookie.session(TOKENS.admin)];
const teacherOne = [cookie.session(TOKENS.teacherOne)];
const teacherTwo = [cookie.session(TOKENS.teacherTwo)];
const viewAsOne = [cookie.session(TOKENS.admin), cookie.teacherView(TOKENS.admin, IDS.teacherOne)];
const viewAsTwo = [cookie.session(TOKENS.admin), cookie.teacherView(TOKENS.admin, IDS.teacherTwo)];
const forgedView = [cookie.session(TOKENS.admin), cookie.teacherView(TOKENS.admin, IDS.teacherOne, true)];
const read = async (response) => { const text = await response.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } return { status: response.status, contentType: response.headers.get("content-type"), cacheControl: response.headers.get("cache-control"), json, text: json ? undefined : text.slice(0, 200) }; };

for (const database of ["d1", "postgres"]) {
  describe(`real API-only Worker on ${database === "d1" ? "local D1 (SQLite)" : "local PostgreSQL via local Hyperdrive binding"}`, { skip: database === "postgres" && !postgresAvailable() ? "BLOCKED: local PostgreSQL 16 server binaries unavailable" : false }, () => {
    let topology, postgres;
    const log = (key, value) => { (evidence[database] ??= {})[key] = value; return value; };
    before(async () => {
      if (database === "postgres") postgres = startPostgres();
      topology = await startTopology({ database, postgres });
    });
    after(async () => { await topology?.dispose(); postgres?.stop(); });

    test("GET /api/auth/me — real getUser: signed-out, roles, actorRole/effective role, Teacher View, forged/expired/disabled sessions", async () => {
      const r = Object.fromEntries(await Promise.all(Object.entries({
        none: [], admin, teacherOne, viewAsOne, forgedView,
        expired: [cookie.session(TOKENS.expired)], disabled: [cookie.session(TOKENS.disabled)],
      }).map(async ([name, cookies]) => [name, await read(await topology.admin("/api/auth/me", { cookies }))])));
      log("authMe", r);
      assert.deepEqual([r.none.status, r.none.json], [401, { user: null }]);
      assert.equal(r.admin.status, 200);
      assert.deepEqual({ role: r.admin.json.user.role, actorRole: r.admin.json.user.actorRole, viewing: r.admin.json.user.viewingAsTeacher, zoom: r.admin.json.user.zoomSchedulingEnabled }, { role: "MAIN_ADMIN", actorRole: "MAIN_ADMIN", viewing: null, zoom: true });
      assert.deepEqual({ role: r.teacherOne.json.user.role, actorRole: r.teacherOne.json.user.actorRole, teacherId: r.teacherOne.json.user.teacherId }, { role: "TEACHER", actorRole: "TEACHER", teacherId: IDS.teacherOne });
      assert.deepEqual({ role: r.viewAsOne.json.user.role, actorRole: r.viewAsOne.json.user.actorRole, teacherId: r.viewAsOne.json.user.teacherId, viewing: r.viewAsOne.json.user.viewingAsTeacher }, { role: "TEACHER", actorRole: "MAIN_ADMIN", teacherId: IDS.teacherOne, viewing: { id: IDS.teacherOne, name: "Proof Teacher One" } });
      assert.deepEqual({ role: r.forgedView.json.user.role, viewing: r.forgedView.json.user.viewingAsTeacher }, { role: "MAIN_ADMIN", viewing: null });
      assert.equal(r.expired.status, 401);
      assert.equal(r.disabled.status, 401);
    });

    test("GET /api/app — real bootstrap: 401 signed-out; Main Admin sees both Classes; Teacher and Teacher View see only assigned Class", async () => {
      const r = {};
      for (const [name, cookies] of Object.entries({ none: [], admin, teacherOne, teacherTwo, viewAsOne })) {
        const response = await read(await topology.admin("/api/app", { cookies }));
        r[name] = { status: response.status, cacheControl: response.cacheControl, user: response.json?.user ? { role: response.json.user.role, actorRole: response.json.user.actorRole } : response.json?.user, classIds: response.json?.classes?.map((row) => row.id).sort(), studentIds: response.json?.students?.map((row) => row.id).sort(), topLevelKeys: response.json ? Object.keys(response.json).sort() : null, error: response.json?.error };
      }
      log("appGet", r);
      assert.equal(r.none.status, 401);
      assert.deepEqual(r.admin.classIds, [IDS.classOne, IDS.classTwo]);
      assert.deepEqual(r.teacherOne.classIds, [IDS.classOne]);
      assert.deepEqual(r.teacherTwo.classIds, [IDS.classTwo]);
      assert.deepEqual(r.viewAsOne.classIds, [IDS.classOne]);
      assert.deepEqual(r.viewAsOne.user, { role: "TEACHER", actorRole: "MAIN_ADMIN" });
    });

    test("POST /api/app — read-only actions class_roster and search_students keep ensureClassAccess semantics", async () => {
      const roster = (cookies, classId) => topology.teacher("/api/app", { method: "POST", cookies, headers: { "content-type": "application/json" }, body: { action: "class_roster", classId } });
      const r = {
        adminClassTwo: await read(await roster(admin, IDS.classTwo)),
        teacherOneOwn: await read(await roster(teacherOne, IDS.classOne)),
        teacherOneOther: await read(await roster(teacherOne, IDS.classTwo)),
        viewAsOneOwn: await read(await roster(viewAsOne, IDS.classOne)),
        viewAsOneOther: await read(await roster(viewAsOne, IDS.classTwo)),
        signedOut: await read(await roster([], IDS.classOne)),
        search: await read(await topology.teacher("/api/app", { method: "POST", cookies: teacherOne, headers: { "content-type": "application/json" }, body: { action: "search_students", classId: IDS.classOne, query: "proof student" } })),
      };
      const ids = (x) => x.json?.roster?.map((row) => row.student_id ?? row.id).sort();
      log("appPostReadOnly", Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { status: v.status, cacheControl: v.cacheControl, error: v.json?.error, ids: ids(v) ?? v.json?.students?.map((s) => s.id).sort() }])));
      assert.equal(r.adminClassTwo.status, 200);
      assert.deepEqual(ids(r.adminClassTwo), ["proof-student-3"]);
      assert.deepEqual(ids(r.teacherOneOwn), ["proof-student-1", "proof-student-2"]);
      assert.equal(r.teacherOneOwn.cacheControl, "private, no-store, max-age=0");
      assert.deepEqual([r.teacherOneOther.status, r.teacherOneOther.json], [403, { error: "Class not found or access denied." }]);
      assert.equal(r.viewAsOneOwn.status, 200);
      assert.equal(r.viewAsOneOther.status, 403);
      assert.equal(r.signedOut.status, 401);
      assert.equal(r.search.status, 200);
      assert.deepEqual(r.search.json.students.map((s) => s.id).sort(), ["proof-student-1", "proof-student-2", "proof-student-3"]);
    });

    test("GET /api/zoom-schedule — real authorize(): Main Admin; Teacher only with zoom_scheduling_enabled; Teacher View uses the viewed Teacher's flag", async () => {
      const r = {};
      for (const [name, cookies] of Object.entries({ none: [], admin, teacherOne, teacherTwo, viewAsOne, viewAsTwo })) {
        const response = await read(await topology.admin("/api/zoom-schedule?weekStart=2026-11-09", { cookies }));
        r[name] = { status: response.status, cacheControl: response.cacheControl, canApprove: response.json?.canApprove, teacherId: response.json?.teacherId, weekStart: response.json?.weekStart, requestClassIds: response.json?.requestClasses?.map((row) => row.id).sort(), error: response.json?.error };
      }
      log("zoomScheduleGet", r);
      assert.equal(r.none.status, 401);
      assert.deepEqual([r.admin.status, r.admin.canApprove, r.admin.weekStart], [200, true, "2026-11-09"]);
      assert.deepEqual([r.teacherOne.status, r.teacherOne.canApprove], [200, false]);
      assert.deepEqual([r.teacherTwo.status, r.teacherTwo.error], [403, "Zoom Schedule access denied."]);
      assert.deepEqual([r.viewAsOne.status, r.viewAsOne.canApprove, r.viewAsOne.teacherId], [200, false, IDS.teacherOne]);
      assert.equal(r.viewAsTwo.status, 403);
    });

    test("GET /api/google-calendar — real requireCalendarTeacher: only a real Teacher actor; Main Admin and Teacher View rejected; no Google call", async () => {
      const r = {};
      for (const [name, cookies] of Object.entries({ none: [], admin, teacherOne, teacherTwo, viewAsOne })) r[name] = await read(await topology.teacher("/api/google-calendar", { cookies }));
      log("googleCalendarGet", Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { status: v.status, cacheControl: v.cacheControl, connected: v.json?.connected, calendarName: v.json?.calendarName, error: v.json?.error }])));
      assert.equal(r.none.status, 401);
      assert.deepEqual([r.teacherOne.status, r.teacherOne.json.connected, r.teacherOne.json.calendarName, r.teacherOne.cacheControl], [200, true, "Proof Calendar", "private, no-store"]);
      assert.deepEqual([r.teacherTwo.status, r.teacherTwo.json.connected], [200, false]);
      assert.equal(r.admin.status, 403);
      assert.deepEqual([r.viewAsOne.status, r.viewAsOne.json.error], [403, "The Teacher must connect their own Google account while signed in."]);
    });

    test("Real worker/index.ts middleware runs in the API-only build: /api/updates guards", async () => {
      const plain = await read(await topology.teacher("/api/updates", { cookies: teacherOne }));
      const crossOrigin = await read(await topology.teacher("/api/updates", { cookies: teacherOne, headers: { upgrade: "websocket", origin: "https://evil.invalid" } }));
      const sameOrigin = await read(await topology.teacher("/api/updates", { cookies: teacherOne, headers: { upgrade: "websocket", origin: "https://teacher.proof.invalid" } }));
      log("middlewareUpdates", { plain, crossOrigin, sameOrigin });
      assert.deepEqual([plain.status, plain.json], [400, { error: "A WebSocket subscription is required." }]);
      assert.deepEqual([crossOrigin.status, crossOrigin.json], [403, { error: "Cross-origin subscription denied." }]);
      // TEACHER_UPDATES is intentionally NOT bound (no Durable Object transfer in this phase).
      assert.deepEqual([sameOrigin.status, sameOrigin.json], [503, { error: "Live update binding is not configured." }]);
    });

    test("Named entrypoints: portal identity comes from the binding; spoofed identity headers are stripped; mutation id preserved", async () => {
      const spoof = { "x-brightpath-portal": "ADMIN", "X-BrightPath-Audience": "ADMIN", "x-brightpath-role": "MAIN_ADMIN", "x-brightpath-mutation-id": "11111111-2222-4333-8444-555555555555", origin: "https://teacher.proof.invalid" };
      const viaTeacher = await read(await topology.teacher("/api/proof/context?x=1", { headers: spoof }));
      const viaAdmin = await read(await topology.admin("/api/proof/context", { headers: { "x-brightpath-portal": "TEACHER" } }));
      const direct = await read(await topology.apiDefault("/api/auth/me"));
      log("entrypoints", { viaTeacher: viaTeacher.json, viaAdmin: viaAdmin.json, directDefaultExport: direct });
      assert.equal(viaTeacher.json.portal, "TEACHER");
      assert.deepEqual(viaTeacher.json.identityHeaders, ["x-brightpath-mutation-id"]);
      assert.equal(viaTeacher.json.mutationId, "11111111-2222-4333-8444-555555555555");
      assert.equal(viaTeacher.json.url, "https://teacher.proof.invalid/api/proof/context?x=1");
      assert.equal(viaTeacher.json.origin, "https://teacher.proof.invalid");
      assert.equal(viaAdmin.json.portal, "ADMIN");
      assert.deepEqual(viaAdmin.json.identityHeaders, []);
      assert.deepEqual([direct.status, direct.json], [404, { error: "Use a portal entrypoint." }]);
    });

    test("cloudflare:workers waitUntil from a route handler completes after the response, with the entrypoint context", async () => {
      const token = `wait-${database}-${Date.now()}`;
      const first = await read(await topology.teacher(`/api/proof/context?waitUntil=${token}`));
      await new Promise((resolve) => setTimeout(resolve, 400));
      const check = await read(await topology.teacher(`/api/proof/context?check=${token}`));
      log("waitUntil", { first: first.status, result: check.json.waitUntilResult });
      assert.equal(first.status, 200);
      assert.equal(check.json.waitUntilResult, "done:TEACHER");
    });

    test("Current baseline: without session audience, either entrypoint accepts any valid session (portal audience enforcement needs the approved auth_sessions change)", async () => {
      const teacherViaAdmin = await read(await topology.admin("/api/auth/me", { cookies: teacherOne }));
      const adminViaTeacher = await read(await topology.teacher("/api/auth/me", { cookies: admin }));
      log("crossPortalBaseline", { teacherViaAdmin: teacherViaAdmin.status, adminViaTeacher: adminViaTeacher.status });
      assert.equal(teacherViaAdmin.status, 200);
      assert.equal(adminViaTeacher.status, 200);
    });

    test("Error and method semantics of the real handlers are preserved", async () => {
      const unknownAction = await read(await topology.admin("/api/app", { method: "POST", cookies: admin, headers: { "content-type": "application/json" }, body: { action: "no_such_action" } }));
      const malformed = await read(await topology.admin("/api/app", { method: "POST", cookies: admin, headers: { "content-type": "application/json" }, body: "{not json" }));
      const missingClass = await read(await topology.admin("/api/app", { method: "POST", cookies: admin, headers: { "content-type": "application/json" }, body: { action: "class_roster" } }));
      const unexportedMethod = await read(await topology.admin("/api/zoom-schedule", { method: "POST", cookies: admin, headers: { "content-type": "application/json" }, body: { action: "submit" } }));
      const unknownRoute = await read(await topology.admin("/api/not-in-this-build", { cookies: admin }));
      log("errors", { unknownAction, malformed, missingClass, unexportedMethod, unknownRoute });
      assert.ok(unknownAction.status >= 400 && unknownAction.status < 500, `unknown action ${unknownAction.status}`);
      assert.ok(malformed.status >= 400, `malformed ${malformed.status}`);
      assert.equal(missingClass.status, 400);
      assert.equal(unexportedMethod.status, 405);
      assert.equal(unknownRoute.status, 404);
    });

    test("No external network request left the API Worker", () => {
      log("outbound", topology.outbound);
      assert.deepEqual(topology.outbound, []);
    });
  });
}

after(() => writeEvidence("real-api-evidence", evidence));
