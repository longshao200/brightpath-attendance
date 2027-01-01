"use client";

import { reconcileLessonRequest } from "@/lib/lesson-request-reconciliation.mjs";
import { attendanceStatus } from "@/lib/attendance-status.mjs";
import { CalendarDays, Users } from "lucide-react";
import { beginUpdateMutation } from "@/lib/teacher-update-client.mjs";
import { ApiError } from "@/components/home/view-helpers";

export async function api(path: string, init?: RequestInit) {
  const mutation = typeof window === "undefined" ? null : beginUpdateMutation(path, init);
  const lifecycle = typeof init?.body === "string" && /"action"\s*:\s*"(?:cancel_lesson|restore_lesson)"/.test(init.body);
  const payload = lifecycle ? JSON.parse(String(init?.body)) : null;
  const intent = payload ? { ...payload, operationId: payload.operationId ?? crypto.randomUUID() } : null;
  if (intent) init = { ...init, body: JSON.stringify(intent) };
  const controller = lifecycle ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const operation = async () => {
    const response = await fetch(path, {
      ...init, ...(controller ? { signal: controller.signal } : {}),
      cache: init?.cache ?? "no-store",
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...(init?.headers ?? {}), ...(mutation ? { "x-brightpath-mutation-id": mutation.id } : {}) },
    });
    const body = await response.json().catch(() => { if(lifecycle)throw new TypeError('Lesson response was unreadable.'); return {}; });
    if (!response.ok) throw new ApiError(body.error || `BrightPath request failed (${response.status}). Please retry; if it continues, contact the Main Admin.`, body, response.status);
    if(lifecycle && body.ok !== true)throw new TypeError('Lesson result requires receipt verification.');
    return body;
    };
    if (!lifecycle) return await operation();
    try { return await Promise.race([operation(),new Promise<never>((_,reject) => {
      timer = setTimeout(() => { controller?.abort(); reject(new Error("Lesson request timed out; its final status is unconfirmed. Refresh Class Detail before retrying the exact lesson.")); },60_000);
    })]); } catch (error) {
      if (intent && (controller?.signal.aborted || error instanceof TypeError)) return await reconcileLessonRequest(intent);
      throw error;
    }
  } finally { clearTimeout(timer); mutation?.done(); }
}

export function StatusPill({ value }: { value: unknown }) {
  const text = attendanceStatus(value ?? "—");
  const label = text === "DISABLED" ? "REMOVED" : text;
  const tone = text === "ACTIVE" || text === "PRESENT" || text === "OPEN" || text === "COMPLETED" ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : text === "AVAILABLE" ? "bg-sky-50 text-sky-700 ring-sky-200" : text === "PENDING" || text === "NOT_STARTED" || text === "UPCOMING" ? "bg-amber-50 text-amber-700 ring-amber-200" : text === "ABSENT" || text === "DISABLED" || text === "ARCHIVED" || text === "NOT_RECORDED" || text === "Attendance Not Recorded" ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-slate-50 text-slate-600 ring-slate-200";
  return <span className={`inline-flex min-h-6 shrink-0 items-center self-start whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ring-1 ring-inset ${tone}`}>{label.replaceAll("_", " ")}</span>;
}

// Owner rule 2026-12-25: a failed Google Calendar sync is not shown here; Class details keep "Retry Calendar sync".
export function CalendarStatusBadge({ enabled, status, connected }: { enabled: boolean; status: unknown; connected: boolean }) {
  const operationalStatus = ["SYNCED","SYNC_FAILED","SYNCING","PARTIAL_FAILED","PARTIAL_NOT_CONNECTED","AUTO_SYNC_OFF","NOT_CONNECTED"].includes(String(status)) ? String(status) : connected ? "SYNCING" : "NOT_CONNECTED";
  return <div className="mt-2 flex flex-wrap items-center gap-2">
    <span className={`inline-flex items-center rounded-lg px-2 py-1 text-[11px] font-semibold ring-1 ring-inset ${enabled ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-50 text-slate-600 ring-slate-200"}`}><CalendarDays className="mr-1 size-3" />{enabled ? "Auto Sync On" : "Auto Sync Off"}</span>
    {enabled && operationalStatus === "NOT_CONNECTED" && <span className="inline-flex items-center rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-200">Calendar Not Connected · Connect in Settings</span>}
    {enabled && operationalStatus === "PARTIAL_NOT_CONNECTED" && <span className="text-xs text-amber-700">Calendar partially connected</span>}
    {enabled && operationalStatus === "SYNCED" && <span className="text-xs text-emerald-700">Calendar synced</span>}
    {enabled && operationalStatus === "SYNCING" && <span className="inline-flex items-center rounded-lg bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-700 ring-1 ring-inset ring-sky-200">Syncing</span>}
  </div>;
}

export function EmptyState({ icon: Icon, title, detail }: { icon: typeof Users; title: string; detail: string }) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-white p-8 text-center">
      <div className="mb-4 rounded-2xl bg-sky-50 p-3 text-sky-700">
        <Icon className="size-6" />
      </div>
      <h3 className="font-semibold">{title}</h3>
      <p className="mt-2 max-w-sm text-sm leading-6 text-slate-500">{detail}</p>
    </div>
  );
}