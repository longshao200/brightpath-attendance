"use client";

import { changeStartDate, fillZoomEndDates } from "@/lib/zoom-weekly-rule.mjs";
import { expiryForSlot, zoomExpiryNotice } from "@/lib/zoom-expiry-end-date.mjs";
import { moveTeacher } from "@/lib/class-teacher-order";
import { useState } from "react";
import { Plus, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";
import { ZOOM_SELECTABLE_PROVIDER_ACCOUNTS } from "@/lib/zoom-provider-accounts.mjs";
import { teacherLabelColorFromHex } from "@/lib/teacher-label-colors";
import { DraftTeachers, TeacherColorLabel } from "@/components/teacher-color-label";
import { type WeeklySlotDraft, WEEKDAYS, PLATFORM_OPTIONS } from "@/components/home/types";
import { getMalaysiaDefaults } from "@/components/home/view-helpers";

export function TeacherPicker({ label, selected, teachers, onChange, lockedTeacherId }: { label: string; selected: string[]; teachers: Record<string, unknown>[]; onChange: (ids: string[]) => void; lockedTeacherId?: string | null }) {
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  function targetAt(x: number, y: number) {
    return document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-team-member]")?.dataset.teamMember;
  }
  const existingSelected = selected.filter((id) => teachers.some((teacher) => String(teacher.id) === id));
  const available = teachers.filter((teacher) => teacher.status === "ACTIVE" && !selected.includes(String(teacher.id)));
  return <section className="space-y-2">
    <p className="sr-only">{label}</p>
    <div className="flex flex-wrap items-center gap-2">
      {existingSelected.map((teacherId) => { const teacher = teachers.find((row) => String(row.id) === teacherId); const name = String(teacher?.english_name ?? "Teacher"); const initials = name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase(); return <span key={teacherId} data-team-member={teacherId}
        className={`inline-flex max-w-full items-center gap-1 rounded-full border border-slate-200 py-1 pl-1 pr-2 text-sm font-medium ${dropTarget === teacherId ? "ring-2 ring-sky-500" : ""}`}>
        {existingSelected.length > 1 && <button type="button" aria-label={`Move ${name}`}
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          className="grid size-7 touch-none cursor-grab select-none place-items-center rounded-full text-slate-400 hover:text-sky-700 active:cursor-grabbing"
          onKeyDown={(event) => {
            const delta = ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : 0;
            if (!delta) return;
            event.preventDefault();
            onChange(moveTeacher(selected, teacherId, selected.indexOf(teacherId) + delta));
          }}
          onPointerDown={(event) => {
            if (event.isPrimary && event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) setDropTarget(targetAt(event.clientX, event.clientY) ?? null);
          }}
          onLostPointerCapture={() => setDropTarget(null)}
          onPointerUp={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            setDropTarget(null);
            const target = targetAt(event.clientX, event.clientY);
            if (target && target !== teacherId) onChange(moveTeacher(selected, teacherId, selected.indexOf(target)));
          }}><span aria-hidden="true">⠿</span></button>}<span className="grid size-7 place-items-center rounded-full bg-sky-100 text-[10px] font-bold text-sky-800">{initials}</span><TeacherColorLabel color={teacherLabelColorFromHex(teacher?.label_color)} size="sm">{name}</TeacherColorLabel>{teacherId !== lockedTeacherId && <button type="button" aria-label={`Remove ${name}`} onClick={() => onChange(existingSelected.filter((id) => id !== teacherId))} className="rounded-full text-slate-400 transition hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"><XCircle className="size-4" /></button>}</span>; })}
      {!existingSelected.length && <span className="text-sm text-slate-500">No Teachers selected yet.</span>}
    </div>
    {available.length > 0 && <Select value="" onValueChange={(id) => onChange([...existingSelected, id])}><SelectTrigger className="h-10 w-full rounded-xl border-dashed sm:w-52"><SelectValue placeholder="+ Add Teacher" /></SelectTrigger><SelectContent>{available.map((teacher) => <SelectItem key={String(teacher.id)} value={String(teacher.id)}>{String(teacher.english_name)}</SelectItem>)}</SelectContent></Select>}
  </section>;
}

export type ZoomSlotExpiry = { status: string; expiryDate: string | null; providerAccountKey?: string | null; futureLessonsAfterExpiry?: number | null };

