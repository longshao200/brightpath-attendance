"use client";

import { useEffect, useState } from "react";
import { Users } from "lucide-react";

const endpoint = "/api/account/online";
const activitySent = "brightpath:activity-sent";

export function StaffActivityTracker({ accountId }: { accountId: string }) {
  useEffect(() => {
    let lastSent = -Infinity;
    let latest = 0;
    let pending: number | undefined;
    let active = true;

    // Send the final interaction in a burst as well as the first one.
    function send() {
      window.clearTimeout(pending);
      pending = undefined;
      lastSent = performance.now();
      const ageMs = Math.floor(lastSent - latest);
      if (ageMs >= 300_000) return;
      void fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId, ageMs }),
        keepalive: true,
      }).then(response => {
        if (active && response.ok) window.dispatchEvent(new Event(activitySent));
      }).catch(() => { lastSent = -Infinity; });
    }
    function record(event?: Event) {
      if (event && !event.isTrusted) return;
      if (document.visibilityState !== "visible") {
        if (pending !== undefined) send();
        return;
      }
      latest = performance.now();
      const wait = 30_000 - (latest - lastSent);
      if (wait <= 0) send();
      else pending ??= window.setTimeout(send, wait);
    }
    record();
    const events = ["visibilitychange", "pointerdown", "keydown", "wheel"];
    for (const name of events) document.addEventListener(name, record, { passive: true });
    window.addEventListener("focus", record);
    return () => {
      active = false;
      window.clearTimeout(pending);
      for (const name of events) document.removeEventListener(name, record);
      window.removeEventListener("focus", record);
    };
  }, [accountId]);
  return null;
}

type Staff = { id: string; name: string; role: string; expires: number };

export function OnlineUsers() {
  const [users, setUsers] = useState<Staff[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let request: AbortController | undefined;
    let refresh: number;
    let expiry: number;
    async function load() {
      window.clearTimeout(refresh);
      request?.abort();
      if (document.visibilityState !== "visible") return;
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Activity unavailable");
        const { users: rows, now }: { users: Staff[]; now: number } = await response.json();
        if (controller.signal.aborted) return;
        setFailed(false);
        window.clearTimeout(expiry);
        const start = performance.now();
        function display() {
          const current = now + (performance.now() - start);
          const visible = rows.filter(row => row.expires > current);
          setUsers(visible);
          const oldest = visible.at(-1);
          if (oldest) expiry = window.setTimeout(display, Math.ceil(oldest.expires - current));
        }
        display();
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) refresh = window.setTimeout(load, 30_000);
      }
    }
    void load();
    document.addEventListener("visibilitychange", load);
    window.addEventListener(activitySent, load);
    return () => {
      request?.abort();
      window.clearTimeout(refresh);
      window.clearTimeout(expiry);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener(activitySent, load);
    };
  }, []);

  return (
    <section className="mb-6">
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        <Users className="size-4 text-sky-700" /> Online Users
        {!failed && users && <span className="rounded-full bg-sky-50 px-2 text-xs text-sky-800">{users.length}</span>}
      </h2>
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs text-slate-500">Active in the last 5 minutes</p>
        {failed || !users?.length ? (
          <p className="mt-3 text-sm text-slate-600">{failed ? "Activity unavailable" : users ? "No recent activity" : "Loading…"}</p>
        ) : (
          <ul className="mt-2 max-h-64 divide-y divide-slate-100 overflow-y-auto">
            {users.map(user => (
              <li key={user.id} className="flex items-center gap-2 py-2 text-sm">
                <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
                <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{user.name}</span>
                <span className="text-xs text-slate-500">{user.role === "MAIN_ADMIN" ? "Main Admin" : "Teacher"}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
