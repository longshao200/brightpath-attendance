import type { DurableObjectState, WebSocket as WorkerSocket, WebSocketPair as WorkerPair, Response as WorkerResponse, Request as WorkerRequest } from "@cloudflare/workers-types/index.ts";
import { DurableObject } from "cloudflare:workers";

export type UpdateScope = "app" | "attendance" | "zoom";
const scopes = new Set(["app", "attendance", "zoom"]);

/** Private per-account invalidation channel. It never stores application rows. */
export class TeacherUpdates extends DurableObject<unknown> {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS update_revision (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, epoch TEXT NOT NULL)");
      ctx.storage.sql.exec("INSERT INTO update_revision VALUES(1,0,?) ON CONFLICT(singleton) DO NOTHING", crypto.randomUUID());
    });
  }
  // Only the dedicated staff-presence instance receives these RPCs.
  private presenceTable() {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS presence (account TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
    return sql;
  }

  async recordPresence(account: string, ageMs: number) {
    const expires = Date.now() + 300_000 - ageMs;
    this.presenceTable().exec(
      "INSERT INTO presence VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET expires = MAX(expires, excluded.expires)",
      account, expires,
    );
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(expires);
  }

  async recentStaff() {
    return this.presenceTable().exec<{ account: string; expires: number }>(
      "SELECT account, expires FROM presence WHERE expires > ? ORDER BY expires DESC, account", Date.now(),
    ).toArray();
  }

  revision() {
    return this.ctx.storage.sql.exec<{ revision: number; epoch: string }>("SELECT revision,epoch FROM update_revision WHERE singleton=1").one();
  }
  async notify(changed: UpdateScope[], committedAt: number, mutationId?: string) {
    const domains = [...new Set(changed)].filter(scope => scopes.has(scope));
    if (!domains.length) return;
    // Storage is updated before any WebSocket output. Eviction cannot reset the cursor.
    const version = this.ctx.storage.sql.exec<{ revision: number; epoch: string }>("UPDATE update_revision SET revision=revision+1 WHERE singleton=1 RETURNING revision,epoch").one();
    const message = JSON.stringify({ type: "changed", ...version, scopes: domains, committedAt, ...(typeof mutationId === "string" && /^[0-9a-f-]{36}$/i.test(mutationId) ? { mutationId } : {}) });
    for (const socket of this.ctx.getWebSockets()) {
      const lease = socket.deserializeAttachment() as { until: number };
      if (!lease || lease.until <= Date.now()) { socket.close(1008, "Reauthenticate"); continue; }
      try { socket.send(message); } catch { socket.close(1011, "Reconnect"); }
    }
  }
  // WebSocket upgrades use fetch (101/attached WebSocket); normal notification
  // calls use RPC. Only the authenticated outer Worker can access this binding.
  async fetch(request: WorkerRequest) {
    const until = Number(request.headers.get("x-brightpath-lease-until"));
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket" || !Number.isFinite(until) || until <= Date.now() || until > Date.now() + 61000) return new (Response as unknown as typeof WorkerResponse)("Invalid subscription", { status: 400 });
    const Pair = (globalThis as unknown as { WebSocketPair: typeof WorkerPair }).WebSocketPair;
    const pair = new Pair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ until });
    pair[1].send(JSON.stringify({ type: "ready", ...this.revision(), scopes: ["app", "attendance", "zoom"] }));
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || until < alarm) await this.ctx.storage.setAlarm(until);
    return new (Response as unknown as typeof WorkerResponse)(null, { status: 101, webSocket: pair[0] });
  }
  webSocketMessage(socket: WorkerSocket, message: string | ArrayBuffer) {
    if (message !== "ping") { socket.close(1008, "Read-only channel"); return; }
    const lease = socket.deserializeAttachment() as { until: number };
    if (!lease || lease.until <= Date.now()) socket.close(1008, "Reauthenticate");
    else socket.send("pong");
  }
  async alarm() {
    if (this.ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name='presence'").toArray().length) {
      const sql = this.presenceTable();
      sql.exec("DELETE FROM presence WHERE expires <= ?", Date.now());
      const { earliest } = sql.exec<{ earliest: number | null }>("SELECT MIN(expires) AS earliest FROM presence").one();
      if (earliest !== null) await this.ctx.storage.setAlarm(earliest);
      return;
    }
    let next = Infinity;
    for (const socket of this.ctx.getWebSockets()) {
      const lease = socket.deserializeAttachment() as { until: number };
      if (!lease || lease.until <= Date.now()) socket.close(1008, "Reauthenticate");
      else next = Math.min(next, lease.until);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
  }
  webSocketClose(socket: WorkerSocket) { socket.close(1000, "Closed"); }
  webSocketError(socket: WorkerSocket) { socket.close(1011, "Reconnect"); }
}