/** Read-only advice beside the Zoom Account. BrightPath never changes Zoom here; the End Date is only changed in the draft. */
function ZoomExpiryNotice({ expiry, endDate, startDate, derived }: { expiry?: ZoomSlotExpiry; endDate?: string; startDate?: string; derived?: boolean }) {
  const notice = zoomExpiryNotice({ expiry, endDate, startDate, derived });
  if (!notice) return null;
  if (notice.tone === "error") return <p role="alert" className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{notice.text}</p>;
  if (notice.tone === "warning") return <p role="status" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{notice.text}</p>;
  if (notice.tone === "info") return <p role="status" className="mt-2 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800">{notice.text}</p>;
  return <p className="mt-2 text-xs text-slate-500">{notice.text}</p>;
}

export function WeeklyScheduleEditor({ slots, setSlots, teachers, team, preferredTeacherId, zoomExpiry = {} }: { slots: WeeklySlotDraft[]; setSlots: (slots: WeeklySlotDraft[]) => void; teachers: Record<string, unknown>[]; team: string[]; preferredTeacherId?: string | null; zoomExpiry?: Record<string, ZoomSlotExpiry> }) {
  const update = (index: number, values: Partial<WeeklySlotDraft>) => setSlots(slots.map((slot, position) => position === index ? { ...slot, ...values } : slot));
  // Zoom holds at most fifty lessons: a Start Date or Zoom Account sets the End Date to the fiftieth (`changeStartDate` for the Start Date).
  const updateRange = (index: number, values: Partial<WeeklySlotDraft>) => setSlots(fillZoomEndDates(slots.map((slot, position) => position === index ? { ...slot, ...values } : slot), [slots[index].id]) as WeeklySlotDraft[]);
  return <section className="space-y-4 rounded-2xl border border-slate-200 p-4 sm:col-span-2 sm:p-5">
    <div className="flex gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-sky-700 text-sm font-bold text-white">3</span><h3 className="font-semibold text-slate-900">Weekly Schedule</h3></div>
    <div className="space-y-2">{slots.map((slot, index) => <article key={slot.id} className={`rounded-xl border border-slate-200 bg-slate-50/60 p-3 ${slot.status === "DISABLED" ? "opacity-60" : ""}`}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.05fr_1.2fr_1.2fr_.85fr_.85fr_1.2fr_1fr_auto] lg:items-end">
        <label className="text-sm font-medium text-slate-700">Day<Input aria-label={`Weekly Schedule ${index + 1} Day`} readOnly value={WEEKDAYS[slot.weekday]} className="mt-2 h-11 bg-slate-100 text-slate-700" /></label>
        <label className="text-sm font-medium text-slate-700">Start Date *<Input type="date" required value={slot.startDate} onChange={(event) => setSlots(changeStartDate(slots, slot.id, event.target.value) as WeeklySlotDraft[])} className="mt-2 h-11 bg-white" /></label>
        <label className="text-sm font-medium text-slate-700">End Date<Input type="date" aria-label={`Weekly Schedule ${index + 1} End Date`} min={slot.startDate || undefined} value={slot.endDate ?? ""} onChange={(event) => update(index, { endDate: event.target.value, endDateFromZoom: false, endDateAuto: false })} className="mt-2 h-11 bg-white" /></label>
        <label className="text-sm font-medium text-slate-700">Start Time *<Input type="time" required value={slot.startTime} onChange={(event) => update(index, { startTime: event.target.value })} className="mt-2 h-11 bg-white" /></label>
        <label className="text-sm font-medium text-slate-700">End Time *<Input type="time" required value={slot.endTime} onChange={(event) => update(index, { endTime: event.target.value })} className="mt-2 h-11 bg-white" /></label>
        <label className="text-sm font-medium text-slate-700">Teacher<Select value={slot.assignmentMode === "TEAM" ? "__team" : slot.teacherIds[0] ?? ""} onValueChange={(teacherId) => update(index, { assignmentMode: teacherId === "__team" ? "TEAM" : "FIXED", teacherIds: teacherId === "__team" ? [] : [teacherId] })}><SelectTrigger className="mt-2 h-11 rounded-xl bg-white"><SelectValue placeholder="Select Teacher" /></SelectTrigger><SelectContent><SelectItem value="__team">Teaching Team</SelectItem>{teachers.filter((teacher) => team.includes(String(teacher.id))).map((teacher) => <SelectItem key={String(teacher.id)} value={String(teacher.id)}>{String(teacher.english_name)}</SelectItem>)}</SelectContent></Select></label>
        <label className="text-sm font-medium text-slate-700">Platform<Select value={slot.platformType} onValueChange={(value) => updateRange(index, { platformType: value, ...(value !== "ZOOM" && slot.endDateAuto ? { endDate: "", endDateAuto: false } : {}), providerAccountKey: value === "ZOOM" ? slot.providerAccountKey : "" })}><SelectTrigger className="mt-2 h-11 rounded-xl bg-white"><SelectValue /></SelectTrigger><SelectContent>{PLATFORM_OPTIONS.map(([value, name]) => <SelectItem key={value} value={value}>{name}</SelectItem>)}</SelectContent></Select></label>
        <Button type="button" size="icon" variant="ghost" disabled={slots.length === 1} aria-label="Delete weekly time" className="text-rose-700" onClick={() => setSlots(fillZoomEndDates(slots.filter((_, position) => position !== index), []) as WeeklySlotDraft[])}><Trash2 /><span className="sr-only"> Remove</span></Button>
      </div>
      {slot.assignmentMode !== "TEAM" && <div className="mt-2"><DraftTeachers ids={slot.teacherIds} teachers={teachers} /></div>}
      {slot.platformType === "ZOOM" && <label className="mt-3 block text-sm font-medium text-slate-700">Zoom Account *<Select value={slot.providerAccountKey} onValueChange={(providerAccountKey) => updateRange(index, { providerAccountKey })}><SelectTrigger className="mt-2 h-11 rounded-xl bg-white"><SelectValue placeholder="Select Zoom account" /></SelectTrigger><SelectContent>{ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map((account) => <SelectItem key={account.key} value={account.key}>{account.label}</SelectItem>)}</SelectContent></Select></label>}
      {slot.platformType === "ZOOM" && slot.endDateAuto && slot.endDate && <p className="mt-2 text-xs text-slate-500">End Date set automatically: one Zoom meeting holds at most 50 lessons, counted over all weekly times on this Zoom account. No lessons are scheduled after it.</p>}
      {slot.platformType === "ZOOM" && <ZoomExpiryNotice expiry={expiryForSlot(slot, zoomExpiry) ?? (slot.zoomExpiryDate ? { status: "RELIABLE", expiryDate: slot.zoomExpiryDate } : undefined)} endDate={slot.endDate} startDate={slot.startDate} derived={Boolean(slot.endDateFromZoom || (slot.zoomExpiryDate && slot.endDate === slot.zoomExpiryDate))} />}
      {slot.platformType === "OTHER" && <label className="mt-3 block text-sm font-medium text-slate-700">Platform name<Input required value={slot.platformOtherName} onChange={(event) => update(index, { platformOtherName: event.target.value })} className="mt-2 h-11 bg-white" /></label>}
      {slot.platformType === "GOOGLE_MEET" && <label className="mt-3 block text-sm font-medium text-slate-700">Google Meet code or link<Input aria-label={`Weekly Schedule ${index + 1} Google Meet code or link`} placeholder="abc-defg-hij or https://meet.google.com/abc-defg-hij" value={slot.meetCode ?? ""} onChange={(event) => update(index, { meetCode: event.target.value })} className="mt-2 h-11 bg-white" /></label>}
    </article>)}</div>
    <Button type="button" variant="outline" className="border-dashed" onClick={() => { const startDate = getMalaysiaDefaults().date; const teacherId = preferredTeacherId && team.includes(preferredTeacherId) ? preferredTeacherId : team[0]; setSlots([...slots, { id: crypto.randomUUID(), weekday: weekdayFromCalendarDate(startDate), startDate, startTime: "09:00", endTime: "10:00", platformType: "OTHER", platformOtherName: "", providerAccountKey: "", status: "ACTIVE", assignmentMode: teacherId ? "FIXED" : "TEAM", teacherIds: teacherId ? [teacherId] : [] }]); }}><Plus /> Add another weekly time</Button>
  </section>;
}