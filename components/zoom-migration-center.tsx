"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowRight, CheckCircle2, LoaderCircle, RotateCcw, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { runZoomMigrationBatch, zoomMigrationPhaseLabel, zoomMigrationReasonLabel } from "@/lib/zoom-migration-center-client.mjs";

type Row = Record<string, unknown>;
type Meeting = { fromMeetingId: string; status: string; reasons: string[]; phase: string | null; newMeetingId: string | null };
type Completed = { fromMeetingId: string; newMeetingId: string; activeOnTarget: boolean; oldMeetingRetained: boolean };
type ClassRow = { classId: string; className: string | null; subject: string | null; state: "ELIGIBLE" | "IN_PROGRESS" | "COMPLETED" | "NEEDS_REVIEW"; action: "MIGRATE" | "RESUME" | null; reasons: string[]; meetings: Meeting[]; completed: Completed[]; liveBookings: number };
type Center = { sourceLabel: string; targetLabel: string; summary: { eligible: number; inProgress: number; completed: number; needsReview: number }; classes: ClassRow[]; retained: { orphanSlotPointers: number; liveBookings: number; historicalBookings: number }; copied: string[]; notCopied: string[] };
type Outcome = { ok: boolean; message: string };

const ENDPOINT = "/api/zoom-migration-center";

async function request(init?: RequestInit) {
  const response = await fetch(ENDPOINT, { ...init, cache: "no-store", credentials: "same-origin", headers: { "content-type": "application/json" } });
  const body = await response.json().catch(() => ({})) as Row;
  return { ok: response.ok, status: response.status, body };
}

const stateLabel: Record<ClassRow["state"], string> = { ELIGIBLE: "Ready to migrate", IN_PROGRESS: "In progress", COMPLETED: "Completed", NEEDS_REVIEW: "Needs review" };
const stateTone: Record<ClassRow["state"], string> = {
  ELIGIBLE: "bg-sky-50 text-sky-800 ring-sky-200", IN_PROGRESS: "bg-amber-50 text-amber-800 ring-amber-200",
  COMPLETED: "bg-emerald-50 text-emerald-800 ring-emerald-200", NEEDS_REVIEW: "bg-rose-50 text-rose-800 ring-rose-200",
};

/**
 * Temporary Main Admin page (Issue #358). Everything shown comes from the
 * server's persisted receipts and mappings; nothing here is optimistic.
 */
