"use client";
/* eslint-disable @next/next/no-img-element, react-hooks/refs */

import { qrWindow } from "@/lib/lesson-qr-window";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, History, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMalaysiaDate } from "@/lib/malaysia-date-time";
import { createLiveNoteDraft } from "@/lib/live-note-draft.mjs";
import { subscribeTeacherUpdates, createUpdateRefresh } from "@/lib/teacher-update-client.mjs";
import { attendanceMethodLabel } from "@/lib/attendance-occurrence.mjs";
import { formatLessonDate, ApiError } from "@/components/home/view-helpers";
import { api, StatusPill } from "@/components/home/app-client";
import { ConfirmationDialog } from "@/components/home/form-controls";

export function LiveSession({ session, close, post, onProjection, viewHistory }: { session: Record<string, unknown>; close: () => void; post: (payload: Record<string, unknown>) => Promise<unknown>; onProjection?: (result: Record<string, unknown>) => void; viewHistory?: () => void }) {
  const initialRoster = Array.isArray(session.roster) ? session.roster as Record<string, unknown>[] : null;
  const hasInitialRoster = initialRoster !== null;
  const [roster, setRoster] = useState<Record<string, unknown>[]>(initialRoster ?? []);
  const [rosterLoading, setRosterLoading] = useState(!initialRoster);
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState(String(session.lesson_note ?? ""));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [enlargedQr, setEnlargedQr] = useState(false);
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [sessionLive, setSessionLive] = useState(true);
  const [qrTimeValid, setQrTimeValid] = useState(true);
  const [qrDeactivated, setQrDeactivated] = useState(Boolean(Number(session.qr_deactivated ?? 0)));
  const [qrExpiresAt, setQrExpiresAt] = useState(session.qr_expires_at);
  const attendanceMutationLock = useRef(false);
  const requestVersion = useRef(0);
  const appliedVersion = useRef(0);
  const [remoteNote, setRemoteNote] = useState<string | null>(null);
  const [sessionStatus, setSessionStatus] = useState(String(session.status ?? "OPEN"));
  const connected = useRef(false);
  const lastRosterRead = useRef(0);
  const draft = useRef(createLiveNoteDraft(session.lesson_note, {
    onValue: setNote,
    onConflict: setRemoteNote,
    send: async (lessonNote, expectedLessonNote) => {
      ++requestVersion.current;
      const result = await api("/api/app", { method: "POST", body: JSON.stringify({ action: "save_lesson_note", sessionId: session.id, lessonNote, expectedLessonNote }) });
      appliedVersion.current = ++requestVersion.current;
      return result;
    },
  }));
  const status = String(session.status) === "CLOSED" || String(session.status) === "UNAVAILABLE" ? String(session.status) : sessionStatus;
  const isOpen = status === "OPEN";
  useEffect(() => { draft.current.receive(session.lesson_note); }, [session.lesson_note]);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const version = ++requestVersion.current;
    try {
      const result = await api("/api/app", {
        method: "POST",
        body: JSON.stringify({
          action: "session_roster",
          sessionId: session.id,
        }), signal,
      });
      if (version >= appliedVersion.current) {
        appliedVersion.current = version;
        setRoster(result.roster);
        setQrExpiresAt(result.qrExpiresAt);
        setQrDeactivated(Boolean(result.qrDeactivated));
        lastRosterRead.current = Date.now();
        setRosterLoading(false);
        draft.current.receive(result.lessonNote);
        setSelected((current) => current.filter(id => (result.roster as Record<string, unknown>[]).some(row => String(row.id) === id)));
      }
    } catch (err) {
      if (version < appliedVersion.current) return;
      if (err instanceof ApiError && err.status === 404) {
        try {
          const projection = await api("/api/app", { method: "POST", body: JSON.stringify({ action: "refresh_shared_sessions", sessionIds: [session.id] }), signal });
          if (version < appliedVersion.current) return;
          const saved = (projection.sessions as Record<string, unknown>[]).find(row => String(row.id) === String(session.id));
          setSessionStatus(String(saved?.status ?? "UNAVAILABLE"));
          setSessionLive(false);
          if (saved) { draft.current.receive(saved.lesson_note); onProjection?.(projection); }
          else setRoster([]);
          setError(draft.current.state().dirty ? "Attendance is no longer open. Your unsaved Note was kept locally; copy it before leaving." : "");
          return;
        } catch { /* retain the failed read instead of inventing CLOSED */ }
      }
      setError(err instanceof Error ? err.message : "Unable to refresh attendance.");
    }
  }, [session.id, onProjection]);
  useEffect(() => {
    if (!isOpen) return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      // Keep the existing QR check-in safety poll; peer writes arrive over WS.
      if (document.visibilityState === "visible" && (!connected.current || Date.now() - lastRosterRead.current >= 5000)) await refresh();
      if (!stopped) timer = window.setTimeout(poll, 5000);
    };
    timer = window.setTimeout(poll, hasInitialRoster ? 5000 : 0);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [refresh, hasInitialRoster, isOpen]);
  useEffect(() => {
    const updates = createUpdateRefresh(async (_scopes,event) => { await refresh(event?.signal); }, { invalidate: () => { appliedVersion.current = ++requestVersion.current; }, onError: () => setError("Unable to read the latest Attendance. Reconnecting will reconcile it.") });
    const unsubscribe = subscribeTeacherUpdates((event) => {
      if (event.type === "health") connected.current = event.status === "connected";
      if (event.type === "invalidate" && event.scopes?.some(scope => scope === "app" || scope === "attendance")) updates.request(event);
    });
    return () => { unsubscribe(); updates.dispose(); };
  }, [refresh]);
  useEffect(() => {
    if (!draft.current.state().dirty || draft.current.state().conflict || !isOpen) return;
    const timer = window.setTimeout(() => {
      void draft.current.save().catch((err) => setError(err instanceof Error ? err.message : "Unable to save Lesson Note draft."));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [note, session.id, isOpen, remoteNote]);
  useEffect(() => {
    const check = () => setQrTimeValid(qrWindow({lesson_date:session.lesson_date,start_time:session.start_time,end_time:session.end_time,manual_activated_at:session.manual_activated_at,manual_cutoff_at:session.manual_cutoff_at,qr_expires_at:qrExpiresAt}).active);
    check();
    const timer = window.setInterval(check, 2000);
    return () => window.clearInterval(timer);
  }, [session.lesson_date, session.start_time, session.end_time, session.manual_activated_at, session.manual_cutoff_at, qrExpiresAt]);
  const qrUrl = typeof window === "undefined" ? "" : `${window.location.origin}/qr?token=${session.qr_access_code}`;
  const qrAvailable = Boolean(Number(session.qr_available ?? 1)) && sessionLive && isOpen && qrTimeValid && !qrDeactivated;
  const pendingCount = roster.filter((row) => (row.status === "PENDING" || row.status === "PENDING_ACTIVATION")).length;
  const qrCheckedInCount = roster.filter((row) => row.method === "QR" && row.check_in_time).length;
  const presentCount = roster.filter((row) => ["PRESENT", "LATE"].includes(String(row.status))).length;
  async function mark(status: string, ids = selected) {
    if (!isOpen || !ids.length || attendanceMutationLock.current) return;
    attendanceMutationLock.current = true;
    setBusy(true);
    try {
      const version = ++requestVersion.current;
      const result = await post({
        action: "set_attendance",
        sessionId: session.id,
        studentIds: ids,
        status,
      });
      if (version >= appliedVersion.current && result && typeof result === "object" && "roster" in result && Array.isArray(result.roster)) {
        appliedVersion.current = version;
        setRoster(result.roster as Record<string, unknown>[]);
      }
      setSelected([]);
      if (result && typeof result === "object" && "finalized" in result && result.finalized) await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update attendance.");
    } finally {
      setBusy(false);
      attendanceMutationLock.current = false;
    }
  }
  // Reset QR replaces the QR: the old one is permanently invalid and the round restarts.
  async function resetQr() {
    if (!isOpen || attendanceMutationLock.current) return;
    attendanceMutationLock.current=true;setBusy(true);setError("");
    try { await post({action:"reset_qr",occurrenceId:session.lesson_instance_id,sessionId:session.id}); close(); }
    catch(err){setError(err instanceof Error?err.message:"Unable to reset QR.");}
    finally{setBusy(false);attendanceMutationLock.current=false;}
  }
  // Deactivate / Activate QR pause and resume the same QR. Attendance, the token and the expiry are untouched.
  async function setQrPaused(pause: boolean) {
    if (!isOpen || attendanceMutationLock.current) return;
    attendanceMutationLock.current=true;setBusy(true);setError("");
    try { await post({action:pause?"deactivate_qr":"activate_qr",occurrenceId:session.lesson_instance_id,sessionId:session.id}); setQrDeactivated(pause); }
    catch(err){setError(err instanceof Error?err.message:pause?"Unable to deactivate QR.":"Unable to activate QR.");}
    finally{setBusy(false);attendanceMutationLock.current=false;}
  }
  async function finish() {
    if (!isOpen || attendanceMutationLock.current) return;
    attendanceMutationLock.current = true;
    setBusy(true);
    setError("");
    try {
      await draft.current.save();
      await post({
        action: "close_session",
        sessionId: session.id,
        lessonNote: draft.current.state().value,
        preserveSavedLessonNote: true,
      });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to close session.");
    } finally {
      setBusy(false);
      attendanceMutationLock.current = false;
    }
  }
  return (
    <Dialog open onOpenChange={(value) => {
      if (!value) {
        if (isOpen && draft.current.state().dirty) void draft.current.save().catch(() => undefined);
        close();
      }
    }}>
      <DialogContent className="max-h-[94vh] overflow-y-auto rounded-2xl sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{status === "UNAVAILABLE" ? "Attendance" : String(session.class_name || "Class")} · {status === "CLOSED" ? "CLOSED Attendance" : "Live Attendance"}</DialogTitle>
          <DialogDescription>{formatLessonDate(session.lesson_date)} · {String(session.start_time ?? "Time unavailable")}–{String(session.end_time ?? "Time unavailable")} · {String(session.type ?? "Lesson")}</DialogDescription>
        </DialogHeader>
        {!isOpen && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{status === "CLOSED" ? "This Attendance was finalized. The old QR is no longer valid." : "Attendance access or state changed. The roster is no longer editable."} {draft.current.state().dirty && "Your unsaved Note was kept locally; copy it before leaving."}</p>}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_minmax(0,1fr)] [&>*]:min-w-0">
          <div className="rounded-2xl bg-[#f2f8fb] p-5 text-center">
            {qrAvailable ? (
              <>
                <div className="mx-auto grid aspect-square max-w-[220px] place-items-center rounded-2xl bg-white p-3 shadow-sm">
                  <img alt="QR attendance code" className="h-full w-full" src={`https://quickchart.io/qr?size=320&margin=1&text=${encodeURIComponent(qrUrl)}`} />
                </div>
                <p className="mt-3 text-xs text-slate-500">Attendance finalizes when everyone is marked or the QR deadline expires.</p>
                <Button variant="outline" className="mt-4 w-full" onClick={() => setEnlargedQr(true)}>
                  <Maximize2 /> Enlarge QR
                </Button>
              </>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-left text-amber-900">
                <AlertCircle className="size-6" />
                <p className="mt-3 font-semibold">{qrDeactivated ? "Student QR is deactivated" : "Student QR is closed"}</p>
                <p className="mt-2 text-sm leading-6">{qrDeactivated ? "Check-in is paused. Activate QR to resume the same QR; Attendance already recorded is kept." : "The QR deadline has passed or Attendance was finalized. Open Attendance History to edit finalized statuses and Lesson Notes."}</p>
              </div>
            )}
            <div className="mt-4">
              <StatusPill value={status} />
            </div>
            <p className="mt-3 text-sm font-semibold">{rosterLoading ? "Loading current roster…" : `Present ${presentCount}/${roster.length}`}</p>
            {!rosterLoading && <p className="mt-1 text-xs text-slate-500">{qrCheckedInCount} QR checked in · Teacher Update included in Present</p>}
          </div>
          <div>
            {pendingCount > 0 && (
              <div className="mb-3 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <p>
                  <span className="font-semibold">
                    {pendingCount} Student
                    {pendingCount === 1 ? " has" : "s have"} not checked in.
                  </span>{" "}
                  Review them and use Manual Attendance before finalizing.
                </p>
              </div>
            )}
            {rosterLoading ? <div role="status" className="rounded-xl border border-sky-100 bg-sky-50 p-6 text-center text-sm text-sky-800">Loading current Class roster…</div> : <>{selected.length > 0 && <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-sky-50 p-3" role="toolbar" aria-label="Selected Student attendance actions"><span className="mr-1 text-sm font-semibold text-sky-900">{selected.length} selected</span><Button size="sm" variant="outline" disabled={busy || !isOpen} onClick={() => mark("PRESENT")}>Present</Button><Button size="sm" variant="outline" disabled={busy || !isOpen} onClick={() => mark("ABSENT")}>Absent</Button></div>}
            <div className="rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox disabled={!isOpen} checked={roster.length > 0 && selected.length === roster.length} onCheckedChange={(v) => setSelected(v ? roster.map((r) => String(r.id)) : [])} />
                    </TableHead>
                    <TableHead>Student</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead className="text-right">Correct</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {roster.map((row) => (
                    <TableRow key={String(row.id)} className={(row.status === "PENDING" || row.status === "PENDING_ACTIVATION") ? "bg-amber-50/50" : ""}>
                      <TableCell>
                        <Checkbox disabled={!isOpen} checked={selected.includes(String(row.id))} onCheckedChange={(v) => setSelected((current) => (v ? [...current, String(row.id)] : current.filter((id) => id !== String(row.id))))} />
                      </TableCell>
                      <TableCell className="font-medium">{String(row.english_full_name)}</TableCell>
                      <TableCell>
                        <StatusPill value={row.status} />
                      </TableCell>
                      <TableCell className="text-slate-500">{attendanceMethodLabel(row)}</TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <Button size="xs" variant="ghost" disabled={!isOpen} onClick={() => mark("PRESENT", [String(row.id)])}>
                            Present
                          </Button>
                          <Button size="xs" variant="ghost" disabled={!isOpen} onClick={() => mark("ABSENT", [String(row.id)])}>
                            Absent
                          </Button>

                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            </>}
          </div>
        </div>
        <label className="block text-sm font-medium text-slate-700">
          Lesson Note (optional)
          <textarea value={note} readOnly={!isOpen} onChange={(e) => draft.current.change(e.target.value)} className="mt-2 min-h-24 w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-sky-500 focus:ring-3 focus:ring-sky-100" placeholder="What was covered in this lesson?" />
        </label>
        {remoteNote !== null && <div role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900"><p>Lesson Note changed elsewhere. Your draft was kept.</p><details><summary>Latest saved Note</summary><p className="whitespace-pre-wrap">{remoteNote}</p></details><div className="mt-2 flex gap-2"><Button size="sm" variant="outline" onClick={()=>draft.current.useRemote()}>Use latest saved Note</Button>{isOpen && <Button size="sm" variant="outline" onClick={()=>{draft.current.keepDraft();void draft.current.save().catch(err=>setError(err instanceof Error?err.message:"Note could not be saved."));}}>Keep my draft</Button>}</div></div>}
        {error && <p className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
        <div className="flex justify-end">
          {isOpen && <Button variant="outline" disabled={busy} onClick={()=>void setQrPaused(!qrDeactivated)}>{qrDeactivated?"Activate QR":"Deactivate QR"}</Button>}
          {isOpen && <Button variant="outline" disabled={busy} onClick={()=>void resetQr()}>Reset QR</Button>}
          {status === "CLOSED" && viewHistory ? <Button onClick={viewHistory}><History/> View History</Button> : <Button variant="destructive" disabled={busy || !isOpen || remoteNote !== null} onClick={() => setConfirmFinalize(true)}>Close Session & Finalize</Button>}
        </div>
        {confirmFinalize && <ConfirmationDialog title="Finalize Attendance?" description="Remaining Pending students will be marked Absent. You can edit statuses and Lesson Notes later in Attendance History." confirmLabel="Finalize" workingLabel="Finalizing…" icon={CheckCircle2} onConfirm={finish} close={() => setConfirmFinalize(false)}/>}
        <Dialog open={enlargedQr} onOpenChange={setEnlargedQr}>
          <DialogContent className="max-h-[96vh] overflow-y-auto rounded-2xl sm:max-w-3xl">
            <DialogHeader><DialogTitle className="text-center text-2xl">{String(session.class_name || "Class")}</DialogTitle><DialogDescription className="text-center">Scan to Check In</DialogDescription></DialogHeader>
            {qrAvailable ? <div className="text-center"><div className="mx-auto grid aspect-square w-full max-w-[min(68vh,620px)] place-items-center rounded-3xl bg-white p-5 shadow-[0_20px_70px_rgba(15,47,73,.15)]"><img alt="Enlarged QR attendance code" className="h-full w-full" src={`https://quickchart.io/qr?size=900&margin=1&text=${encodeURIComponent(qrUrl)}`}/></div><div className="mt-5 flex flex-wrap items-center justify-center gap-3 text-sm text-slate-600"><span>{formatMalaysiaDate(session.lesson_date)}</span><span>{String(session.start_time)}–{String(session.end_time)}</span><StatusPill value="OPEN"/></div></div> : <div className="rounded-2xl border border-amber-200 bg-amber-50 p-8 text-center text-amber-900"><AlertCircle className="mx-auto size-8"/><h3 className="mt-3 font-semibold">Student QR is no longer available</h3><p className="mt-2 text-sm">This Session was closed or the lesson check-in period has ended.</p></div>}
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}