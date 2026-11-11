// TEST-ONLY shared API Worker for the Phase 2A portal-split spike.
// Dummy fixtures only. No BrightPath business logic, database or provider access.
import { DurableObject } from "cloudflare:workers";
import { PORTAL_HEADER, PORTALS, type Portal } from "../../shared/portal-proxy.mjs";
import { SESSION_COOKIE, clearedSessionCookie, readCookie, sessionCookie } from "../../shared/session-cookie.mjs";

type Role = "TEACHER" | "MAIN_ADMIN";
type Session = { id: string; username: string; role: Role; portal: Portal };
interface Env {
  SESSIONS: DurableObjectNamespace<SpikeSessions>;
  UPDATES: DurableObjectNamespace<SpikeUpdates>;
  SPIKE_LEASE_MS?: string;
}

const FIXTURE_USERS: Record<string, Role> = { "teacher.fixture": "TEACHER", "admin.fixture": "MAIN_ADMIN" };
const PORTAL_ROLE: Record<Portal, Role> = { teacher: "TEACHER", admin: "MAIN_ADMIN" };
const cancellations = new Map<string, string>();
let apiIsolateId: string | null = null;
const isolateId = () => (apiIsolateId ??= crypto.randomUUID());

export class SpikeSessions extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL, portal TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)");
  }
  create(username: string, role: Role, portal: Portal): Session {
    const id = crypto.randomUUID();
    this.ctx.storage.sql.exec("INSERT INTO sessions (id, username, role, portal) VALUES (?, ?, ?, ?)", id, username, role, portal);
    return { id, username, role, portal };
  }
  find(id: string): Session | null {
    const rows = this.ctx.storage.sql.exec<Session>("SELECT id, username, role, portal FROM sessions WHERE id=? AND revoked=0", id).toArray();
    return rows[0] ?? null;
  }
  revoke(id: string): boolean {
    return this.ctx.storage.sql.exec("UPDATE sessions SET revoked=1 WHERE id=? AND revoked=0", id).rowsWritten > 0;
  }
}

/** Mirrors the TeacherUpdates lease pattern: hibernatable sockets, lease in the attachment, alarm-driven expiry. */
export class SpikeUpdates extends DurableObject<Env> {
  async fetch(request: Request) {
    const until = Number(request.headers.get("x-spike-lease-until"));
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket" || !Number.isFinite(until) || until <= Date.now()) return new Response("Invalid subscription", { status: 400 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ until, portal: request.headers.get("x-spike-portal") });
    pair[1].send(JSON.stringify({ type: "ready", portal: request.headers.get("x-spike-portal"), leaseUntil: until }));
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || until < alarm) await this.ctx.storage.setAlarm(until);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  notify(message: string) {
    let delivered = 0;
    for (const socket of this.ctx.getWebSockets()) {
      const lease = socket.deserializeAttachment() as { until: number } | null;
      if (!lease || lease.until <= Date.now()) { socket.close(1008, "Reauthenticate"); continue; }
      socket.send(JSON.stringify({ type: "changed", message })); delivered++;
    }
    return delivered;
  }
  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    const lease = socket.deserializeAttachment() as { until: number } | null;
    if (!lease || lease.until <= Date.now()) { socket.close(1008, "Reauthenticate"); return; }
    if (message === "ping") socket.send("pong");
    else if (message === "close-please") socket.close(1000, "Client requested close");
    else socket.close(1008, "Read-only channel");
  }
  debug() {
    return { ...(this.ctx.storage.kv.get("debug") as Record<string, number> | undefined ?? { alarms: 0, leaseCloses: 0 }), openSockets: this.ctx.getWebSockets().length };
  }
  private count(key: "alarms" | "leaseCloses") {
    const current = (this.ctx.storage.kv.get("debug") as Record<string, number> | undefined) ?? { alarms: 0, leaseCloses: 0 };
    current[key] = (current[key] ?? 0) + 1;
    this.ctx.storage.kv.put("debug", current);
  }
  async alarm() {
    this.count("alarms");
    let next = Infinity;
    for (const socket of this.ctx.getWebSockets()) {
      const lease = socket.deserializeAttachment() as { until: number } | null;
      if (!lease || lease.until <= Date.now()) { this.count("leaseCloses"); socket.close(1008, "Reauthenticate"); }
      else next = Math.min(next, lease.until);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
  }
  webSocketClose(socket: WebSocket, code: number) { try { socket.close(code === 1005 ? 1000 : code, "Closed"); } catch { /* already closed */ } }
}

