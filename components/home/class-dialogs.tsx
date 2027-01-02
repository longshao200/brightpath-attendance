"use client";

import { weeklySlotDuplicateError } from "@/lib/weekly-slot-duplicates.mjs";
import { changedZoomRows, fillZoomEndDates, zoomWeeklyRuleError } from "@/lib/zoom-weekly-rule.mjs";
import { applyZoomExpiryEndDates } from "@/lib/zoom-expiry-end-date.mjs";
import { classRestoreFailureMessage } from "@/lib/class-lifecycle-feedback.mjs";
import { displayTeam, sameMembers } from "@/lib/class-teacher-order";
import { useEffect, useRef, useState } from "react";
import { Archive, RotateCcw, Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";
import { persistedClassZoomAccount } from "@/lib/class-zoom-account.mjs";
import type { Data, WeeklySlotDraft } from "@/components/home/types";
import { TeacherPicker, type ZoomSlotExpiry, WeeklyScheduleEditor } from "@/components/home/weekly-schedule-editor";
import { ApiError } from "@/components/home/view-helpers";
import { api } from "@/components/home/app-client";
import { Field } from "@/components/home/form-controls";

export function ClassEditDialog({ classRow, data, submit, close }: { classRow: Record<string, unknown>; data: Data; submit: (payload: Record<string, unknown>, onStage?: (stage: string) => void) => Promise<unknown>; close: (saved?: boolean) => void }) {
  const classId = String(classRow.id);
  const scheduleEdited = useRef(false);
  const initialTeam = displayTeam(data.classTeachers, classId).map((row) => String(row.teacher_id));
  const legacyTeacher = String(classRow.teacher_id ?? "");
  const [teacherIds, setTeacherIds] = useState<string[]>(initialTeam.length ? initialTeam : legacyTeacher ? [legacyTeacher] : []);
  const hasWeeklySlots = data.weeklySlots.some((row) => String(row.class_id) === classId);
  const legacyAccountKey = persistedClassZoomAccount({ classId, slotId: "legacy", platformType: String(classRow.platform_type ?? "OTHER"), hasWeeklySlots, mappings: data.slotProviderMappings, legacyMappings: data.legacyZoomMappings, allowLegacyFallback: true });
  const initialSlots = data.weeklySlots.filter((row) => String(row.class_id) === classId && row.status === "ACTIVE").map((row): WeeklySlotDraft => { const startDate = String(row.start_date ?? classRow.start_date); return { id: String(row.id), weekday: weekdayFromCalendarDate(startDate), startDate, endDate: row.end_date ? String(row.end_date).slice(0, 10) : "", startTime: String(row.start_time).slice(0, 5), endTime: String(row.end_time).slice(0, 5), platformType: String(row.platform_type), platformOtherName: String(row.platform_other_name ?? ""), meetCode: String(row.meet_code ?? ""), providerAccountKey: persistedClassZoomAccount({ classId, slotId: row.id, platformType: String(row.platform_type), hasWeeklySlots, mappings: data.slotProviderMappings, legacyMappings: data.legacyZoomMappings }), status: "ACTIVE", assignmentMode: row.assignment_mode === "TEAM" ? "TEAM" : "FIXED", teacherIds: data.slotTeachers.filter((teacher) => String(teacher.slot_id) === String(row.id)).map((teacher) => String(teacher.teacher_id)).concat(row.assignment_mode === "LEGACY" && !data.slotTeachers.some((teacher) => String(teacher.slot_id) === String(row.id)) && legacyTeacher ? [legacyTeacher] : []) }; });
  const [slots, setSlots] = useState<WeeklySlotDraft[]>(initialSlots.length ? initialSlots : [{ id: crypto.randomUUID(), weekday: weekdayFromCalendarDate(String(classRow.start_date)), startDate: String(classRow.start_date), startTime: String(classRow.start_time), endTime: String(classRow.end_time), platformType: String(classRow.platform_type ?? "OTHER"), platformOtherName: String(classRow.platform_other_name ?? ""), providerAccountKey: legacyAccountKey, legacyMappingSource: Boolean(legacyAccountKey), status: "ACTIVE", assignmentMode: legacyTeacher ? "FIXED" : "TEAM", teacherIds: legacyTeacher ? [legacyTeacher] : [] }]);
  const [busy, setBusy] = useState(false);
  const [saveStage, setSaveStage] = useState("");
  const [error, setError] = useState("");
  const [calendarSyncEnabled, setCalendarSyncEnabled] = useState(Boolean(classRow.calendar_sync_enabled));
  const [zoomExpiry, setZoomExpiry] = useState<Record<string, ZoomSlotExpiry>>({});
  const inspectsZoomExpiry = data.user.role === "MAIN_ADMIN" && initialSlots.some((slot) => slot.platformType === "ZOOM");
  useEffect(() => {
    // Main Admin only, read-only provider inspection. A failure never blocks editing or saving.
    if (!inspectsZoomExpiry) return;
    let active = true;
    api("/api/app", { method: "POST", body: JSON.stringify({ action: "inspect_zoom_slot_expiry", classId }) })
      .then((result: Record<string, unknown>) => {
        if (!active) return;
        const expiry: Record<string, ZoomSlotExpiry> = Object.fromEntries(((result.slots as Record<string, unknown>[] | undefined) ?? []).map((row) => [String(row.classSlotId), { status: String(row.status), expiryDate: row.expiryDate ? String(row.expiryDate) : null, providerAccountKey: row.providerAccountKey ? String(row.providerAccountKey) : null, futureLessonsAfterExpiry: typeof row.futureLessonsAfterExpiry === "number" ? row.futureLessonsAfterExpiry : null }]));
        setZoomExpiry(expiry);
        // Fill only EMPTY End Dates in the draft from a RELIABLE expiry; persisted only by the normal Save.
        setSlots((current) => applyZoomExpiryEndDates(current, expiry, initialSlots));
      })
      .catch(() => undefined);
    return () => { active = false; };
    // initialSlots is the stored schedule that was inspected; it is intentionally read once per Class.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classId, inspectsZoomExpiry]);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      if (!slots.length) throw new Error("Add at least one Weekly Slot.");
      if (slots.some((slot) => slot.endDate && slot.endDate < slot.startDate)) throw new Error("A Weekly Schedule End Date cannot be earlier than its Start Date.");
      if (slots.some((slot) => slot.endTime <= slot.startTime)) throw new Error("Every Weekly Slot must end after it starts.");
      const savedSlots = fillZoomEndDates(slots, changedZoomRows(slots, initialSlots).map((slot: WeeklySlotDraft) => slot.id)) as WeeklySlotDraft[];
      const duplicate = weeklySlotDuplicateError(savedSlots) ?? zoomWeeklyRuleError(savedSlots, initialSlots);
      if (duplicate) throw new Error(duplicate);
      const fields = new FormData(event.currentTarget);
      const orderOnly = !scheduleEdited.current && sameMembers(initialTeam, teacherIds)
        && initialTeam.some((id, index) => id !== teacherIds[index])
        && ["name", "subject", "notes"].every(key => fields.get(key) === String(classRow[key] ?? ""))
        && calendarSyncEnabled === Boolean(classRow.calendar_sync_enabled)
        && initialSlots.every((slot, i) => sameMembers(slot.teacherIds, slots[i]?.teacherIds ?? []));
      if (orderOnly) {
        await submit({ action: "reorder_class_teachers", classId, teacherIds });
        close(true);
        return;
      }
      await submit({ action: "edit_class", saveTeacherOrder: true, classId: classRow.id, ...Object.fromEntries(new FormData(event.currentTarget)), startDate: slots.map((slot) => slot.startDate).sort()[0], teacherIds, weeklySlots: savedSlots }, setSaveStage);
      close(true);
    } catch (err) { setError(err instanceof ApiError && err.status >= 500 ? `Class save status could not be confirmed (${err.status}). Refresh Class details to check the saved schedule before retrying Save.` : err instanceof Error ? err.message : "Unable to edit Class."); } finally { setBusy(false); setSaveStage(""); }
  }
  return <Dialog open onOpenChange={(value) => !value && close(false)}><DialogContent className="max-h-[94vh] overflow-y-auto rounded-2xl sm:max-w-6xl"><DialogHeader><DialogTitle>Edit Class</DialogTitle></DialogHeader>
    <form onSubmit={save} className="grid gap-5 sm:grid-cols-2">
      {busy && <p role="status" className="text-sm text-slate-600 sm:col-span-2">{saveStage || "Saving Class and schedules…"}</p>}
      <section className="space-y-4 rounded-2xl border border-slate-200 p-5 sm:col-span-2"><div className="flex items-center gap-3"><span className="grid size-8 place-items-center rounded-full bg-sky-700 text-sm font-bold text-white">1</span><h3 className="font-semibold text-slate-900">Basic Information</h3></div><div className="grid gap-4 sm:grid-cols-2"><Field label="Class Name *" name="name" required defaultValue={String(classRow.name)} /><Field label="Subject *" name="subject" required defaultValue={String(classRow.subject)} /><label className="text-sm font-medium text-slate-700 sm:col-span-2">Notes (Optional)<Textarea name="notes" defaultValue={String(classRow.notes ?? "")} className="mt-2 min-h-16" /></label></div></section>
      <section className="space-y-4 rounded-2xl border border-slate-200 p-5 sm:col-span-2"><div className="flex gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-sky-700 text-sm font-bold text-white">2</span><h3 className="font-semibold text-slate-900">Teachers</h3></div><TeacherPicker label="Teaching Team" selected={teacherIds} teachers={data.teachers} lockedTeacherId={data.user.role === "TEACHER" ? data.user.teacherId : null} onChange={(ids) => { setTeacherIds(ids); setSlots(slots.map((slot) => ({ ...slot, teacherIds: slot.teacherIds.filter((id) => ids.includes(id)) }))); }} /></section>
      <WeeklyScheduleEditor slots={slots} setSlots={(next) => { scheduleEdited.current = true; setSlots(next); }} teachers={data.teachers} team={teacherIds} preferredTeacherId={data.user.role === "TEACHER" ? data.user.teacherId : null} zoomExpiry={zoomExpiry} />
      <label className="flex items-center gap-3 text-sm font-medium text-slate-700 sm:col-span-2"><input type="hidden" name="calendarSyncEnabled" value={String(calendarSyncEnabled)} /><Checkbox checked={calendarSyncEnabled} onCheckedChange={(value) => setCalendarSyncEnabled(value === true)} /> Sync future lessons to Google Calendar</label>
      {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 sm:col-span-2">{error}</p>}
      <div className="flex justify-end gap-2 sm:col-span-2"><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
    </form></DialogContent></Dialog>;
}
export function RemoveClassDialog({ classRow, submit, close }: { classRow: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: (removed?: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  async function remove() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await submit({ action: "remove_class", classId: classRow.id, checkOnly: checking });
      close(true);
    } catch (err) {
      setChecking(Boolean((err as Error & {unconfirmed?: boolean})?.unconfirmed));
      setError(err instanceof Error ? err.message : "Unable to remove this Class.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const openSessions = Number(classRow.open_session_count ?? 0);
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && !submitting.current && close(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className="mb-2 grid size-12 place-items-center rounded-xl bg-amber-50 text-amber-700"><Archive className="size-6" /></div>
          <AlertDialogTitle>Archive Class?</AlertDialogTitle>
          <AlertDialogDescription className="leading-6"><strong>{String(classRow.name)}</strong><br />Future lessons will be archived; Attendance History is kept. The Zoom meeting is kept. Coming Extra and Replacement lessons are cancelled and do not return with Restore.</AlertDialogDescription>
        </AlertDialogHeader>
        {openSessions > 0 && <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm leading-6 text-sky-900">OPEN Attendance is kept.</div>}
        {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy} onClick={remove} className="bg-amber-600 text-white hover:bg-amber-700"><Archive /> {busy ? checking ? "Checking…" : "Archiving…" : checking ? "Check result" : "Archive"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function RestoreClassDialog({ classRow, submit, close }: { classRow: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [details, setDetails] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  async function restore() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    setDetails([]);
    try {
      await submit({ action: "restore_class", classId: classRow.id, checkOnly: checking });
      close();
    } catch (err) {
      const failures = (err as ApiError)?.data?.zoomFailures;
      if (Array.isArray(failures) && failures.length > 1) setDetails([...new Set(failures.map(failure => classRestoreFailureMessage([failure])))]);
      setChecking(Boolean((err as Error & {unconfirmed?: boolean})?.unconfirmed));
      setError(err instanceof Error ? err.message : "Unable to restore this Class.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && !submitting.current && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className="mb-2 grid size-12 place-items-center rounded-xl bg-emerald-50 text-emerald-700"><RotateCcw className="size-6" /></div>
          <AlertDialogTitle>Restore Class?</AlertDialogTitle>
          <AlertDialogDescription className="leading-6"><strong>{String(classRow.name)}</strong><br />Returns to active Classes after verifying the original Zoom meeting. No new Zoom meeting is created.</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        {details.length > 0 && <details className="text-sm text-slate-600"><summary className="cursor-pointer font-medium">Verification details</summary><ul className="mt-2 space-y-2">{details.map(detail => <li key={detail}>{detail}</li>)}</ul></details>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy} onClick={restore} className="bg-emerald-700 text-white hover:bg-emerald-800"><RotateCcw /> {busy ? checking ? "Checking…" : "Restoring…" : checking ? "Check result" : "Restore"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function PermanentDeleteClassDialog({ classRow, submit, close }: { classRow: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  async function removePermanently() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await submit({ action: "permanent_delete_class", classId: classRow.id, checkOnly: checking });
      close();
    } catch (err) {
      setChecking(Boolean((err as Error & {unconfirmed?: boolean})?.unconfirmed));
      setError(err instanceof Error ? err.message : "Unable to permanently delete this Class.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && !submitting.current && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className="mb-2 grid size-12 place-items-center rounded-xl bg-rose-100 text-rose-700"><TriangleAlert className="size-6" /></div>
          <AlertDialogTitle>Permanently Remove Class?</AlertDialogTitle>
          <AlertDialogDescription className="leading-6"><strong>{String(classRow.name)}</strong><br />Main Admin can recover this Class for 90 days; then removal is final.</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="whitespace-pre-line rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy} onClick={removePermanently} variant="destructive"><Trash2 /> {busy ? checking ? "Checking…" : "Removing…" : checking ? "Check result" : "Remove"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}