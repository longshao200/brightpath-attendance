"use client";

import { useRef, useState } from "react";
import { Eye, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { initialLessonCalendarSync } from "@/lib/lesson-calendar-preference.mjs";
import { TEAM_TEACHER_CHOICE } from "@/components/zoom-schedule";
import { defaultScheduleLessonPlatform } from "@/lib/lesson-platform.mjs";
import type { Data } from "@/components/home/types";
import { getMalaysiaDefaults, ApiError } from "@/components/home/view-helpers";
import { Field } from "@/components/home/form-controls";

export type ZoomSlotRequestHandoff = { type: "REPLACEMENT" | "EXTRA"; originalLesson?: Record<string, unknown>; teacherId: string; lessonDate: string; startTime: string; endTime: string; calendarSyncEnabled: boolean };
export function ScheduleLessonDialog({ classRow, data, submit, close, originalLesson, replacementOnly = false, canRequestZoom = true, requestZoomSlot }: { classRow: Record<string, unknown>; data: Data; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; originalLesson?: Record<string, unknown>; replacementOnly?: boolean; canRequestZoom?: boolean; requestZoomSlot?: (handoff: ZoomSlotRequestHandoff) => void }) {
  const LESSON_PLATFORM_OPTIONS = [["ZOOM", "Zoom"], ["GOOGLE_MEET", "Google Meet"], ["MICROSOFT_TEAMS", "Microsoft Teams"], ["OTHER", "Other"]] as const;
  const [type, setType] = useState("REPLACEMENT");
  const [originalOccurrenceId, setOriginalOccurrenceId] = useState(String(originalLesson?.replaces_lesson_id ?? originalLesson?.occurrence_id ?? originalLesson?.id ?? ""));
  const [lessonDate, setLessonDate] = useState(getMalaysiaDefaults().date);
  const [busy, setBusy] = useState(false);
  const submissionInFlight = useRef(false);
  const [error, setError] = useState("");
  const [similarLesson, setSimilarLesson] = useState<Record<string, unknown> | null>(null);
  const [pendingPayload, setPendingPayload] = useState<Record<string, unknown> | null>(null);
  // null follows the default: Teaching Team when the replaced Regular belongs to a Teaching Team slot, otherwise no choice yet.
  const [teacherChoice, setTeacherChoice] = useState<string | null>(null);
  const eligibleTeachers = data.teachers.filter((teacher) => teacher.status === "ACTIVE" && data.classTeachers.some((member) => member.class_id === classRow.id && member.teacher_id === teacher.id));
  const originalLessons = data.upcoming
    .filter((row) => row.class_id === classRow.id && row.type === "REGULAR" && String(row.occurrence_status ?? row.status) === "ACTIVE")
    .filter((row) => Boolean(row.occurrence_id ?? row.id));
  const selectedOriginal = originalLessons.find((row) => String(row.occurrence_id ?? row.id) === originalOccurrenceId);
  const replacedLesson = type === "REPLACEMENT" ? selectedOriginal ?? (replacementOnly ? originalLesson : undefined) : undefined;
  const originalIsTeam = Boolean(replacedLesson?.class_slot_id) && data.weeklySlots.some((slot) => slot.id === replacedLesson?.class_slot_id && slot.assignment_mode === "TEAM");
  const teacherId = teacherChoice ?? (originalIsTeam && eligibleTeachers.length ? TEAM_TEACHER_CHOICE : "");
  const teamSelected = teacherId === TEAM_TEACHER_CHOICE;
  // Teaching Team: Calendar goes to every team member, so it can be on when any member is connected.
  const calendarTeachers = teamSelected ? eligibleTeachers : eligibleTeachers.filter((teacher) => teacher.id === teacherId);
  const teacherCalendarConnected = calendarTeachers.some((teacher) => Boolean(teacher.calendar_connected));
  const [calendarChoice, setCalendarChoice] = useState<boolean | null>(null);
  const calendarSyncEnabled = calendarChoice ?? (teacherCalendarConnected && calendarTeachers.some((teacher) => initialLessonCalendarSync(Boolean(teacher.calendar_connected), teacher.calendar_sync_default_enabled)));
  const setCalendarSyncEnabled = (value: boolean) => setCalendarChoice(value);
  // Confirmed default rule: Replacement = exact original Regular's effective Platform;
  // Extra = Class / Weekly Slot effective Platform. The choice affects only this lesson.
  const defaultPlatform = defaultScheduleLessonPlatform({ type, originalLesson: type === "REPLACEMENT" ? selectedOriginal ?? (replacementOnly ? originalLesson : null) : null, classRow, weeklySlots: data.weeklySlots });
  // null keeps following the default (it updates with Lesson Type / Original Regular) until the Teacher overrides it.
  const [platformChoice, setPlatformChoice] = useState<{ type: string; otherName: string } | null>(null);
  const savedPlatformOtherName = String(defaultPlatform?.platformOtherName ?? (type === "REPLACEMENT" ? selectedOriginal?.platform_other_name : null) ?? classRow.platform_other_name ?? "");
  const platformType = platformChoice?.type ?? (defaultPlatform?.platformType === "ZOOM" && !canRequestZoom ? "" : defaultPlatform?.platformType ?? "");
  const platformOtherName = platformChoice?.otherName ?? savedPlatformOtherName;
  const zoomSelected = platformType === "ZOOM";
  async function submitLesson(payload: Record<string, unknown>) {
    if (submissionInFlight.current) return;
    submissionInFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await submit(payload);
      close();
    } catch (err) {
      if (err instanceof ApiError && err.data.code === "SIMILAR_LESSON") {
        setSimilarLesson((err.data.existingLesson as Record<string, unknown>) ?? {});
        setPendingPayload(payload);
      } else setError(err instanceof Error ? err.message : "Unable to schedule lesson.");
    } finally {
      submissionInFlight.current = false;
      setBusy(false);
    }
  }
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!teacherId) { setError("Select Teacher for this lesson."); return; }
    if (type === "REPLACEMENT" && !selectedOriginal) {
      setError("Select the original Regular lesson being replaced.");
      return;
    }
    if (!platformType) { setError("Select Platform for this lesson."); return; }
    if (platformType === "OTHER" && !platformOtherName.trim()) { setError("Enter the Platform name."); return; }
    const fields = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    if (zoomSelected) {
      // Zoom always uses the existing Zoom Slot Request: account, availability and approval stay there.
      requestZoomSlot?.({ type: type === "EXTRA" ? "EXTRA" : "REPLACEMENT", originalLesson: type === "REPLACEMENT" ? selectedOriginal : undefined, teacherId,
        lessonDate: String(fields.lessonDate ?? lessonDate), startTime: String(fields.startTime ?? ""), endTime: String(fields.endTime ?? ""), calendarSyncEnabled });
      return;
    }
    setSimilarLesson(null);
    setPendingPayload(null);
    await submitLesson({
      action: "schedule_lesson",
      ...(teamSelected ? { teamAssignment: true } : { teacherId }),
      classId: classRow.id,
      type,
      originalOccurrenceId: type === "REPLACEMENT" ? originalOccurrenceId : undefined,
      originalOccurrenceDate: type === "REPLACEMENT" ? selectedOriginal?.lesson_date : undefined,
      ...fields,
      platformType,
      platformOtherName: platformType === "OTHER" ? platformOtherName.trim() : undefined,
    });
  }
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{replacementOnly ? "Create Replacement Lesson" : "Schedule Lesson"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-medium text-slate-700 sm:col-span-2">Select Teacher *<Select value={teacherId} onValueChange={(value) => {setTeacherChoice(value);setError("");setCalendarChoice(null);}}><SelectTrigger className="mt-2 h-11 w-full rounded-xl"><SelectValue placeholder="Select Teacher or Teaching Team" /></SelectTrigger><SelectContent>{eligibleTeachers.length > 0 && <SelectItem value={TEAM_TEACHER_CHOICE}>Teaching Team</SelectItem>}{eligibleTeachers.map((teacher)=><SelectItem key={String(teacher.id)} value={String(teacher.id)}>{String(teacher.english_name)}</SelectItem>)}</SelectContent></Select></label>
          {!replacementOnly && <label className="text-sm font-medium text-slate-700">
            Lesson Type
            <Select value={type} onValueChange={setType}>
              <SelectTrigger className="mt-2 h-11 w-full rounded-xl">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="REPLACEMENT">Replacement</SelectItem>
                <SelectItem value="EXTRA">Extra</SelectItem>
              </SelectContent>
            </Select>
          </label>}
          {!replacementOnly && type === "REPLACEMENT" && <label className="text-sm font-medium text-slate-700">Original Regular Lesson *<Select value={originalOccurrenceId} onValueChange={setOriginalOccurrenceId}><SelectTrigger className="mt-2 h-11 w-full rounded-xl"><SelectValue placeholder="Select the lesson being replaced" /></SelectTrigger><SelectContent>{originalLessons.map((row)=><SelectItem key={String(row.occurrence_key)} value={String(row.occurrence_id ?? row.id)}>{String(row.lesson_date)} · {String(row.start_time)}–{String(row.end_time)}</SelectItem>)}</SelectContent></Select></label>}
          <label className="block text-sm font-medium text-slate-700">{replacementOnly ? "Replacement Date *" : "New Lesson Date *"}<Input name="lessonDate" type="date" required value={lessonDate} onChange={(event) => { setLessonDate(event.target.value); setError(""); }} className="mt-2 h-11 rounded-xl" /></label>
          <Field label="Start Time *" name="startTime" type="time" required defaultValue={String(classRow.start_time).slice(0, 5)} />
          <Field label="End Time *" name="endTime" type="time" required defaultValue={String(classRow.end_time).slice(0, 5)} />
          <label className="block text-sm font-medium text-slate-700">Platform *<Select value={platformType} onValueChange={(value) => { setPlatformChoice({ type: value, otherName: platformOtherName }); setError(""); }}><SelectTrigger className="mt-2 h-11 w-full rounded-xl" aria-label="Platform"><SelectValue placeholder="Select Platform" /></SelectTrigger><SelectContent>{LESSON_PLATFORM_OPTIONS.map(([value, label]) => <SelectItem key={value} value={value} disabled={value === "ZOOM" && !canRequestZoom}>{label}{value === "ZOOM" && <span className="ml-2 text-xs font-medium text-sky-700">Zoom Slot Request</span>}</SelectItem>)}</SelectContent></Select></label>
          {platformType === "OTHER" && <label className="block text-sm font-medium text-slate-700">Platform name *<Input value={platformOtherName} onChange={(event) => { setPlatformChoice({ type: "OTHER", otherName: event.target.value }); setError(""); }} className="mt-2 h-11 rounded-xl" /></label>}
          <div className="sm:col-span-2"><label className="flex items-center gap-3 text-sm font-medium text-slate-700"><input type="hidden" name="calendarSyncEnabled" value={String(calendarSyncEnabled)} /><Checkbox checked={calendarSyncEnabled} disabled={!teacherCalendarConnected} onCheckedChange={(value)=>setCalendarSyncEnabled(value===true)} /> Sync to Google Calendar</label></div>
          {similarLesson && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 sm:col-span-2"><p className="font-semibold">Another lesson already exists on this date.</p><p className="mt-1">{String(similarLesson.start_time ?? "")}{similarLesson.end_time ? `–${String(similarLesson.end_time)}` : ""} {similarLesson.type ? `· ${String(similarLesson.type)}` : ""}</p><div className="mt-3 flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={close}><Eye /> View Existing Lesson</Button><Button type="button" size="sm" disabled={busy || !pendingPayload} onClick={() => pendingPayload && void submitLesson({ ...pendingPayload, allowSimilar: true })}><Plus /> Create Anyway</Button></div></div>}
          {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 sm:col-span-2">{error}</p>}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy}>{busy ? "Saving…" : zoomSelected ? "Request Zoom Slot" : replacementOnly ? "Create Replacement" : "Schedule"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}