function portalOf(request: Request): Portal | null {
  const value = request.headers.get(PORTAL_HEADER);
  return value && (PORTALS as readonly string[]).includes(value) ? value as Portal : null;
}
const sessions = (env: Env) => env.SESSIONS.getByName("fixture-sessions");

async function currentSession(request: Request, env: Env, portal: Portal): Promise<Session | null> {
  const id = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  if (!id) return null;
  const session = await sessions(env).find(id);
  // A session is bound to the portal that created it.
  return session && session.portal === portal ? session : null;
}

function echo(request: Request, portal: Portal, body: unknown) {
  const url = new URL(request.url);
  return {
    method: request.method,
    url: request.url,
    host: url.host,
    hostHeader: request.headers.get("host"),
    origin: request.headers.get("origin"),
    cookie: request.headers.get("cookie"),
    contentType: request.headers.get("content-type"),
    query: Object.fromEntries(url.searchParams),
    portal,
    apiIsolateId: isolateId(),
    internalHeaders: [...request.headers.keys()].filter((name) => name.startsWith("x-brightpath-")),
    forwardedHeaders: Object.fromEntries([...request.headers].filter(([name]) => /^(x-forwarded-|cf-|x-real-ip)/.test(name))),
    body,
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const portal = portalOf(request);
    // The API is only meant to be reached through a portal Service Binding.
    if (!portal) return Response.json({ error: "PORTAL_REQUIRED" }, { status: 400 });
    const path = url.pathname;

    if (path === "/api/echo") {
      let body: unknown = null;
      if (request.method !== "GET" && request.method !== "HEAD") {
        const text = await request.text();
        try { body = JSON.parse(text); } catch { body = text; }
      }
      return Response.json(echo(request, portal, body), { headers: { "x-spike-api": "shared-api" } });
    }

    if (path === "/api/session/login" && request.method === "POST") {
      const { username } = await request.json() as { username?: string };
      const role = username ? FIXTURE_USERS[username] : undefined;
      if (!username || !role) return Response.json({ error: "INVALID_FIXTURE_USER" }, { status: 401 });
      if (PORTAL_ROLE[portal] !== role) return Response.json({ error: "PORTAL_ROLE_MISMATCH", portal, role }, { status: 403 });
      const session = await sessions(env).create(username, role, portal);
      return Response.json({ user: { username, role }, portal }, { headers: { "set-cookie": sessionCookie(session.id) } });
    }

    if (path === "/api/session" && request.method === "GET") {
      const session = await currentSession(request, env, portal);
      return session ? Response.json({ user: { username: session.username, role: session.role }, portal }) : Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
    }

    if (path === "/api/session/logout" && request.method === "POST") {
      const id = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
      const revoked = id ? await sessions(env).revoke(id) : false;
      return Response.json({ ok: true, revoked }, { headers: { "set-cookie": clearedSessionCookie() } });
    }

    if (path === "/api/teacher/resource" || path === "/api/admin/resource") {
      const required: Portal = path.startsWith("/api/teacher/") ? "teacher" : "admin";
      if (portal !== required) return Response.json({ error: "PORTAL_FORBIDDEN", portal, required }, { status: 403 });
      const session = await currentSession(request, env, portal);
      if (!session) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
      if (session.role !== PORTAL_ROLE[required]) return Response.json({ error: "ROLE_FORBIDDEN" }, { status: 403 });
      return Response.json({ resource: `${required}-dummy-resource`, user: session.username });
    }

    if (path.startsWith("/api/status/")) {
      const status = Number(path.slice("/api/status/".length));
      return new Response(`status ${status}`, { status, headers: { "content-type": "text/plain; charset=utf-8", "x-spike-api": "shared-api" } });
    }

    if (path === "/api/test/multi-cookie") {
      const headers = new Headers({ "content-type": "application/json" });
      headers.append("set-cookie", "bp_spike_a=1; HttpOnly; Secure; SameSite=Lax; Path=/");
      headers.append("set-cookie", "bp_spike_b=2; HttpOnly; Secure; SameSite=Lax; Path=/");
      return new Response(JSON.stringify({ cookies: 2 }), { headers });
    }

    if (path === "/api/error") throw new Error("Spike API deliberate exception");

    if (path === "/api/slow") {
      const id = url.searchParams.get("id") ?? "unnamed";
      cancellations.set(id, "started");
      let timer: ReturnType<typeof setInterval> | null = null;
      const stop = () => { if (timer !== null) clearInterval(timer); };
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          let ticks = 0;
          timer = setInterval(() => {
            ticks++;
            try { controller.enqueue(encoder.encode(`tick ${ticks}\n`)); } catch { stop(); }
            if (ticks >= 40) { stop(); cancellations.set(id, "completed"); controller.close(); }
          }, 250);
        },
        cancel() { stop(); cancellations.set(id, "cancelled"); },
      });
      request.signal?.addEventListener?.("abort", () => { if (cancellations.get(id) === "started") cancellations.set(id, "aborted-signal"); });
      return new Response(stream, { headers: { "content-type": "text/plain; charset=utf-8" } });
    }

    if (path === "/api/debug/cancellation") {
      return Response.json({ id: url.searchParams.get("id"), state: cancellations.get(url.searchParams.get("id") ?? "") ?? null });
    }

    if (path === "/api/test/control-parent-domain-cookie" && request.method === "POST") {
      // Negative control ONLY: proves the browser test can detect a shared parent-Domain cookie.
      const domain = url.hostname.split(".").slice(1).join(".");
      return Response.json({ domain }, { headers: { "set-cookie": `bp_spike_control=shared; Domain=${domain}; Secure; SameSite=Lax; Path=/` } });
    }

    if (path === "/api/updates") {
      if (request.method !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket") return Response.json({ error: "A WebSocket subscription is required." }, { status: 400 });
      // Same rule as the current BrightPath Worker: the browser Origin must equal the URL origin it connected to.
      if (request.headers.get("origin") !== url.origin) return Response.json({ error: "Cross-origin subscription denied.", origin: request.headers.get("origin"), expected: url.origin }, { status: 403 });
      const session = await currentSession(request, env, portal);
      if (!session) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
      const lease = Number(env.SPIKE_LEASE_MS ?? 60000);
      return env.UPDATES.getByName(`${portal}:${session.username}`).fetch(new Request("https://spike-updates/subscribe", { headers: { upgrade: "websocket", "x-spike-lease-until": String(Date.now() + lease), "x-spike-portal": portal } }));
    }

    if (path === "/api/debug/updates") {
      const session = await currentSession(request, env, portal);
      if (!session) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
      return Response.json(await env.UPDATES.getByName(`${portal}:${session.username}`).debug());
    }

    if (path === "/api/updates/notify" && request.method === "POST") {
      const session = await currentSession(request, env, portal);
      if (!session) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
      const delivered = await env.UPDATES.getByName(`${portal}:${session.username}`).notify(`changed-by-${portal}`);
      return Response.json({ delivered });
    }

    return Response.json({ error: "NOT_FOUND", path }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
