"use client";

import { weeklySlotDuplicateError } from "@/lib/weekly-slot-duplicates.mjs";
import { weeklyDefaultEnd, fillZoomEndDates, zoomWeeklyRuleError } from "@/lib/zoom-weekly-rule.mjs";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";
import type { Data, WeeklySlotDraft, ImportClassDraft } from "@/components/home/types";
import { TeacherPicker, WeeklyScheduleEditor } from "@/components/home/weekly-schedule-editor";
import { getMalaysiaDefaults, ApiError } from "@/components/home/view-helpers";
import { Field, PhoneField } from "@/components/home/form-controls";

export function RecordDialog({ kind, open, onClose, data, submit, initialClassId = "", calendarConnection, classPrefill, reviewPosition = 1, reviewTotal = 1 }: { kind: "student" | "teacher" | "class" | "enrol" | "session"; open: boolean; onClose: (saved?: boolean) => void; data: Data; submit: (payload: Record<string, unknown>, onStage?: (stage: string) => void) => Promise<unknown>; initialClassId?: string; calendarConnection?: Record<string, unknown> | null; classPrefill?: ImportClassDraft | null; reviewPosition?: number; reviewTotal?: number }) {
  const defaults = getMalaysiaDefaults();
  const defaultTeacherIds = data.user.role === "TEACHER" && data.user.teacherId ? [data.user.teacherId] : [];
  const [classTeacherIds, setClassTeacherIds] = useState<string[]>(classPrefill?.teacherIds.length ? classPrefill.teacherIds : defaultTeacherIds);
  const [classSlots, setClassSlots] = useState<WeeklySlotDraft[]>(classPrefill?.weeklySlots.length ? classPrefill.weeklySlots.map((slot) => ({ ...slot, assignmentMode: slot.assignmentMode ?? "FIXED", teacherIds: slot.assignmentMode === "TEAM" ? [] : slot.teacherIds.length ? slot.teacherIds : defaultTeacherIds })) : [{ id: crypto.randomUUID(), weekday: weekdayFromCalendarDate(defaults.date), startDate: defaults.date, endDate: weeklyDefaultEnd(defaults.date), endDateAuto: true, startTime: defaults.start, endTime: defaults.end, platformType: "OTHER", platformOtherName: "", providerAccountKey: "", status: "ACTIVE", assignmentMode: "FIXED", teacherIds: defaultTeacherIds }]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveStage, setSaveStage] = useState("");
  const mutationLock = useRef(false);
  const [duplicateClassPayload, setDuplicateClassPayload] = useState<Record<string, unknown> | null>(null);
  const [studentClassId, setStudentClassId] = useState(initialClassId);
  const [classMutationId] = useState(() => classPrefill?.mutationId ?? crypto.randomUUID());
  const [calendarSyncEnabled, setCalendarSyncEnabled] = useState(Boolean(calendarConnection?.calendarSyncDefaultEnabled));
  const titles = {
    student: "Add Student",
    teacher: "Add Teacher",
    class: "Create Class",
    enrol: "Enrol Student",
    session: "Start QR Attendance",
  };
  async function handle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutationLock.current) return;
    mutationLock.current = true;
    setBusy(true);
    setError("");
    setDuplicateClassPayload(null);
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      if (kind === "class") {
        if (classSlots.some((slot) => slot.endTime <= slot.startTime)) throw new Error("Every Weekly Slot must end after it starts.");
        if (classSlots.some((slot) => slot.endDate && slot.endDate < slot.startDate)) throw new Error("A Weekly Schedule End Date cannot be earlier than its Start Date.");
        const savedSlots = fillZoomEndDates(classSlots, classSlots.map((slot) => slot.id)) as WeeklySlotDraft[];
        const duplicate = weeklySlotDuplicateError(savedSlots) ?? zoomWeeklyRuleError(savedSlots);
        if (duplicate) throw new Error(duplicate);
        const keepsImportedMeeting = classPrefill && classSlots.some((slot) => slot.status === "ACTIVE" && slot.platformType === "ZOOM" && slot.providerAccountKey === classPrefill.importSource.providerAccountKey);
        await submit({ ...values, startDate: classSlots.map((slot) => slot.startDate).sort()[0], saveTeacherOrder: true, teacherIds: classTeacherIds, weeklySlots: savedSlots, ...(keepsImportedMeeting ? { importSource: classPrefill.importSource } : {}) }, setSaveStage);
      } else await submit(values);
      onClose(true);
    } catch (err) {
      setError(kind === "class" && err instanceof DOMException && err.name === "TimeoutError" ? "The Class save timed out. Retry Save safely; the same Class will not be created twice." : err instanceof Error ? err.message : "Unable to save.");
      if (err instanceof ApiError && err.data.code === "EXACT_DUPLICATE_CLASS") setDuplicateClassPayload(values);
    } finally {
      setBusy(false);
      setSaveStage("");
      mutationLock.current = false;
    }
  }
  async function createDuplicateClass() {
    if (!duplicateClassPayload || mutationLock.current) return;
    mutationLock.current = true;
    setBusy(true);
    try {
      await submit({ ...duplicateClassPayload, allowDuplicate: true }, setSaveStage);
      onClose(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create this Class.");
    } finally {
      setBusy(false);
      setSaveStage("");
      mutationLock.current = false;
    }
  }
  return (
    <Dialog open={open} onOpenChange={(value) => !value && !busy && onClose()}>
      <DialogContent className={`max-h-[94vh] overflow-y-auto rounded-2xl ${kind === "class" ? "sm:max-w-6xl" : kind === "student" ? "sm:max-w-2xl" : "sm:max-w-4xl"}`}>
        <DialogHeader>
          <DialogTitle>{titles[kind]}</DialogTitle>
          {kind === "class" && classPrefill && reviewTotal > 1 && <DialogDescription>Zoom Class {reviewPosition} of {reviewTotal}</DialogDescription>}
        </DialogHeader>
        <form onSubmit={handle} className="grid gap-4 pt-2 sm:grid-cols-2">
          {kind === "class" && busy && <p role="status" className="text-sm text-slate-600 sm:col-span-2">{saveStage || "Saving Class and schedules…"}</p>}
          {kind === "student" && (
            <>
              <input type="hidden" name="action" value="add_student" />
              {studentClassId && <input type="hidden" name="classId" value={studentClassId} />}
              <Field label="English Full Name *" name="englishFullName" required />
              <Field label="Chinese / Preferred Name" name="preferredName" />
              <PhoneField />
              <Field label="Level / Form" name="level" />
              <Field label="Father's Phone" name="fatherPhone" type="tel" />
              <Field label="Mother's Phone" name="motherPhone" type="tel" />
              <Field label="School" name="school" />
              <Field label="Notes" name="notes" />
              {data.user.role === "TEACHER" && (
                <label className="text-sm font-medium text-slate-700 sm:col-span-2">
                  Add to My Class
                  <Select name="classId" value={studentClassId} onValueChange={setStudentClassId}>
                    <SelectTrigger className="mt-2 h-11 w-full rounded-xl">
                      <SelectValue placeholder="Select a Class" />
                    </SelectTrigger>
                    <SelectContent>
                      {data.classes.map((c) => (
                        <SelectItem key={String(c.id)} value={String(c.id)}>
                          {String(c.name)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              )}
            </>
          )}
          {kind === "teacher" && (
            <>
              <input type="hidden" name="action" value="add_teacher" />
              <Field label="English Name *" name="englishName" required />
              <Field label="Chinese Name" name="chineseName" />
              <Field label="Email / Gmail *" name="email" type="email" required />
              <Field label="Phone" name="phone" />
            </>
          )}
          {kind === "class" && (
            <>
              <input type="hidden" name="action" value="add_class" />
              <input type="hidden" name="mutationId" value={classMutationId} />
              <div className="space-y-4 rounded-2xl border border-slate-200 p-4 sm:col-span-2 sm:p-5">
                <div className="flex items-center gap-3"><span className="grid size-8 place-items-center rounded-full bg-sky-700 text-sm font-bold text-white">1</span><h3 className="font-semibold text-slate-900">Basic Information</h3></div>
                <div className="grid gap-4 sm:grid-cols-2"><Field label="Class Name *" name="name" required defaultValue={classPrefill?.name} /><Field label="Subject *" name="subject" required defaultValue={classPrefill?.subject} /><label className="text-sm font-medium text-slate-700 sm:col-span-2">Notes (Optional)<Textarea name="notes" className="mt-2 min-h-16" /></label></div>
              </div>
              <section className="space-y-4 rounded-2xl border border-slate-200 p-4 sm:col-span-2 sm:p-5"><div className="flex gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-sky-700 text-sm font-bold text-white">2</span><h3 className="font-semibold text-slate-900">Teachers</h3></div><TeacherPicker label="Teaching Team" selected={classTeacherIds} teachers={data.teachers} lockedTeacherId={data.user.role === "TEACHER" ? data.user.teacherId : null} onChange={(teacherIds) => { setClassTeacherIds(teacherIds); setClassSlots(classSlots.map((slot) => ({ ...slot, teacherIds: slot.teacherIds.filter((id) => teacherIds.includes(id)) }))); }} /></section>
              <WeeklyScheduleEditor slots={classSlots} setSlots={setClassSlots} teachers={data.teachers} team={classTeacherIds} preferredTeacherId={data.user.role === "TEACHER" ? data.user.teacherId : null} />
              {Boolean(calendarConnection?.connected) && <label className="flex items-center gap-3 text-sm font-medium text-slate-700 sm:col-span-2"><input type="hidden" name="calendarSyncEnabled" value={String(calendarSyncEnabled)} /><Checkbox checked={calendarSyncEnabled} onCheckedChange={(value)=>setCalendarSyncEnabled(value===true)} /> Sync to Google Calendar</label>}
            </>
          )}
          {kind === "enrol" && (
            <>
              <input type="hidden" name="action" value="enrol_student" />
              <label className="block text-sm font-medium text-slate-700">
                Student *
                <Select name="studentId" required>
                  <SelectTrigger className="mt-2 h-11 w-full rounded-xl">
                    <SelectValue placeholder="Select student" />
                  </SelectTrigger>
                  <SelectContent>
                    {data.students
                      .filter((s) => s.status === "ACTIVE")
                      .map((s) => (
                        <SelectItem key={String(s.id)} value={String(s.id)}>
                          {String(s.english_full_name)}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Class *
                <Select name="classId" required>
                  <SelectTrigger className="mt-2 h-11 w-full rounded-xl">
                    <SelectValue placeholder="Select class" />
                  </SelectTrigger>
                  <SelectContent>
                    {data.classes.map((c) => (
                      <SelectItem key={String(c.id)} value={String(c.id)}>
                        {String(c.name)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            </>
          )}
          {kind === "session" && (
            <>
              <input type="hidden" name="action" value="start_session" />
              <label className="block text-sm font-medium text-slate-700">
                Class *
                <Select name="classId" required>
                  <SelectTrigger className="mt-2 h-11 w-full rounded-xl">
                    <SelectValue placeholder="Select class" />
                  </SelectTrigger>
                  <SelectContent>
                    {data.classes.map((c) => (
                      <SelectItem key={String(c.id)} value={String(c.id)}>
                        {String(c.name)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <Field label="Regular Lesson Date *" name="lessonDate" type="date" required defaultValue={defaults.date} />
            </>
          )}
          {error && (
            <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:col-span-2">
              <p>{error}</p>
              {duplicateClassPayload && <Button type="button" size="sm" variant="outline" className="mt-3" disabled={busy} onClick={createDuplicateClass}>Create Anyway</Button>}
            </div>
          )}
          <div className="mt-2 flex justify-end gap-3 sm:col-span-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => onClose(false)}>
              Cancel
            </Button>
            <Button disabled={busy} className="bg-primary hover:bg-primary/90">
              {kind === "class" ? (busy ? "Saving…" : classPrefill && reviewPosition < reviewTotal ? "Save & Next" : "Save") : <>{busy ? "Saving…" : "Save"}</>}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
