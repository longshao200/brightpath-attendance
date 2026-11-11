// Shared API Worker runtime behaviour beyond golden equality: named entrypoints,
// identity-header stripping, generic binding errors, WebSocket /api/updates through a
// portal binding, post-commit publication (ctx.waitUntil -> TeacherUpdates bound
// cross-script), and scheduled() compatibility. Run with `npm run test:shared-api`.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { HOSTS, IDS, PERSONAS, postgresAvailable, requester, startPostgres, startTopology } from "./harness.mjs";

const MUTATION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const json = async (response) => ({ status: response.status, headers: response.headers, body: await response.json().catch(() => null) });

async function openSocket(mf, host, cookies, origin = `https://${host}`) {
  const response = await mf.dispatchFetch(`https://${host}/api/updates`, { headers: { upgrade: "websocket", cookie: cookies.join("; "), origin } });
  if (response.status !== 101) return { status: response.status, body: await response.text() };
  const socket = response.webSocket;
  const messages = [];
  const state = { status: 101, socket, messages, closed: null };
  socket.addEventListener("message", (event) => messages.push(String(event.data)));
  socket.addEventListener("close", (event) => { state.closed = { code: event.code, reason: event.reason }; });
  socket.accept();
  return state;
}
const waitFor = async (predicate, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (predicate()) return true; await new Promise((r) => setTimeout(r, 25)); } return predicate(); };