export function ZoomMigrationCenter({ refreshApp }: { refreshApp: () => Promise<unknown> }) {
  const [center, setCenter] = useState<Center | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [running, setRunning] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const inFlight = useRef(new Set<string>());

  // State is set only in the response callback; the Refresh button shows its own spinner.
  const apply = useCallback((result: Awaited<ReturnType<typeof request>>) => {
    setLoading(false);
    if (!result.ok) { setError(String(result.body.error ?? "Unable to load the Zoom Migration Center.")); return; }
    const next = result.body as unknown as Center;
    setCenter(next); setError("");
    // Keep only selections that are still actionable after a refresh.
    setSelected((value) => value.filter((classId) => next.classes.some((row) => row.classId === classId && row.action)));
  }, []);
  const load = useCallback(() => request().then(apply, () => apply({ ok: false, status: 0, body: { error: "Unable to reach BrightPath. Refresh to try again." } })), [apply]);
  useEffect(() => { void load(); }, [load]);

  const replaceRow = (row: ClassRow | null, classId: string) => setCenter((value) => {
    if (!value) return value;
    const classes = row ? value.classes.map((item) => item.classId === classId ? row : item) : value.classes;
    const count = (state: ClassRow["state"]) => classes.filter((item) => item.state === state).length;
    return { ...value, classes, summary: { eligible: count("ELIGIBLE"), inProgress: count("IN_PROGRESS"), completed: count("COMPLETED"), needsReview: count("NEEDS_REVIEW") } };
  });

  async function start(classIds: string[]) {
    setConfirm(null);
    setRunning((value) => [...new Set([...value, ...classIds])]);
    await runZoomMigrationBatch({
      classIds, inFlight: inFlight.current,
      migrate: async (classId: string) => {
        const result = await request({ method: "POST", body: JSON.stringify({ action: "migrate_class", classId }) });
        return { ok: result.ok && result.body.ok === true, error: result.body.error, class: result.body.class ?? null };
      },
      onResult: (result: Row) => {
        const classId = String(result.classId);
        if (result.skipped) return;
        replaceRow((result.class as ClassRow | null) ?? null, classId);
        setOutcomes((value) => ({ ...value, [classId]: result.ok ? { ok: true, message: "Migrated. The new meeting was verified and the Class now uses it." } : { ok: false, message: String(result.error ?? "The migration did not complete. The original meeting and association are retained.") } }));
        setRunning((value) => value.filter((item) => item !== classId));
        setSelected((value) => value.filter((item) => item !== classId));
      },
    });
    // Re-read persisted state, then refresh Class Detail, Timetable and Zoom Schedule.
    await load();
    await refreshApp();
  }

  if (loading && !center) return <div className="flex items-center gap-2 p-8 text-sm text-slate-500"><LoaderCircle className="size-4 animate-spin" /> Loading Zoom Migration Center…</div>;
  const rows = center?.classes ?? [];
  const selectable = rows.filter((row) => row.action && !running.includes(row.classId));
  const selectedRows = rows.filter((row) => selected.includes(row.classId));

  return <div className="space-y-6" data-zoom-migration-center>
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 className="text-xl font-semibold">Zoom Migration Center</h2>
        <p className="mt-1 max-w-3xl text-sm text-slate-500">Temporary page. Choose which Classes move to the new Zoom account. Each Class keeps its BrightPath record, name, Weekly Slots, Teacher, Students, Attendance and Lesson Notes. The old Zoom meeting is never changed or deleted.</p>
      </div>
      <Button variant="outline" disabled={loading} onClick={() => { setLoading(true); void load(); }}><RotateCcw className={loading ? "animate-spin" : ""} /> Refresh</Button>
    </div>
    {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
    {center && <>
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-white p-4 text-sm">
        <span className="inline-flex items-center gap-2"><Video className="size-4 text-slate-500" /><span className="text-slate-500">From</span> <strong>{center.sourceLabel}</strong> <span className="text-xs text-slate-500">(old, kept as legacy)</span></span>
        <ArrowRight className="size-4 text-slate-400" aria-hidden />
        <span className="inline-flex items-center gap-2"><span className="text-slate-500">To</span> <strong>{center.targetLabel}</strong></span>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([["Ready to migrate", center.summary.eligible], ["In progress", center.summary.inProgress], ["Completed", center.summary.completed], ["Needs review", center.summary.needsReview]] as const).map(([label, value]) =>
          <div key={label} className="rounded-2xl border bg-white p-4"><dt className="text-xs font-medium text-slate-500">{label}</dt><dd className="mt-1 text-2xl font-semibold">{value}</dd></div>)}
      </dl>
      <details className="rounded-2xl border bg-white p-4 text-sm">
        <summary className="cursor-pointer font-medium">What the new meeting carries over</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div><p className="font-medium text-emerald-800">Copied</p><ul className="mt-1 list-disc space-y-1 pl-5 text-slate-600">{center.copied.map((item) => <li key={item}>{item}</li>)}</ul></div>
          <div><p className="font-medium text-amber-800">Not copied, check in Zoom if you need them</p><ul className="mt-1 list-disc space-y-1 pl-5 text-slate-600">{center.notCopied.map((item) => <li key={item}>{item}</li>)}</ul></div>
        </div>
        {(center.retained.liveBookings > 0 || center.retained.orphanSlotPointers > 0) && <p className="mt-3 text-slate-600">Not handled here: {center.retained.liveBookings} upcoming Replacement or Extra booking(s) and {center.retained.orphanSlotPointers} unlinked Weekly Slot pointer(s) stay on the old account for separate review.</p>}
      </details>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={selectable.length > 0 && selectable.every((row) => selected.includes(row.classId))} disabled={!selectable.length}
            onCheckedChange={(checked) => setSelected(checked ? selectable.map((row) => row.classId) : [])} /> Select all that can be migrated
        </label>
        <Button disabled={!selectedRows.length || running.length > 0} onClick={() => setConfirm(selectedRows.map((row) => row.classId))}>Migrate selected ({selectedRows.length})</Button>
      </div>
      <div className="overflow-hidden rounded-2xl border bg-white">
        {rows.length ? rows.map((row) => {
          const busy = running.includes(row.classId), outcome = outcomes[row.classId];
          return <article key={row.classId} className="flex flex-wrap items-start gap-4 border-b p-4 last:border-0" data-migration-class={row.classId} data-migration-state={row.state}>
            <Checkbox aria-label={`Select ${row.className ?? row.classId}`} className="mt-1" checked={selected.includes(row.classId)} disabled={!row.action || busy}
              onCheckedChange={(checked) => setSelected((value) => checked ? [...new Set([...value, row.classId])] : value.filter((item) => item !== row.classId))} />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold">{row.className ?? "Unknown Class"}</h3>
                {row.subject && <span className="text-sm text-slate-500">{row.subject}</span>}
                <span className={`inline-flex rounded-lg px-2.5 py-1 text-xs font-bold ring-1 ring-inset ${stateTone[row.state]}`}>{stateLabel[row.state]}</span>
              </div>
              {row.meetings.map((meeting) => <p key={meeting.fromMeetingId} className="text-xs text-slate-600">Old meeting {meeting.fromMeetingId}{meeting.phase ? ` · ${zoomMigrationPhaseLabel(meeting.phase)}` : ""}{meeting.newMeetingId ? ` · new meeting ${meeting.newMeetingId}` : ""}</p>)}
              {row.completed.map((item) => <p key={item.newMeetingId} className="text-xs text-emerald-800">Old meeting {item.fromMeetingId} kept · now uses new meeting {item.newMeetingId}{item.activeOnTarget ? "" : " (no longer linked; check Class details)"}</p>)}
              {row.reasons.length > 0 && <ul className="list-disc pl-5 text-xs text-rose-700">{row.reasons.map((reason) => <li key={reason}>{zoomMigrationReasonLabel(reason)}</li>)}</ul>}
              {row.liveBookings > 0 && <p className="text-xs text-amber-800">{row.liveBookings} upcoming Replacement or Extra booking(s) stay on the old account and are not moved.</p>}
              {outcome && <p role={outcome.ok ? "status" : "alert"} className={`flex items-start gap-1.5 text-sm ${outcome.ok ? "text-emerald-700" : "text-rose-700"}`}>{outcome.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <AlertCircle className="mt-0.5 size-4 shrink-0" />}{outcome.message}</p>}
            </div>
            {row.action && <Button size="sm" variant={row.action === "RESUME" ? "outline" : "default"} disabled={busy} onClick={() => setConfirm([row.classId])}>
              {busy ? <><LoaderCircle className="animate-spin" /> Working…</> : row.action === "RESUME" ? "Resume" : "Migrate"}
            </Button>}
          </article>;
        }) : <p className="p-8 text-center text-sm text-slate-500">No Class uses the old Zoom account.</p>}
      </div>
    </>}
    <AlertDialog open={Boolean(confirm)} onOpenChange={(open) => !open && setConfirm(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Migrate {confirm?.length ?? 0} Class{confirm?.length === 1 ? "" : "es"}?</AlertDialogTitle>
          <AlertDialogDescription className="leading-6">A new meeting is created on {center?.targetLabel ?? "the new account"} for each Class and checked before the Class switches to it. The old meeting stays in Zoom unchanged. Classes are processed one at a time; a failure leaves that Class on its old meeting.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button onClick={() => confirm && void start(confirm)}>Start migration</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
