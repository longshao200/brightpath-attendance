"use client";

import { useRef, useState } from "react";
import { CalendarDays, CalendarX, Eye, Pencil, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatMalaysiaDate } from "@/lib/malaysia-date-time";
import type { Data } from "@/components/home/types";
import { getMalaysiaDefaults, formatLessonDate } from "@/components/home/view-helpers";
import { StatusPill } from "@/components/home/app-client";

export function EditSessionDialog({ session, data, post, close }: { session: Record<string, unknown>; data: Data; post: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const options = data.upcoming.filter((row) => row.lesson_date === session.lesson_date || row.lesson_date === getMalaysiaDefaults().date);
  const matching = options.find((row) => row.class_id === session.class_id && row.lesson_date === session.lesson_date && row.type === session.type);
  const optionKey = (row: Record<string, unknown>) => (row.occurrence_id ? `instance:${String(row.occurrence_id)}` : `regular:${String(row.class_id)}:${String(row.lesson_date)}`);
  const [target, setTarget] = useState(matching ? optionKey(matching) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = Number(session.meaningful_count ?? 0) > 0;
  async function save() {
    const row = options.find((item) => optionKey(item) === target);
    if (!row) {
      setError("Select a valid effective Lesson occurrence.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await post({
        action: "edit_session",
        sessionId: session.id,
        targetOccurrenceId: row.occurrence_id ?? "",
        targetClassId: row.class_id,
        targetLessonDate: row.lesson_date,
      });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to edit Attendance Session.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit Attendance Session</DialogTitle>
          <DialogDescription>
            OPEN Session · {String(session.class_name)} · {String(session.type)} · {formatMalaysiaDate(session.lesson_date)} · {String(session.start_time)}–{String(session.end_time)}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-2">
          <div>
            <p className="text-xs text-slate-500">Attendance activity</p>
            <p className="mt-1 font-semibold">{locked ? `${String(session.meaningful_count)} meaningful record(s)` : "None"}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Session status</p>
            <div className="mt-1">
              <StatusPill value={session.display_status ?? session.status} />
            </div>
          </div>
        </div>
        {locked ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">This attendance session already contains attendance activity. Changing the Class or Lesson could corrupt existing records, so structural fields are locked.</p>
        ) : (
          <label className="text-sm font-medium text-slate-700">
            Correct Effective Lesson
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger className="mt-2 h-11 w-full rounded-xl">
                <SelectValue placeholder="Select a valid Lesson" />
              </SelectTrigger>
              <SelectContent>
                {options.map((row) => (
                  <SelectItem key={optionKey(row)} value={optionKey(row)}>
                    {String(row.class_name)} · {String(row.type)} · {String(row.lesson_date)} · {String(row.start_time)}–{String(row.end_time)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        )}
        {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={close}>
            {locked ? "Close" : "Cancel"}
          </Button>
          {!locked && (
            <Button disabled={busy || !target} onClick={save}>
              <Pencil /> {busy ? "Saving…" : "Save Correction"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CancelLessonDialog({ classRow, lessonRow, post, close, createReplacement }: { classRow: Record<string, unknown>; lessonRow: Record<string, unknown>; post: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; createReplacement: (lesson: Record<string, unknown>, reason: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canCreateReplacement = String(lessonRow.type) === "REGULAR";
  // A Zoom Schedule Replacement can be moved in place, also after its start (server enforces Attendance/Zoom safety).
  const canReschedule = String(lessonRow.type) === "REPLACEMENT" && String(lessonRow.platform_type ?? classRow.platform_type) === "ZOOM";
  const initialChoice = canCreateReplacement ? null : "cancel";
  const [choice, setChoice] = useState<"cancel" | "replacement" | "reschedule" | null>(canReschedule ? null : initialChoice);
  const [newDate, setNewDate] = useState("");
  const [newStart, setNewStart] = useState(String(lessonRow.start_time ?? "").slice(0, 5));
  const [newEnd, setNewEnd] = useState(String(lessonRow.end_time ?? "").slice(0, 5));
  const rescheduleOperationId = useRef(crypto.randomUUID());
  async function continueFlow() {
    if (!choice) return;
    if (choice === "replacement") {
      createReplacement(lessonRow, "");
      return;
    }
    setBusy(true);
    setError("");
    if (choice === "reschedule") {
      try {
        if (!newDate || !newStart || !newEnd || newEnd <= newStart) throw new Error("Choose a future date with a start time before the end time.");
        await post({ action: "reschedule_replacement", classId: classRow.id, occurrenceId: lessonRow.occurrence_id ?? lessonRow.id, operationId: rescheduleOperationId.current,
          currentLessonDate: String(lessonRow.lesson_date).slice(0, 10), currentStartTime: lessonRow.start_time, currentEndTime: lessonRow.end_time, lessonDate: newDate, startTime: newStart, endTime: newEnd });
        close();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unable to reschedule this Replacement.");
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      let occurrenceId = lessonRow.occurrence_id;
      if (!occurrenceId && lessonRow.class_slot_id) {
        const resolved = await post({ action: "ensure_regular_occurrence", classId: classRow.id, classSlotId: lessonRow.class_slot_id, lessonDate: lessonRow.lesson_date }) as Record<string, unknown>;
        occurrenceId = (resolved.occurrence as Record<string, unknown> | undefined)?.id;
        if (!occurrenceId) throw new Error("This exact lesson could not be resolved. Refresh and try again.");
      }
      await post({
        action: "cancel_lesson",
        classId: classRow.id,
        occurrenceId: occurrenceId ?? "",
        lessonDate: lessonRow.lesson_date,
      });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to cancel this lesson.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className="mb-2 grid size-12 place-items-center rounded-xl bg-amber-50 text-amber-700"><TriangleAlert className="size-6" /></div>
          <AlertDialogTitle>Cancel Lesson?</AlertDialogTitle>
        </AlertDialogHeader>
        <dl className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
          <div><dt className="text-xs text-slate-500">Class</dt><dd className="font-semibold text-slate-900">{String(classRow.name)}</dd></div>
          <div><dt className="text-xs text-slate-500">Date</dt><dd className="font-medium">{formatLessonDate(lessonRow.lesson_date)}</dd></div>
          <div><dt className="text-xs text-slate-500">Time</dt><dd className="font-medium">{String(lessonRow.start_time)} – {String(lessonRow.end_time)}</dd></div>
        </dl>
        {canCreateReplacement && <><p className="font-medium text-slate-900">What would you like to do?</p><div className="grid gap-3 sm:grid-cols-2">
          <button type="button" disabled={busy} aria-pressed={choice === "cancel"} onClick={() => setChoice("cancel")} className={`rounded-xl border p-4 text-left transition disabled:opacity-60 ${choice === "cancel" ? "border-amber-400 bg-amber-50 ring-2 ring-amber-100" : "border-slate-200 bg-white hover:border-amber-300"}`}>
            <span className="flex items-center gap-2 font-semibold text-slate-900"><CalendarX className="size-5 text-amber-700" /> Cancel</span>
          </button>
          <button type="button" disabled={busy} aria-pressed={choice === "replacement"} onClick={() => setChoice("replacement")} className={`rounded-xl border p-4 text-left transition disabled:opacity-60 ${choice === "replacement" ? "border-sky-400 bg-sky-50 ring-2 ring-sky-100" : "border-slate-200 bg-white hover:border-sky-300"}`}>
            <span className="flex items-center gap-2 font-semibold text-slate-900"><CalendarDays className="size-5 text-sky-700" /> Replacement</span>
          </button>
        </div></>}
        {canReschedule && <><p className="font-medium text-slate-900">What would you like to do?</p><div className="grid gap-3 sm:grid-cols-2">
          <button type="button" disabled={busy} aria-pressed={choice === "cancel"} onClick={() => setChoice("cancel")} className={`rounded-xl border p-4 text-left transition disabled:opacity-60 ${choice === "cancel" ? "border-amber-400 bg-amber-50 ring-2 ring-amber-100" : "border-slate-200 bg-white hover:border-amber-300"}`}>
            <span className="flex items-center gap-2 font-semibold text-slate-900"><CalendarX className="size-5 text-amber-700" /> Cancel</span>
          </button>
          <button type="button" disabled={busy} aria-pressed={choice === "reschedule"} onClick={() => setChoice("reschedule")} className={`rounded-xl border p-4 text-left transition disabled:opacity-60 ${choice === "reschedule" ? "border-sky-400 bg-sky-50 ring-2 ring-sky-100" : "border-slate-200 bg-white hover:border-sky-300"}`}>
            <span className="flex items-center gap-2 font-semibold text-slate-900"><CalendarDays className="size-5 text-sky-700" /> Reschedule</span>
          </button>
        </div>
        {choice === "reschedule" && <div className="grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-sm"><span className="text-slate-600">New date</span><Input type="date" value={newDate} disabled={busy} onChange={(event) => setNewDate(event.target.value)} /></label>
          <label className="grid gap-1 text-sm"><span className="text-slate-600">Start time</span><Input type="time" value={newStart} disabled={busy} onChange={(event) => setNewStart(event.target.value)} /></label>
          <label className="grid gap-1 text-sm"><span className="text-slate-600">End time</span><Input type="time" value={newEnd} disabled={busy} onChange={(event) => setNewEnd(event.target.value)} /></label>
        </div>}</>}
        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm leading-6 text-rose-800"><strong>{choice === "reschedule" ? "Reschedule blocked." : "Cancellation blocked."}</strong> {error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Back</AlertDialogCancel>
          <Button variant={canCreateReplacement || choice === "reschedule" ? "default" : "destructive"} disabled={busy || !choice} onClick={() => void continueFlow()}>{busy ? (choice === "reschedule" ? "Rescheduling…" : "Cancelling…") : choice === "reschedule" ? "Reschedule Replacement" : canCreateReplacement ? "Continue" : "Cancel Lesson"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ReplacedLessonDialog({ classRow, original, replacement, post, close, viewReplacement }: { classRow: Record<string, unknown>; original: Record<string, unknown>; replacement: Record<string, unknown>; post: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; viewReplacement: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function removeReplacement() {
    setBusy(true);
    setError("");
    try {
      await post({ action: "cancel_lesson", classId: classRow.id, occurrenceId: replacement.occurrence_id, lessonDate: replacement.lesson_date, reason: "Replacement removed during Lesson correction" });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove the Replacement Lesson.");
    } finally {
      setBusy(false);
    }
  }
  return <AlertDialog open onOpenChange={(open) => !open && !busy && close()}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>This lesson already has a Replacement Lesson.</AlertDialogTitle><AlertDialogDescription><strong>{formatLessonDate(original.lesson_date)}</strong><br />Replacement: {formatLessonDate(replacement.lesson_date)} · {String(replacement.start_time)}–{String(replacement.end_time)}</AlertDialogDescription></AlertDialogHeader>{error&&<p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}<AlertDialogFooter><AlertDialogCancel disabled={busy}>Close</AlertDialogCancel><Button type="button" variant="outline" onClick={viewReplacement}><Eye /> View Replacement</Button><Button type="button" variant="destructive" disabled={busy} onClick={() => void removeReplacement()}><CalendarX /> {busy ? "Removing…" : "Remove Replacement"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>;
}