describe("Shared API Worker runtime", { skip: postgresAvailable() ? false : "BLOCKED: local PostgreSQL 16 server binaries unavailable" }, () => {
  let pg, topo, send;
  before(async () => { pg = await startPostgres(); try { topo = await startTopology(pg); } catch (error) { pg.stop(); pg = null; throw error; } send = requester(topo.mf); });
  after(async () => { await topo?.dispose(); pg?.stop(); });

  test("the API default export exposes no public surface", async () => {
    const r = await json(await send(HOSTS.apiDirect, "/api/auth/me", { cookies: PERSONAS.admin }));
    assert.deepEqual([r.status, r.body], [404, { error: "Not found." }]);
  });

  test("portal identity comes from the bound entrypoint; client identity headers are stripped", async () => {
    const spoof = { "x-brightpath-portal": "ADMIN", "X-BrightPath-Audience": "ADMIN", "x-brightpath-role": "MAIN_ADMIN", "x-brightpath-actor": "MAIN_ADMIN" };
    const viaTeacher = await send(HOSTS.teacher, "/api/auth/me", { cookies: PERSONAS.teacherOne, headers: spoof });
    assert.equal(viaTeacher.headers.get("x-shared-api-portal"), "TEACHER");
    assert.deepEqual(viaTeacher.headers.get("x-shared-api-stripped").split(",").sort(), ["x-brightpath-actor", "x-brightpath-audience", "x-brightpath-portal", "x-brightpath-role"]);
    assert.equal((await viaTeacher.json()).user.role, "TEACHER");
    const viaAdmin = await send(HOSTS.admin, "/api/auth/me", { cookies: PERSONAS.admin, headers: { "x-brightpath-portal": "TEACHER" } });
    assert.equal(viaAdmin.headers.get("x-shared-api-portal"), "ADMIN");
    assert.equal(viaAdmin.headers.get("x-shared-api-stripped"), "x-brightpath-portal");
    const clean = await send(HOSTS.admin, "/api/auth/me", { cookies: PERSONAS.admin, headers: { "x-brightpath-mutation-id": MUTATION_ID } });
    assert.equal(clean.headers.get("x-shared-api-stripped"), "-");
  });

  test("Set-Cookie from the real login handler reaches the client through the portal binding", async () => {
    const response = await send(HOSTS.admin, "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: { username: "Fixture Admin", password: "local-fixture-password" } });
    const cookies = response.headers.getSetCookie();
    assert.equal(response.status, 200);
    assert.equal(cookies.length, 1);
    assert.match(cookies[0], /^brightpath_session=[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=1209600$/);
    const me = await json(await send(HOSTS.admin, "/api/auth/me", { cookies: [cookies[0].split(";")[0]] }));
    assert.equal(me.body.user.role, "MAIN_ADMIN");
  });

  test("a failed Service Binding invocation returns a generic 502 with a correlation ID and no internal detail", async () => {
    const response = await send(HOSTS.broken, "/api/auth/me");
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.match(body.correlationId, /^[0-9a-f-]{36}$/);
    assert.equal(response.headers.get("x-brightpath-correlation-id"), body.correlationId);
    assert.equal(body.error, "BrightPath is temporarily unavailable. Please retry.");
    assert.doesNotMatch(JSON.stringify(body), /password|internal detail|secret/);
  });

  test("WebSocket /api/updates through the portal bindings: auth, Origin, handshake, post-commit publication with mutation id", async () => {
    const plain = await send(HOSTS.teacher, "/api/updates", { cookies: PERSONAS.teacherOne });
    assert.equal(plain.status, 400);
    const anonymous = await openSocket(topo.mf, HOSTS.teacher, []);
    assert.equal(anonymous.status, 401);
    const crossOrigin = await openSocket(topo.mf, HOSTS.teacher, PERSONAS.teacherOne, "https://evil.invalid");
    assert.equal(crossOrigin.status, 403);

    const teacher = await openSocket(topo.mf, HOSTS.teacher, PERSONAS.teacherOne);
    const admin = await openSocket(topo.mf, HOSTS.admin, PERSONAS.admin);
    assert.equal(teacher.status, 101);
    assert.equal(admin.status, 101);
    await waitFor(() => teacher.messages.length && admin.messages.length);
    assert.equal(JSON.parse(teacher.messages[0]).type, "ready");
    teacher.socket.send("ping");
    await waitFor(() => teacher.messages.includes("pong"));
    assert.ok(teacher.messages.includes("pong"));

    // Main Admin mutation through the Admin portal -> worker/index.ts capture -> commit
    // observation -> ctx.waitUntil(publishCommittedUpdate) -> TeacherUpdates (cross-script).
    const mutation = await send(HOSTS.admin, "/api/app", { method: "POST", cookies: PERSONAS.admin, headers: { "content-type": "application/json", "x-brightpath-mutation-id": MUTATION_ID }, body: { action: "enrol_student", classId: IDS.classOne, studentId: IDS.studentThree } });
    assert.equal(mutation.status, 200);
    const changed = (list) => list.map((m) => { try { return JSON.parse(m); } catch { return null; } }).find((m) => m?.type === "changed");
    await waitFor(() => changed(teacher.messages) && changed(admin.messages));
    const teacherEvent = changed(teacher.messages), adminEvent = changed(admin.messages);
    assert.ok(teacherEvent, `teacher received ${JSON.stringify(teacher.messages)}`);
    assert.deepEqual(teacherEvent.scopes.sort(), ["app", "attendance", "zoom"]);
    assert.equal(teacherEvent.mutationId, undefined, "mutation id is only echoed to the actor's own channel");
    assert.equal(adminEvent.mutationId, MUTATION_ID, "x-brightpath-mutation-id survived the portal binding and the entrypoint");
    teacher.socket.close(1000, "done");
    admin.socket.close(1000, "done");
  });

  test("WebSocket /api/updates enforces the portal audience, and a closed subscription can reconnect", async () => {
    // Phase 3B-2: the subscription authenticates through requireUser, so a session is only
    // accepted on its own portal; a mismatch looks exactly like signed out (401).
    assert.equal((await openSocket(topo.mf, HOSTS.admin, PERSONAS.teacherOne)).status, 401, "TEACHER session on the Admin portal");
    assert.equal((await openSocket(topo.mf, HOSTS.teacher, PERSONAS.admin)).status, 401, "ADMIN session on the Teacher portal");
    assert.equal((await openSocket(topo.mf, HOSTS.teacher, PERSONAS.viewAsOne)).status, 401, "Teacher View never runs on the Teacher portal");
    assert.equal((await openSocket(topo.mf, HOSTS.admin, PERSONAS.expired)).status, 401, "expired session");
    const viewing = await openSocket(topo.mf, HOSTS.admin, PERSONAS.viewAsOne);
    assert.equal(viewing.status, 101, "Main Admin in Teacher View subscribes through the Admin portal");
    viewing.socket.close(1000, "done");
    // Reconnection after a client close: a fresh subscription to the same per-user object is accepted.
    const first = await openSocket(topo.mf, HOSTS.teacher, PERSONAS.teacherOne);
    assert.equal(first.status, 101);
    await waitFor(() => first.messages.length);
    first.socket.close(1000, "client navigates away");
    const again = await openSocket(topo.mf, HOSTS.teacher, PERSONAS.teacherOne);
    assert.equal(again.status, 101);
    await waitFor(() => again.messages.length);
    assert.equal(JSON.parse(again.messages[0]).type, "ready");
    again.socket.close(1000, "done");
  });

  test("Teacher View cookie issued by the real handler works through the Admin portal", async () => {
    const enter = await send(HOSTS.admin, "/api/app", { method: "GET", cookies: PERSONAS.admin });
    assert.equal(enter.status, 200);
    const view = await send(HOSTS.admin, "/api/auth/teacher-view", { method: "POST", cookies: PERSONAS.admin, headers: { "content-type": "application/json" }, body: { teacherId: IDS.teacherOne } });
    const viewCookie = view.headers.getSetCookie()[0].split(";")[0];
    const me = await json(await send(HOSTS.admin, "/api/auth/me", { cookies: [...PERSONAS.admin, viewCookie] }));
    assert.deepEqual([me.body.user.role, me.body.user.actorRole, me.body.user.viewingAsTeacher?.id], ["TEACHER", "MAIN_ADMIN", IDS.teacherOne]);
    const google = await send(HOSTS.admin, "/api/google-calendar", { cookies: [...PERSONAS.admin, viewCookie] });
    assert.equal(google.status, 403);
  });

  test("scheduled() delegates to the unchanged production handler (no Cron trigger is configured)", async () => {
    const api = await topo.mf.getWorker("api");
    const legacy = await topo.mf.getWorker("legacy");
    const [apiResult, legacyResult] = await Promise.all([api.scheduled({ cron: "* * * * *", scheduledTime: new Date() }), legacy.scheduled({ cron: "* * * * *", scheduledTime: new Date() })]);
    assert.equal(apiResult.outcome, "ok");
    assert.equal(legacyResult.outcome, "ok");
  });
});
