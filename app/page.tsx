"use client";
import QrDownloadView from "@/components/qr-download-view";
import { OnlineUsers, StaffActivityTracker } from "@/components/online-users";
import {ForegroundActivityTracker, TeacherLastAccess} from '@/components/account-activity';
import {ApplicationSidebar} from '@/components/application-sidebar';
import {ReportsV2} from '@/components/reports-v2';
import { zoomBookingReviewTarget } from "@/lib/zoom-booking-review.mjs";

import { reconcileLessonRequest } from "@/lib/lesson-request-reconciliation.mjs";
import { AccountThemeSession, AppearanceSettings } from "@/components/account-theme";
import { QrExpirySettings } from "@/components/qr-expiry-settings";
import { AdminZoomLogins, TeacherZoomLogins } from "@/components/zoom-account-logins";
import { qrWindow } from "@/lib/lesson-qr-window";
import { classDetailAttendanceState, useClassDetailAttendanceClock } from "@/lib/class-detail-attendance";
import { useSessionPresence } from "@/lib/session-presence";
import { compareStudentsByEnglishName } from "@/lib/student-order.mjs";
import { StudentBulkList, type StudentBulkExecutor } from "@/components/student-bulk-list";
import { runStudentBulk, applyStudentBatch, studentBulkAuthorityRequest, assertStudentRemovalUnreserved, savedPermanentRemovalRuns, studentBulkVerificationBlocked } from "@/lib/student-bulk-client.mjs";


import { attendanceStatus } from "@/lib/attendance-status.mjs";
import { weeklySlotDuplicateError } from "@/lib/weekly-slot-duplicates.mjs";
import { changedZoomRows, changeStartDate, fillZoomEndDates, zoomWeeklyRuleError } from "@/lib/zoom-weekly-rule.mjs";
import { applyZoomExpiryEndDates, expiryForSlot, zoomExpiryNotice } from "@/lib/zoom-expiry-end-date.mjs";
import { attendanceReportType, effectiveAttendanceLesson, effectiveAttendance } from "@/lib/monthly-attendance.mjs";
import { classRestoreFailureMessage } from "@/lib/class-lifecycle-feedback.mjs";
import { applyClassLifecycle, resolveClassLifecycle } from "@/lib/class-lifecycle-client.mjs";
import { zoomReplacementContext } from "@/lib/zoom-replacement-context.mjs";

import { LessonCalendarIndicator, LessonTeacherBadge } from "@/components/lesson-card-meta";

import { calendarLifecycleNotice } from "@/lib/calendar-lifecycle-feedback.mjs";

import { completeSavedClassZoomSync, classSaveNotice, reconcileSavedClassRefresh, zoomSyncNotice } from "@/lib/class-save-feedback.mjs";
/* eslint-disable @next/next/no-img-element, react-hooks/refs */

import { displayTeam, moveTeacher, sameMembers } from "@/lib/class-teacher-order";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, Archive, BarChart3, BookOpen, BookPlus, CalendarDays, CalendarX, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Download, ClipboardCheck, Copy, Eye, GraduationCap, History, KeyRound, LayoutDashboard, LoaderCircle, Maximize2, Menu, MoreVertical, Pencil, Plus, QrCode, RotateCcw, Search, Settings, Trash2, TriangleAlert, UserMinus, UserRoundPlus, Users, Video, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/password-input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { malaysiaLessonTiming } from "@/lib/lesson-time";
import { formatMalaysiaDate, formatMalaysiaDateTime } from "@/lib/malaysia-date-time";
import { initialLessonCalendarSync } from "@/lib/lesson-calendar-preference.mjs";
import { AttendanceHistoryControls } from "@/components/attendance-history-controls";
import { TeacherTimetable } from "@/components/teacher-timetable";
import { CentreCalendar } from "@/components/centre-calendar";
import { TeacherWeeklyBoard } from "@/components/teacher-weekly-board";
import { ClassStudentsDialog } from "@/components/class-students-dialog";
import { ZoomSchedule, TEAM_TEACHER_CHOICE, type ZoomBookingContext } from "@/components/zoom-schedule";
import { ZoomMeetingCopy } from "@/components/zoom-meeting-copy";
import { GoogleMeetCopy } from "@/components/google-meet-copy";
import { defaultScheduleLessonPlatform } from "@/lib/lesson-platform.mjs";
import { linkedPlatformLabel } from "@/lib/zoom-platform-label.mjs";
import { buildClassStudentsPreview, EMPTY_CLASS_STUDENTS_MESSAGE } from "@/lib/class-students-view.mjs";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";
import { classWeeklySchedule } from "@/lib/class-weekly-schedule.mjs";
import { ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, zoomProviderAccountLabel } from "@/lib/zoom-provider-accounts.mjs";
import { classDetailLessonAccess, isRetiredScheduleOccurrence } from "@/lib/class-detail-lessons.mjs";
import { applyLessonCancellation } from "@/lib/lesson-cancellation-state.mjs";
import { persistedClassZoomAccount } from "@/lib/class-zoom-account.mjs";
import { createLiveNoteDraft } from "@/lib/live-note-draft.mjs";
import { applySharedSessions } from "@/lib/shared-session-state.mjs";
import { subscribeTeacherUpdates, beginUpdateMutation, createUpdateRefresh } from "@/lib/teacher-update-client.mjs";
import { applyStudentBulkRemoval, resolveStudentRemoval } from "@/lib/student-bulk-removal-client.mjs";
import { applyTeacherPermanentRemoval } from "@/lib/teacher-removal-state.mjs";
import type { TeacherRemovalPreview } from "@/lib/teacher-permanent-removal";
import { applyAttendanceFinalization, attendanceMethodLabel } from "@/lib/attendance-occurrence.mjs";
import type { ZoomClassPrefill } from "@/components/zoom-import";
import { queueZoomClassReview } from "@/lib/zoom-import-prefill.mjs";
import { ClassTeacherAvatarFilter } from "@/components/class-teacher-avatar-filter";
import { classTeacherFilterOptions, filterClassesByTeacher } from "@/lib/class-teacher-filter";
import { teacherLabelColorFromHex, buildTeacherDisplay, buildTeacherLabelColorIndex, teacherLabelColor, classToneStyle, type TeacherLabelColor } from "@/lib/teacher-label-colors";
import { DraftTeachers, TeacherAvatar, TeacherChips, TeacherColorLabel } from "@/components/teacher-color-label";

type User = {
  id: string;
  username: string;
  role: "MAIN_ADMIN" | "TEACHER";
  teacherId: string | null;
  actorRole: "MAIN_ADMIN" | "TEACHER";
  viewingAsTeacher: { id: string; name: string } | null;
  zoomSchedulingEnabled?: boolean;
};
type Data = {
  user: User;
  summary: {
    students: number;
    teachers?: number;
    classes: number;
    attendanceRate: number | null;
  };
  teachers: Record<string, unknown>[];
  students: Record<string, unknown>[];
  classes: Record<string, unknown>[];
  removedClasses: Record<string, unknown>[];
  classStudents: Record<string, unknown>[];
  upcoming: Record<string, unknown>[];
  attendanceLessons: Record<string, unknown>[];
  sessions: Record<string, unknown>[];
  history: Record<string, unknown>[];
  historyRecords: Record<string, unknown>[];
  removedAttendance?: Record<string, unknown>[];
  classTeachers: Record<string, unknown>[];
  weeklySlots: Record<string, unknown>[];
  slotTeachers: Record<string, unknown>[];
  slotProviderMappings: Record<string, unknown>[];
  legacyZoomMappings: Record<string, unknown>[];
};

type WeeklySlotDraft = { id: string; weekday: number; startDate: string; endDate?: string; endDateFromZoom?: boolean; endDateAuto?: boolean; zoomExpiryDate?: string; startTime: string; endTime: string; platformType: string; platformOtherName: string; meetCode?: string; providerAccountKey: string; status: "ACTIVE" | "DISABLED"; teacherIds: string[]; assignmentMode?: "FIXED" | "TEAM"; legacyMappingSource?: boolean };
type ImportClassDraft = { mutationId: string; name: string; subject: string; teacherIds: string[]; weeklySlots: WeeklySlotDraft[]; importSource: { providerAccountKey: string; meetingId: string; hostId: string; topic: string } };
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const PLATFORM_OPTIONS = [["ZOOM", "Zoom"], ["MICROSOFT_TEAMS", "Microsoft Teams"], ["GOOGLE_MEET", "Google Meet"], ["OTHER", "Other"]] as const;
const APP_MUTATION_SIGNAL = "brightpath:authoritative-mutation";

function TeacherPicker({ label, selected, teachers, onChange, lockedTeacherId }: { label: string; selected: string[]; teachers: Record<string, unknown>[]; onChange: (ids: string[]) => void; lockedTeacherId?: string | null }) {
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

type ZoomSlotExpiry = { status: string; expiryDate: string | null; providerAccountKey?: string | null; futureLessonsAfterExpiry?: number | null };

/** Read-only advice beside the Zoom Account. BrightPath never changes Zoom here; the End Date is only changed in the draft. */
function ZoomExpiryNotice({ expiry, endDate, startDate, derived }: { expiry?: ZoomSlotExpiry; endDate?: string; startDate?: string; derived?: boolean }) {
  const notice = zoomExpiryNotice({ expiry, endDate, startDate, derived });
  if (!notice) return null;
  if (notice.tone === "error") return <p role="alert" className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{notice.text}</p>;
  if (notice.tone === "warning") return <p role="status" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{notice.text}</p>;
  if (notice.tone === "info") return <p role="status" className="mt-2 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800">{notice.text}</p>;
  return <p className="mt-2 text-xs text-slate-500">{notice.text}</p>;
}

function WeeklyScheduleEditor({ slots, setSlots, teachers, team, preferredTeacherId, zoomExpiry = {} }: { slots: WeeklySlotDraft[]; setSlots: (slots: WeeklySlotDraft[]) => void; teachers: Record<string, unknown>[]; team: string[]; preferredTeacherId?: string | null; zoomExpiry?: Record<string, ZoomSlotExpiry> }) {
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
type View = "dashboard" | "timetable" | "zoom" | "students" | "teachers" | "classes" | "attendance" | "history" | "reports" | "recovery" | "settings";

function activeRosterForClass(data: Data, classId: unknown) {
  const classStudents = Array.isArray(data.classStudents) ? data.classStudents : [];
  return Array.from(
    new Map(
      classStudents
        .filter((row) => String(row.class_id) === String(classId))
        .map((row): [string, Record<string, unknown>] => {
          const student = data.students.find((profile) => String(profile.id) === String(row.student_id));
          return [String(row.student_id), student ? { ...row, level: student.level } : row];
        }),
    ).values(),
  );
}

const labels: Record<View, string> = {
  dashboard: "Dashboard",
  timetable: "Timetable",
  zoom: "Zoom Schedule",
  students: "Students",
  teachers: "Teachers",
  classes: "Classes",
  attendance: "QR Attendance",
  history: "Attendance History",
  reports: "Reports",
  recovery: "Recovery Center",
  settings: "Settings",
};

function getMalaysiaDefaults() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  const format = (value: number) => `${String(Math.floor(value / 60) % 24).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    start: format(Math.max(0, minutes - 10)),
    end: format(Math.min(1439, minutes + 80)),
  };
}

function addIsoDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function malaysiaWeek(offset: number) {
  const today = getMalaysiaDefaults().date;
  const monday = addIsoDays(weekForDate(today).start, offset * 7);
  return { start: monday, end: addIsoDays(monday, 6) };
}

function weekForDate(date: string) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const start = addIsoDays(date, -((weekday + 6) % 7));
  return { start, end: addIsoDays(start, 6) };
}

function formatLessonDate(date: unknown) {
  return new Date(`${String(date)}T00:00:00Z`).toLocaleDateString("en-MY", { weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function formatWeekRange(start: string, end: string) {
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  const startLabel = startDate.toLocaleDateString("en-MY", { day: "numeric", month: "short", year: startDate.getUTCFullYear() === endDate.getUTCFullYear() ? undefined : "numeric", timeZone: "UTC" });
  const endLabel = endDate.toLocaleDateString("en-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `${startLabel} – ${endLabel}`;
}

class ApiError extends Error {
  data: Record<string, unknown>;
  status: number;
  constructor(message: string, data: Record<string, unknown>, status: number) {
    super(message);
    this.data = data;
    this.status = status;
  }
}

async function api(path: string, init?: RequestInit) {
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

function StatusPill({ value }: { value: unknown }) {
  const text = attendanceStatus(value ?? "—");
  const label = text === "DISABLED" ? "REMOVED" : text;
  const tone = text === "ACTIVE" || text === "PRESENT" || text === "OPEN" || text === "COMPLETED" ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : text === "AVAILABLE" ? "bg-sky-50 text-sky-700 ring-sky-200" : text === "PENDING" || text === "NOT_STARTED" || text === "UPCOMING" ? "bg-amber-50 text-amber-700 ring-amber-200" : text === "ABSENT" || text === "DISABLED" || text === "ARCHIVED" || text === "NOT_RECORDED" || text === "Attendance Not Recorded" ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-slate-50 text-slate-600 ring-slate-200";
  return <span className={`inline-flex min-h-7 items-center rounded-lg border px-3 py-1 text-xs font-bold tracking-wide shadow-sm ring-1 ring-inset ${tone}`}>{label.replaceAll("_", " ")}</span>;
}

// Owner rule 2026-12-25: a failed Google Calendar sync is not shown here; Class details keep "Retry Calendar sync".
function CalendarStatusBadge({ enabled, status, connected }: { enabled: boolean; status: unknown; connected: boolean }) {
  const operationalStatus = ["SYNCED","SYNC_FAILED","SYNCING","PARTIAL_FAILED","PARTIAL_NOT_CONNECTED","AUTO_SYNC_OFF","NOT_CONNECTED"].includes(String(status)) ? String(status) : connected ? "SYNCING" : "NOT_CONNECTED";
  return <div className="mt-2 flex flex-wrap items-center gap-2">
    <span className={`inline-flex items-center rounded-lg px-2 py-1 text-[11px] font-semibold ring-1 ring-inset ${enabled ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-50 text-slate-600 ring-slate-200"}`}><CalendarDays className="mr-1 size-3" />{enabled ? "Auto Sync On" : "Auto Sync Off"}</span>
    {enabled && operationalStatus === "NOT_CONNECTED" && <span className="inline-flex items-center rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-200">Calendar Not Connected · Connect in Settings</span>}
    {enabled && operationalStatus === "PARTIAL_NOT_CONNECTED" && <span className="text-xs text-amber-700">Calendar partially connected</span>}
    {enabled && operationalStatus === "SYNCED" && <span className="text-xs text-emerald-700">Calendar synced</span>}
    {enabled && operationalStatus === "SYNCING" && <span className="inline-flex items-center rounded-lg bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-700 ring-1 ring-inset ring-sky-200">Syncing</span>}
  </div>;
}

function EmptyState({ icon: Icon, title, detail }: { icon: typeof Users; title: string; detail: string }) {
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

function SystemRecovery() {
  const [state,setState]=useState<Record<string,unknown>|null>(null); const [error,setError]=useState(""); const [selected,setSelected]=useState<Record<string,unknown>|null>(null); const [preview,setPreview]=useState<Record<string,unknown>|null>(null); const [domains,setDomains]=useState<string[]>([]); const [confirmation,setConfirmation]=useState(""); const [busy,setBusy]=useState(false);
  const load=useCallback(async()=>{try{const result=await api("/api/system-recovery");setError("");setState(result);}catch(err){setError(err instanceof Error?err.message:"Unable to load System Recovery.");}},[]);
  useEffect(()=>{const kickoff=window.setTimeout(()=>void load(),0);return()=>window.clearTimeout(kickoff);},[load]);
  async function view(point:Record<string,unknown>){setBusy(true);try{const value=await api(`/api/system-recovery?id=${encodeURIComponent(String(point.id))}`);setSelected(point);setPreview(value);setDomains([]);setConfirmation("");}catch(err){setError(err instanceof Error?err.message:"Unable to preview this recovery point.");}finally{setBusy(false)}}
  async function restore(mode:"SELECTIVE"|"FULL"){if(!selected)return;setBusy(true);try{await api("/api/system-recovery",{method:"POST",body:JSON.stringify({action:"restore",recoveryPointId:selected.id,mode,domains,confirmation})});setSelected(null);setPreview(null);await load();}catch(err){setError(err instanceof Error?err.message:"Restore could not start.");}finally{setBusy(false)}}
  const health=state?.health as Record<string,unknown>|undefined; const latest=state?.latest as Record<string,unknown>|null|undefined; const points=(state?.points as Record<string,unknown>[]|undefined)??[]; const counts=(preview?.backupCounts as Record<string,unknown>|undefined)??{}; const current=(preview?.currentCounts as Record<string,unknown>|undefined)??{};
  const countLabels:Record<string,string>={teachers:"Teachers",students:"Students",classes:"Classes",enrolments:"Enrolments",lesson_instances:"Lessons",attendance_sessions:"Attendance Sessions",attendance_records:"Attendance Records",accounts:"Accounts"};
  return <section className="space-y-6" data-system-recovery>
    {error&&<p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
    <article className="rounded-2xl border bg-white p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-bold tracking-[.16em] text-sky-700">SYSTEM RECOVERY</p><h3 className="mt-2 text-lg font-semibold">Latest Recovery Point</h3><p className="mt-1 text-sm text-slate-600">{latest?formatMalaysiaDateTime(latest.completedAt):"No successful recovery point"}</p><div className={`mt-3 inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${health?.status==="HEALTHY"?"bg-emerald-100 text-emerald-800":health?.status==="WARNING"?"bg-amber-100 text-amber-800":"bg-rose-100 text-rose-800"}`}>{String(health?.status??"UNKNOWN").replaceAll("_"," ")}</div><p className="mt-2 text-xs text-slate-500">Health reflects completed, validated backups—not schedule configuration.</p></div>{latest&&<Button variant="outline" onClick={()=>void view(latest)} disabled={busy}><Eye/> View Latest Recovery Point</Button>}</div><div className="mt-5 border-t pt-4"><p className="text-sm font-medium">Protected Data</p><div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-600">{["Students","Teachers","Classes","Enrolments","Lessons","Attendance","Settings"].map((label)=><span key={label} className="flex items-center gap-1"><CheckCircle2 className="size-3.5 text-emerald-600"/>{label}</span>)}</div></div></article>
    <section><h3 className="font-semibold">Recovery Points</h3><div className="mt-3 overflow-hidden rounded-2xl border bg-white">{points.length?points.map((point)=><div key={String(point.id)} className="flex flex-wrap items-center justify-between gap-3 border-b p-4 last:border-0"><div><p className="text-sm font-medium">{formatMalaysiaDateTime(point.createdAt)}</p><p className="mt-1 text-xs text-slate-500">{String(point.retentionTier).replaceAll("_"," ")} · {point.sizeBytes?`${Math.ceil(Number(point.sizeBytes)/1024)} KB`:"Size unavailable"} · Validation {String(point.validationStatus)}</p></div><div className="flex items-center gap-2"><StatusPill value={point.status}/><Button size="sm" variant="outline" disabled={busy||point.status!=="HEALTHY"} onClick={()=>void view(point)}>View</Button></div></div>):<div className="p-8 text-center text-sm text-slate-500">No recovery points yet. The scheduled Worker creates them independently of browser sessions.</div>}</div></section>
    {selected&&preview&&<Dialog open onOpenChange={(open)=>!open&&(setSelected(null),setPreview(null))}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>Recovery Point Preview</DialogTitle><DialogDescription>{formatMalaysiaDateTime(selected.createdAt)} · factual counts only; differences do not prove corruption.</DialogDescription></DialogHeader><div className="overflow-hidden rounded-xl border"><Table><TableHeader><TableRow><TableHead>Protected data</TableHead><TableHead>Current</TableHead><TableHead>Backup</TableHead></TableRow></TableHeader><TableBody>{Object.entries(countLabels).filter(([key])=>key in counts).map(([key,label])=><TableRow key={key}><TableCell>{label}</TableCell><TableCell>{String(current[key]??"—")}</TableCell><TableCell>{String(counts[key]??"—")}</TableCell></TableRow>)}</TableBody></Table></div><div><h4 className="font-semibold">Selective Restore</h4><p className="mt-1 text-xs text-slate-500">Choose logical domains. The server rejects sets missing required dependencies.</p><div className="mt-3 grid gap-2 sm:grid-cols-2">{(["IDENTITY","TEACHERS","STUDENTS","CLASSES_ENROLMENTS","LESSONS","ATTENDANCE","OPERATIONAL_SETTINGS"] as const).map((domain)=><label key={domain} className="flex items-center gap-2 rounded-lg border p-2 text-xs"><Checkbox checked={domains.includes(domain)} onCheckedChange={(checked)=>setDomains((value)=>checked?[...value,domain]:value.filter((item)=>item!==domain))}/>{domain.replaceAll("_"," ")}</label>)}</div><Button className="mt-3" variant="outline" disabled={busy||!domains.length} onClick={()=>void restore("SELECTIVE")}>Selective Restore</Button></div><div className="rounded-xl border border-rose-200 bg-rose-50 p-4"><h4 className="font-semibold text-rose-900">Full System Recovery</h4><p className="mt-1 text-xs text-rose-800">A verified emergency snapshot is mandatory before destructive restore. Newer data may be replaced and active sessions will not be restored.</p><Input className="mt-3 bg-white" value={confirmation} onChange={(event)=>setConfirmation(event.target.value)} placeholder="Type RESTORE"/><Button className="mt-3" variant="destructive" disabled={busy||confirmation!=="RESTORE"} onClick={()=>void restore("FULL")}>{busy?"Preparing…":"Full System Restore"}</Button></div></DialogContent></Dialog>}
  </section>;
}

function RecoveryCenter({ refreshApp }: { refreshApp: () => Promise<unknown> }) {
  const [recoveryTab,setRecoveryTab]=useState<"deleted"|"system">("deleted");
  const [items, setItems] = useState<Record<string, unknown>[]>([]);
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const [expanded,setExpanded] = useState<Record<string,boolean>>({CLASS:true,STUDENT:true});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const loadRecoverySnapshots = useCallback(async () => { try { const result = await api("/api/recovery"); setItems(result.snapshots ?? []); } catch (err) { setError(err instanceof Error ? err.message : "Unable to load recovery snapshots."); } }, []);
  useEffect(() => { void loadRecoverySnapshots(); }, [loadRecoverySnapshots]);
  async function restore(item: Record<string, unknown>) {
    setBusy(String(item.id)); setError("");
    try { const result = await api("/api/recovery", { method: "POST", body: JSON.stringify({ action: "restore", snapshotId: item.id }) }); await loadRecoverySnapshots(); await refreshApp(); setSelected({ ...item, restoreStatus: "RESTORED", warnings: result.warnings ?? [] }); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to restore this snapshot."); }
    finally { setBusy(""); }
  }
  const section = (entityType: string, title: string) => {
    const rows = items.filter((item) => item.entityType === entityType);
    const contentId=`deleted-${entityType.toLowerCase()}-records`,titleId=`${contentId}-heading`;
    return <section className="rounded-2xl border border-slate-200 bg-white"><h2><button id={titleId} type="button" aria-expanded={expanded[entityType]} aria-controls={contentId} onClick={()=>setExpanded(current=>({...current,[entityType]:!current[entityType]}))} className="flex min-h-12 w-full items-center justify-between gap-3 rounded-2xl p-4 text-left font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"><span>{title} ({rows.length})</span><ChevronDown aria-hidden className={`shrink-0 transition-transform ${expanded[entityType]?"rotate-180":""}`}/></button></h2><div id={contentId} role="region" aria-labelledby={titleId} hidden={!expanded[entityType]} className="space-y-3 border-t border-slate-200 p-4">{rows.length ? rows.map((item) => { const summary=item.summary as Record<string,unknown>; return <article key={String(item.id)} className="rounded-2xl border bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-4"><div><h3 className="font-semibold">{String(summary.name ?? item.entityId)}</h3><p className="mt-1 text-sm text-slate-500">{entityType === "CLASS" ? "Class" : "Student"} · Deleted {formatMalaysiaDateTime(item.deletedAt)}</p><p className="mt-1 text-xs text-slate-500">Deleted by {String(item.deletedBy)} · Retained until {formatMalaysiaDateTime(item.expiresAt)}</p><div className="mt-2 flex gap-2"><StatusPill value={item.restoreStatus}/>{entityType === "CLASS"&&<StatusPill value={`CALENDAR ${String(item.calendarCleanupStatus)}`}/>}</div></div><div className="flex gap-2"><Button size="sm" variant="outline" onClick={()=>setSelected(item)}><Eye/> View Snapshot</Button><Button size="sm" disabled={item.restoreStatus==="RESTORED"||busy===item.id} onClick={()=>void restore(item)}><RotateCcw/> {busy===item.id?"Restoring…":item.restoreStatus==="RESTORED"?"Restored":"Restore"}</Button></div></div></article>; }) : <EmptyState icon={RotateCcw} title={`No ${title}`} detail="Recovery snapshots inside the 90-day retention window appear here."/>}</div></section>;
  };
  return <><div className="space-y-6"><div><h2 className="text-xl font-semibold">Recovery Center</h2><p className="mt-1 text-sm text-slate-500">Recover an individual deletion or prepare for a wider operational incident.</p></div><div className="inline-flex rounded-xl border bg-white p-1" role="tablist"><Button role="tab" size="sm" variant={recoveryTab==="deleted"?"default":"ghost"} onClick={()=>setRecoveryTab("deleted")}>Deleted Data</Button><Button role="tab" size="sm" variant={recoveryTab==="system"?"default":"ghost"} onClick={()=>setRecoveryTab("system")}>System Recovery</Button></div>{recoveryTab==="deleted"?<div className="space-y-8" data-deleted-data-recovery><p className="text-sm text-slate-500">Individual permanent-delete snapshots retained for 90 days. Archive and Restore remain separate.</p>{error&&<p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{section("CLASS","Deleted Classes")}{section("STUDENT","Deleted Students")}</div>:<SystemRecovery/>}</div>{selected&&(() => { const summary=selected.summary as Record<string,unknown>; return <Dialog open onOpenChange={(open)=>!open&&setSelected(null)}><DialogContent><DialogHeader><DialogTitle>{String(summary.name??selected.entityId)}</DialogTitle><DialogDescription>{String(selected.entityType)} recovery summary</DialogDescription></DialogHeader><dl className="grid grid-cols-2 gap-3 text-sm">{Object.entries(summary).map(([key,value])=><div key={key} className="rounded-lg bg-slate-50 p-3"><dt className="text-xs font-medium uppercase text-slate-500">{key.replaceAll(/([A-Z])/g," $1")}</dt><dd className="mt-1 font-medium">{typeof value==="boolean"?(value?"On":"Off"):String(value??"—")}</dd></div>)}</dl>{Array.isArray(selected.warnings)&&selected.warnings.length>0&&<div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900"><strong>Warnings</strong><ul className="mt-1 list-disc pl-5">{selected.warnings.map((warning)=><li key={String(warning)}>{String(warning)}</li>)}</ul></div>}</DialogContent></Dialog>; })()}</>;
}

function Login({ onLogin, initialError = "" }: { onLogin: (user: User) => void; initialError?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const submitting = useRef(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    const fd = new FormData(event.currentTarget);
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          username: fd.get("username"),
          password: fd.get("password"),
        }),
      });
      let confirmed;
      try { confirmed = await api("/api/auth/me"); }
      catch (error) {
        if (error instanceof ApiError && error.status === 401) throw new Error("Sign-in succeeded, but the session could not be confirmed. Allow cookies for this site and retry.");
        throw new Error("Unable to confirm the sign-in session. Please retry.");
      }
      if (!confirmed.user) throw new Error("Sign-in session could not be confirmed. Please retry.");
      onLogin(confirmed.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <main className="grid min-h-screen place-items-center bg-[#f4f8fb] px-5 py-10">
      <section className="w-full max-w-md rounded-[2rem] bg-white p-7 shadow-[0_24px_80px_rgba(15,47,73,.12)] sm:p-10">
        <div className="mb-8 flex items-center justify-center gap-3 text-[#0e3a5a]">
          <div className="grid size-12 place-items-center rounded-2xl bg-[#0e3a5a] text-white"><GraduationCap /></div>
          <span className="text-xl font-semibold">BrightPath</span>
        </div>
        <h1 className="text-center text-3xl font-semibold tracking-tight">Sign in to BrightPath</h1>
        <><form onSubmit={submit} className="mt-8 space-y-5">
              <label className="block text-sm font-medium text-slate-700">
                Username
                <Input name="username" type="text" autoComplete="username" className="mt-2 h-12 rounded-xl" placeholder="Enter your username" required />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Password
                <PasswordInput name="password" autoComplete="current-password" wrapperClassName="mt-2" className="h-12 rounded-xl" placeholder="Enter your password" required />
              </label>
              {error && (
                <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">
                  {error}
                </p>
              )}
              <Button type="submit" className="h-12 w-full rounded-xl bg-[#0e3a5a] hover:bg-[#0a304b]" disabled={busy}>
                {busy ? "Signing in…" : "Sign In"}
              </Button>
        </form>
        <a href="/account-recovery" className="mt-5 block w-full text-center text-sm font-medium text-sky-700 hover:underline">Forgot Password / Username?</a>
        </>
      </section>
    </main>
  );
}

function Field({ label, name, type = "text", required = false, defaultValue }: { label: string; name: string; type?: string; required?: boolean; defaultValue?: string }) {
  return (
    <label className="block text-sm font-medium text-slate-700">
      {label}
      <Input name={name} type={type} required={required} defaultValue={defaultValue} className="mt-2 h-11 rounded-xl" />
    </label>
  );
}

function PhoneField({ defaultValue = "" }: { defaultValue?: string }) {
  const [value, setValue] = useState(defaultValue);
  return <label className="block text-sm font-medium text-slate-700">Phone<Input name="phone" type="tel" inputMode="tel" autoComplete="tel" value={value} onChange={(event) => setValue(event.target.value)} placeholder="0161234567 or +60161234567" className="mt-2 h-11 rounded-xl" /></label>;
}

function ConfirmationDialog({
  title,
  description,
  confirmLabel,
  workingLabel,
  icon: Icon,
  tone = "danger",
  children,
  onConfirm,
  close,
}: {
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  workingLabel: string;
  icon: typeof Users;
  tone?: "danger" | "warning" | "success";
  children?: React.ReactNode;
  onConfirm: () => Promise<void>;
  close: () => void;
}) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toneClass = tone === "success" ? "bg-emerald-50 text-emerald-700" : tone === "warning" ? "bg-amber-50 text-amber-700" : "bg-rose-100 text-rose-700";
  async function confirm() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to complete this action.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && !submitting.current && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className={`mb-2 grid size-12 place-items-center rounded-xl ${toneClass}`}><Icon className="size-6" /></div>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="leading-6">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        {error && <p role="alert" className="whitespace-pre-line rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm leading-6 text-rose-800">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy} onClick={confirm} variant={tone === "danger" ? "destructive" : "default"} className={tone === "warning" ? "bg-amber-600 text-white hover:bg-amber-700" : undefined}>
            <Icon /> {busy ? workingLabel : confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function WeekPickerDialog({ currentStart, select, close }: { currentStart: string; select: (weekStart: string) => void; close: () => void }) {
  const [date, setDate] = useState(currentStart);
  const week = weekForDate(date);
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Select Week</DialogTitle>
        </DialogHeader>
        <label className="text-sm font-medium text-slate-700">Date in week<Input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="mt-2 h-11 rounded-xl" /></label>
        <div className="rounded-xl bg-sky-50 px-4 py-3 text-center font-medium text-sky-900">{formatWeekRange(week.start, week.end)}</div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>Cancel</Button>
          <Button type="button" variant="outline" onClick={() => select(malaysiaWeek(0).start)}>Current Week</Button>
          <Button type="button" onClick={() => select(week.start)}>Select Week</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RecordDialog({ kind, open, onClose, data, submit, initialClassId = "", calendarConnection, classPrefill, reviewPosition = 1, reviewTotal = 1 }: { kind: "student" | "teacher" | "class" | "enrol" | "session"; open: boolean; onClose: (saved?: boolean) => void; data: Data; submit: (payload: Record<string, unknown>, onStage?: (stage: string) => void) => Promise<unknown>; initialClassId?: string; calendarConnection?: Record<string, unknown> | null; classPrefill?: ImportClassDraft | null; reviewPosition?: number; reviewTotal?: number }) {
  const defaults = getMalaysiaDefaults();
  const defaultTeacherIds = data.user.role === "TEACHER" && data.user.teacherId ? [data.user.teacherId] : [];
  const [classTeacherIds, setClassTeacherIds] = useState<string[]>(classPrefill?.teacherIds.length ? classPrefill.teacherIds : defaultTeacherIds);
  const [classSlots, setClassSlots] = useState<WeeklySlotDraft[]>(classPrefill?.weeklySlots.length ? classPrefill.weeklySlots.map((slot) => ({ ...slot, assignmentMode: slot.assignmentMode ?? "FIXED", teacherIds: slot.assignmentMode === "TEAM" ? [] : slot.teacherIds.length ? slot.teacherIds : defaultTeacherIds })) : [{ id: crypto.randomUUID(), weekday: weekdayFromCalendarDate(defaults.date), startDate: defaults.date, startTime: defaults.start, endTime: defaults.end, platformType: "OTHER", platformOtherName: "", providerAccountKey: "", status: "ACTIVE", assignmentMode: "FIXED", teacherIds: defaultTeacherIds }]);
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
            <Button disabled={busy} className="bg-[#0e3a5a] hover:bg-[#0a304b]">
              {kind === "class" ? (busy ? "Saving…" : classPrefill && reviewPosition < reviewTotal ? "Save & Next" : "Save") : <>{busy ? "Saving…" : "Save"}</>}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LiveSession({ session, close, post, onProjection, viewHistory }: { session: Record<string, unknown>; close: () => void; post: (payload: Record<string, unknown>) => Promise<unknown>; onProjection?: (result: Record<string, unknown>) => void; viewHistory?: () => void }) {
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
        <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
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

function HistoryDetail({ session, records, close, edit }: { session: Record<string, unknown>; records: Record<string, unknown>[]; close: () => void; edit: () => void }) {
  const rows = records.filter((record) => record.session_id === session.id);
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{String(session.class_name)} · Attendance History</DialogTitle>
          <DialogDescription>
            {formatMalaysiaDate(session.lesson_date)} · {String(session.start_time)}–{String(session.end_time)} · {String(session.teacher_name??"Unassigned Teacher")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2"><StatusPill value={attendanceReportType(session.type)}/><StatusPill value="COMPLETED"/><span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">Session remains closed</span><Button className="ml-auto" size="sm" variant="outline" onClick={edit}><Pencil/> Edit Attendance</Button></div>
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="rounded-xl bg-sky-50 p-4">
            <div className="text-xs text-slate-500">Present</div>
            <div className="mt-1 text-2xl font-semibold text-sky-800">{String(session.present_count)}</div>
          </div>
          <div className="rounded-xl bg-rose-50 p-4">
            <div className="text-xs text-slate-500">Absent</div>
            <div className="mt-1 text-2xl font-semibold text-rose-700">{String(session.absent_count)}</div>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <div className="text-xs text-slate-500">Total</div>
            <div className="mt-1 text-2xl font-semibold">{String(session.total_count)}</div>
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Lesson Note</div>
          <p className="mt-2 text-sm leading-6 text-slate-700">{String(session.lesson_note ?? "—")}</p>
        </div>
        <div className="overflow-hidden rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Student</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Check-in</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={String(row.id)}>
                  <TableCell className="font-medium">{String(row.student_name)}</TableCell>
                  <TableCell>
                    <StatusPill value={row.status} />
                  </TableCell>
                  <TableCell>{attendanceMethodLabel(row)}</TableCell>
                  <TableCell>{formatMalaysiaDateTime(row.check_in_time)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Attendance History table. Main Admin can select rows to Remove, and see Removed rows to Restore.
// Teachers see the same table without checkboxes, Remove or the Removed view.
function AttendanceHistoryTable({ rows, removedRows, isAdmin, onView, onEdit, onRemove, onRestore, onRecording }: {
  rows: Record<string, unknown>[];
  removedRows: Record<string, unknown>[];
  isAdmin: boolean;
  onView: (row: Record<string, unknown>) => void;
  onEdit: (row: Record<string, unknown>) => void;
  onRemove: (ids: string[]) => Promise<void>;
  onRestore: (ids: string[]) => Promise<void>;
  onRecording: (row: Record<string, unknown>) => void;
}) {
  const [showRemoved, setShowRemoved] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirming, setConfirming] = useState<Record<string, unknown>[] | null>(null);
  const [busy, setBusy] = useState(false);
  const removedView = isAdmin && showRemoved;
  const list = removedView ? removedRows : rows;
  const selectable = removedView ? list.filter(row => Number(row.recorded_again) !== 1) : list;
  const visibleIds = new Set(list.map(row => String(row.id)));
  const chosen = selected.filter(id => visibleIds.has(id));
  const allChosen = selectable.length > 0 && selectable.every(row => chosen.includes(String(row.id)));
  const toggle = (id: string, on: boolean) => setSelected(current => on ? [...new Set([...current, id])] : current.filter(item => item !== id));
  const switchView = (removed: boolean) => { setShowRemoved(removed); setSelected([]); };
  async function run(action: (ids: string[]) => Promise<void>, ids: string[]) {
    setBusy(true);
    try { await action(ids); setSelected(current => current.filter(id => !ids.includes(id))); setConfirming(null); }
    finally { setBusy(false); }
  }
  const lessonLine = (row: Record<string, unknown>) => `${String(row.class_name ?? "Class")} · ${String(row.lesson_date ?? "—")} · ${String(row.start_time ?? "")}–${String(row.end_time ?? "")}`;
  return <>
    {isAdmin && <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="flex rounded-xl border border-slate-200 bg-white p-1" role="tablist" aria-label="Attendance History view">
        <button role="tab" aria-selected={!removedView} onClick={() => switchView(false)} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${!removedView ? "bg-[#0e3a5a] text-white" : "text-slate-600"}`}>Finalized</button>
        <button role="tab" aria-selected={removedView} onClick={() => switchView(true)} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${removedView ? "bg-[#0e3a5a] text-white" : "text-slate-600"}`}>Removed ({removedRows.length})</button>
      </div>
      {chosen.length > 0 && <div className="flex items-center gap-2 rounded-xl bg-sky-50 px-3 py-1.5" role="toolbar" aria-label="Selected Attendance actions">
        <span className="text-sm font-semibold text-sky-900">{chosen.length} selected</span>
        {removedView
          ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(onRestore, chosen)}>{busy ? <LoaderCircle className="animate-spin"/> : <RotateCcw/>} Restore</Button>
          : <Button size="sm" variant="destructive" disabled={busy} onClick={() => setConfirming(rows.filter(row => chosen.includes(String(row.id))))}><Trash2/> Remove</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelected([])}>Clear</Button>
      </div>}
    </div>}
    {list.length ? <div className="overflow-x-auto rounded-2xl border bg-white"><Table><TableHeader><TableRow>
      {isAdmin && <TableHead className="w-10"><Checkbox aria-label="Select all shown" checked={allChosen} disabled={!selectable.length || busy} onCheckedChange={(on) => setSelected(current => on === true ? [...new Set([...current, ...selectable.map(row => String(row.id))])] : current.filter(id => !visibleIds.has(id)))}/></TableHead>}
      <TableHead>Date</TableHead><TableHead>Class</TableHead><TableHead>Lesson Type</TableHead><TableHead>Time</TableHead><TableHead>Present</TableHead><TableHead>Absent</TableHead><TableHead>{removedView ? "Removed" : "Status"}</TableHead>{!removedView && <TableHead>Recording</TableHead>}<TableHead className="text-right">Actions</TableHead>
    </TableRow></TableHeader><TableBody>{list.map((row) => {
      const id = String(row.id), again = removedView && Number(row.recorded_again) === 1;
      return <TableRow key={id} data-state={chosen.includes(id) ? "selected" : undefined}>
        {isAdmin && <TableCell><Checkbox aria-label={`Select ${lessonLine(row)}`} checked={chosen.includes(id)} disabled={again || busy} onCheckedChange={(on) => toggle(id, on === true)}/></TableCell>}
        <TableCell>{String(row.lesson_date ?? "—")}</TableCell><TableCell className="font-medium">{String(row.class_name ?? "—")}</TableCell><TableCell><StatusPill value={attendanceReportType(row.type)}/></TableCell>
        <TableCell className="whitespace-nowrap">{String(row.start_time ?? "")}–{String(row.end_time ?? "")}</TableCell><TableCell>{String(row.present_count)}</TableCell><TableCell>{String(row.absent_count)}</TableCell>
        <TableCell>{removedView ? <span className="whitespace-nowrap text-sm text-slate-600">{formatMalaysiaDateTime(row.removed_at)}</span> : <StatusPill value="COMPLETED"/>}</TableCell>
        {!removedView && <TableCell><RecordingCell row={row} open={onRecording}/></TableCell>}
        <TableCell><div className="flex justify-end gap-1">{removedView
          ? (again ? <span className="px-2 text-xs text-slate-500" title="This lesson was recorded again, so this Attendance cannot come back.">Recorded again</span>
            : <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(onRestore, [id])}><RotateCcw/> Restore</Button>)
          : <><Button size="sm" variant="ghost" onClick={() => onView(row)}><Eye/> View</Button><Button size="sm" variant="ghost" onClick={() => onEdit(row)}><Pencil/> Edit</Button>
            {isAdmin && <Button size="icon" variant="ghost" className="text-rose-700" aria-label={`Remove ${lessonLine(row)}`} title="Remove" onClick={() => setConfirming([row])}><Trash2/></Button>}</>}
        </div></TableCell>
      </TableRow>;
    })}</TableBody></Table></div>
      : removedView ? <EmptyState icon={Trash2} title="Nothing removed" detail="Removed Attendance appears here and can be restored."/>
      : <EmptyState icon={History} title="Attendance history is empty" detail="Completed sessions will appear here."/>}
    {confirming && <Dialog open onOpenChange={(open) => !open && !busy && setConfirming(null)}><DialogContent className="rounded-2xl sm:max-w-md">
      <DialogHeader><DialogTitle>Remove {confirming.length === 1 ? "this Attendance" : `${confirming.length} Attendance records`}?</DialogTitle></DialogHeader>
      <ul className="max-h-64 space-y-1 overflow-y-auto rounded-xl border bg-slate-50 p-3 text-sm text-slate-700">{confirming.map(row => <li key={String(row.id)}>{lessonLine(row)}</li>)}</ul>
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setConfirming(null)}>Cancel</Button>
        <Button variant="destructive" disabled={busy} onClick={() => void run(onRemove, confirming.map(row => String(row.id)))}>{busy ? <LoaderCircle className="animate-spin"/> : <Trash2/>} Remove</Button></div>
    </DialogContent></Dialog>}
  </>;
}

function recordingList(value: unknown): Record<string, unknown>[] {
  try { const parsed = JSON.parse(String(value ?? "[]")); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

function malaysiaTime(value: unknown) {
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit" });
}

// Recording column of Attendance History. Zoom lessons fill in by themselves after Finalize;
// other platforms, or a Zoom lesson with no cloud recording, take a pasted link.
function RecordingCell({ row, open }: { row: Record<string, unknown>; open: (row: Record<string, unknown>) => void }) {
  const status = String(row.recording_status ?? "");
  const links = recordingList(row.recording_links);
  if ((status === "READY" || status === "MANUAL") && links.length) return <div className="flex items-center gap-1">
    {links.map((link, index) => <a key={index} href={String(link.url)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-sm font-medium text-sky-800 hover:bg-sky-50 hover:underline"><Video className="size-4"/>{links.length > 1 ? `Part ${index + 1}` : "Watch"}</a>)}
    <Button size="icon" variant="ghost" className="size-7" aria-label="Change recording link" title="Change recording link" onClick={() => open(row)}><Pencil className="size-3.5"/></Button>
  </div>;
  if (status === "REVIEW") return <Button size="sm" variant="outline" className="border-amber-300 text-amber-800" onClick={() => open(row)}>Choose recording</Button>;
  // While Zoom is still being checked, the teacher can already paste a link; a pasted link stops the checks.
  if (status === "PENDING") return <div className="flex items-center gap-2 whitespace-nowrap">
    <span className="inline-flex items-center gap-1 text-xs text-slate-500"><LoaderCircle className="size-3.5 animate-spin"/> Waiting for Zoom</span>
    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => open(row)}><Plus className="size-3.5"/> Add link</Button>
  </div>;
  // Zoom was checked until 3 hours after the lesson and nothing was found.
  if (status === "NOT_FOUND") return <Button size="sm" variant="outline" className="border-amber-300 text-amber-800" title="No Zoom recording was found for this lesson." onClick={() => open(row)}><Plus/> Please attach link</Button>;
  return <div className="flex items-center gap-2">
    <Button size="sm" variant="ghost" onClick={() => open(row)}><Plus/> Add link</Button>
    {status === "NO_ACCESS" && <span className="text-xs text-amber-700" title="BrightPath could not read this Zoom account's recordings.">Zoom access</span>}
  </div>;
}

function RecordingLinkDialog({ session, save, close }: { session: Record<string, unknown>; save: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const status = String(session.recording_status ?? "");
  const candidates = recordingList(session.recording_candidates);
  const current = status === "MANUAL" ? String(recordingList(session.recording_links)[0]?.url ?? "") : "";
  const [url, setUrl] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(payload: Record<string, unknown>) {
    setBusy(true); setError("");
    try { await save({ sessionId: session.id, ...payload }); close(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save the recording link."); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={(value) => !value && close()}><DialogContent className="rounded-2xl sm:max-w-lg">
    <DialogHeader><DialogTitle>Recording</DialogTitle><DialogDescription>{String(session.class_name)} · {formatMalaysiaDate(session.lesson_date)} · {String(session.start_time)}–{String(session.end_time)}</DialogDescription></DialogHeader>
    {status === "REVIEW" && candidates.length > 0 && <div className="space-y-2">
      <p className="text-sm text-slate-600">Zoom has more than one recording near this lesson. Pick the one for this lesson.</p>
      {candidates.map((candidate) => <button key={String(candidate.uuid)} disabled={busy} onClick={() => void run({ action: "choose_lesson_recording", recordingId: candidate.uuid })} className="flex w-full items-center justify-between rounded-xl border p-3 text-left text-sm hover:border-sky-300 hover:bg-sky-50 disabled:opacity-60">
        <span className="font-medium">Started {malaysiaTime(candidate.startTime)}</span><span className="text-slate-500">{Number(candidate.durationMinutes) || "—"} min</span>
      </button>)}
      <p className="pt-2 text-xs text-slate-500">Or paste the right link below.</p>
    </div>}
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void run({ action: "save_lesson_recording_link", url }); }}>
      <label className="block text-sm font-medium text-slate-700">Recording link<Input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://" className="mt-2" inputMode="url" autoFocus={status !== "REVIEW"}/></label>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {current && <Button type="button" variant="ghost" className="mr-auto text-rose-700" disabled={busy} onClick={() => void run({ action: "save_lesson_recording_link", url: "" })}><Trash2/> Remove link</Button>}
        <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={busy || !url.trim()}>{busy ? <LoaderCircle className="animate-spin"/> : null} Save</Button>
      </div>
    </form>
  </DialogContent></Dialog>;
}

function EditClosedAttendanceDialog({ session, records, save, close }: { session: Record<string, unknown>; records: Record<string, unknown>[]; save: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const rows = records.filter((record) => record.session_id === session.id);
  const [statuses, setStatuses] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((row) => [String(row.student_id), attendanceStatus(row.status)])));
  const [note, setNote] = useState(String(session.lesson_note ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    setBusy(true); setError("");
    try {
      await save({ action: "edit_closed_attendance", sessionId: session.id, lessonNote: note, records: rows.filter(row=>statuses[String(row.student_id)]!==attendanceStatus(row.status)).map((row) => ({ studentId: row.student_id, status: statuses[String(row.student_id)] })) });
      close();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save Attendance correction."); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={(value)=>!value&&close()}><DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-3xl"><DialogHeader><DialogTitle>Edit Attendance / Lesson Note</DialogTitle><DialogDescription>{String(session.class_name)} · {formatMalaysiaDate(session.lesson_date)} · Attendance stays finalized. You can add or edit the Lesson Note here.</DialogDescription></DialogHeader><div className="space-y-3">{rows.map((row)=><div key={String(row.id)} className="flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between"><span className="font-medium">{String(row.student_name)}</span><Select value={statuses[String(row.student_id)]} onValueChange={(value)=>setStatuses((current)=>({...current,[String(row.student_id)]:value}))}><SelectTrigger className="w-full sm:w-44"><SelectValue/></SelectTrigger><SelectContent>{["PRESENT","ABSENT"].map((value)=><SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></div>)}</div><label className="text-sm font-medium text-slate-700">Lesson Note (optional)<Textarea value={note} onChange={(event)=>setNote(event.target.value)} className="mt-2"/></label>{error&&<p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}<div className="flex justify-end gap-2"><Button variant="outline" onClick={close}>Cancel</Button><Button disabled={busy} onClick={submit}>{busy?"Saving…":"Save Changes"}</Button></div></DialogContent></Dialog>;
}

function TeacherEditDialog({ teacher, submit, close }: { teacher: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await submit({
        action: "edit_teacher",
        teacherId: teacher.id,
        ...Object.fromEntries(new FormData(event.currentTarget)),
      });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update teacher.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit Teacher</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="English Name *" name="englishName" required defaultValue={String(teacher.english_name)} />
          <Field label="Chinese Name" name="chineseName" defaultValue={String(teacher.chinese_name ?? "")} />
          <Field label="Email *" name="email" type="email" required defaultValue={String(teacher.email)} />
          <Field label="Phone" name="phone" defaultValue={String(teacher.phone ?? "")} />
          <label className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 text-sm font-medium sm:col-span-2"><Checkbox name="zoomSchedulingEnabled" defaultChecked={Number(teacher.zoom_scheduling_enabled) === 1} /> Allow access to Zoom Schedule</label>
          {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 sm:col-span-2">{error}</p>}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy}>{busy ? "Saving…" : "Save Changes"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StudentEditDialog({ student, user, submit, close }: { student: Record<string, unknown>; user: User; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: (saved?: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await submit({
        action: "edit_student",
        studentId: student.id,
        ...Object.fromEntries(new FormData(event.currentTarget)),
      });
      close(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update Student.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(value) => !value && close(false)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit Student</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="English Full Name *" name="englishFullName" required defaultValue={String(student.english_full_name)} />
          <Field label="Chinese / Preferred Name" name="preferredName" defaultValue={String(student.preferred_name ?? "")} />
          <PhoneField defaultValue={String(student.phone ?? "")} />
          <Field label="Level / Form" name="level" defaultValue={String(student.level ?? "")} />
          <Field label="Father's Phone" name="fatherPhone" type="tel" defaultValue={String(student.father_phone ?? "")} />
          <Field label="Mother's Phone" name="motherPhone" type="tel" defaultValue={String(student.mother_phone ?? "")} />
          <Field label="School" name="school" defaultValue={String(student.school ?? "")} />
          <Field label="Notes" name="notes" defaultValue={String(student.notes ?? "")} />
          {user.role === "MAIN_ADMIN" && (
            <label className="text-sm font-medium text-slate-700">
              Status
              <Select name="status" defaultValue={String(student.status)}>
                <SelectTrigger className="mt-2 h-11 w-full rounded-xl">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ACTIVE">Active</SelectItem>
                  <SelectItem value="ARCHIVED">Archived</SelectItem>
                </SelectContent>
              </Select>
            </label>
          )}
          {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 sm:col-span-2">{error}</p>}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button disabled={busy}>
              <Pencil /> {busy ? "Saving…" : "Save Student"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StudentDetail({ student, data, close, edit }: { student: Record<string, unknown>; data: Data; close: () => void; edit: () => void }) {
  const today=getMalaysiaDefaults().date;
  const records = effectiveAttendance(data.historyRecords.filter((row) => row.student_id === student.id),"0000-01-01",today,today);
  const attended = records.filter((row) => row.status === "PRESENT" || row.status === "LATE").length;
  const rate = records.length ? Math.round((attended / records.length) * 100) : null;
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{String(student.english_full_name)}</DialogTitle>
        </DialogHeader>
        <div>
          <Button variant="outline" onClick={edit} aria-label="Edit Student" title="Edit Student">
            <Pencil /> Edit Student
          </Button>
        </div>
        <div className="grid gap-4 rounded-2xl bg-slate-50 p-5 sm:grid-cols-3">
          <div>
            <div className="text-xs text-slate-500">Preferred Name</div>
            <div className="mt-1 font-medium">{String(student.preferred_name ?? "—")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Phone</div>
            <div className="mt-1 font-medium">{String(student.phone ?? "—")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Father&apos;s Phone</div>
            <div className="mt-1 break-words font-medium">{String(student.father_phone ?? "—")}</div>
          </div>
          <div><div className="text-xs text-slate-500">Mother&apos;s Phone</div><div className="mt-1 break-words font-medium">{String(student.mother_phone ?? "—")}</div></div>
          {Boolean(student.guardian_name || student.guardian_contact) && <div><div className="text-xs text-slate-500">Legacy Guardian Contact</div><div className="mt-1 break-words font-medium">{[student.guardian_name,student.guardian_contact].filter(Boolean).map(String).join(" · ")}</div></div>}
          <div>
            <div className="text-xs text-slate-500">School / Level</div>
            <div className="mt-1 font-medium">
              {String(student.school ?? "—")} · {String(student.level ?? "—")}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Enrolled Classes</div>
            <div className="mt-1 font-medium">{String(student.classes ?? "Not enrolled")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Status</div>
            <div className="mt-1">
              <StatusPill value={student.status} />
            </div>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl bg-sky-50 p-4">
            <div className="text-xs text-slate-500">Attendance Rate</div>
            <div className="mt-1 text-2xl font-semibold text-sky-800">{rate === null ? "—" : `${rate}%`}</div>
          </div>
          <div className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
            <div className="text-xs text-slate-500">Finalized Lessons</div>
            <div className="mt-1 text-2xl font-semibold">{records.length}</div>
          </div>
        </div>
        {records.length ? (
          <div className="overflow-hidden rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Class</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Method</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {records.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell>{String(row.lesson_date)}</TableCell>
                    <TableCell>{String(row.class_name)}</TableCell>
                    <TableCell>
                      <StatusPill value={row.status} />
                    </TableCell>
                    <TableCell>{attendanceMethodLabel(row)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <EmptyState icon={History} title="No finalized Attendance" detail="This Student's closed lesson records will appear here." />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TeacherAddDialog({ submit, close, viewTeacher, editTeacher }: { submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; viewTeacher: (teacher: Record<string, unknown>) => void; editTeacher: (teacher: Record<string, unknown>) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Record<string, unknown> | null>(null);
  const [code, setCode] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setConflict(null);
    try {
      await submit({
        action: "add_teacher",
        ...Object.fromEntries(new FormData(event.currentTarget)),
      });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to add teacher.");
      if (err instanceof ApiError && err.data.teacher) {
        setConflict(err.data.teacher as Record<string, unknown>);
        setCode(String(err.data.code ?? ""));
      }
    } finally {
      setBusy(false);
    }
  }
  async function restore() {
    if (!conflict) throw new Error("Inactive Teacher not found.");
    setBusy(true);
    try {
      await submit({ action: "restore_teacher", teacherId: conflict.id });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to restore teacher.");
      throw err;
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add Teacher</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="English Name *" name="englishName" required />
          <Field label="Chinese Name" name="chineseName" />
          <Field label="Email / Gmail *" name="email" type="email" required />
          <Field label="Phone" name="phone" />
          {error && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm sm:col-span-2">
              <p className="font-medium text-amber-900">{error}</p>
              {conflict && (
                <dl className="mt-3 grid grid-cols-2 gap-2 text-slate-700">
                  <div>
                    <dt className="text-xs text-slate-500">Teacher</dt>
                    <dd>{String(conflict.english_name)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Status</dt>
                    <dd>{String(conflict.status)}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-xs text-slate-500">Email</dt>
                    <dd>{String(conflict.email)}</dd>
                  </div>
                </dl>
              )}{" "}
              {conflict && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      close();
                      viewTeacher(conflict);
                    }}
                  >
                    <Eye /> View Teacher
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      close();
                      editTeacher(conflict);
                    }}
                  >
                    <Pencil /> Edit Existing
                  </Button>
                  {code === "TEACHER_INACTIVE" && (
                    <Button type="button" size="sm" disabled={busy} onClick={() => setConfirmRestore(true)}>
                      <RotateCcw /> Restore Teacher
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy}>{busy ? "Checking…" : "Add Teacher"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
    {confirmRestore && conflict && <ConfirmationDialog title="Restore Teacher?" description={<><strong>{String(conflict.english_name)}</strong><br />A new activation link will be created.</>} confirmLabel="Restore" workingLabel="Restoring…" icon={RotateCcw} tone="success" onConfirm={restore} close={() => setConfirmRestore(false)} />}
    </>
  );
}

function ClassEditDialog({ classRow, data, submit, close }: { classRow: Record<string, unknown>; data: Data; submit: (payload: Record<string, unknown>, onStage?: (stage: string) => void) => Promise<unknown>; close: (saved?: boolean) => void }) {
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
function RemoveClassDialog({ classRow, submit, close }: { classRow: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: (removed?: boolean) => void }) {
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
          <AlertDialogDescription className="leading-6"><strong>{String(classRow.name)}</strong><br />Future lessons will be archived; Attendance History is kept. Zoom meetings and schedules stay unchanged.</AlertDialogDescription>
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

function RestoreClassDialog({ classRow, submit, close }: { classRow: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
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

function PermanentDeleteClassDialog({ classRow, submit, close }: { classRow: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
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

function PermanentDeleteStudentDialog({ student, submit, close }: { student: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function removePermanently() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await submit({ action: "permanent_delete_student", studentId: student.id });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to permanently delete this Student.");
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
          <AlertDialogTitle>Permanently Remove Student?</AlertDialogTitle>
          <AlertDialogDescription className="leading-6"><strong>{String(student.english_full_name)}</strong><br />Enrolments and Attendance are removed; Main Admin recovery lasts 90 days.</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="whitespace-pre-line rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy} onClick={removePermanently} variant="destructive"><Trash2 /> {busy ? "Removing…" : "Remove"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TeacherPermanentRemovalMenu({ teacher, role, onRemove }: { teacher: Record<string, unknown>; role: string; onRemove: (teacher: Record<string, unknown>) => void }) {
  if (role !== "MAIN_ADMIN" || teacher.status !== "DISABLED") return null;
  return <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon" variant="ghost" aria-label={`More Actions for ${String(teacher.english_name)}`} title="More Actions"><MoreVertical /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onSelect={() => onRemove(teacher)}><Trash2 /> Permanently Remove</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;
}

function PermanentDeleteTeacherDialog({ teacher, submit, close }: { teacher: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  const [preview, setPreview] = useState<TeacherRemovalPreview | null>(null);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  useEffect(() => {
    let cancelled = false;
    api("/api/app", { method: "POST", body: JSON.stringify({ action: "preview_permanent_delete_teacher", teacherId: teacher.id }) })
      .then((result) => { if (!cancelled) setPreview(result.preview as TeacherRemovalPreview); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Unable to load the removal impact. Try again later."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [teacher.id]);
  async function removePermanently() {
    if (inFlight.current || !acknowledged || !preview?.previewToken || preview.blockers.length) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await submit({ action: "permanent_delete_teacher", teacherId: teacher.id, confirmed: true, previewToken: preview.previewToken });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to permanently remove this Teacher.");
      if (err instanceof ApiError && err.data.preview) setPreview(err.data.preview as TeacherRemovalPreview);
      setAcknowledged(false);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && close()}>
      <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
        <AlertDialogHeader>
          <div className="mb-2 grid size-12 place-items-center rounded-xl bg-rose-100 text-rose-700"><TriangleAlert className="size-6" /></div>
          <AlertDialogTitle>Permanently Remove Teacher?</AlertDialogTitle>
          <AlertDialogDescription asChild><div className="space-y-2 text-sm leading-6 text-slate-600">
            <strong className="text-slate-900">{String(teacher.english_name)}</strong>
            <p>This Teacher’s account and profile will be permanently removed from BrightPath.</p>
            <p>Their Attendance history, Lesson Notes and personal records will be deleted. Corresponding Reports data will decrease.</p>
            <p>Classes, Students, enrolments and other Teachers’ history will be retained.</p>
            <p>If needed again, this Teacher must register again with a new Teacher identity. This action cannot be undone and cannot Restore the old Teacher.</p>
          </div></AlertDialogDescription>
        </AlertDialogHeader>
        {loading && <p role="status" className="text-sm">Checking removal impact…</p>}
        {preview && <>
          <dl aria-label="Teacher removal impact" className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-xl bg-slate-50 p-3 text-sm">
            {Object.entries(preview.impact).map(([key,value]) => <div key={key} className="contents"><dt>{preview.labels[key]}</dt><dd className="font-semibold">{value}</dd></div>)}
          </dl>
          {preview.blockers.length > 0 && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm"><strong>Resolve these dependencies before removal:</strong><ul className="mt-2 space-y-2">{preview.blockers.map((blocker,index) => <li key={`${blocker.kind}:${blocker.id}:${index}`}><strong>{blocker.label}</strong> — {blocker.reason}</li>)}</ul></div>}
          {!preview.blockers.length && <label className="flex items-start gap-2 text-sm"><Checkbox checked={acknowledged} disabled={busy} onCheckedChange={(checked) => setAcknowledged(checked === true)} aria-label="Confirm irreversible Teacher removal"/><span>I have reviewed the impact and confirm irreversible permanent removal.</span></label>}
        </>}
        {error && <p role="alert" className="whitespace-pre-line rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy || loading || !acknowledged || !preview?.previewToken || Boolean(preview?.blockers.length)} onClick={removePermanently} variant="destructive"><Trash2 /> {busy ? "Removing…" : "Permanently Remove"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TeacherDetail({ teacher, data, close, edit, enterView, copyActivationLink, resendActivationEmail, activationLinkBusy, resetPassword, passwordResetBusy, remove, restore, openClass }: { teacher: Record<string, unknown>; data: Data; close: () => void; edit: () => void; enterView: () => void; copyActivationLink: () => void; resendActivationEmail: () => void; activationLinkBusy: boolean; resetPassword: () => void; passwordResetBusy: boolean; remove: () => void; restore: () => void; openClass: (classRow: Record<string, unknown>) => void }) {
  const classes = data.classes.filter((row) => row.teacher_id === teacher.id);
  const activity = data.history.filter((row) => row.teacher_id === teacher.id).slice(0, 5);
  const inactive = teacher.status === "DISABLED";
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{String(teacher.english_name)}</DialogTitle>
          <DialogDescription>Teacher Detail · identity, Classes and recent teaching activity</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {teacher.status === "ACTIVE" && <Button onClick={enterView}><Eye /> Enter Teacher View</Button>}
          <Button variant="outline" onClick={edit}>
            <Pencil /> Edit Teacher
          </Button>
          {(teacher.status === "PENDING" || teacher.status === "PENDING_ACTIVATION") && (
            <><Button variant="outline" disabled={activationLinkBusy} onClick={copyActivationLink}><Copy /> {activationLinkBusy ? "Working…" : "Copy / Regenerate Link"}</Button></>
          )}
          {!inactive && <Button variant="outline" disabled={activationLinkBusy} onClick={resendActivationEmail}>{activationLinkBusy ? "Sending…" : "Resend Email"}</Button>}
          {teacher.status === "ACTIVE" && (
            <Button variant="outline" disabled={passwordResetBusy} onClick={resetPassword}>
              <KeyRound /> {passwordResetBusy ? "Creating…" : "Reset Password"}
            </Button>
          )}
          {inactive ? (
            <Button onClick={restore}>
              <RotateCcw /> Restore Teacher
            </Button>
          ) : (
            <Button variant="outline" className="text-amber-700" onClick={remove}>
              <Archive /> Remove Teacher
            </Button>
          )}
        </div>
        <div className="grid gap-4 rounded-2xl bg-slate-50 p-5 sm:grid-cols-3">
          <div>
            <div className="text-xs text-slate-500">Username</div>
            <div className="mt-1 font-medium">{String(teacher.username ?? "Not activated")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Email / Gmail</div>
            <div className="mt-1 font-medium">{String(teacher.email)}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Phone</div>
            <div className="mt-1 font-medium">{String(teacher.phone ?? "—")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Chinese Name</div>
            <div className="mt-1 font-medium">{String(teacher.chinese_name ?? "—")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Teacher Status</div>
            <div className="mt-1">
              <StatusPill value={teacher.status} />
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Account Status</div>
            <div className="mt-1">
              <StatusPill value={teacher.account_status ?? "NOT ACTIVATED"} />
            </div>
          </div>
        </div>
        <section>
          <h3 className="mb-3 flex items-center gap-2 font-semibold">
            <BookOpen className="size-4 text-sky-700" />
            Assigned Classes
          </h3>
          {classes.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {classes.map((row) => (
                <button key={String(row.id)} onClick={() => openClass(row)} className="rounded-xl border border-slate-200 p-4 text-left hover:border-sky-300">
                  <div className="font-medium">{String(row.name)}</div>
                  <div className="mt-1 text-sm text-slate-500">
                    {String(row.subject)} · {String(row.start_time)}–{String(row.end_time)}
                  </div>
                  <div className="mt-2 text-sm font-medium text-sky-700">Open Class Detail →</div>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState icon={BookOpen} title="No assigned Classes" detail="Use Edit Class to assign this Teacher to an active Class." />
          )}
        </section>
        <section>
          <h3 className="mb-3 flex items-center gap-2 font-semibold">
            <History className="size-4 text-sky-700" />
            Recent Attendance Activity
          </h3>
          {activity.length ? (
            <div className="rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Class</TableHead>
                    <TableHead>Attendance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activity.map((row) => (
                    <TableRow key={String(row.id)}>
                      <TableCell>{String(row.lesson_date)}</TableCell>
                      <TableCell>{String(row.class_name)}</TableCell>
                      <TableCell>
                        {String(row.present_count)} / {String(row.total_count)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className="text-sm text-slate-500">No completed Attendance Sessions yet.</p>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

export type ZoomSlotRequestHandoff = { type: "REPLACEMENT" | "EXTRA"; originalLesson?: Record<string, unknown>; teacherId: string; lessonDate: string; startTime: string; endTime: string; calendarSyncEnabled: boolean };
function ScheduleLessonDialog({ classRow, data, submit, close, originalLesson, replacementOnly = false, canRequestZoom = true, requestZoomSlot }: { classRow: Record<string, unknown>; data: Data; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; originalLesson?: Record<string, unknown>; replacementOnly?: boolean; canRequestZoom?: boolean; requestZoomSlot?: (handoff: ZoomSlotRequestHandoff) => void }) {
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

function ManageEnrolmentDialog({ classRow, data, post, close, addStudent, onBulk }: { classRow: Record<string, unknown>; data: Data; post: (payload: Record<string, unknown>, refresh?: boolean) => Promise<Record<string, unknown>>; close: () => void; addStudent: () => void; onBulk?: StudentBulkExecutor }) {
  const [current, setCurrent] = useState<Record<string, unknown>[]>(() => activeRosterForClass(data, classRow.id));
  const [rosterLoading, setRosterLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [enrolEpoch,setEnrolEpoch] = useState(0);
  const [rosterEpoch,setRosterEpoch] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [removeTarget, setRemoveTarget] = useState<Record<string, unknown> | null>(null);
  const mutationInFlight = useRef(false);
  const rosterVersion = useRef(0);
  const refreshRoster = useCallback(async () => {
    const version = ++rosterVersion.current;
    setRosterLoading(true);
    try {
      const result = await api("/api/app", {
        method: "POST",
        body: JSON.stringify({ action: "class_roster", classId: classRow.id }),
      });
      if (version !== rosterVersion.current) return;
      if (!Array.isArray(result.roster)) throw new Error("Unable to confirm the current roster. Please refresh it.");
      setCurrent(result.roster);
      setError("");
    } catch (err) {
      if (version === rosterVersion.current) setError(err instanceof Error ? err.message : "Unable to load the current Class roster.");
    } finally {
      if (version === rosterVersion.current) setRosterLoading(false);
    }
  }, [classRow.id]);
  useEffect(() => {
    const kickoff = window.setTimeout(() => void refreshRoster(), 0);
    return () => window.clearTimeout(kickoff);
  }, [refreshRoster]);
  const enrolledIds = new Set(current.map((row) => String(row.student_id)));
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const results = data.students
    .filter((student) => student.status === "ACTIVE")
    .filter((student) => !normalizedQuery || `${String(student.english_full_name)} ${String(student.preferred_name ?? "")} ${String(student.phone ?? "")}`.toLocaleLowerCase().includes(normalizedQuery))
    .sort(compareStudentsByEnglishName);
  async function enrol(studentId: unknown) {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    ++rosterVersion.current;
    setRosterLoading(false);
    setBusy(String(studentId));
    setError("");
    try {
      // One mutation returns the authoritative roster; never serialize this behind a full /api/app refresh.
      const result = await post({ action: "enrol_student", classId: classRow.id, studentId }, false);
      if (result.ok !== true || !Array.isArray(result.roster)) throw new Error("The server did not confirm the updated roster. Refresh the roster before retrying.");
      setCurrent(result.roster as Record<string, unknown>[]);
      setRosterEpoch(value=>value+1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to enrol Student.");
    } finally {
      mutationInFlight.current = false;
      setBusy("");
    }
  }
  async function remove(studentId: unknown) {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    ++rosterVersion.current;
    setRosterLoading(false);
    setBusy(String(studentId));
    setError("");
    try {
      const result = await post({
        action: "remove_enrolment",
        classId: classRow.id,
        studentId,
      }, false);
      if (result.ok !== true || !Array.isArray(result.roster)) throw new Error("The server did not confirm the updated roster. Refresh the roster before retrying.");
      setCurrent(result.roster as Record<string, unknown>[]);
      setEnrolEpoch(value=>value+1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove Student.");
    } finally {
      mutationInFlight.current = false;
      setBusy("");
    }
  }
  return (
    <>
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Enrol Student</DialogTitle>
          <DialogDescription>{String(classRow.name)}</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={addStudent}><UserRoundPlus /> Create New Student</Button>
        </div>
        <div>
          <Input
            value={query}
            disabled={Boolean(busy)}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter Students by name or phone"
          />
        </div>
        <p className="text-xs text-slate-500">Central Student Database · Students are displayed automatically; search filters this list.</p>
        {onBulk ? <StudentBulkList key={`${data.user.id}:${data.user.role}:${data.user.teacherId??""}:${classRow.id}:enrol:${query}:${enrolEpoch}`} accountId={String(data.user.id)} scope={`enrol:${classRow.id}`} listLabel="Students available for enrolment" showFilter={false} students={results.filter(row=>!enrolledIds.has(String(row.id)))} classes={[classRow]} classId={String(classRow.id)} modes={["enrol"]} disabled={Boolean(busy)} onExecute={async(run,options)=>{
          if(mutationInFlight.current)throw new Error("Student changes are already processing.");
          mutationInFlight.current=true;setBusy("bulk");
          ++rosterVersion.current;setRosterLoading(false);
          try{return await onBulk(run,{...options,onConfirmed:(result,payload)=>{
            ++rosterVersion.current;
            const ids=new Set(result.studentIds as string[]);
            setCurrent(current=>[...current,...data.students.filter(row=>ids.has(String(row.id))&&!current.some(r=>String(r.student_id)===String(row.id))).map(row=>({...row,student_id:row.id,class_id:classRow.id,enrolment_status:"ACTIVE",student_status:"ACTIVE"}))]);
            setRosterEpoch(value=>value+1);
            options.onConfirmed?.(result,payload);
          }});}finally{mutationInFlight.current=false;setBusy("");void refreshRoster();}
        }} onEnrol={enrol}/> : (
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="font-medium">{String(row.english_full_name)}</TableCell>
                    <TableCell>{String(row.level ?? "—")}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" disabled={enrolledIds.has(String(row.id)) || Boolean(busy)} onClick={() => enrol(row.id)}>
                        {enrolledIds.has(String(row.id)) ? "Enrolled" : <><UserRoundPlus /> Enrol</>}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <section>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="font-semibold">Current Roster ({current.length})</h3>
            {rosterLoading && <span className="text-xs text-slate-500">Refreshing roster…</span>}
          </div>
          {onBulk ? <StudentBulkList key={`${data.user.id}:${data.user.role}:${data.user.teacherId??""}:${classRow.id}:roster:${rosterEpoch}`} accountId={String(data.user.id)} scope={`enrol-roster:${classRow.id}`} listLabel="Current Class roster" students={current} classes={[classRow]} classId={String(classRow.id)} modes={["remove"]} disabled={Boolean(busy)} onExecute={async(run,options)=>{
            if(mutationInFlight.current)throw new Error("Student changes are already processing.");
            mutationInFlight.current=true;setBusy("bulk");++rosterVersion.current;setRosterLoading(false);
            try{return await onBulk(run,{...options,onConfirmed:(result,payload)=>{
              ++rosterVersion.current;const ids=new Set(result.studentIds as string[]);
              setCurrent(current=>current.filter(row=>!ids.has(String(row.student_id))));
              setEnrolEpoch(value=>value+1);options.onConfirmed?.(result,payload);
            }});}finally{mutationInFlight.current=false;setBusy("");void refreshRoster();}
          }} single={(row,working)=><Button size="sm" variant="ghost" className="text-rose-700" disabled={working||Boolean(busy)} onClick={()=>setRemoveTarget(row)}><XCircle/> Remove</Button>}/> : (
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {current.map((row) => (
                  <TableRow key={String(row.student_id)}>
                    <TableCell className="font-medium">{String(row.english_full_name)}</TableCell>
                    <TableCell>{String(row.level ?? "—")}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="ghost" className="text-rose-700" disabled={Boolean(busy)} onClick={() => setRemoveTarget(row)}>
                        <XCircle /> Remove
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!rosterLoading && current.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={3} className="py-8 text-center text-sm text-slate-500">
                      No students are currently enrolled in this Class.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          )}
        </section>
        {error && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700"><p>{error}</p><Button type="button" variant="ghost" disabled={Boolean(busy) || rosterLoading} onClick={()=>void refreshRoster()}>Refresh roster</Button></div>}
      </DialogContent>
    </Dialog>
    {removeTarget && <ConfirmationDialog title="Remove Student from Class?" description={<><strong>{String(removeTarget.english_full_name)}</strong><br />From {String(classRow.name)}</>} confirmLabel="Remove" workingLabel="Removing…" icon={UserMinus} tone="warning" onConfirm={() => remove(removeTarget.student_id)} close={() => setRemoveTarget(null)} />}
    </>
  );
}

function EditSessionDialog({ session, data, post, close }: { session: Record<string, unknown>; data: Data; post: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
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

function CancelLessonDialog({ classRow, lessonRow, post, close, createReplacement }: { classRow: Record<string, unknown>; lessonRow: Record<string, unknown>; post: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; createReplacement: (lesson: Record<string, unknown>, reason: string) => void }) {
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

function ReplacedLessonDialog({ classRow, original, replacement, post, close, viewReplacement }: { classRow: Record<string, unknown>; original: Record<string, unknown>; replacement: Record<string, unknown>; post: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; viewReplacement: () => void }) {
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

function ClassDetail({ classRow, refreshState, retryRefresh, openQrDownload, teacherDisplay, teacherColor, data, post, refresh, close, schedule, scheduleReplacement, edit, remove, permanentDelete, manage, viewHistory, viewAllHistory, openLive, editAttendance, viewStudent, editStudent, onBulk }: { classRow: Record<string, unknown>; refreshState?: "loading" | "failed"; retryRefresh?: () => void; openQrDownload?: () => void; teacherDisplay: ReturnType<typeof buildTeacherDisplay>; teacherColor: TeacherLabelColor; data: Data; post: (payload: Record<string, unknown>, refresh?: boolean) => Promise<Record<string, unknown>>; refresh: () => Promise<boolean>; close: () => void; schedule: () => void; scheduleReplacement: (lesson: Record<string, unknown>, reason: string) => void; edit: () => void; remove: () => void; permanentDelete: () => void; manage: () => void; viewHistory: (session: Record<string, unknown>) => void; viewAllHistory: () => void; openLive: (session: Record<string, unknown>) => void; editAttendance: (session: Record<string, unknown>) => void; viewStudent: (student: Record<string, unknown>) => void; editStudent: (student: Record<string, unknown>) => void; onBulk?: StudentBulkExecutor }) {
  const detailTeam = displayTeam(data.classTeachers, classRow.id)
    .filter((row, index, rows) => row.teacher_id && row.teacher_status !== "DISABLED" && rows.findIndex(other => other.teacher_id === row.teacher_id) === index);
  const detailTeacher = detailTeam[0];
  const detailColor = detailTeacher ? teacherLabelColorFromHex(data.teachers.find(row => row.id === detailTeacher.teacher_id)?.label_color) : teacherColor;
  const removed = classRow.status === "REMOVED" || classRow.status === "ARCHIVED";
  const [zoomMeetingId, setZoomMeetingId] = useState(String(classRow.zoom_meeting_id ?? ""));
  const initialZoomState = !classRow.zoom_meeting_id ? "FAILED" : classRow.zoom_reconciliation_state === "PROVIDER_MISSING" ? "MISSING" : classRow.zoom_reconciliation_state === "SCHEDULE_MISMATCH" ? "FAILED" : "HEALTHY";
  const [zoomProviderState, setZoomProviderState] = useState(initialZoomState);
  const zoomRetryInFlight = useRef(false);
  const [zoomRetryFeedback, setZoomRetryFeedback] = useState<{ message: string; failed: boolean } | null>(null);
  const [retryZoomHostId, setRetryZoomHostId] = useState("");
  const [retryZoomHosts, setRetryZoomHosts] = useState<Record<string, unknown>[]>([]);
  const zoomSyncFailed = zoomProviderState !== "HEALTHY";
  // Matches the server rule for reading a join link: Main Admin, or a Teacher with Zoom scheduling enabled.
  const canCopyZoomUrl = !removed && (data.user.role === "MAIN_ADMIN" || Boolean(data.user.zoomSchedulingEnabled));
  const slotProviderInfo = data.weeklySlots
    .filter((slot) => String(slot.class_id) === String(classRow.id) && slot.platform_type === "ZOOM" && slot.status === "ACTIVE")
    .map((slot) => ({ slot, mapping: data.slotProviderMappings.find((mapping) => String(mapping.slot_id) === String(slot.id) && mapping.provider === "ZOOM") }));
  const meetSlots = data.weeklySlots.filter((slot) => String(slot.class_id) === String(classRow.id) && slot.platform_type === "GOOGLE_MEET" && slot.status === "ACTIVE");
  const failedSlotProviderSync = slotProviderInfo.some(({ mapping }) => mapping?.status !== "ACTIVE" || (mapping.zoom_topic_snapshot !== undefined && mapping.zoom_topic_snapshot !== `${String(classRow.name)} · ${String(classRow.subject)}`));
  useEffect(() => {
    // Host options are only rendered by the legacy Zoom host selector below.
    if (classRow.platform_type !== "ZOOM" || slotProviderInfo.length > 0 || !zoomSyncFailed || removed || data.user.role !== "MAIN_ADMIN") return;
    void api("/api/zoom-hosts").then((result) => setRetryZoomHosts((result.hosts as Record<string, unknown>[]) ?? [])).catch(() => setRetryZoomHosts([]));
  }, [classRow.platform_type, slotProviderInfo.length, zoomSyncFailed, removed, data.user.role]);
  const students = activeRosterForClass(data, classRow.id);
  const studentPreview = buildClassStudentsPreview(students);
  const history = data.history.filter((row) => row.class_id === classRow.id);
  const rowsByOccurrence = new Map<string, Record<string, unknown>>();
  data.upcoming.filter((row) => row.class_id === classRow.id).forEach((row) => {
    const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
    rowsByOccurrence.set(String(row.occurrence_key), { ...row, attendance_state: ["CANCELLED", "REPLACED"].includes(occurrenceStatus) ? occurrenceStatus : "UPCOMING" });
  });
  data.attendanceLessons.filter((row) => row.class_id === classRow.id).forEach((row) => rowsByOccurrence.set(String(row.occurrence_key), row));
  const attendanceNow = useClassDetailAttendanceClock(data.attendanceLessons);
  for (const [key, row] of rowsByOccurrence) rowsByOccurrence.set(key, { ...row, attendance_state: classDetailAttendanceState(row, attendanceNow), lesson_action_state: row.attendance_state });
  const priority: Record<string, number> = { OPEN: 0, NOT_RECORDED: 1, AVAILABLE: 2, UPCOMING: 3, CANCELLED: 4, REPLACED: 5, CLOSED: 6 };
  const today = getMalaysiaDefaults().date;
  const lessons = [...rowsByOccurrence.values()]
    .sort((a, b) => {
      const stateA = String(a.attendance_state);
      const stateB = String(b.attendance_state);
      const rank = (priority[stateA] ?? 9) - (priority[stateB] ?? 9);
      if (rank) return rank;
      const direction = stateA === "UPCOMING" ? 1 : -1;
      return direction * `${a.lesson_date} ${a.start_time}`.localeCompare(`${b.lesson_date} ${b.start_time}`);
    })
    .filter((row) => (String(row.attendance_state) !== "CLOSED" || String(row.lesson_date) > today) && !isRetiredScheduleOccurrence(row, today));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [cancelLessonTarget, setCancelLessonTarget] = useState<Record<string, unknown> | null>(null);
  function lessonAccess(row: Record<string, unknown>) {
    const slot = data.weeklySlots.find((candidate) => String(candidate.id) === String(row.class_slot_id));
    return classDetailLessonAccess(row, data.user, classRow, slot, data.classTeachers);
  }
  const [showCancelledLessons,setShowCancelledLessons]=useState(false);
  const visibleLessons = lessons.filter((row) => lessonAccess(row).inMyLessons && (showCancelledLessons || !row.zoom_soft_cancelled));
  const [replacedLessonTarget, setReplacedLessonTarget] = useState<{ original: Record<string, unknown>; replacement: Record<string, unknown> } | null>(null);
  const [removeStudentTarget, setRemoveStudentTarget] = useState<Record<string, unknown> | null>(null);
  const [studentsOpen, setStudentsOpen] = useState(false);
  const lessonLabel = (date: unknown) => new Date(`${String(date)}T00:00:00Z`).toLocaleDateString("en-MY", { weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const studentProfile = (studentId: unknown) => data.students.find((student) => student.id === studentId);
  async function setLessonCalendar(row: Record<string,unknown>, enabled:boolean) {
    setBusy("calendar-sync");setError("");
    try {await post({action:"set_lesson_calendar_sync",classId:classRow.id,occurrenceId:row.occurrence_id,enabled});}
    catch(error){setError(error instanceof Error?error.message:"Calendar preference could not be saved.");}
    finally{setBusy("");}
  }
  const [calendarRetryOccurrence, setCalendarRetryOccurrence] = useState<string | null>(null);
  async function retryCalendarSync(occurrenceId?: unknown) {
    if (busy === "calendar-sync") return;
    setCalendarRetryOccurrence(occurrenceId ? String(occurrenceId) : null);
    setBusy("calendar-sync"); setError("");
    try { await post({ action: "retry_calendar_sync", classId: classRow.id, ...(occurrenceId ? { occurrenceId } : {}) }); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to retry Google Calendar sync."); }
    finally { setBusy(""); setCalendarRetryOccurrence(null); }
  }
  async function retryZoomSetup() {
    if (zoomRetryInFlight.current || busy) return;
    zoomRetryInFlight.current = true;
    setBusy("zoom-setup"); setError("");
    setZoomRetryFeedback({ message: "Checking the original Zoom meeting and syncing setup…", failed: false });
    let feedback = { message: "Zoom setup verified.", failed: false };
    try {
      const result = await post({ action: "retry_zoom_class_setup", classId: classRow.id, zoomHostId: retryZoomHostId }, false);
      if (!["MATCHED", "CREATED", "UPDATED"].includes(String(result.zoomSync))) throw new Error("Zoom setup was not confirmed. Please review the Class schedule.");
      setZoomMeetingId(String(result.zoomMeetingId ?? zoomMeetingId)); setZoomProviderState("HEALTHY");
      // A committed account switch and its non-blocking schedule warning are reported, not hidden behind "verified".
      if (Array.isArray(result.zoomMigrations) && result.zoomMigrations.length) feedback = { message: zoomSyncNotice(result), failed: false };
    } catch (err) {
      setZoomProviderState("FAILED");
      feedback = { message: err instanceof Error ? err.message : "Zoom setup could not be verified. The original meeting association has been retained.", failed: true };
    } finally {
      // Both a failed provider response and success can follow a committed PATCH.
      // Re-read V2 mappings without replaying the mutation or reloading the page.
      try {
        if (!(await refresh())) throw new Error("refresh_failed");
      } catch {
        feedback = { message: `${feedback.message} Class details could not be refreshed; please retry the read.`, failed: true };
      }
      setZoomRetryFeedback(feedback);
      setBusy(""); zoomRetryInFlight.current = false;
    }
  }
  async function checkZoomMeeting() {
    setBusy("zoom-check"); setError("");
    try {
      const result = await post({ action: "reconcile_zoom_class_provider", classId: classRow.id }, false);
      setZoomProviderState(result.zoomProviderStatus === "MISSING" ? "MISSING" : "HEALTHY");
    } catch (err) { setZoomProviderState("FAILED"); setError(err instanceof Error ? err.message : "Unable to check the Zoom meeting."); }
    finally { setBusy(""); }
  }
  async function removeStudent(studentId: unknown) {
    setBusy(`student:${String(studentId)}`);
    setError("");
    try { await post({ action: "remove_enrolment", classId: classRow.id, studentId }); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to remove Student."); }
    finally { setBusy(""); }
  }
  const classAttendanceLock = useRef(false);
  async function start(row: Record<string, unknown>, mode: "QR" | "MANUAL" = "QR") {
    if (classAttendanceLock.current) return;
    classAttendanceLock.current = true;
    setBusy(String(row.occurrence_key));
    setError("");
    try {
      let occurrenceId = row.occurrence_id;
      if (!occurrenceId && row.class_slot_id) {
        const resolved = await post({ action: "ensure_regular_occurrence", classId: classRow.id, classSlotId: row.class_slot_id, lessonDate: row.lesson_date }, false);
        occurrenceId = (resolved.occurrence as Record<string, unknown> | undefined)?.id;
        if (!occurrenceId) throw new Error("This exact lesson could not be resolved. Refresh and try again.");
      }
      const result = await post({ action: "start_session", attendanceMode: mode, classId: classRow.id, lessonDate: row.lesson_date, occurrenceId: occurrenceId ?? "" });
      if (result.existing && result.session) {
        const existing = result.session as Record<string, unknown>;
        close();
        if (existing.status === "CLOSED") viewHistory(history.find((item) => item.id === existing.id) ?? existing);
        else openLive(existing);
        return;
      }
      close();
      openLive(result.session as Record<string, unknown>);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start Attendance.");
    } finally {
      setBusy("");
      classAttendanceLock.current = false;
    }
  }
  async function restoreLesson(row: Record<string, unknown>, recoverSource = false) {
    if (classAttendanceLock.current) return;
    classAttendanceLock.current = true;
    setBusy(String(row.occurrence_key));
    setError("");
    try { await post({ action: recoverSource ? "cancel_lesson" : "restore_lesson", classId: classRow.id, occurrenceId: row.occurrence_id, ...(recoverSource ? {lessonDate:row.lesson_date} : {}) }); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to restore Lesson."); }
    finally { classAttendanceLock.current = false; setBusy(""); }
  }
  function linkedReplacement(row: Record<string, unknown>) {
    return [...rowsByOccurrence.values()].find((candidate) => candidate.type === "REPLACEMENT"
      && String(candidate.occurrence_status ?? candidate.status) !== "CANCELLED"
      && (candidate.replaces_lesson_id ? String(candidate.replaces_lesson_id) === String(row.occurrence_id ?? row.id)
        : !candidate.class_slot_id && !row.class_slot_id && String(candidate.original_occurrence_date) === String(row.lesson_date)));
  }
  function lessonActions(row: Record<string, unknown>, state: string, session?: Record<string, unknown>) {
    const access = lessonAccess(row);
    if (!access.canOperate) return null;
    if (state === "NOT_RECORDED") { const manual = <Button size="sm" disabled={busy===String(row.occurrence_key)} onClick={()=>start(row,"MANUAL")}><ClipboardCheck/> {busy===String(row.occurrence_key)?"Opening…":"Manual Attendance"}</Button>;
      // An ended Replacement without Attendance stays cancellable (approved rule); other lesson types are unchanged.
      return row.type === "REPLACEMENT" ? <>{manual}<Button size="sm" variant="ghost" className="text-rose-700" onClick={()=>setCancelLessonTarget(row)}><CalendarX/> Cancel Lesson</Button></> : manual; }
    // An approved recurring Extra whose Zoom meeting is not verified yet has no Zoom-backed QR; Manual Attendance stays available.
    const zoomNotReady = row.type === "EXTRA" && Boolean(row.zoom_extra_recurring) && String(row.zoom_provider_status ?? "") !== "BOOKED";
    if (state === "AVAILABLE") return <>{zoomNotReady ? <Button size="sm" disabled={busy===String(row.occurrence_key)} onClick={()=>start(row,"MANUAL")}><ClipboardCheck/> Manual Attendance</Button> : <Button size="sm" disabled={busy===String(row.occurrence_key)} onClick={()=>start(row)}><QrCode/> Start QR</Button>}{row.lesson_action_state === "AVAILABLE" && <Button size="sm" variant="ghost" className="text-rose-700" onClick={()=>setCancelLessonTarget(row)}><CalendarX/> Cancel Lesson</Button>}</>;
    if (state === "UPCOMING") return <Button size="sm" variant="ghost" className="text-rose-700" onClick={()=>setCancelLessonTarget(row)}><CalendarX/> Cancel Lesson</Button>;
    if (state === "OPEN" && session) return <Button size="sm" onClick={()=>{close();openLive(session);}}><Eye/> Continue Attendance</Button>;
    if(state==='CANCELLED'&&row.type==='REPLACEMENT'&&row.zoom_soft_replacement){
      // Removed non-Zoom Replacement of a Zoom Regular: never restorable; only retry the exact original's recovery.
      const original=[...rowsByOccurrence.values()].find((candidate)=>String(candidate.occurrence_id ?? candidate.id)===String(row.replaces_lesson_id));
      return String(original?.occurrence_status ?? original?.status)==='REPLACED' ? <Button size="sm" variant="outline" disabled={busy===String(row.occurrence_key)} onClick={()=>void restoreLesson(row,true)}><RotateCcw/>{busy===String(row.occurrence_key)?'Recovering…':'Retry original Regular recovery'}</Button> : <span className="px-2 py-1 text-sm text-slate-500">No Attendance action</span>;
    }
    if(state==='CANCELLED'&&row.type==='REPLACEMENT'&&row.platform_type==='ZOOM')return <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy===String(row.occurrence_key)} onClick={()=>void restoreLesson(row,true)}><RotateCcw/>{busy===String(row.occurrence_key)?'Recovering…':'Retry original Regular recovery'}</Button></div>;
    // Approved recurring Zoom Extra only: BrightPath-only Restore of the exact lesson. Legacy one-off Zoom Extras stay terminal.
    if (state === "CANCELLED" && row.type === "EXTRA" && Boolean(row.zoom_extra_recurring)) return <Button size="sm" variant="outline" disabled={busy===String(row.occurrence_key)} onClick={()=>void restoreLesson(row)}><RotateCcw/> {busy===String(row.occurrence_key)?"Restoring…":"Restore Lesson"}</Button>;
    if ((state === "CANCELLED" || (state === "REPLACED" && !linkedReplacement(row))) && (row.type === "REGULAR" || row.platform_type !== "ZOOM")) return <Button size="sm" variant="outline" disabled={busy===String(row.occurrence_key)} onClick={()=>void restoreLesson(row)}><RotateCcw/> {busy===String(row.occurrence_key)?"Restoring…":"Restore Lesson"}</Button>;
    if (state === "REPLACED") { const replacement=linkedReplacement(row); return replacement ? <Button size="sm" variant="outline" onClick={()=>setReplacedLessonTarget({original:row,replacement})}><Eye/> View Replacement</Button> : <span className="px-2 py-1 text-sm text-slate-500">Replacement unavailable</span>; }
    if (state === "CANCELLED") return <span className="px-2 py-1 text-sm text-slate-500">No Attendance action</span>;
    return <span className="px-2 py-1 text-sm text-slate-400">No action yet</span>;
  }
  return (
    <>
      <Dialog open onOpenChange={(value) => !value && close()}>
        <DialogContent data-class-lesson-details="true" className="max-h-[94vh] overflow-y-auto rounded-2xl sm:max-w-6xl">
          <DialogHeader className="class-tone-head min-w-0 rounded-xl border p-4 pr-10 text-left" style={classToneStyle(detailColor)}>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span className="class-teacher-icon rounded-lg p-2"><BookOpen className="size-5" aria-hidden="true" /></span>
              <span className="min-w-0 flex-1 wrap-anywhere">{String(classRow.name)}</span>
              {removed && <StatusPill value="ARCHIVED" />}
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-2 wrap-anywhere">
              {String(classRow.subject)}
              {detailTeam.length > 1 ? detailTeam.map((member, index) => <span key={String(member.teacher_id)} className="inline-flex items-center gap-1"><TeacherColorLabel color={teacherLabelColorFromHex(data.teachers.find(row => row.id === member.teacher_id)?.label_color)}>{String(member.teacher_name ?? "Unassigned")}</TeacherColorLabel>{index === 0 && <span className="text-xs text-slate-500">Lead</span>}</span>) : <TeacherColorLabel color={detailColor}>{String(detailTeacher?.teacher_name ?? classRow.teacher_name ?? "Unassigned")}</TeacherColorLabel>}
              {String(classRow.location ?? "No location")}
            </DialogDescription>
            <CalendarStatusBadge enabled={Boolean(classRow.calendar_sync_enabled)} status={classRow.calendar_sync_status ?? classRow.calendar_status} connected={Boolean(classRow.teacher_calendar_connected)} />
          </DialogHeader>
    {!removed && Boolean(classRow.calendar_sync_enabled) && <div className="flex items-center gap-2 text-xs text-slate-600"><Button size="sm" variant="outline" disabled={busy === "calendar-sync"} onClick={() => void retryCalendarSync()}>{busy === "calendar-sync" ? "Retrying Calendar…" : "Retry Calendar sync"}</Button><span>Future Regular lessons only</span></div>}
    {slotProviderInfo.length > 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-500">{slotProviderInfo.map(({ slot, mapping }) => <span key={String(slot.id)} className={mapping?.status === "ACTIVE" && (mapping.zoom_topic_snapshot === undefined || mapping.zoom_topic_snapshot === `${String(classRow.name)} · ${String(classRow.subject)}`) ? "text-emerald-700" : "text-amber-700"}>Zoom · {WEEKDAYS[Number(slot.weekday)]} · {mapping?.provider_account_key ? zoomProviderAccountLabel(mapping.provider_account_key) : "Account pending"}{mapping?.status === "ACTIVE" && (mapping.zoom_topic_snapshot === undefined || mapping.zoom_topic_snapshot === `${String(classRow.name)} · ${String(classRow.subject)}`) ? <>{" · "}<ZoomMeetingCopy classId={String(classRow.id)} classSlotId={String(slot.id)} meetingId={String(mapping.external_resource_id).replace(/^zoom-series:(\d+):.*$/, "$1")} canCopyUrl={canCopyZoomUrl}/></> : " · Sync failed"}</span>)}{!removed&&failedSlotProviderSync&&<Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={()=>void retryZoomSetup()}>{busy==="zoom-setup"?"Retrying…":"Retry Zoom setup"}</Button>}</div>}
    {meetSlots.length > 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-500">{meetSlots.map((slot) => <span key={String(slot.id)} className={slot.meet_code ? "text-emerald-700" : "text-amber-700"}>Google Meet · {WEEKDAYS[Number(slot.weekday)]}{" · "}{slot.meet_code ? <GoogleMeetCopy meetCode={String(slot.meet_code)}/> : "Meeting ID not set"}</span>)}</div>}
    {classRow.platform_type === "ZOOM" && slotProviderInfo.length === 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-500"><span className={`font-semibold ${zoomSyncFailed ? "text-rose-700" : "text-emerald-700"}`}>Zoom · {zoomProviderState === "MISSING" ? "Meeting missing" : zoomProviderState === "FAILED" ? "Select Zoom host to create meeting" : "Connected"}</span>{zoomMeetingId && <ZoomMeetingCopy key={zoomMeetingId} classId={String(classRow.id)} meetingId={zoomMeetingId} canCopyUrl={canCopyZoomUrl}/>}{!removed && zoomProviderState === "HEALTHY" && <Button size="sm" variant="ghost" disabled={busy === "zoom-check"} onClick={() => void checkZoomMeeting()}>{busy === "zoom-check" ? "Checking…" : "Check Zoom status"}</Button>}{!removed && zoomSyncFailed && <><select aria-label="Zoom Host" className="h-8 rounded-md border bg-white px-2 text-xs" value={retryZoomHostId} onChange={(event)=>setRetryZoomHostId(event.target.value)}><option value="">Select Zoom host</option>{retryZoomHosts.map((host)=><option key={String(host.id)} value={String(host.id)}>{String(host.name)}</option>)}</select><Button size="sm" variant="ghost" disabled={Boolean(busy) || !retryZoomHostId} onClick={() => void retryZoomSetup()}>{busy === "zoom-setup" ? "Recreating…" : zoomProviderState === "MISSING" ? "Recreate Zoom Meeting" : "Retry Zoom setup"}</Button></>}</div>}
    {zoomRetryFeedback && <p role={zoomRetryFeedback.failed ? "alert" : "status"} aria-live="polite" className={`rounded-lg p-3 text-sm ${zoomRetryFeedback.failed ? "bg-rose-50 text-rose-700" : "bg-sky-50 text-sky-800"}`}>{zoomRetryFeedback.message}</p>}
    {removed ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><span>Archived Class. History and Reports remain available.</span><Button variant="outline" className="text-rose-700" onClick={permanentDelete}><Trash2 /> Permanent Delete</Button></div> : <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" asChild><a aria-label="Download QR" href={`/qr-download?classId=${encodeURIComponent(String(classRow.id))}`} aria-disabled={refreshState === "loading" || undefined} className={refreshState === "loading" ? "opacity-50" : undefined} onClick={(event) => { if (refreshState === "loading") { event.preventDefault(); return; } if (!openQrDownload || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); openQrDownload(); }}><Download/> Download QR</a></Button><Button variant="outline" onClick={edit} aria-label="Edit Class"><Pencil /> Edit Class</Button><Button variant="outline" className="text-amber-700" onClick={remove} aria-label="Archive Class"><Archive /> Archive Class</Button><Button variant="outline" className="text-rose-700" onClick={permanentDelete}><Trash2 /> Permanent Delete</Button></div>}
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.65fr)_minmax(320px,1fr)]">
      <section className="min-w-0"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><CalendarDays className="size-4 text-sky-700" /> Lessons & Attendance</h3><div className="flex flex-wrap gap-2">{!removed && <Button size="sm" variant="outline" onClick={schedule}><Plus /> Add Schedule</Button>}</div></div>
        {lessons.some(row=>row.zoom_soft_cancelled&&lessonAccess(row).inMyLessons)&&<label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={showCancelledLessons} onChange={event=>setShowCancelledLessons(event.target.checked)}/>Show cancelled lessons</label>}
        {refreshState === "loading" && <p role="status" className="mb-3 text-sm text-slate-600">Updating lesson status… Lesson buttons unlock when it finishes.</p>}
        {refreshState === "failed" && <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-700"><span>The latest lesson status could not be loaded.</span><Button size="sm" variant="outline" onClick={retryRefresh}>Retry</Button></div>}
        <div className="space-y-2">{visibleLessons.length ? visibleLessons.map((row) => {
          const members = teacherDisplay.lesson(row).slice(0, 1);
          const primary = members[0];
          const state=String(row.attendance_state); const session=row.session as Record<string,unknown>|undefined; return <article id={`lesson-${String(row.occurrence_key)}`} key={String(row.occurrence_key)} style={classToneStyle(primary.color)} className={`${state==="UPCOMING" || state==="AVAILABLE" ? "class-tone-card" : ""} grid gap-3 rounded-xl border p-4 sm:grid-cols-[1fr_auto] sm:items-center ${state==="NOT_RECORDED"?"border-rose-200 bg-rose-50/70":state==="OPEN"?"border-emerald-200 bg-emerald-50/60":state==="CANCELLED"||state==="REPLACED"?"border-slate-200 bg-slate-50":"border-slate-200 bg-white"}`}><div><div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{lessonLabel(row.lesson_date)}</span><StatusPill value={row.type}/><StatusPill value={state}/></div><p className="mt-1 text-sm text-slate-600">{String(row.start_time)}–{String(row.end_time)}{Boolean(row.reason)?` · ${String(row.reason)}`:""}</p>{row.type==="REPLACEMENT"&&Boolean(row.original_occurrence_date)&&<p className="mt-1 text-xs text-slate-500">Replaces: {lessonLabel(row.original_occurrence_date)}</p>}<div className="mt-2 flex flex-wrap items-center gap-2"><LessonTeacherBadge name={primary.name} color={primary.color}/><span className="text-xs text-slate-500">{linkedPlatformLabel({...classRow,...row}, data)}</span></div>{state==="NOT_RECORDED"&&<p className="mt-2 text-sm font-medium text-rose-700">Attendance still needs to be completed.</p>}</div><fieldset disabled={Boolean(refreshState)} className="flex min-w-0 flex-wrap items-center gap-2 border-t border-slate-100 pt-3 sm:border-t-0 sm:pt-0 sm:justify-end">{lessonActions(row,state,session)}{!removed && ["UPCOMING","AVAILABLE"].includes(String(row.lesson_action_state)) && lessonAccess(row).canOperate && Boolean(row.occurrence_id) && <label className="flex items-center gap-1 text-xs"><input type="checkbox" aria-label="Lesson Calendar sync" checked={Boolean(row.calendar_sync_enabled)} disabled={busy==="calendar-sync"} onChange={(event)=>void setLessonCalendar(row,event.target.checked)}/>Calendar</label>}<LessonCalendarIndicator status={row.calendar_sync_status} canRetry={!removed && ["UPCOMING","AVAILABLE"].includes(String(row.lesson_action_state)) && lessonAccess(row).canOperate && Boolean(row.occurrence_id)} disabled={busy === "calendar-sync"} processing={calendarRetryOccurrence === String(row.occurrence_id)} onRetry={()=>void retryCalendarSync(row.occurrence_id)} recipients={Array.isArray(row.calendar_recipients) ? (row.calendar_recipients as Array<{teacherId:string;status:string}>).map(recipient=>({name:String(data.teachers.find(teacher=>teacher.id===recipient.teacherId)?.english_name ?? "Teacher"),status:recipient.status})) : []}/></fieldset></article>; }) : <EmptyState icon={CalendarDays} title="No lessons found" detail="Effective Regular, Replacement and Extra lessons will appear here."/>}</div>
      </section>
      <section className="min-w-0 rounded-2xl bg-slate-50/70 p-4"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><Users className="size-4 text-sky-700"/> {removed ? <>Student History ({students.length})</> : <>Current Students ({students.length})</>}</h3>{!removed && <Button size="sm" variant="outline" onClick={manage}><UserRoundPlus/> Enrol Student</Button>}</div>
        <div className="space-y-2">{studentPreview.isEmpty ? <p className="rounded-lg border border-dashed border-slate-200 bg-white px-3 py-4 text-center text-sm text-slate-500">{removed?"No student history":EMPTY_CLASS_STUDENTS_MESSAGE}</p> : <>{studentPreview.preview.map((row)=>{const student=studentProfile(row.student_id);return <article key={String(row.student_id)} className="rounded-xl border border-slate-200 bg-white p-3"><p className="truncate font-medium">{String(row.english_full_name)}</p><div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500"><span>{String(row.level??"No level")}</span><StatusPill value={student?.status??"ACTIVE"}/></div></article>;})}<Button className="w-full" size="sm" variant="ghost" onClick={()=>setStudentsOpen(true)}>{studentPreview.actionLabel}</Button></>}</div>{error&&<p className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      </section>
    </div>
    <section><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><History className="size-4 text-sky-700"/> Attendance History</h3><Button size="sm" variant="ghost" onClick={viewAllHistory}><History/> View All</Button></div>
      {history.length ? <><div className="hidden overflow-x-auto rounded-xl border md:block"><Table><TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Lesson Type</TableHead><TableHead>Teacher</TableHead><TableHead>Time</TableHead><TableHead>Lesson Note</TableHead><TableHead>Present</TableHead><TableHead>Absent</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Action</TableHead></TableRow></TableHeader><TableBody>{history.slice(0,8).map((row)=><TableRow key={String(row.id)}><TableCell className="font-medium">{String(row.lesson_date)}</TableCell><TableCell><StatusPill value={row.type}/></TableCell><TableCell>{String(row.teacher_name??"—")}</TableCell><TableCell className="whitespace-nowrap">{String(row.start_time)}–{String(row.end_time)}</TableCell><TableCell className="max-w-48 truncate">{String(row.lesson_note??"—")}</TableCell><TableCell>{String(row.present_count)}</TableCell><TableCell>{String(row.absent_count)}</TableCell><TableCell><StatusPill value="COMPLETED"/></TableCell><TableCell className="text-right"><Button size="sm" variant="ghost" aria-label="View Attendance" title="View Attendance" onClick={()=>viewHistory(row)}><Eye/> View</Button></TableCell></TableRow>)}</TableBody></Table></div><div className="space-y-3 md:hidden">{history.slice(0,8).map((row)=><article key={String(row.id)} className="rounded-xl border border-slate-200 bg-white p-4"><div className="flex items-start justify-between gap-3"><div><p className="font-semibold">{lessonLabel(row.lesson_date)}</p><div className="mt-1 flex flex-wrap items-center gap-2"><StatusPill value={row.type}/><StatusPill value="COMPLETED"/></div></div><Button size="icon" variant="ghost" aria-label="View Attendance" title="View Attendance" onClick={()=>viewHistory(row)}><Eye/></Button></div><p className="mt-2 text-xs text-slate-500">{String(row.teacher_name??"—")} · {String(row.start_time)}–{String(row.end_time)}</p><p className="mt-3 text-sm">{String(row.present_count)} Present · {String(row.absent_count)} Absent</p>{Boolean(row.lesson_note)&&<p className="mt-2 text-xs leading-5 text-slate-600"><span className="font-semibold">Lesson Note:</span> {String(row.lesson_note)}</p>}</article>)}</div></> : <EmptyState icon={History} title="No completed sessions" detail="Closed Attendance Sessions for this Class will appear here."/>}
    </section>
        </DialogContent>
      </Dialog>
      {cancelLessonTarget && <CancelLessonDialog classRow={classRow} lessonRow={cancelLessonTarget} post={post} close={() => setCancelLessonTarget(null)} createReplacement={(lesson, reason) => { setCancelLessonTarget(null); scheduleReplacement(lesson, reason); }} />}


      {studentsOpen && <ClassStudentsDialog key={String(classRow.id)} onBulk={onBulk} accountId={String(data.user.id)} selectionContext={`${data.user.role}:${data.user.teacherId??""}`} classRow={classRow} classes={data.classes} students={students} studentProfiles={data.students} removed={removed} busy={busy} close={()=>setStudentsOpen(false)} viewStudent={(student)=>{setStudentsOpen(false);viewStudent(student);}} editStudent={(student)=>{setStudentsOpen(false);editStudent(student);}} removeStudent={(student)=>{setStudentsOpen(false);setRemoveStudentTarget(student);}} />}
      {replacedLessonTarget && <ReplacedLessonDialog classRow={classRow} original={replacedLessonTarget.original} replacement={replacedLessonTarget.replacement} post={post} close={()=>setReplacedLessonTarget(null)} viewReplacement={()=>{const key=String(replacedLessonTarget.replacement.occurrence_key);setReplacedLessonTarget(null);window.setTimeout(()=>document.getElementById(`lesson-${key}`)?.scrollIntoView({behavior:"smooth",block:"center"}),0);}}/>}
      {removeStudentTarget && <ConfirmationDialog title="Remove Student from Class?" description={<><strong>{String(removeStudentTarget.english_full_name)}</strong><br />From {String(classRow.name)}</>} confirmLabel="Remove" workingLabel="Removing…" icon={UserMinus} tone="warning" onConfirm={() => removeStudent(removeStudentTarget.student_id)} close={() => setRemoveStudentTarget(null)} />}
    </>
  );
}

function ReportsPanel({data,results=false,onRun,onBack}: { onRun:()=>void;onBack:()=>void;results?:boolean; data: Data; openHistory: (filters: { classId?: string; teacherId?: string; studentId?: string; startDate?: string; endDate?: string }) => void; openLesson: (lesson: Record<string, unknown>) => Promise<void>; reportError: (message: string) => void }) {return <ReportsV2 key={`${data.user.id}:${data.user.role}`} embedded results={results} onRun={onRun} onBack={onBack}/>;}

export default function Home({reportPage}:{reportPage?:'home'|'results'} = {}) {
  const sessionPresent = useSessionPresence();
  // Legacy classStatusFilter options ["active", "removed", "all"] were
  // intentionally replaced by Active Classes plus a collapsed archive section.
  const [user, setUser] = useState<User | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(sessionPresent);
  const [bootstrapUnavailable, setBootstrapUnavailable] = useState(false);
  const [sharedSessionsUnavailable, setSharedSessionsUnavailable] = useState(false);
  const [view, setView] = useState<View>(reportPage ? "reports" : "dashboard");
  const [reportResults, setReportResults] = useState(reportPage === "results");
  // Every page change starts at the top, including jumps made from code (e.g.
  // Schedule Lesson -> Request Zoom Slot). Otherwise the window keeps the old
  // page's scroll position and the new page can show as an empty area.
  const shownView = useRef(view);
  useLayoutEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [view]);
  useEffect(()=>{const restore=()=>{setReportResults(window.location.pathname==='/reports/results');if(window.location.pathname.startsWith('/reports'))setView('reports');};window.addEventListener('popstate',restore);return()=>window.removeEventListener('popstate',restore);},[]);
  useEffect(() => {
    if (user?.role !== "MAIN_ADMIN" || !zoomBookingReviewTarget(window.location.search)) return;
    const timer = window.setTimeout(() => setView("zoom"), 0);
    return () => window.clearTimeout(timer);
  }, [user?.role]);
  const [mobileNav, setMobileNav] = useState(false);
  const [dialog, setDialog] = useState<"student" | "teacher" | "class" | "enrol" | "session" | null>(null);
  const [importClassQueue, setImportClassQueue] = useState<ImportClassDraft[]>([]);
  const [importClassIndex, setImportClassIndex] = useState(0);
  const [activeSession, setActiveSession] = useState<Record<string, unknown> | null>(null);
  const [editSession, setEditSession] = useState<Record<string, unknown> | null>(null);
  const [historySession, setHistorySession] = useState<Record<string, unknown> | null>(null);
  const [closedAttendanceEdit, setClosedAttendanceEdit] = useState<Record<string, unknown> | null>(null);
  const [recordingSession, setRecordingSession] = useState<Record<string, unknown> | null>(null);
  const [editTeacher, setEditTeacher] = useState<Record<string, unknown> | null>(null);
  const [selectedTeacher, setSelectedTeacher] = useState<Record<string, unknown> | null>(null);
  const [teacherActionTarget, setTeacherActionTarget] = useState<{ teacher: Record<string, unknown>; action: "remove" | "restore" } | null>(null);
  const [selectedStudent, setSelectedStudent] = useState<Record<string, unknown> | null>(null);
  const [editStudent, setEditStudent] = useState<Record<string, unknown> | null>(null);
  const [returnStudentId, setReturnStudentId] = useState<string | null>(null);
  const [deleteStudentTarget, setDeleteStudentTarget] = useState<Record<string, unknown> | null>(null);
  const [restoreStudentTarget, setRestoreStudentTarget] = useState<Record<string, unknown> | null>(null);
  const [archiveStudentTarget, setArchiveStudentTarget] = useState<Record<string, unknown> | null>(null);
  const [studentBulkBusy,setStudentBulkBusy] = useState(false);
  const studentBulkAccount = useRef("");
  const studentBulkContext=useRef("");
  const studentBulkLock = useRef(false);
  const studentAuthorityVersion = useRef(0);
  const [, setSelectedStudentIds] = useState<string[]>([]);
  const [archivedStudentsOpen, setArchivedStudentsOpen] = useState(false);
  const [deleteTeacherTarget, setDeleteTeacherTarget] = useState<Record<string, unknown> | null>(null);
  const [teacherFilter, setTeacherFilter] = useState<"active" | "inactive">("active");
  const [archivedClassesOpen, setArchivedClassesOpen] = useState(false);
  const [classTeacherFilter, setClassTeacherFilter] = useState("all");
  const [selectedClass, setSelectedClass] = useState<Record<string, unknown> | null>(null);
  const [returnClassId, setReturnClassId] = useState<string | null>(null);
  const [historyContextClassId, setHistoryContextClassId] = useState<string | null>(null);
  const [editClass, setEditClass] = useState<Record<string, unknown> | null>(null);
  const [removeClassTarget, setRemoveClassTarget] = useState<Record<string, unknown> | null>(null);
  const [restoreClassTarget, setRestoreClassTarget] = useState<Record<string, unknown> | null>(null);
  const [deleteClassTarget, setDeleteClassTarget] = useState<Record<string, unknown> | null>(null);
  const [manageClass, setManageClass] = useState<Record<string, unknown> | null>(null);
  const [scheduleLessonTarget, setScheduleLessonTarget] = useState<{ classRow: Record<string, unknown>; originalLesson?: Record<string, unknown>; replacementOnly?: boolean } | null>(null);
  const [zoomContext, setZoomContext] = useState<ZoomBookingContext>(null);
  const [historyClassFilter, setHistoryClassFilter] = useState<string | null>(null);
  const [historyTeacherFilter, setHistoryTeacherFilter] = useState("all");
  const initialHistoryMonth = getMalaysiaDefaults().date.slice(0, 7);
  const [historyMonth, setHistoryMonth] = useState(initialHistoryMonth);
  const [historyStartDate, setHistoryStartDate] = useState(`${initialHistoryMonth}-01`);
  const [historyEndDate, setHistoryEndDate] = useState(addIsoDays(`${initialHistoryMonth}-01`, new Date(Date.UTC(Number(initialHistoryMonth.slice(0,4)), Number(initialHistoryMonth.slice(5,7)), 0)).getUTCDate()-1));
  const [historySearch, setHistorySearch] = useState("");
  const dashboardMutationLock = useRef(false);
  const [dashboardWeekStart, setDashboardWeekStart] = useState(() => malaysiaWeek(0).start);
  const [weekPickerOpen, setWeekPickerOpen] = useState(false);
  const [dashboardTeacherId, setDashboardTeacherId] = useState("all");
  const [timetableTeacherId, setTimetableTeacherId] = useState("");
  const [dashboardBusy, setDashboardBusy] = useState("");
  const dashboardAttendanceLock = useRef("");
  const [activationLinkBusy, setActivationLinkBusy] = useState("");
  const teacherEmailLock = useRef(false);
  const [passwordResetBusy, setPasswordResetBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [classCleanupWarning, setClassCleanupWarning] = useState("");
  const [noticeKind, setNoticeKind] = useState<"success" | "error">("success");
  const [calendarConnection, setCalendarConnection] = useState<Record<string, unknown> | null>(null);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [signInError, setSignInError] = useState("");
  const hasAuthenticated = useRef(false);
  const dataVersion = useRef(0);
  // Download QR opens over Class Detail, so returning never reloads the website.
  const [qrDownloadClassId, setQrDownloadClassId] = useState<string | null>(null);
  const qrDownloadOpen = useRef<string | null>(null);
  const [classRefresh, setClassRefresh] = useState<{ classId: string; state: "loading" | "failed" } | null>(null);
  const loadSequence = useRef(0);
  const loadRequests = useRef(new Map<string, Promise<Data | false | undefined>>());
  const updateContext = useRef({ data, activeSession });
  useEffect(() => { updateContext.current = { data, activeSession }; }, [data, activeSession]);
  const acceptPeerSessionProjection = useCallback((result: Record<string, unknown>) => {
    setData((current) => current ? applySharedSessions(current, result) : current);
    setActiveSession((current) => current ? { ...current, ...(result.sessions as Record<string, unknown>[]).find(row => String(row.id) === String(current.id)) } : current);
  }, []);
  const load = useCallback(async (version = dataVersion.current, signal?: AbortSignal) => {
    if (version !== dataVersion.current || signal?.aborted) return;
    const key = `${version}:${dashboardWeekStart}`;
    const pending = loadRequests.current.get(key);
    if (pending) {
      try { return await pending; }
      catch (error) { if (signal && !signal.aborted) throw error; return false; }
    }
    // Share only an in-flight read of the same version/week. A mutation, login
    // or week change must still make its own authoritative request.
    setLoading(true);
    const request = (async () => {
    const sequence = ++loadSequence.current;
    try {
      const result = await api(`/api/app?weekStart=${encodeURIComponent(dashboardWeekStart)}`, signal ? { signal } : undefined);
      if (version !== dataVersion.current) return;
      if (sequence !== loadSequence.current || signal?.aborted) return;
      hasAuthenticated.current = true;
      setSignInError("");
      ++studentAuthorityVersion.current;
      setData(result);
      setUser(result.user);
      if (result.user.role === "TEACHER" && !result.user.zoomSchedulingEnabled) {
        setZoomContext(null);
        setView((current) => current === "zoom" ? "dashboard" : current);
      }
      setSelectedClass((current) => current
        ? [...result.classes, ...result.removedClasses].find((row: Record<string, unknown>) => String(row.id) === String(current.id)) ?? null
        : null);
      setSelectedStudent((current) => current
        ? result.students.find((row: Record<string, unknown>) => String(row.id) === String(current.id)) ?? null
        : null);
      setSelectedTeacher((current) => current
        ? result.teachers.find((row: Record<string, unknown>) => String(row.id) === String(current.id)) ?? null
        : null);
      setBootstrapUnavailable(false);
      setSharedSessionsUnavailable(false);
      return result as Data;
    } catch (err) {
      if (version !== dataVersion.current || sequence !== loadSequence.current || signal?.aborted) return;
      if (err instanceof ApiError && err.status === 401) {
        setSignInError(hasAuthenticated.current ? "Your sign-in session is unavailable or expired. Please sign in again." : "");
        setUser(null);
        setData(null);
        setBootstrapUnavailable(false);
      } else {
        setBootstrapUnavailable(true);
      }
      // Keep the original failure in the shared flight for retry subscribers.
      throw err;
    } finally {
      if (version === dataVersion.current && sequence === loadSequence.current) setLoading(false);
    }
    })();
    loadRequests.current.set(key, request);
    try { return await request; }
    catch (error) { if (signal && !signal.aborted) throw error; return false; }
    finally { if (loadRequests.current.get(key) === request) loadRequests.current.delete(key); }
  }, [dashboardWeekStart]);
  useEffect(() => {
    const accountId = user?.id;
    if (!accountId) return;
    const refresh = createUpdateRefresh(async (scopes, event) => {
      const started = performance.now();
      const version = dataVersion.current;
      if (scopes.includes("app")) {
        const refreshed = await load(version, event?.signal);
        if (refreshed) {
          setActiveSession((current) => {
            if (!current) return current;
            const saved = [...refreshed.sessions, ...refreshed.history].find(row => String(row.id) === String(current.id));
            return saved ? { ...current, ...saved } : { ...current, status: "UNAVAILABLE", qr_available: 0, qr_access_code: null };
          });
          setHistorySession((current) => current ? refreshed.history.find(row => String(row.id) === String(current.id)) ?? null : current);
        }
      } else if (scopes.includes("attendance")) {
        const current = updateContext.current;
        const ids = [...new Set([...(current.data?.sessions ?? []).map(row => String(row.id)), ...(current.activeSession?.id ? [String(current.activeSession.id)] : [])])];
        if (!ids.length) await load(version, event?.signal);
        else try {
          for (let offset = 0; offset < ids.length; offset += 64) {
            const result = await api("/api/app", { method: "POST", body: JSON.stringify({ action: "refresh_shared_sessions", sessionIds: ids.slice(offset,offset+64) }), signal: event?.signal });
            if (version !== dataVersion.current || event?.signal?.aborted) return;
            setData((data) => data ? applySharedSessions(data, result) : data);
            setActiveSession((session) => session ? { ...session, ...(result.sessions as Record<string, unknown>[]).find(row => String(row.id) === String(session.id)) } : session);
            setHistorySession((session) => session ? { ...session, ...(result.sessions as Record<string, unknown>[]).find(row => String(row.id) === String(session.id)) } : session);
          }
          setSharedSessionsUnavailable(false);
        } catch (error) {
          if (version !== dataVersion.current || event?.signal?.aborted) return;
          setSharedSessionsUnavailable(true);
          throw error;
        }
      }
      console.info("brightpath_peer_update_read", { reason: event?.reason, scopes, notification_age_ms: event?.committedAt && event?.receivedAt ? event.receivedAt-event.committedAt : null, api_ms: Math.round(performance.now()-started) });
    }, { invalidate: () => { ++dataVersion.current; }, onError: (error) => {
      if (error instanceof ApiError && error.status === 401) { setSignInError("Your sign-in session is unavailable or expired. Please sign in again.");setUser(null);setData(null); }
      // Read failures belong to their data surface, never global action notices.
    } });
    const unsubscribe = subscribeTeacherUpdates((event) => {
      if (event.type === "invalidate" && event.scopes?.some(scope => scope === "app" || scope === "attendance")) refresh.request(event);
    });
    return () => { unsubscribe(); refresh.dispose(); };
  }, [user?.id, load]);
  useEffect(() => {
    if (!sessionPresent && !hasAuthenticated.current) return;
    const kickoff = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(kickoff);
  }, [load, sessionPresent]);
  useEffect(() => {
    if (!data) return;
    const qrLesson = new URLSearchParams(window.location.search).get("qrLesson");
    if (qrLesson) {
      const session = data.sessions.find(row => String(row.lesson_instance_id) === qrLesson && row.status === "OPEN");
      const timer = window.setTimeout(() => {
        if (session) { setReturnClassId(null); setActiveSession(session); setView("attendance"); }
        window.history.replaceState({}, "", window.location.pathname);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    const qrReturnClass = new URLSearchParams(window.location.search).get("qrClass");
    if (!qrReturnClass) return;
    const returned = data.classes.find(row => String(row.id) === qrReturnClass);
    const timer = window.setTimeout(() => {
      if (returned) { setSelectedClass(returned); setView("classes"); }
      window.history.replaceState({}, "", window.location.pathname);
    },0);
    return () => window.clearTimeout(timer);
  },[data]);
  // Reads data newer than any QR change. A read replaced by a live update is read again.
  const loadLatest = useCallback(async () => {
    let result = await load(++dataVersion.current);
    for (let attempt = 0; result === undefined && attempt < 4; attempt++) result = await load(dataVersion.current);
    return result || null;
  }, [load]);
  const refreshReturnedClass = useCallback(async (classId: string) => {
    setClassRefresh({ classId, state: "loading" });
    setClassRefresh(await loadLatest() ? null : { classId, state: "failed" });
  }, [loadLatest]);
  useEffect(() => {
    // The on-screen Back link and the browser or phone Back button both arrive here.
    const back = () => {
      const classId = qrDownloadOpen.current;
      if (!classId || window.location.pathname === "/qr-download") return;
      qrDownloadOpen.current = null;
      setQrDownloadClassId(null);
      void refreshReturnedClass(classId);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [refreshReturnedClass]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("calendar");
    const messages: Record<string, [string, "success" | "error"]> = {
      connected: ["Google Calendar connected successfully.", "success"],
      cancelled: ["Google Calendar authorization was cancelled.", "error"],
      invalid_state: ["The Google authorization request expired or was invalid. Please try again.", "error"],
      missing_code: ["Google did not return an authorization code. Please try again.", "error"],
      connection_failed: ["Google Calendar could not be connected. Please try again.", "error"],
      not_configured: ["Google Calendar is not configured. Please contact the Main Admin.", "error"],
    };
    const kickoff = window.setTimeout(() => {
      if (params.get("view") === "settings") setView("settings");
      if (params.get("view") === "reports") setView("reports");
      if (result && messages[result]) {
        setNotice(messages[result][0]); setNoticeKind(messages[result][1]);
        window.history.replaceState({}, "", window.location.pathname);
      }
    }, 0);
    return () => window.clearTimeout(kickoff);
  }, []);
  useEffect(() => {
    if (!user || user.actorRole !== "TEACHER" || view !== "settings") return;
    void api("/api/google-calendar").then(setCalendarConnection).catch((error) => showNotice(error instanceof Error ? error.message : "Unable to load Google Calendar status.", "error"));
  }, [user, view]);
  useEffect(() => {
    if (!notice || noticeKind !== "success") return;
    const timer = window.setTimeout(() => setNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [notice, noticeKind]);
  useEffect(() => { studentBulkAccount.current = String(user?.id);studentBulkContext.current=`${user?.id}:${user?.role}:${user?.teacherId??""}`; }, [user?.id,user?.role,user?.teacherId]);
  function showNotice(message: string, kind: "success" | "error" = "success") {
    setNoticeKind(kind);
    setNotice(message);
  }
  function findClass(classId: string) {
    return [...(data?.classes ?? []), ...(data?.removedClasses ?? [])].find((row) => String(row.id) === classId) ?? null;
  }
  function findStudent(studentId: string) {
    return data?.students.find((row) => String(row.id) === studentId) ?? null;
  }
  function restoreClassContext() {
    if (!returnClassId) return;
    const classRow = findClass(returnClassId);
    setReturnClassId(null);
    if (classRow) setSelectedClass(classRow);
  }
  function openQrDownload(classId: string) {
    qrDownloadOpen.current = classId;
    setQrDownloadClassId(classId);
    window.history.pushState({}, "", `/qr-download?classId=${encodeURIComponent(classId)}`);
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  async function continueFromQrDownload(lessonId: string) {
    const latest = await loadLatest();
    if (!qrDownloadOpen.current) return;
    if (!latest) throw new Error("Unable to open Live Attendance. Please try again.");
    const session = latest.sessions.find((row) => String(row.lesson_instance_id) === lessonId && row.status === "OPEN");
    if (!session) throw new Error("Attendance for this lesson is no longer open.");
    qrDownloadOpen.current = null;
    setQrDownloadClassId(null);
    setReturnClassId(null);
    setSelectedClass(null);
    setActiveSession(session);
    setView("attendance");
    window.history.back();
  }
  function openClassDetail(classRow: Record<string, unknown>) {
    setQrDownloadClassId(null);
    setClassRefresh(null);
    setHistoryContextClassId(null);
    setReturnClassId(null);
    setSelectedClass(classRow);
  }
  const resumeImport = useRef<((savedCount: number) => void) | null>(null);
  function reviewZoomClasses(drafts: ZoomClassPrefill[], resume: (savedCount: number) => void) {
    resumeImport.current = resume;
    queueZoomClassReview(drafts, {
      setQueue: setImportClassQueue,
      resetIndex: () => setImportClassIndex(0),
      openClassDialog: () => setDialog("class"),
    });
  }
  function openDashboardClass(lesson: { classId: string; key: string }) {
    const classRow = findClass(lesson.classId);
    if (!classRow) { showNotice("This Class is no longer available.", "error"); return; }
    openClassDetail(classRow);
    window.setTimeout(() => document.getElementById(`lesson-${lesson.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 0);
  }
  function openZoomClassDetail(classId: string) {
    const classRow = findClass(classId);
    if (!classRow || classRow.status !== "ACTIVE") { showNotice("This Class is no longer available or you no longer have access.", "error"); return; }
    setView("classes");
    openClassDetail(classRow);
  }
  function openZoomAttendance(lesson: Record<string, unknown>) {
    const occurrenceId = String(lesson.occurrence_id ?? lesson.id ?? "");
    const openSession = data?.sessions.find((session) => String(session.lesson_instance_id) === occurrenceId);
    if (openSession) { setView("dashboard"); setActiveSession(openSession); return; }
    const closedSession = data?.history.find((session) => String(session.lesson_instance_id) === occurrenceId);
    if (closedSession) { setHistorySession(closedSession); return; }
    showNotice("Attendance state changed. Refreshing the latest lesson data.", "error");
    void load();
  }
  function createZoomReplacement(lesson: Record<string, unknown>) {
    const classRow = findClass(String(lesson.class_id));
    if (!classRow || !lesson.occurrence_id) { showNotice("The exact source lesson is no longer available.", "error"); return; }
    if (data?.user.role === "TEACHER" && !data.user.zoomSchedulingEnabled) { showNotice("Zoom Schedule access is disabled. Ask the Main Admin for access.", "error"); return; }
    setZoomContext(zoomReplacementContext(lesson, data?.slotProviderMappings ?? []));
    setView("zoom");
  }
  function applyAuthoritativeRoster(classId: string, roster: Record<string, unknown>[]) {
    setData((current) => current ? {
      ...current,
      classStudents: [...current.classStudents.filter((row) => String(row.class_id) !== classId), ...roster.map((row) => ({ ...row, class_id: classId, student_id: row.student_id ?? row.id }))],
      classes: current.classes.map((row) => String(row.id) === classId ? { ...row, student_count: roster.length, active_enrolment_count: roster.length } : row),
      removedClasses: current.removedClasses.map((row) => String(row.id) === classId ? { ...row, student_count: roster.length, active_enrolment_count: roster.length } : row),
      sessions: current.sessions.map((row) => String(row.class_id) === classId ? { ...row, roster_count: roster.length } : row),
    } : current);
    setSelectedClass((current) => current && String(current.id) === classId ? { ...current, student_count: roster.length, active_enrolment_count: roster.length } : current);
  }
  function applyZoomCancellation(response: Record<string, unknown>) {
    ++dataVersion.current;
    setData((current) => current ? applyLessonCancellation(current, response) : current);
    const refreshStartedAt = performance.now();
    void load().then((refreshed) => console.info("brightpath_cancel_lesson_refresh_timing", { refresh_ms: Math.round(performance.now() - refreshStartedAt), refresh_succeeded: Boolean(refreshed) }));
  }
  async function handleStudentBulk(run: Parameters<StudentBulkExecutor>[0], options: Parameters<StudentBulkExecutor>[1]) {
    const accountId = String(user?.id);
    const accountContext=`${user?.id}:${user?.role}:${user?.teacherId??""}`;
    if (run.accountId !== accountId) throw new Error("The signed-in account changed; select Students again.");
    if(studentBulkLock.current)throw new Error("Student changes are already processing.");
    studentBulkLock.current=true;
    let foregroundFinished=false;
    let lastConfirmedCount=0;
    setStudentBulkBusy(true);
    ++dataVersion.current;
    try {
      let authorityAdvanced=false;
      const request=studentBulkAuthorityRequest(api,()=>studentAuthorityVersion.current);
      const outcome = await runStudentBulk(request, run, { storage: localStorage, ...options, background:true, active:()=>hasAuthenticated.current&&run.accountId===studentBulkAccount.current&&studentBulkContext.current===accountContext, onSettled:outcome=>{
        options.onSettled?.(outcome);
        const confirmed=outcome.results.filter(row=>row.status==="SUCCEEDED").length;
        if(foregroundFinished&&confirmed>lastConfirmedCount&&hasAuthenticated.current&&studentBulkContext.current===accountContext)void load(++dataVersion.current);
        lastConfirmedCount=confirmed;
      }, onConfirmed: (result, payload) => {
        if (!hasAuthenticated.current || run.accountId !== studentBulkAccount.current || studentBulkContext.current!==accountContext) return;
        if(result._studentAuthorityVersion!==studentAuthorityVersion.current){authorityAdvanced=true;return;}
        ++dataVersion.current;
        setData(current => current && String(current.user.id) === accountId ? applyStudentBatch(current, result, payload) : current);
        const ids = new Set(result.studentIds as string[]);
        setSelectedClass(current=>{
          if(!current)return current;
          const roster=(data?.classStudents??[]).filter(row=>String(row.class_id)===String(current.id)&&row.enrolment_status==="ACTIVE"&&row.student_status==="ACTIVE");
          const matching=roster.filter(row=>ids.has(String(row.student_id))).length;
          const delta=run.mode==="enrol"?(String(current.id)===run.classId?ids.size-matching:0):run.mode==="remove"&&String(current.id)!==run.classId?0:-matching;
          const count=Math.max(0,Number(current.student_count??roster.length)+delta);
          return {...current,student_count:count,active_enrolment_count:count};
        });
        if (run.mode === "permanent") {
          setSelectedStudent(current => ids.has(String(current?.id)) ? null : current);
          setEditStudent(current => ids.has(String(current?.id)) ? null : current);
        }
        const patch = (current: Record<string,unknown> | null) => current && Array.isArray(current.roster) && (run.mode === "permanent" || (run.mode === "archive" && current.status === "OPEN") || (run.mode === "remove" && String(current.class_id) === run.classId && current.status === "OPEN")) ? {...current,...(result.sessionCounts as Record<string,unknown>[]|undefined)?.find(row=>String(row.id)===String(current.id)),roster:current.roster.filter((row:Record<string,unknown>)=>!ids.has(String(row.student_id??row.id)))} : current;
        setActiveSession(patch);setHistorySession(patch);
        try { localStorage.setItem(APP_MUTATION_SIGNAL, `${Date.now()}:bulk_students`); } catch { /* committed state remains authoritative */ }
        options.onConfirmed?.(result,payload);
      }});
      if(outcome.complete)showNotice(outcome.run.batches.some(batch=>batch.state==="superseded")?"Previous verification was superseded by a newer completed Permanent Remove; the original outcome remains unconfirmed.":authorityAdvanced||outcome.results.some(row=>row.reason)?"The operation was confirmed. Newer Student changes were preserved.":`${outcome.results.length} Student${outcome.results.length===1?"":"s"} ${run.mode==="enrol"?"enrolled":run.mode==="remove"?"removed from Class":run.mode==="archive"?"archived":"permanently removed"}.`);
      return outcome;
    } finally {
      foregroundFinished=true;
      studentBulkLock.current=false;
      setStudentBulkBusy(false);
      // One background reconciliation after the run, not one full GET per batch.
      const version = ++dataVersion.current;
      void load(version).then(ok=>{if(ok===false)showNotice("The latest Student list could not be refreshed. Confirmed items remain saved; use Refresh.","error");});
    }
  };
  useEffect(()=>{
    if(!user||!["MAIN_ADMIN","TEACHER"].includes(user.role))return;
    let cancelled=false;
    let timer:ReturnType<typeof setTimeout>;
    const resume=async()=>{
      if(cancelled)return;
      try{
        const saved=[...savedPermanentRemovalRuns(localStorage,String(user.id)),...savedPermanentRemovalRuns(sessionStorage,String(user.id))];
        if(studentBulkLock.current){timer=setTimeout(resume,2000);return;}
        const seen=new Set<string>();
        for(const run of saved){
          const identity=run.batches.map(batch=>batch.operationId).join(':');
          if(cancelled||seen.has(identity)||studentBulkVerificationBlocked(run)||!run.batches.some(batch=>['pending','running','unconfirmed'].includes(batch.state)))continue;
          seen.add(identity);run.journalHistory=true;await handleStudentBulk(run,{checkOnly:true,onProgress:()=>{}});
        }
      }catch(error){
        if(!cancelled&&!(error&&typeof error==="object"&&"superseded" in error))timer=setTimeout(resume,2000);
      }
    };
    // Rehydrate on authenticated app startup, including Dashboard/Reports.
    // The list has its own foreground recovery; this waits for its lock.
    timer=setTimeout(resume,100);
    return()=>{cancelled=true;clearTimeout(timer);};
    // Startup is keyed by authenticated identity/context, not render callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[user?.id,user?.role,user?.teacherId]);
  async function post(payload: Record<string, unknown>, refresh = true, onStage?: (stage: string) => void) {
    if(payload.action==='permanent_delete_student'||(payload.action==='bulk_permanent_remove_students'&&!payload.checkOnly)){
      assertStudentRemovalUnreserved(localStorage,String(studentBulkAccount.current),payload.action==='permanent_delete_student'?[String(payload.studentId)]:(payload.studentIds as string[]));
    }
    ++dataVersion.current;
    const clientStartedAt = performance.now();
    const requestStartedAt = performance.now();
    if (["add_class", "edit_class"].includes(String(payload.action))) onStage?.(payload.action === "edit_class" ? "Saving Class and Weekly Slots…" : "Saving Class and reconciling required Zoom changes…");
    const classLifecycle = ["remove_class", "restore_class", "permanent_delete_class"].includes(String(payload.action));
    const request = classLifecycle
      ? resolveClassLifecycle(api, payload, {accountId:user?.id ?? "", storage: typeof sessionStorage === "undefined" ? undefined : sessionStorage})
      : payload.action === "bulk_permanent_remove_students"
      ? resolveStudentRemoval(api, payload, { checkOnly: Boolean(payload.checkOnly) })
      : api("/api/app", {
      method: "POST",
      body: JSON.stringify(payload),
      // Class writes are mutation-idempotent. Do not abort a request after the
      // database may have committed and falsely present the save as uncommitted.
    });
    let result = await request;
    if (payload.action === "resend_activation_email" && result.emailAccepted !== true) throw new Error(String(result.emailError ?? "Email delivery is unconfirmed. Check the provider before retrying."));
    const serverResponseAt = performance.now();
    if (payload.action === "edit_class" && result.classSaved === true) {
      showNotice(classSaveNotice(result));
      onStage?.(classSaveNotice(result));
      result = await completeSavedClassZoomSync(result, (syncPayload: Record<string, unknown>) => api("/api/app", { method: "POST", body: JSON.stringify(syncPayload) }));
    }

    // A GET started while this write was in flight may still contain OPEN.
    const schedulingActions = new Set(["add_class", "edit_class", "schedule_lesson", "edit_scheduled_lesson", "reschedule_replacement", "cancel_lesson", "restore_lesson", "remove_class", "restore_class", "permanent_delete_class", "retry_zoom_class_setup", "reconcile_zoom_class_provider", "retry_calendar_sync"]);
    const version = ++dataVersion.current;
    if (classLifecycle || schedulingActions.has(String(payload.action)) || ["bulk_students", "bulk_permanent_remove_students"].includes(String(payload.action))) {
      try { localStorage.setItem(APP_MUTATION_SIGNAL, `${Date.now()}:${String(payload.action ?? "mutation")}`); } catch { /* storage failure must not hide a committed mutation */ }
    } else localStorage.setItem(APP_MUTATION_SIGNAL, `${Date.now()}:${String(payload.action ?? "mutation")}`);
    if (classLifecycle) {
      setData((current) => current ? applyClassLifecycle(current, result, String(payload.action)) : current);
      setSelectedClass((current) => String(current?.id) === String(payload.classId) ? payload.action === "permanent_delete_class" ? null : {...current,status:payload.action === "restore_class" ? "ACTIVE" : "ARCHIVED"} : current);
      if (payload.action === "permanent_delete_class") {
        setSelectedStudent((current) => current ? {...current,...(result.studentMemberships as Record<string,unknown>[] | undefined)?.find(row => String(row.id) === String(current.id))} : current);
        setEditClass((current) => String(current?.id) === String(payload.classId) ? null : current);
        setScheduleLessonTarget((current) => String(current?.classRow.id) === String(payload.classId) ? null : current);
        setActiveSession((current) => String(current?.class_id) === String(payload.classId) ? null : current);
      }
      setClassCleanupWarning(result.calendarCleanupWarning ? String(result.calendarCleanupWarning) : "");
    }
    if (result.teacherPermanentlyDeleted) {
      setData((current) => current ? applyTeacherPermanentRemoval(current, result) : current);
      setSelectedTeacher((current) => String(current?.id ?? "") === String(result.teacherId) ? null : current);
      setEditTeacher((current) => String(current?.id ?? "") === String(result.teacherId) ? null : current);
      setActiveSession((current) => (result.removedSessionIds as string[] | undefined)?.includes(String(current?.id)) ? null : current);
    }
    if (payload.action === "cancel_lesson" || payload.action === "restore_lesson") setData((current) => current ? applyLessonCancellation(current, result) : current);
    const copiedLink = result.activationUrl ?? result.passwordResetUrl;
    const lifecycleNotice = ["restore_class","cancel_lesson","retry_calendar_sync"].includes(String(payload.action)) ? calendarLifecycleNotice(payload.action, result) : null;
    const calendarSummary = result.calendarSync && typeof result.calendarSync === "object" ? result.calendarSync as Record<string, unknown> : null;
    if (payload.action === "edit_class" && result.classSaved === true) showNotice(classSaveNotice(result), result.zoomSync === "FAILED" ? "error" : "success");
    else if (result.zoomOriginalNotice) showNotice(String(result.zoomOriginalNotice));
    else if (result.refreshWarning) showNotice(String(result.refreshWarning), "error");
    else if (result.zoomCancellationWarning) showNotice([result.zoomCancellationWarning,result.calendarCleanupWarning].filter(Boolean).join(" "),result.calendarCleanupWarning?"error":"success");
    else if (result.originalRestoreStatus === "NOT_RESTORED" && result.originalRestoreWarning) showNotice(String(result.originalRestoreWarning));
    else if (result.originalRestoreWarning) showNotice(String(result.originalRestoreWarning), "error");
    else if (payload.action === "reschedule_replacement") showNotice("Replacement rescheduled.");
    else if (result.originalRestoreStatus === "RESTORED") showNotice("Replacement cancelled. Original Regular restored.");
    else if (lifecycleNotice && !result.zoomCleanupWarning && result.zoomSync !== "FAILED") showNotice(lifecycleNotice, payload.action === "retry_calendar_sync" && ["FAILED","PARTIAL_FAILED"].includes(String(result.calendarSync)) || result.calendarNotConnected || result.calendarCleanupWarning ? "error" : "success");
    else if (result.zoomCleanupWarning) showNotice(String(result.zoomCleanupWarning), "error");
    else if (result.zoomSync === "FAILED" && payload.action === "add_class") showNotice("Class created. Zoom setup failed. Retry from Class details.", "error");
    else if (result.zoomSync === "CREATED" && payload.action === "add_class") showNotice("Class created. Zoom meeting created.");
    else if (result.zoomSync === "FAILED" && payload.action === "edit_class") showNotice("Class saved. Zoom update failed. Retry from Class details.", "error");
    else if (result.zoomSync === "FAILED" && payload.action === "restore_class") showNotice("Class restored. Zoom setup failed; retry from Class details.", "error");
    else if (result.zoomSync === "UPDATED" && payload.action === "retry_zoom_class_setup") showNotice("Zoom meeting updated.");
    else if (result.zoomSync === "CREATED" && payload.action === "retry_zoom_class_setup") showNotice("Zoom meeting created.");
    else if (result.calendarCleanupWarning && !classLifecycle) showNotice(String(result.calendarCleanupWarning), "error");
    else if (payload.action === "restore_class" && result.calendarReconnectRequired) showNotice("Class restored. Reconnect Google Calendar to restore Calendar events.", "error");
    else if (payload.action === "restore_class") showNotice("Class restored.");
    else if (calendarSummary && Number(calendarSummary.failed ?? 0) > 0) showNotice("Class saved.");
    else if (calendarSummary && Number(calendarSummary.synced ?? 0) > 0) showNotice("Class saved. Google Calendar synced.");
    else if (result.calendarReconnectRequired) showNotice("Lesson saved, but Google Calendar permission is missing. Reconnect Google Calendar in Settings.", "error");
    else if (result.calendarSync === "SYNCED") showNotice("Google Calendar synced");
    else if (payload.action === "add_teacher" && result.emailAccepted !== true) showNotice(`Teacher created. ${String(result.emailError ?? "Email sending failed.")} Use Resend Email for this Teacher; do not create another account.`, "error");
    else if (payload.action === "resend_activation_email") showNotice("Email accepted by the provider. Inbox delivery is not yet verified.");
    else if (result.emailAccepted === true) showNotice("Teacher created. Email accepted by the provider; inbox delivery is not yet verified.");
    else if (payload.action === "restore_teacher") showNotice(result.teacherStatus === "ACTIVE" ? "Teacher restored. Existing login and password retained." : "Teacher restored. Use Resend Email to send an activation invitation.");
    else if (copiedLink) {
      await navigator.clipboard.writeText(copiedLink);
      if (result.passwordResetUrl) showNotice("Teacher password reset link copied.");
      else
      showNotice(result.restored ? "Teacher restored. New activation link copied." : result.activationRecovered ? "New activation link copied." : "Teacher created. Activation link copied.");
    } else if (result.removed) showNotice("Class archived. Attendance History and Reports were preserved.");
    else if (result.teacherRemoved) showNotice("Teacher removed. Historical Attendance was preserved.");
    else if (result.permanentlyDeleted) showNotice("Class was permanently deleted.");
    else if (result.studentPermanentlyDeleted) showNotice("Student was permanently deleted.");
    else if (Array.isArray(result.restoredStudentIds) && result.restoredStudentIds.length) showNotice("The original removal completed. Some Students are present again after recovery; no new deletion was sent. Refreshing current data.");
    else if (result.studentsPermanentlyRemoved) showNotice(`${(result.studentIds as unknown[]).length} Student${(result.studentIds as unknown[]).length === 1 ? "" : "s"} permanently removed.`);
    else if (result.teacherPermanentlyDeleted) showNotice("Teacher permanently removed. Their Attendance history and Lesson Notes were deleted; shared Class and Student data were retained.");
    else if (Number(result.voidedSessions ?? 0)) showNotice(`${Number(result.voidedSessions)} empty Attendance Session${Number(result.voidedSessions) === 1 ? " was" : "s were"} voided. You can retry the Class action now.`);
    else if (result.existing) showNotice("Existing Attendance Session opened. No duplicate was created.");
    else showNotice("Saved successfully.");
    if (result.roster && payload.classId && payload.action !== "start_session") applyAuthoritativeRoster(String(payload.classId), result.roster as Record<string, unknown>[]);
    if (Array.isArray(result.studentMemberships)) {
      const memberships = result.studentMemberships as Record<string, unknown>[];
      const patch = (student: Record<string, unknown>) => {
        const confirmed = memberships.find((row) => String(row.id) === String(student.id));
        return confirmed ? { ...student, classes: confirmed.classes, active_enrolment_count: confirmed.active_enrolment_count } : student;
      };
      setData((current) => current ? { ...current, students: current.students.map(patch) } : current);
      setSelectedStudent((current) => current ? patch(current) : current);
    }
    if (payload.action === "bulk_students" && result.classId && Array.isArray(result.studentIds)) {
      const classId = String(result.classId);
      const className = String(findClass(classId)?.name ?? "");
      const affected = new Set((result.studentIds as unknown[]).map(String));
      setData((current) => current ? { ...current, students: current.students.map((student) => {
        if (!affected.has(String(student.id))) return student;
        const memberships = String(student.classes ?? "").split(",").map((name) => name.trim()).filter(Boolean).filter((name) => name !== "Not enrolled");
        const next = payload.mode === "enrol" ? [...new Set([...memberships, className].filter(Boolean))] : memberships.filter((name) => name !== className);
        return { ...student, classes: next.join(", ") || null, active_enrolment_count: next.length };
      }) } : current);
    }
    if (result.student) setData((current) => current ? { ...current, students: [result.student as Record<string, unknown>, ...current.students.filter((row) => row.id !== (result.student as Record<string, unknown>).id)], summary: { ...current.summary, students: current.summary.students + 1 } } : current);
    if (result.class && payload.action === "add_class") setData((current) => current ? { ...current, classes: current.classes.some((row) => row.id === (result.class as Record<string, unknown>).id) ? current.classes : [...current.classes, result.class as Record<string, unknown>], upcoming: [...current.upcoming, ...((result.occurrences as Record<string, unknown>[] | undefined) ?? [])], attendanceLessons: [...current.attendanceLessons, ...((result.attendanceLessons as Record<string, unknown>[] | undefined) ?? [])], summary: { ...current.summary, classes: current.classes.some((row) => row.id === (result.class as Record<string, unknown>).id) ? current.summary.classes : current.summary.classes + 1 } } : current);
    if (result.class && payload.action === "edit_class") setData((current) => current ? { ...current, classes: current.classes.map((row) => row.id === (result.class as Record<string, unknown>).id ? result.class as Record<string, unknown> : row) } : current);
    if (result.retried && payload.action === "add_class") void load(version);
    if (result.session && !["close_session", "edit_closed_attendance"].includes(String(payload.action))) setData((current) => {
      if (!current) return current;
      const session = result.session as Record<string, unknown>;
      const claimed = result.claimedOccurrence as Record<string, unknown> | undefined;
      return { ...current,
        sessions: [session, ...current.sessions.filter((row) => row.id !== session.id)],
        attendanceLessons: current.attendanceLessons.map((row) => String(row.occurrence_id ?? "") === String(session.lesson_instance_id ?? "") ? { ...row, ...(claimed ? { teacher_id: claimed.teacher_id } : {}), attendance_state: session.status === "CLOSED" ? "CLOSED" : "OPEN", session_id: session.id, session } : row),
      };
    });
    if (result.claimedOccurrence) {
      const refreshStartedAt = performance.now();
      void load(version).then((refreshed) => console.info("brightpath_mutation_refresh_timing", { operation: payload.action, refresh_ms: Math.round(performance.now() - refreshStartedAt), refresh_succeeded: Boolean(refreshed) }));
    }
    if ((payload.action === "archive_student" || payload.action === "bulk_students") && result.status === "ARCHIVED") {
      const ids = new Set(((result.studentIds as string[] | undefined) ?? [String(result.studentId)]));
      setSelectedClass((current) => current ? { ...current, student_count: (data?.classStudents ?? []).filter(row => String(row.class_id) === String(current.id) && !ids.has(String(row.student_id))).length } : current);
      setData((current) => {
        if (!current) return current;
        const rosters = current.classStudents.filter(row => !ids.has(String(row.student_id)));
        const affected = new Set(current.classStudents.filter(row => ids.has(String(row.student_id))).map(row => String(row.class_id)));
        const patchClass = (row: Record<string, unknown>) => affected.has(String(row.id)) ? { ...row, student_count: rosters.filter(student => String(student.class_id) === String(row.id)).length, active_enrolment_count: rosters.filter(student => String(student.class_id) === String(row.id)).length } : row;
        return { ...current, classStudents: rosters, classes: current.classes.map(patchClass), removedClasses: current.removedClasses.map(patchClass), students: current.students.map(row => ids.has(String(row.id)) ? { ...row, status: "ARCHIVED", classes: null, active_enrolment_count: 0 } : row), summary: { ...current.summary, students: Math.max(0, current.summary.students - current.students.filter(row => ids.has(String(row.id)) && row.status === "ACTIVE").length) } };
      });
    }
    if (payload.action === "bulk_permanent_remove_students" && Array.isArray(result.studentIds)) {
      setData((current) => current ? applyStudentBulkRemoval(current, result) : current);
      const removed = new Set((result.studentIds as string[]).map(String));
      const counts = result.sessionCounts as Record<string, unknown>[];
      const patchSession = (current: Record<string, unknown> | null) => current ? { ...current, ...counts.find(row => String(row.id) === String(current.id)), ...(Array.isArray(current.roster) ? { roster: current.roster.filter((row: Record<string, unknown>) => !removed.has(String(row.student_id ?? row.id))) } : {}) } : current;
      setActiveSession(patchSession);
      setHistorySession(patchSession);
      setSelectedStudent((current) => removed.has(String(current?.id ?? "")) ? null : current);
      setEditStudent((current) => removed.has(String(current?.id ?? "")) ? null : current);
      setSelectedStudentIds((current) => current.filter(id => !removed.has(id)));
      setSelectedClass((current) => current && (result.affectedClassIds as string[]).includes(String(current.id)) ? { ...current, student_count: (result.rosters as Record<string, unknown>[]).filter(row => String(row.class_id) === String(current.id)).length, active_enrolment_count: (result.rosters as Record<string, unknown>[]).filter(row => String(row.class_id) === String(current.id)).length } : current);
    }
    if (payload.action === "archive_student" && result.status === "ACTIVE") setData((current) => current ? { ...current, students: current.students.map((row) => String(row.id) === String(result.studentId) ? { ...row, status: "ACTIVE" } : row), summary: { ...current.summary, students: current.summary.students + 1 } } : current);
    if (payload.action === "edit_student") setData((current) => current ? { ...current, students: current.students.map((row) => String(row.id) === String(payload.studentId) ? { ...row, english_full_name: payload.englishFullName, preferred_name: payload.preferredName, phone: payload.phone, ...(Object.hasOwn(payload,'guardianName')?{guardian_name: payload.guardianName}:{}), ...(Object.hasOwn(payload,'guardianContact')?{guardian_contact: payload.guardianContact}:{}), ...(Object.hasOwn(payload,'fatherPhone')?{father_phone:payload.fatherPhone}:{}), ...(Object.hasOwn(payload,'motherPhone')?{mother_phone:payload.motherPhone}:{}), school: payload.school, level: payload.level, notes: payload.notes, status: payload.status ?? row.status, ...((result.student as Record<string,unknown>)??{}) } : row) } : current);
    const targetedActions = new Set(["add_student", "edit_student", "archive_student", "bulk_students", "bulk_permanent_remove_students", "add_class", "edit_class", "enrol_student", "remove_enrolment", "start_session", "set_attendance", "save_lesson_note"]);
    if (["bulk_students", "bulk_permanent_remove_students"].includes(String(payload.action))) {
      const refreshStartedAt = performance.now();
      void load(version).then((refreshed) => {
        console.info("brightpath_student_bulk_client_timing", { operation: payload.action, request_ms: Math.round(serverResponseAt - requestStartedAt), refresh_ms: Math.round(performance.now() - refreshStartedAt), refresh_succeeded: Boolean(refreshed) });
        if (refreshed === false) showNotice("Student changes were saved. Latest data could not be refreshed; use Refresh to reconcile the page.", "error");
      });
    }
    if (["close_session", "edit_closed_attendance"].includes(String(payload.action)) && result.session) {
      setData((current) => current ? applyAttendanceFinalization(current, result) : current);
      if (refresh) void load(version).then((refreshed) => {
        if (refreshed === false) showNotice("Attendance saved. Latest data could not be refreshed yet. Retry Refresh when convenient.", "error");
      });
    } else if (refresh && classLifecycle) {
      // The dialog resolves from the committed result, independently of this GET.
      void load(version).then((refreshed) => {
        if (refreshed === false) showNotice("Class change saved. Latest data could not be refreshed; use Refresh.", "error");
      });
    } else if (refresh && (payload.action === "cancel_lesson" || payload.action === "restore_lesson")) {
      const refreshStartedAt = performance.now();
      void load(version).then((refreshed) => {
        console.info("brightpath_cancel_lesson_client_timing", { request_ms: Math.round(serverResponseAt - requestStartedAt), refresh_ms: Math.round(performance.now() - refreshStartedAt), total_to_refresh_ms: Math.round(performance.now() - clientStartedAt), refresh_succeeded: Boolean(refreshed) });
        if (!refreshed) showNotice("Lesson change saved. Latest data could not be refreshed yet.", "error");
      });
    } else if (refresh && (schedulingActions.has(String(payload.action)) || !targetedActions.has(String(payload.action)))) {
      if (["add_class", "edit_class"].includes(String(payload.action))) onStage?.("Refreshing saved Class and timetable data…");
      const refreshStartedAt = performance.now();
      const refreshed = await load(version);
      const refreshCompletedAt = performance.now();
      if (refreshed && payload.action === "edit_class" && result.classSaved === true) {
        result = reconcileSavedClassRefresh(result, refreshed.classes.find((row) => String(row.id) === String(payload.classId)));
        showNotice(classSaveNotice(result), result.zoomSync === "FAILED" ? "error" : "success");
      }

      if (["add_class", "edit_class"].includes(String(payload.action))) console.info("brightpath_class_mutation_client_stages", { operation: payload.action, server_request_ms: Math.round(serverResponseAt - requestStartedAt), client_processing_ms: Math.round(refreshStartedAt - serverResponseAt), authoritative_refresh_ms: Math.round(refreshCompletedAt - refreshStartedAt), total_ms: Math.round(refreshCompletedAt - clientStartedAt), refresh_succeeded: Boolean(refreshed) });
      if (!refreshed) showNotice(`${payload.action === "edit_class" ? classSaveNotice(result) : "Saved."} Latest data could not be refreshed yet. Retry Refresh when convenient.`, "error");
    }
    if (["enrol_student", "start_session", "set_attendance"].includes(String(payload.action))) console.info("brightpath_mutation_client_stages", { operation: payload.action, attendance_mode: payload.attendanceMode ?? null, server_request_ms: Math.round(serverResponseAt - requestStartedAt), client_processing_ms: Math.round(performance.now() - serverResponseAt), authoritative_refresh_ms: null, refresh_mode: result.claimedOccurrence ? "background_claim_refresh" : "mutation_response", total_ms: Math.round(performance.now() - clientStartedAt) });
    return result as Record<string, unknown>;
  }
  // Main Admin Remove / Restore of finalized Attendance. post() reloads Dashboard, History, Reports and Class Detail.
  async function changeAttendance(action: "remove_attendance" | "restore_attendance", ids: string[]) {
    const removing = action === "remove_attendance";
    try {
      const result = await post({ action, sessionIds: ids });
      const done = Array.isArray(result.done) ? result.done.length : 0;
      const failed = Array.isArray(result.failed) ? result.failed as Record<string, unknown>[] : [];
      if (failed.length) showNotice(`${done} ${removing ? "removed" : "restored"}. ${failed.length} not changed: ${String(failed[0].error ?? "")}`, "error");
      else showNotice(`${done} Attendance ${done === 1 ? "record" : "records"} ${removing ? "removed" : "restored"}.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : `Unable to ${removing ? "remove" : "restore"} Attendance.`, "error");
    }
  }
  async function openReportLesson(lesson: Record<string, unknown>) {
    const state = String(lesson.attendance_state);
    if (state === "CLOSED") {
      const finalized = data?.history.find((row) => String(row.id) === String(lesson.session_id));
      if (finalized) setHistorySession(finalized);
      else { showNotice("This attendance has already been completed. Refreshing the report.", "error"); await load(); }
      return;
    }
    if (state === "OPEN") {
      const session = lesson.session as Record<string, unknown> | undefined;
      if (session?.id) setActiveSession(session);
      else { showNotice("This attendance session changed. Refreshing the report.", "error"); await load(); }
      return;
    }
    if (!["AVAILABLE", "NOT_RECORDED"].includes(state)) {
      showNotice(state === "UPCOMING" ? "Attendance can be started during the effective lesson time, or completed manually after it ends." : "Attendance is unavailable for this lesson state. Refresh and check the exact occurrence.", "error");
      return;
    }
    const timing = malaysiaLessonTiming(String(lesson.lesson_date), String(lesson.start_time), String(lesson.end_time));
    const attendanceMode = timing.active ? "QR" : timing.ended ? "MANUAL" : null;
    if (!attendanceMode) { showNotice("This lesson has not started. Attendance opens during the effective lesson time.", "error"); return; }
    try {
      const result = await post({ action: "start_session", attendanceMode, classId: lesson.class_id, lessonDate: lesson.lesson_date, occurrenceId: lesson.occurrence_id ?? "" }, false);
      const session = result.session as Record<string, unknown> | undefined;
      if (session?.status === "CLOSED") {
        showNotice("This attendance has already been completed. Refreshing the report.", "error");
        await load();
      } else if (session?.id) setActiveSession(session);
      else showNotice("Attendance could not be opened. Refresh and try again.", "error");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "This lesson is no longer available.", "error");
      await load();
    }
  }
  async function resolveDashboardAttendanceOccurrence(row: Record<string, unknown>) {
    let occurrenceId = row.occurrence_id;
    if (!occurrenceId && row.class_slot_id) {
      if (row.type !== "REGULAR") throw new Error("This exact lesson could not be resolved. Refresh and try again.");
      const resolved = await post({ action: "ensure_regular_occurrence", classId: row.class_id, classSlotId: row.class_slot_id, lessonDate: row.lesson_date }, false);
      occurrenceId = (resolved.occurrence as Record<string, unknown> | undefined)?.id;
      if (!occurrenceId) throw new Error("This exact lesson could not be resolved. Refresh and try again.");
    }
    return occurrenceId ?? "";
  }
  async function openDashboardAttendance(lesson: { key: string; classId: string; date: string; startTime: string; endTime: string }): Promise<boolean> {
    const row = data?.attendanceLessons.find((candidate) => String(candidate.occurrence_key) === lesson.key);
    if (!row) {
      showNotice("This lesson is no longer available. Refreshing the Dashboard.", "error");
      await load();
      return false;
    }
    const state = String((row.session as Record<string,unknown> | undefined)?.status ?? row.attendance_state);
    if (state === "OPEN") {
      const session = row.session as Record<string, unknown> | undefined;
      if (session?.id) { setActiveSession(session); return true; }
      showNotice("This attendance session changed. Refreshing the Dashboard.", "error");
      await load();
      return false;
    }
    if (state === "CLOSED") {
      const finalized = data?.history.find((item) => String(item.id) === String(row.session_id));
      if (finalized) { setHistorySession(finalized); return true; }
      showNotice("This attendance has already been completed. Refreshing the Dashboard.", "error");
      await load();
      return false;
    }
    if (state !== "NOT_RECORDED" && state !== "AVAILABLE") return false;
    const timing = malaysiaLessonTiming(String(row.lesson_date), String(row.start_time), String(row.end_time));
    const attendanceMode = qrWindow(row).active ? "QR" : timing.ended && state === "NOT_RECORDED" ? "MANUAL" : null;
    if (!attendanceMode || dashboardAttendanceLock.current) return false;
    dashboardAttendanceLock.current = lesson.key;
    setDashboardBusy(lesson.key);
    try {
      const occurrenceId = await resolveDashboardAttendanceOccurrence(row);
      const result = await post({ action: "start_session", attendanceMode, classId: row.class_id, lessonDate: row.lesson_date, occurrenceId }, false);
      const session = result.session as Record<string, unknown> | undefined;
      if (session?.status === "CLOSED") {
        const finalized = data?.history.find((item) => String(item.id) === String(session.id));
        if (finalized) { setHistorySession(finalized); return true; }
        await load();
        return false;
      }
      if (session?.id) { setActiveSession(session); return true; }
      showNotice("Attendance could not be opened. Refreshing the Dashboard.", "error");
      await load();
      return false;
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "This lesson is no longer available.", "error");
      await load();
      return false;
    } finally {
      dashboardAttendanceLock.current = "";
      setDashboardBusy("");
    }
  }
  async function removeTeacher(teacher: Record<string, unknown>) {
    await post({
      action: "remove_teacher",
      teacherId: teacher.id,
      confirmed: true,
    });
  }
  async function copyActivationLink(teacher: Record<string, unknown>) {
    setActivationLinkBusy(String(teacher.id));
    try {
      await post({ action: "copy_activation_link", teacherId: teacher.id });
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to create an activation link.", "error");
    } finally {
      setActivationLinkBusy("");
    }
  }
  async function resendActivationEmail(teacher: Record<string, unknown>) {
    if (teacherEmailLock.current) return;
    teacherEmailLock.current = true;
    setActivationLinkBusy(String(teacher.id));
    try {
      await post({ action: "resend_activation_email", teacherId: teacher.id }, false);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to send the Teacher email.", "error");
    } finally {
      teacherEmailLock.current = false;
      setActivationLinkBusy("");
    }
  }
  async function resetTeacherPassword(teacher: Record<string, unknown>) {
    setPasswordResetBusy(String(teacher.id));
    try {
      await post({ action: "reset_teacher_password", teacherId: teacher.id });
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to create a password reset link.", "error");
    } finally {
      setPasswordResetBusy("");
    }
  }
  async function restoreTeacher(teacher: Record<string, unknown>) {
    await post({ action: "restore_teacher", teacherId: teacher.id });
    setSelectedTeacher(null);
    setTeacherFilter("active");
  }
  async function logout() {
    // Fence pending reads before revoking the cookie, including peer refreshes.
    ++dataVersion.current;
    setUser(null);
    setData(null);
    setLoading(true);
    setBootstrapUnavailable(false);
    try {
      await api("/api/auth/logout", { method: "POST", body: "{}" });
      setSignInError("");
    } catch {
      setBootstrapUnavailable(true);
    } finally {
      setLoading(false);
    }
  }
  async function enterTeacherView(teacher: Record<string, unknown>) {
    await api("/api/auth/teacher-view", { method: "POST", body: JSON.stringify({ teacherId: teacher.id }) });
    setSelectedTeacher(null); setView("dashboard"); setData(null); setUser(null); setLoading(true); await load(++dataVersion.current);
  }
  async function returnToMainAdmin() {
    await api("/api/auth/teacher-view", { method: "DELETE", body: "{}" });
    setView("dashboard"); setData(null); setUser(null); setLoading(true); await load(++dataVersion.current);
  }
  const pendingAccess = <div className="min-h-screen bg-background"><ApplicationSidebar items={[]} active="" mobileNav={mobileNav} onNavigate={()=>{}} onLogout={()=>{}}/><main className="md:pl-64"><header className="flex min-h-18 items-center gap-3 border-b bg-white px-5 py-3"><Button size="icon" variant="ghost" className="md:hidden" aria-label="Open navigation" onClick={()=>setMobileNav(!mobileNav)}><Menu/></Button><h1 className="font-semibold">{reportPage?'Reports':'BrightPath'}</h1></header><div role="status" className="flex items-center gap-2 p-5 text-sm text-slate-500"><LoaderCircle className="size-4 animate-spin"/>Checking your session…</div></main></div>;
  if (loading && (!user || !data)) return pendingAccess;
  if (bootstrapUnavailable && !data)
    return (
      <main className="grid min-h-screen place-items-center bg-[#f4f8fb] p-6">
        <section className="max-w-md rounded-2xl border border-amber-200 bg-white p-6 text-center shadow-sm" role="alert">
          <AlertCircle className="mx-auto size-8 text-amber-600" />
          <h1 className="mt-3 text-lg font-semibold">BrightPath is temporarily unavailable</h1>
          <p className="mt-2 text-sm text-slate-600">Your signed-in session has been preserved. Please retry when the connection is available.</p>
          <Button className="mt-5" onClick={() => { setLoading(true); void load(); }}>Retry</Button>
        </section>
      </main>
    );
  // `user` is the authenticated bootstrap identity.  A partially hydrated data
  // payload must never be allowed into role-aware children (RecordDialog is
  // mounted from the same page as Zoom Schedule and reads data.user.role).
  if (user && data && !data.user) return pendingAccess;
  if (!user || !data)
    return (
      <Login
        initialError={signInError}
        onLogin={(value) => {
          hasAuthenticated.current = true;
          setSignInError("");
          setUser(value);
          setLoading(true);
          void load(++dataVersion.current);
        }}
      />
    );
  if (qrDownloadClassId && String(selectedClass?.id) === qrDownloadClassId)
    return <QrDownloadView
      onBack={() => window.history.back()}
      onContinue={continueFromQrDownload}
      onChanged={() => { if (!qrDownloadOpen.current) void refreshReturnedClass(qrDownloadClassId); }}
    />;
  const nav: { id: View; icon: typeof Users; admin?: boolean }[] = [
    { id: "dashboard", icon: LayoutDashboard },
    { id: "timetable", icon: CalendarDays },
    { id: "zoom", icon: Video },
    { id: "students", icon: Users },
    { id: "teachers", icon: UserRoundPlus, admin: true },
    { id: "classes", icon: BookOpen },
    { id: "attendance", icon: QrCode },
    { id: "history", icon: History },
    { id: "reports", icon: BarChart3 },
    { id: "recovery", icon: RotateCcw, admin: true },
    { id: "settings", icon: Settings },
  ];
  const visible = nav.filter((item) => (!item.admin || user.role === "MAIN_ADMIN") && (item.id !== "zoom" || user.role === "MAIN_ADMIN" || user.zoomSchedulingEnabled));
  // Permanent Delete remains available through setDeleteStudentTarget(s) semantics on each eligible row.
  const activeStudents = data.students.filter((s) => s.status !== "ARCHIVED");
  const archivedStudents = data.students.filter((s) => s.status === "ARCHIVED");
  const matchesStudentSearch = (s:Record<string,unknown>) => [s.english_full_name,s.preferred_name,s.school].some(value=>String(value??"").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const filteredStudents = activeStudents.filter(matchesStudentSearch);
  const actions = (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => setDialog("student")}>
        <UserRoundPlus /> Add Student
      </Button>
      <Button variant="outline" onClick={() => setDialog("class")}>
        <BookPlus /> Add Class
      </Button>
      {user.role === "MAIN_ADMIN" && (
        <><Button variant="outline" onClick={() => setDialog("teacher")}><UserRoundPlus /> Add Teacher</Button><Button variant="outline" onClick={() => setDialog("enrol")}><Users /> Enrol Student</Button></>
      )}
      {view === "attendance" && <Button onClick={() => setDialog("session")} className="bg-[#0e3a5a] hover:bg-[#0a304b]"><QrCode /> Start QR</Button>}
    </div>
  );
  const liveSessions = data.sessions.filter((row) => row.display_status === "OPEN");
  const attendanceCards: Record<string, unknown>[] = [
    ...data.sessions,
    ...data.history.filter(effectiveAttendanceLesson).slice(0, 10).map<Record<string, unknown>>((row) => ({
      ...row,
      display_status: "CLOSED",
    })),
  ];
  const visibleHistory = data.history.filter((row) => effectiveAttendanceLesson(row) && (!historyClassFilter || String(row.class_id) === historyClassFilter)
    && (historyTeacherFilter === "all" || String(row.teacher_id) === historyTeacherFilter)
    && (!historyStartDate || String(row.lesson_date) >= historyStartDate)
    && (!historyEndDate || String(row.lesson_date) <= historyEndDate)
    && (!historySearch || `${String(row.class_name)} ${String(row.lesson_note ?? "")}`.toLowerCase().includes(historySearch.toLowerCase())));
  // Removed Attendance (Main Admin only) follows the same Class, date and search filters.
  const visibleRemovedAttendance = (data.removedAttendance ?? []).filter((row) => (!historyClassFilter || String(row.class_id) === historyClassFilter)
    && (!historyStartDate || String(row.lesson_date) >= historyStartDate)
    && (!historyEndDate || String(row.lesson_date) <= historyEndDate)
    && (!historySearch || String(row.class_name ?? "").toLowerCase().includes(historySearch.toLowerCase())));
  const allClassesForHistory = [...data.classes, ...data.removedClasses];
  const dashboardWeek = { start: dashboardWeekStart, end: addIsoDays(dashboardWeekStart, 6) };
  const dashboardOccurrenceMap = new Map<string, Record<string, unknown>>();
  data.upcoming.forEach((row) => {
    const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
    dashboardOccurrenceMap.set(String(row.occurrence_key), { ...row, attendance_state: ["CANCELLED", "REPLACED"].includes(occurrenceStatus) ? occurrenceStatus : "UPCOMING" });
  });
  data.attendanceLessons.forEach((row) => dashboardOccurrenceMap.set(String(row.occurrence_key), row));
  function dashboardLessonAccess(row: Record<string, unknown>) {
    const classRow = data!.classes.find((candidate) => String(candidate.id) === String(row.class_id)) ?? { id: row.class_id };
    const slot = data!.weeklySlots.find((candidate) => String(candidate.id) === String(row.class_slot_id));
    return classDetailLessonAccess(row, user!, classRow, slot, data!.classTeachers);
  }
  const visibleDashboardRows = [...dashboardOccurrenceMap.values()].filter((row) =>
    (row.occurrence_status ?? row.status) !== "CANCELLED" && row.attendance_state !== "CANCELLED"
  );
  const dashboardLessons = visibleDashboardRows
    .filter((row) => dashboardLessonAccess(row).inMyLessons)
    .filter((row) => String(row.lesson_date) >= dashboardWeek.start && String(row.lesson_date) <= dashboardWeek.end)
    .filter((row) => dashboardTeacherId === "all" || String(row.teacher_id) === dashboardTeacherId)
    .map((row): Record<string, unknown> => {
      const classRow = data.classes.find((item) => item.id === row.class_id);
      return { ...row, subject: classRow?.subject, location: classRow?.location, classRow };
    })
    .sort((a, b) => `${a.lesson_date} ${a.start_time}`.localeCompare(`${b.lesson_date} ${b.start_time}`));
  const dashboardLessonGroups = Array.from(new Map(dashboardLessons.map((row) => [String(row.lesson_date), dashboardLessons.filter((item) => item.lesson_date === row.lesson_date)])).entries());
  const current = malaysiaWeek(0);
  const currentWeekLessonCount = visibleDashboardRows.filter((row) => dashboardLessonAccess(row).inMyLessons && !["CANCELLED", "REPLACED"].includes(String(row.attendance_state)) && String(row.lesson_date) >= current.start && String(row.lesson_date) <= current.end).length;
  const dashboardSummary = user.role === "MAIN_ADMIN"
    ? [
        { label: "Active Students", value: data.summary.students, icon: Users },
        { label: "Teachers", value: data.summary.teachers ?? 0, icon: GraduationCap },
        { label: "Active Classes", value: data.summary.classes, icon: BookOpen },
        { label: "Attendance Rate", value: data.summary.attendanceRate === null ? "—" : `${data.summary.attendanceRate}%`, icon: ClipboardCheck },
      ]
    : [
        { label: "Students", value: data.summary.students, icon: Users },
        { label: "My Classes", value: data.summary.classes, icon: GraduationCap },
        { label: "Lessons This Week", value: currentWeekLessonCount, icon: CalendarDays },
        { label: "My Attendance Rate", value: data.summary.attendanceRate === null ? "—" : `${data.summary.attendanceRate}%`, icon: ClipboardCheck },
      ];
  async function startDashboardLesson(row: Record<string, unknown>, mode: "QR" | "MANUAL" = "QR") {
    if (dashboardMutationLock.current) return;
    dashboardMutationLock.current = true;
    setDashboardBusy(String(row.occurrence_key));
    try {
      const occurrenceId = await resolveDashboardAttendanceOccurrence(row);
      const result = await post({ action: "start_session", attendanceMode: mode, classId: row.class_id, lessonDate: row.lesson_date, occurrenceId });
      if (result.session) setActiveSession(result.session as Record<string, unknown>);
      else {
        const token = String(result.qrUrl ?? "").split("token=")[1] ?? "";
        setActiveSession({ ...row, id: result.sessionId, status: "OPEN", display_status: "OPEN", qr_access_code: decodeURIComponent(token), qr_available: mode === "QR" ? 1 : 0, present_count: 0 });
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to start Attendance.", "error");
    } finally {
      setDashboardBusy("");
      dashboardMutationLock.current = false;
    }
  }
  function clearHistoryFilters() {
    setHistoryClassFilter(null);
    setHistoryTeacherFilter("all");
    setHistoryStartDate("");
    setHistoryEndDate("");
  }
  const teacherLabelIndex = buildTeacherLabelColorIndex(data.teachers);
  const teacherColorFor = (teacherId: unknown) => teacherLabelColor(teacherLabelIndex, teacherId);
  const teacherDisplay = buildTeacherDisplay(data, teacherColorFor);
  // Main Admin and Teacher both get the avatar row; a Teacher only receives the roster of their own Classes from the server.
  const classTeacherOptions = classTeacherFilterOptions(data.classes, teacherDisplay.members, user.role === "TEACHER" ? user.teacherId : null);
  // A Teacher who left every Class since it was picked falls back to all Classes.
  const activeClassTeacherFilter = classTeacherOptions.some((option) => option.id === classTeacherFilter) ? classTeacherFilter : "all";
  const shownClasses = activeClassTeacherFilter === "all" ? data.classes : filterClassesByTeacher(data.classes, activeClassTeacherFilter, teacherDisplay.members);
  return (
    <div className="min-h-screen bg-background">
      <AccountThemeSession accountId={user.id} />
      {!user.viewingAsTeacher && <StaffActivityTracker accountId={user.id} />}
      <ForegroundActivityTracker enabled={user.actorRole === "TEACHER" && user.role === "TEACHER"}/>
      <ApplicationSidebar items={visible.map(({id,icon})=>({id,icon,label:user.role === 'TEACHER' && id === 'classes'?'My Classes':user.role === 'TEACHER' && id === 'attendance'?'My Attendance':labels[id]}))} active={view} mobileNav={mobileNav} user={user} onLogout={()=>void logout()} onNavigate={target=>{
        const id=target as View;
        if(reportPage||view==='reports'){setReportResults(false);window.history.replaceState({},'',id==='reports'?'/reports':'/');}
        if (id !== view && typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
        if(id==='history')clearHistoryFilters();
        setHistoryContextClassId(null);setReturnClassId(null);setView(id);setMobileNav(false);
      }}/>
      <main className="md:pl-64">
        {user.viewingAsTeacher && <div role="status" className="sticky top-0 z-40 flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2 text-sm text-amber-950 md:px-8"><strong>Viewing as {user.viewingAsTeacher.name}</strong><Button size="sm" variant="outline" onClick={()=>void returnToMainAdmin()}>Return to Main Admin</Button></div>}
        <header className="sticky top-0 z-30 flex min-h-18 items-center justify-between gap-3 border-b border-slate-200/70 bg-white/85 px-5 py-3 backdrop-blur md:px-8">
          <div className="flex items-center gap-3">
            <Button size="icon" variant="ghost" className="md:hidden" onClick={() => setMobileNav(!mobileNav)}>
              <Menu />
            </Button>
            <div>
              <h1 className="font-semibold">{user.role === "TEACHER" && view === "timetable" ? "My Timetable" : user.role === "MAIN_ADMIN" && view === "timetable" ? "Centre Timetable" : user.role === "TEACHER" && view === "classes" ? "My Classes" : user.role === "TEACHER" && view === "attendance" ? "My Attendance" : labels[view]}</h1>
            </div>
          </div>
          {loading&&<span role="status" className="flex items-center gap-2 text-sm text-slate-500"><LoaderCircle className="size-4 animate-spin"/>Updating…</span>}
          {(view === "dashboard" || (view === "attendance" && user.role === "MAIN_ADMIN")) && actions}
        </header>
        <div className={`mx-auto ${view === "reports" ? "w-full p-3 lg:p-4" : `p-5 md:p-8 ${view === "dashboard" && user.role === "TEACHER" ? "max-w-[1440px]" : "max-w-7xl"}`}`}>
          {(bootstrapUnavailable||sharedSessionsUnavailable)&&data&&<div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">Unable to refresh. Showing the last loaded page.<Button variant="outline" onClick={()=>void load()}>Retry refresh</Button></div>}
          {classCleanupWarning && <div role="status" className="mb-3 flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><span><strong>Calendar warning:</strong> {classCleanupWarning}</span><Button variant="ghost" size="icon" aria-label="Dismiss Calendar warning" onClick={() => setClassCleanupWarning("")}><XCircle /></Button></div>}
          {notice && (
            <div className={`mb-5 flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${noticeKind==="success"?"border-emerald-200 bg-emerald-50 text-emerald-800":"border-rose-200 bg-rose-50 text-rose-800"}`}>
              <span className="flex items-center gap-2">
                {noticeKind==="success"?<CheckCircle2 className="size-4"/>:<AlertCircle className="size-4"/>}
                {notice}
              </span>
              <button onClick={() => setNotice("")}>
                <XCircle className="size-4" />
              </button>
            </div>
          )}
          {view === "settings" && (
            <div className="grid items-stretch gap-6 lg:grid-cols-2">
              <AppearanceSettings />
              {user.role === "TEACHER" && user.teacherId && <QrExpirySettings key={user.teacherId}/>}
              {user.role === "TEACHER" && <section aria-labelledby="google-calendar-heading" className="flex h-full min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <header className="flex items-center justify-between gap-3"><h2 id="google-calendar-heading" className="text-lg font-semibold text-slate-900">Google Calendar</h2>{user.actorRole !== "MAIN_ADMIN" && calendarConnection?.connected && <StatusPill value="CONNECTED" />}</header>
                {user.actorRole === "MAIN_ADMIN" ? (
                  <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    Google Calendar is not available in Enter Teacher View. The Teacher must sign in and connect their own Google account.
                  </div>
                ) : calendarConnection?.connected ? (
                  <div className="flex flex-1 flex-col">
                    <div className="flex-1 space-y-5 py-6">
                    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
                      <dt className="text-slate-500">Google Account</dt><dd className="break-words font-medium text-slate-900">{String(calendarConnection.googleAccountEmail ?? "Not available")}</dd>
                      <dt className="text-slate-500">Calendar</dt><dd className="break-words font-medium text-slate-900">{String(calendarConnection.calendarName ?? calendarConnection.calendarId ?? "Primary calendar")}</dd>
                    </dl>
                    <label className="flex items-center justify-between gap-4 rounded-xl border p-3 text-sm font-medium"><span>Automatically sync new lessons</span><Checkbox checked={Boolean(calendarConnection.calendarSyncDefaultEnabled)} disabled={calendarBusy} onCheckedChange={async(value)=>{const enabled=value===true;setCalendarBusy(true);try{await api("/api/google-calendar",{method:"PATCH",body:JSON.stringify({calendarSyncDefaultEnabled:enabled})});setCalendarConnection((current)=>({...current,calendarSyncDefaultEnabled:enabled}));showNotice("Calendar preference saved.");}catch(error){showNotice(error instanceof Error?error.message:"Unable to save Calendar preference.","error");}finally{setCalendarBusy(false);}}}/></label>
                    {Boolean(calendarConnection.needsReconnect) && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Google access expired. Reconnect to restore access.</div>}
                    </div>
                    <footer className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                    {Boolean(calendarConnection.needsReconnect) && <Button asChild><a href="/api/google-calendar/connect">Reconnect Google Calendar</a></Button>}
                    <Button variant="outline" disabled={calendarBusy} onClick={async()=>{setCalendarBusy(true);try{await api("/api/google-calendar/disconnect",{method:"POST"});setCalendarConnection({connected:false});showNotice("Google Calendar disconnected.");}catch(error){showNotice(error instanceof Error?error.message:"Unable to disconnect Google Calendar.","error");}finally{setCalendarBusy(false);}}}>Disconnect</Button></footer>
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col">
                    <div className="flex-1 py-6"><p className="text-sm text-slate-500">Not connected</p></div><footer className="border-t border-slate-100 pt-4">
                    <Button asChild><a href="/api/google-calendar/connect">Connect Google Calendar</a></Button></footer>
                  </div>
                )}
              </section>}
              {user.role === "TEACHER" && user.teacherId && <TeacherZoomLogins key={user.teacherId}/>}
              {user.role === "MAIN_ADMIN" && user.actorRole === "MAIN_ADMIN" && <AdminZoomLogins/>}
            </div>
          )}
          {view === "timetable" && user.role === "MAIN_ADMIN" && <CentreCalendar teachers={data.teachers} classes={data.classes} upcoming={data.upcoming} attendanceLessons={data.attendanceLessons} weekStart={dashboardWeekStart} setWeekStart={setDashboardWeekStart} openLesson={(lesson) => { const attendanceLesson = data.attendanceLessons.find((row) => String(row.occurrence_key) === lesson.key); if (attendanceLesson) void openReportLesson(attendanceLesson); else { const classRow = findClass(lesson.classId); if (classRow) openClassDetail(classRow); } }} lessonTeachers={teacherDisplay.lesson} teacherColor={teacherColorFor} />}
          {view === "timetable" && user.role !== "MAIN_ADMIN" && <TeacherTimetable role={user.role} effectiveTeacherId={user.role === "TEACHER" ? user.teacherId : timetableTeacherId || null} setTeacherId={setTimetableTeacherId} teachers={data.teachers} classes={data.classes} upcoming={data.upcoming} attendanceLessons={data.attendanceLessons} weekStart={dashboardWeekStart} setWeekStart={setDashboardWeekStart} openLesson={(lesson) => { const attendanceLesson = data.attendanceLessons.find((row) => String(row.occurrence_key) === lesson.key); if (attendanceLesson) void openReportLesson(attendanceLesson); else { const classRow = findClass(lesson.classId); if (classRow) openClassDetail(classRow); } }} lessonTeachers={teacherDisplay.lesson} teacherColor={teacherColorFor} />}
          {view === "zoom" && (user.role === "MAIN_ADMIN" || user.zoomSchedulingEnabled) && <ZoomSchedule currentUser={user} initialContext={zoomContext} clearContext={() => setZoomContext(null)} notify={showNotice} openClassDetail={openZoomClassDetail} createClassFromZoom={reviewZoomClasses} createReplacement={createZoomReplacement} openAttendance={openZoomAttendance} onOccurrenceCancelled={applyZoomCancellation} lessonTeachers={teacherDisplay.lesson} teacherColor={teacherColorFor} />}
          {view === "dashboard" && user.role === "TEACHER" && <TeacherWeeklyBoard teacherId={user.teacherId} lessonSurface={(row) => classToneStyle(teacherDisplay.lesson(row)[0].color)} teachers={data.teachers} classes={data.classes} classStudents={data.classStudents} upcoming={data.upcoming} attendanceLessons={data.attendanceLessons} weekStart={dashboardWeekStart} setWeekStart={setDashboardWeekStart} openClass={openDashboardClass} openLesson={openDashboardAttendance} attendanceBusy={dashboardBusy} />}
          {view === "dashboard" && user.role === "MAIN_ADMIN" && (
            <>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {dashboardSummary.map(({ label, value, icon: Icon }) => (
                  <article key={label} className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
                    <div className="flex items-center justify-between">
                      <div className="rounded-xl bg-sky-50 p-2.5 text-sky-700">
                        <Icon className="size-5" />
                      </div>
                    </div>
                    <div className="mt-5 text-3xl font-semibold">{value}</div>
                    <div className="mt-1 text-sm text-slate-500">{label}</div>
                  </article>
                ))}
              </div>
              {liveSessions.length > 0 && <section className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4"><div className="mb-3 flex items-center justify-between gap-3"><h2 className="flex items-center gap-2 font-semibold text-emerald-950"><QrCode className="size-4"/> Open Attendance</h2><button className="text-sm font-medium text-emerald-800" onClick={()=>setView("attendance")}>View all</button></div><div className="grid gap-2 md:grid-cols-2">{liveSessions.slice(0,4).map((s)=><button key={String(s.id)} onClick={()=>setActiveSession(s)} className="flex items-center justify-between gap-3 rounded-xl bg-white p-3 text-left"><div><p className="font-medium">{String(s.class_name)}</p><p className="mt-1 text-xs text-slate-500">{String(s.start_time)}–{String(s.end_time)}{user.role==="MAIN_ADMIN"&&s.teacher_name?` · ${String(s.teacher_name)}`:""}</p></div><span className="flex items-center gap-1 text-sm font-medium text-emerald-700"><Eye className="size-4"/> Continue Attendance</span></button>)}</div></section>}
              <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(300px,.6fr)]">
                <section className="min-w-0">
                  <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
                    <div><h2 className="flex items-center gap-2 font-semibold"><CalendarDays className="size-4 text-sky-700"/> {user.role==="MAIN_ADMIN"?"All Lessons":"My Lessons"}</h2><p className="mt-1 text-sm text-slate-500">Malaysia time</p></div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="ghost" onClick={()=>{setDashboardWeekStart(weekForDate(getMalaysiaDefaults().date).start);setDashboardTeacherId("all");setWeekPickerOpen(false)}}>Reset</Button>{user.role==="MAIN_ADMIN"&&<Select value={dashboardTeacherId} onValueChange={setDashboardTeacherId}><SelectTrigger className="h-9 w-44 rounded-xl bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="all">All Teachers</SelectItem>{data.teachers.filter((teacher)=>teacher.status!=="DISABLED").map((teacher)=><SelectItem key={String(teacher.id)} value={String(teacher.id)}>{String(teacher.english_name)}</SelectItem>)}</SelectContent></Select>}
                      <Button size="icon" variant="outline" aria-label="Previous Week" title="Previous Week" onClick={()=>setDashboardWeekStart((value)=>addIsoDays(value,-7))}><ChevronLeft/></Button>
                      <button type="button" onClick={()=>setWeekPickerOpen(true)} className="min-w-52 rounded-xl border border-slate-200 bg-white px-3 py-2 text-center text-sm font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-800" aria-label="Select Week"><CalendarDays className="mr-2 inline size-4"/>{formatWeekRange(dashboardWeek.start,dashboardWeek.end)}</button>
                      <Button size="icon" variant="outline" aria-label="Next Week" title="Next Week" onClick={()=>setDashboardWeekStart((value)=>addIsoDays(value,7))}><ChevronRight/></Button>
                    </div>
                  </div>
                  {dashboardLessonGroups.length ? <div className="space-y-5">{dashboardLessonGroups.map(([date,rows])=><div key={date}><h3 className="mb-2 text-sm font-semibold text-slate-600">{formatLessonDate(date)}</h3><div className="space-y-2">{rows.map((row)=>{const { canOperate, canClaim }=dashboardLessonAccess(row);const state=String(row.attendance_state);const status=state==="CLOSED"?"COMPLETED":state==="NOT_RECORDED"?"Attendance Not Recorded":state;const session=row.session as Record<string,unknown>|undefined;const classRow=row.classRow as Record<string,unknown>|undefined;return <article key={String(row.occurrence_key)} style={classToneStyle(teacherDisplay.lesson(row)[0].color)} className={`${state==="UPCOMING" || state==="AVAILABLE" ? "class-tone-card" : ""} rounded-2xl border p-4 shadow-sm ${state==="NOT_RECORDED"?"border-rose-200 bg-white":state==="OPEN"?"border-emerald-200 bg-white":state==="CANCELLED"||state==="REPLACED"?"border-slate-200 bg-slate-50":"border-slate-200 bg-white"}`}><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><button className="text-left font-semibold text-sky-800 hover:underline" onClick={()=>classRow&&openClassDetail(classRow)}>{String(row.class_name)}</button><p className="mt-1 text-sm text-slate-600">{String(row.subject??"No subject")} · {String(row.start_time)}–{String(row.end_time)}</p><div className="mt-2 flex flex-wrap items-center gap-2"><StatusPill value={row.type}/><StatusPill value={status}/>{user.role==="MAIN_ADMIN"&&<span className="text-xs text-slate-500"><TeacherChips members={teacherDisplay.lesson(row)} /></span>}{Boolean(row.location)&&<span className="text-xs text-slate-500">· {String(row.location)}</span>}</div></div><div className="flex shrink-0 flex-wrap gap-2">{!canOperate&&!canClaim?null:state==="NOT_RECORDED"?<Button size="sm" disabled={dashboardBusy===String(row.occurrence_key)} onClick={()=>startDashboardLesson(row,"MANUAL")}><ClipboardCheck/> Manual Attendance</Button>:state==="AVAILABLE"?<Button size="sm" disabled={dashboardBusy===String(row.occurrence_key)} onClick={()=>startDashboardLesson(row)}><QrCode/> Start QR</Button>:state==="OPEN"&&session?<Button size="sm" variant="outline" onClick={()=>{setReturnClassId(null);setActiveSession(session);}}><Eye/> Continue Attendance</Button>:state==="CLOSED"?<Button size="sm" variant="outline" onClick={()=>{setReturnClassId(null);const closed=data.history.find((item)=>item.id===row.session_id||item.id===session?.id);if(closed)setHistorySession(closed);}}><History/> View Attendance</Button>:<Button size="sm" variant="ghost" onClick={()=>classRow&&openClassDetail(classRow)}><BookOpen/> View Class</Button>}</div></div></article>;})}</div></div>)}</div>:<EmptyState icon={CalendarDays} title="No lessons this week" detail="Select another week."/>}
                </section>
                <section>
                  <OnlineUsers key={user.id} />
                  <h2 className="mb-3 flex items-center gap-2 font-semibold"><History className="size-4 text-sky-700"/> Recent Attendance</h2>
                  {data.history.length ? (
                    <div className="rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
                      {data.history.slice(0, 4).map((h) => (
                        <button key={String(h.id)} onClick={()=>setHistorySession(h)} className="block w-full border-b border-slate-100 p-3 text-left last:border-0 hover:bg-slate-50">
                          <div className="flex justify-between gap-3">
                            <span className="text-sm font-medium">{String(h.class_name)}</span>
                            <span className="text-xs text-slate-400">{String(h.lesson_date)}</span>
                          </div>
                          <div className="mt-1 text-xs text-slate-500">
                            {String(h.present_count)} of {String(h.total_count)} present
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <EmptyState icon={History} title="No completed sessions" detail="Closed attendance sessions will appear here automatically." />
                  )}
                </section>
              </div>
            </>
          )}
          {view === "students" && (
            <section>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><div className="relative w-full max-w-sm"><Search className="absolute left-3 top-3 size-4 text-slate-400"/><Input value={search} disabled={studentBulkBusy} onChange={(e)=>setSearch(e.target.value)} className="h-10 rounded-xl pl-9" placeholder="Search Student"/></div><Button onClick={()=>setDialog("student")}><UserRoundPlus/> Add Student</Button></div>
              <StudentBulkList key={`${user.id}:${user.role}:${user.teacherId??""}:students:${search}`} accountId={String(user.id)} scope="students:active" layout="table" showFilter={false} disabled={studentBulkBusy} students={filteredStudents} classes={data.classes} onExecute={handleStudentBulk} single={(student,working)=><><Button disabled={working} size="sm" variant="ghost" onClick={()=>setSelectedStudent(student)}><Eye/> View</Button><Button disabled={working} size="sm" variant="ghost" aria-label="Edit Student" onClick={()=>setEditStudent(student)}><Pencil/> Edit</Button><DropdownMenu><DropdownMenuTrigger asChild><Button disabled={working} size="icon" variant="ghost" aria-label={`More Actions for ${String(student.english_full_name)}`}><MoreVertical/></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={()=>setArchiveStudentTarget(student)}><Archive/> Archive Student</DropdownMenuItem><DropdownMenuSeparator/><DropdownMenuItem variant="destructive" onSelect={()=>setDeleteStudentTarget(student)}><Trash2/> Permanently Remove Student</DropdownMenuItem></DropdownMenuContent></DropdownMenu></>}/>
              <div className="mt-6 rounded-2xl border bg-white"><button className="flex w-full items-center justify-between p-4 font-semibold" onClick={()=>setArchivedStudentsOpen(open=>!open)}>Archived Students ({archivedStudents.length})<ChevronDown className={`transition ${archivedStudentsOpen?"rotate-180":""}`}/></button>{archivedStudentsOpen&&<div className="border-t p-3"><StudentBulkList key={`${user.id}:${user.role}:${user.teacherId??""}:archived`} accountId={String(user.id)} scope="students:archive" layout="table" showFilter={false} disabled={studentBulkBusy} students={archivedStudents.filter(matchesStudentSearch)} modes={["permanent"]} onExecute={handleStudentBulk} single={(student,working)=><Button disabled={working} size="sm" variant="outline" onClick={()=>setRestoreStudentTarget(student)}><RotateCcw/> Restore Student</Button>}/></div>}</div>
            </section>
          )}
          {view === "teachers" && (
            <section>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex rounded-xl border border-slate-200 bg-white p-1">
                  <button onClick={() => setTeacherFilter("active")} className={`rounded-lg px-3 py-2 text-sm font-medium ${teacherFilter === "active" ? "bg-[#0e3a5a] text-white" : "text-slate-600"}`}>
                    Active / Pending
                  </button>
                  <button onClick={() => setTeacherFilter("inactive")} className={`rounded-lg px-3 py-2 text-sm font-medium ${teacherFilter === "inactive" ? "bg-[#0e3a5a] text-white" : "text-slate-600"}`}>
                    Removed
                  </button>
                </div>
                <Button onClick={() => setDialog("teacher")}>
                  <Plus /> Add Teacher
                </Button>
              </div>
              {data.teachers.filter((t) => (teacherFilter === "inactive" ? t.status === "DISABLED" : t.status !== "DISABLED")).length ? (
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Teacher</TableHead>
                        <TableHead>Email</TableHead>
                        <TableHead>Phone</TableHead>
                        <TableHead>Classes</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Last Access (MYT)</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.teachers
                        .filter((t) => (teacherFilter === "inactive" ? t.status === "DISABLED" : t.status !== "DISABLED"))
                        .map((t) => (
                          <TableRow key={String(t.id)}>
                            <TableCell>
                              <button className="max-w-full font-medium hover:underline" onClick={() => setSelectedTeacher(t)}>
                                <TeacherColorLabel color={teacherColorFor(t.id)}>{String(t.english_name)}</TeacherColorLabel>
                              </button>
                            </TableCell>
                            <TableCell>{String(t.email)}</TableCell>
                            <TableCell>{String(t.phone ?? "—")}</TableCell>
                            <TableCell>{String(t.class_count ?? 0)}</TableCell>
                            <TableCell>
                              <StatusPill value={t.status} />
                            </TableCell>
                            <TableCell><TeacherLastAccess teacherId={t.id} accountId={user.id}/></TableCell>
                            <TableCell>
                              <div className="flex justify-end gap-1">
                                <Button size="sm" variant="ghost" onClick={() => setSelectedTeacher(t)}>
                                  <Eye /> View
                                </Button>
                                {t.status === "ACTIVE" && <Button size="sm" variant="ghost" aria-label={`Enter Teacher View for ${String(t.english_name)}`} onClick={() => void enterTeacherView(t)}><Eye /> Enter Teacher View</Button>}
                                <Button size="sm" variant="ghost" aria-label="Edit teacher" onClick={() => setEditTeacher(t)}>
                                  <Pencil /> Edit
                                </Button>
                                {(t.status === "PENDING" || t.status === "PENDING_ACTIVATION") && (
                                  <><Button size="sm" variant="ghost" className="text-sky-700" aria-label="Copy Activation Link" disabled={activationLinkBusy === String(t.id)} onClick={() => void copyActivationLink(t)}><Copy /> {activationLinkBusy === String(t.id) ? "Working…" : "Copy / Regenerate Link"}</Button></>
                                )}
                                {t.status !== "DISABLED" && <Button size="sm" variant="ghost" className="text-sky-700" disabled={Boolean(activationLinkBusy)} onClick={() => void resendActivationEmail(t)}>{activationLinkBusy === String(t.id) ? "Sending…" : "Resend Email"}</Button>}
                                {t.status === "ACTIVE" && (
                                  <Button size="sm" variant="ghost" className="text-sky-700" aria-label="Reset Password" disabled={passwordResetBusy === String(t.id)} onClick={() => void resetTeacherPassword(t)}>
                                    <KeyRound /> {passwordResetBusy === String(t.id) ? "Creating…" : "Reset Password"}
                                  </Button>
                                )}
                                {t.status === "DISABLED" ? (
                                  <>
                                    <Button size="sm" variant="ghost" className="text-emerald-700" onClick={() => setTeacherActionTarget({ teacher: t, action: "restore" })}>
                                      <RotateCcw /> Restore
                                    </Button>
                                    <TeacherPermanentRemovalMenu teacher={t} role={user.role} onRemove={setDeleteTeacherTarget} />
                                  </>
                                ) : (
                                  <Button size="sm" variant="ghost" className="text-amber-700" aria-label="Remove Teacher" onClick={() => setTeacherActionTarget({ teacher: t, action: "remove" })}>
                                    <Archive /> Remove
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <EmptyState icon={GraduationCap} title={teacherFilter === "inactive" ? "No removed Teachers" : "No active Teachers"} detail={teacherFilter === "inactive" ? "Removed Teachers will appear here and can be restored." : "Create a Teacher to generate a one-time activation link."} />
              )}
            </section>
          )}
          {view === "classes" && (
            <section>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <div><h2 className="text-xl font-semibold">{user.role === "TEACHER" ? "My Classes" : "Classes"}</h2><p className="mt-1 text-sm text-slate-500">Active Classes</p></div>
                <div className="flex flex-wrap gap-2">
                  {user.role === "MAIN_ADMIN" && <Button variant="outline" onClick={() => setDialog("enrol")}><Users /> Enrol Student</Button>}
                  <Button onClick={() => setDialog("class")}><BookPlus /> Add Class</Button>
                </div>
              </div>

              {classTeacherOptions.length > 0 && <ClassTeacherAvatarFilter options={classTeacherOptions} total={data.classes.length} selected={activeClassTeacherFilter} onSelect={setClassTeacherFilter} />}
              {shownClasses.length ? (
                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {shownClasses.map((c) => {
                    const removed = c.status === "REMOVED" || c.status === "ARCHIVED";
                    const team = teacherDisplay.members(c.id);
                    const lead = team[0];
                    const teacherColor = lead?.color ?? teacherColorFor(c.teacher_id);
                    const teacherName = lead?.name ?? String(c.teacher_name ?? "Unassigned");
                    const schedule = classWeeklySchedule(c, data.weeklySlots);
                    const students = Number(c.student_count ?? 0);
                    return <article key={String(c.id)} data-class-card="true" className="class-calm-card flex h-full min-w-0 flex-col rounded-2xl border p-5" style={classToneStyle(teacherColor)}>
                      <div className="flex min-h-10 items-center gap-3">
                        <TeacherAvatar color={teacherColor} name={teacherName} />
                        <span data-class-teacher="true" className="min-w-0 flex-1 truncate text-sm font-semibold">{teacherName}</span>
                        {removed && <StatusPill value="ARCHIVED" />}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" className="-mr-2 shrink-0" aria-label={`More Actions for ${String(c.name)}`} title="More Actions"><MoreVertical /></Button></DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuItem disabled={removed} onSelect={()=>{setReturnClassId(null);setEditClass(c);setSelectedClass(null);}}><Pencil /> Edit Class</DropdownMenuItem>
                            {removed ? <DropdownMenuItem onSelect={()=>{setReturnClassId(null);setRestoreClassTarget(c);}}><RotateCcw /> Restore Class</DropdownMenuItem> : <DropdownMenuItem onSelect={()=>{setReturnClassId(null);setRemoveClassTarget(c);}}><Archive /> Archive Class</DropdownMenuItem>}
                            <><DropdownMenuSeparator/><DropdownMenuItem variant="destructive" onSelect={()=>setDeleteClassTarget(c)}><Trash2 /> Permanently Remove</DropdownMenuItem></>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                      <div className="mt-4 min-h-[4.75rem]">
                        <h3 className="line-clamp-2 wrap-anywhere text-lg font-semibold leading-[1.45]" title={String(c.name)}>{String(c.name)}</h3>
                        <p className="truncate text-sm text-slate-500 dark:text-slate-400">{String(c.subject)}</p>
                      </div>
                      <div className="mt-4 flex-1">
                        {schedule.length ? <ul className="space-y-1" aria-label={`Weekly Schedule for ${String(c.name)}`}>{schedule.map((slot) => <li key={slot.id} className="flex items-baseline justify-between gap-3 text-[15px]"><span>{slot.day || "Weekly"}</span><span className="tabular-nums font-semibold">{slot.time}</span></li>)}</ul> : <p className="text-[15px] text-slate-500 dark:text-slate-400">Not scheduled</p>}
                      </div>
                      <div className="class-calm-rule mt-4 flex items-center justify-between gap-3 border-t pt-3 text-sm text-slate-500 dark:text-slate-400">
                        <span className="min-w-0 truncate">{students} {students === 1 ? "student" : "students"} · {linkedPlatformLabel(c, data)}</span>
                        <Button variant="ghost" size="sm" className="-mr-2 shrink-0 font-semibold text-sky-800 dark:text-sky-300" onClick={() => openClassDetail(c)}>Open Class Detail</Button>
                      </div>
                    </article>;
                  })}
                </div>
              ) : (
                <EmptyState icon={BookOpen} title="No active Classes" detail="Create a Class to begin managing lessons and attendance." />
              )}
              <div className="mt-7 rounded-2xl border bg-white"><button className="flex w-full items-center justify-between p-4 font-semibold" onClick={()=>setArchivedClassesOpen((open)=>!open)}>Archived Classes ({data.removedClasses.length})<ChevronDown className={`transition ${archivedClassesOpen?"rotate-180":""}`}/></button>{archivedClassesOpen&&<div className="grid gap-3 border-t p-4 md:grid-cols-2">{data.removedClasses.length?data.removedClasses.map((classRow)=><article key={String(classRow.id)} className="rounded-xl border bg-slate-50 p-4"><div className="flex items-start justify-between"><div><strong>{String(classRow.name)}</strong><p className="text-sm text-slate-500">{String(classRow.subject)}</p></div><div className="flex flex-wrap gap-2"><StatusPill value="ARCHIVED"/>{Boolean(classRow.auto_archived)&&<span className="rounded-full bg-blue-100 px-2 py-1 text-xs font-medium text-blue-800">Auto Archived</span>}</div></div><div className="mt-3 flex gap-2"><Button size="sm" variant="outline" onClick={()=>openClassDetail(classRow)}><Eye/> View</Button><Button size="sm" variant="outline" onClick={()=>setRestoreClassTarget(classRow)}><RotateCcw/> Restore Class</Button></div></article>):<p className="text-sm text-slate-500">No archived Classes.</p>}</div>}</div>
            </section>
          )}
          {view === "attendance" && (
            <section>
              {attendanceCards.length ? (
                <div className="grid gap-4 lg:grid-cols-2">
                  {attendanceCards.map((s) => {
                    const status = String(s.display_status ?? s.status);
                    return (
                      <article key={`${status}:${String(s.id)}`} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                        <div className="flex justify-between gap-3">
                          <div>
                            <div className="font-semibold">{String(s.class_name)}</div>
                            <p className="mt-1 text-sm text-slate-500">
                              {String(status === "CLOSED" ? attendanceReportType(s.type) : s.type)} · {formatMalaysiaDate(s.lesson_date)} · {String(s.start_time)}–{String(s.end_time)}
                            </p>
                          </div>
                          <StatusPill value={status} />
                        </div>
                        <p className="mt-4 text-sm text-slate-600">{`${String(s.present_count)} of ${String(status === "CLOSED" ? s.total_count : s.roster_count)} present`}</p>
                        <div className="mt-4 flex flex-wrap gap-2">
                          {status === "OPEN" && <Button size="sm" onClick={() => setActiveSession(s)}><Eye /> Continue Attendance</Button>}
                          {status === "CLOSED" && (
                            <Button size="sm" variant="outline" onClick={() => setHistorySession(s)}>
                              <History /> View History
                            </Button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <EmptyState icon={QrCode} title="No Attendance Sessions" detail="Start QR Attendance for a valid lesson occurrence." />
              )}
            </section>
          )}
          {view === "history" && (
            <section>
              {historyContextClassId&&<Button className="mb-4" variant="outline" onClick={()=>{const row=findClass(historyContextClassId);setHistoryContextClassId(null);if(row)setSelectedClass(row)}}><ChevronLeft/> Back to Class Detail</Button>}
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-semibold">Attendance History</h2><p className="mt-1 text-sm text-slate-500">Completed Attendance records. Detailed Attendance Sessions remain available through View.</p></div><AttendanceHistoryControls search={historySearch} classId={historyClassFilter} classes={allClassesForHistory} today={getMalaysiaDefaults().date} week={weekForDate(getMalaysiaDefaults().date)} month={historyMonth} start={historyStartDate} end={historyEndDate} formatRange={formatWeekRange} onSearchChange={setHistorySearch} onClassChange={setHistoryClassFilter} onMonthChange={setHistoryMonth} onRangeChange={(start, end) => { setHistoryStartDate(start); setHistoryEndDate(end); }}/></div>
              <AttendanceHistoryTable rows={visibleHistory} removedRows={visibleRemovedAttendance} isAdmin={user.role === "MAIN_ADMIN"} onView={setHistorySession} onEdit={setClosedAttendanceEdit} onRemove={(ids) => changeAttendance("remove_attendance", ids)} onRestore={(ids) => changeAttendance("restore_attendance", ids)} onRecording={setRecordingSession}/>
            </section>
          )}
          {view === "reports" && <ReportsPanel onRun={()=>setReportResults(true)} onBack={()=>setReportResults(false)} results={reportResults} data={data} reportError={(message)=>showNotice(message,"error")} openLesson={openReportLesson} openHistory={(filters)=>{clearHistoryFilters();if(filters.classId)setHistoryClassFilter(filters.classId);if(filters.teacherId)setHistoryTeacherFilter(filters.teacherId);if(filters.startDate)setHistoryStartDate(filters.startDate);if(filters.endDate)setHistoryEndDate(filters.endDate);setView("history");}} />}
          {view === "recovery" && user.role === "MAIN_ADMIN" && <RecoveryCenter refreshApp={load} />}
        </div>
      </main>
      {dialog && dialog !== "teacher" && <RecordDialog key={dialog === "class" && importClassQueue.length ? `zoom-import-${importClassIndex}` : dialog} kind={dialog} open data={data} calendarConnection={calendarConnection} classPrefill={dialog === "class" ? importClassQueue[importClassIndex] ?? null : null} reviewPosition={importClassIndex + 1} reviewTotal={importClassQueue.length || 1} initialClassId={dialog === "student" ? returnClassId ?? "" : ""} onClose={(saved) => {
        const shouldReturnToClass = dialog === "student" && Boolean(returnClassId);
        if (dialog === "class" && saved && importClassIndex < importClassQueue.length - 1) {
          setImportClassIndex((index) => index + 1);
          return;
        }
        setDialog(null);
        if (dialog === "class") {
          if (!saved && importClassQueue.length) resumeImport.current?.(importClassIndex);
          resumeImport.current = null;
          setImportClassQueue([]);
          setImportClassIndex(0);
        }
        if (shouldReturnToClass) restoreClassContext();
      }} submit={(payload, onStage) => post(payload, true, onStage)} />}
      {dialog === "teacher" && <TeacherAddDialog submit={post} close={() => setDialog(null)} viewTeacher={setSelectedTeacher} editTeacher={setEditTeacher} />}{" "}
      {activeSession && (
        <LiveSession
          key={String(activeSession.id)}
          session={activeSession}
          onProjection={acceptPeerSessionProjection}
          viewHistory={() => { const saved = data.history.find(row => String(row.id) === String(activeSession.id)); if (saved) { setHistorySession(saved);setActiveSession(null); } }}
          post={(payload) => payload.action === "close_session" ? post(payload) : api("/api/app", { method: "POST", body: JSON.stringify(payload) })}
          close={() => {
            setActiveSession(null);
            void load();
            restoreClassContext();
          }}
        />
      )}
      {editSession && <EditSessionDialog session={editSession} data={data} post={post} close={() => { setEditSession(null); restoreClassContext(); }} />} {historySession && <HistoryDetail session={historySession} records={data.historyRecords} edit={()=>{setClosedAttendanceEdit(historySession);setHistorySession(null);}} close={() => { setHistorySession(null); restoreClassContext(); }} />}
      {recordingSession && <RecordingLinkDialog key={String(recordingSession.id)} session={recordingSession} save={post} close={()=>setRecordingSession(null)}/>}
      {closedAttendanceEdit && <EditClosedAttendanceDialog session={closedAttendanceEdit} records={data.historyRecords} save={post} close={()=>{setClosedAttendanceEdit(null);}}/>}

      {editTeacher && (
        <TeacherEditDialog
          teacher={editTeacher}
          submit={async (payload) => {
            await post(payload);
            setSelectedTeacher({
              ...editTeacher,
              english_name: payload.englishName,
              chinese_name: payload.chineseName,
              email: payload.email,
              phone: payload.phone,
            });
          }}
          close={() => setEditTeacher(null)}
        />
      )}{" "}
      {selectedStudent && (
        <StudentDetail
          student={selectedStudent}
          data={data}
          close={() => {
            setSelectedStudent(null);
            restoreClassContext();
          }}
          edit={() => {
            setReturnStudentId(String(selectedStudent.id));
            setEditStudent(selectedStudent);
            setSelectedStudent(null);
          }}
        />
      )}
      {editStudent && (
        <StudentEditDialog
          student={editStudent}
          user={user}
          submit={async (payload) => {
            const result = await post(payload);
            if (returnStudentId) setSelectedStudent({
                ...editStudent,
                english_full_name: payload.englishFullName,
                preferred_name: payload.preferredName,
                phone: payload.phone,
                father_phone: payload.fatherPhone,
                mother_phone: payload.motherPhone,
                school: payload.school,
                level: payload.level,
                notes: payload.notes,
                status: user.role === "MAIN_ADMIN" ? payload.status : editStudent.status,
                classes: user.role === "MAIN_ADMIN" && payload.status === "ARCHIVED" ? "Not enrolled" : editStudent.classes,
                active_enrolment_count: user.role === "MAIN_ADMIN" && payload.status === "ARCHIVED" ? 0 : editStudent.active_enrolment_count,
                ...((result.student as Record<string,unknown>)??{}),
              });
          }}
          close={(saved) => {
            setEditStudent(null);
            if (returnStudentId) {
              if (!saved) setSelectedStudent(findStudent(returnStudentId) ?? editStudent);
              setReturnStudentId(null);
            } else restoreClassContext();
          }}
        />
      )}
      {selectedTeacher && (
        <TeacherDetail
          teacher={selectedTeacher}
          data={data}
          close={() => setSelectedTeacher(null)}
          enterView={() => void enterTeacherView(selectedTeacher)}
          edit={() => {
            setEditTeacher(selectedTeacher);
            setSelectedTeacher(null);
          }}
          copyActivationLink={() => void copyActivationLink(selectedTeacher)}
          resendActivationEmail={() => void resendActivationEmail(selectedTeacher)}
          activationLinkBusy={activationLinkBusy === String(selectedTeacher.id)}
          resetPassword={() => void resetTeacherPassword(selectedTeacher)}
          passwordResetBusy={passwordResetBusy === String(selectedTeacher.id)}
          remove={() => {
            setTeacherActionTarget({ teacher: selectedTeacher, action: "remove" });
            setSelectedTeacher(null);
          }}
          restore={() => {
            setTeacherActionTarget({ teacher: selectedTeacher, action: "restore" });
            setSelectedTeacher(null);
          }}
          openClass={(row) => {
            openClassDetail(row);
            setSelectedTeacher(null);
          }}
        />
      )}
      {selectedClass && (
        <ClassDetail
          onBulk={handleStudentBulk}
          classRow={selectedClass}
          refreshState={classRefresh?.classId === String(selectedClass.id) ? classRefresh.state : undefined}
          retryRefresh={() => void refreshReturnedClass(String(selectedClass.id))}
          openQrDownload={() => openQrDownload(String(selectedClass.id))}
          teacherDisplay={teacherDisplay}
          teacherColor={teacherColorFor(selectedClass.teacher_id)}
          data={data}
          post={post}
          refresh={async () => Boolean(await load(++dataVersion.current))}
          close={() => {
            setSelectedClass(null);
            setReturnClassId(null);
          }}
          schedule={() => {
            // Both entry points use the same Schedule Lesson form; Zoom is chosen there as a Zoom Slot Request.
            setReturnClassId(String(selectedClass.id));
            setScheduleLessonTarget({ classRow: selectedClass });
            setSelectedClass(null);
          }}
          scheduleReplacement={(lesson) => {
            setReturnClassId(String(selectedClass.id));
            setScheduleLessonTarget({ classRow: selectedClass, originalLesson: lesson, replacementOnly: true });
            setSelectedClass(null);
          }}
          edit={() => {
            setReturnClassId(String(selectedClass.id));
            setEditClass(selectedClass);
            setSelectedClass(null);
          }}
          remove={() => {
            setReturnClassId(String(selectedClass.id));
            setRemoveClassTarget(selectedClass);
            setSelectedClass(null);
          }}
          permanentDelete={() => {
            setReturnClassId(null);
            setDeleteClassTarget(selectedClass);
            setSelectedClass(null);
          }}
          manage={() => {
            setReturnClassId(String(selectedClass.id));
            setManageClass(selectedClass);
            setSelectedClass(null);
          }}
          openLive={(session) => {
            setReturnClassId(String(selectedClass.id));
            setActiveSession(session);
          }}
          editAttendance={(session) => {
            setReturnClassId(String(selectedClass.id));
            setEditSession(session);
          }}
          viewAllHistory={() => {
            clearHistoryFilters();
            setHistoryClassFilter(String(selectedClass.id));
            setHistoryContextClassId(String(selectedClass.id));
            setView("history");
            setSelectedClass(null);
          }}
          viewHistory={(session) => {
            setReturnClassId(String(selectedClass.id));
            setHistorySession(session);
            setSelectedClass(null);
          }}
          viewStudent={(student) => {
            setReturnClassId(String(selectedClass.id));
            setSelectedStudent(student);
            setSelectedClass(null);
          }}
          editStudent={(student) => {
            setReturnClassId(String(selectedClass.id));
            setReturnStudentId(null);
            setEditStudent(student);
            setSelectedClass(null);
          }}
        />
      )}
      {editClass && (
        <ClassEditDialog
          classRow={editClass}
          data={data}
          submit={async (payload, onStage) => {
            const result = await post(payload, true, onStage);
            if (returnClassId && result.class) setSelectedClass(result.class as Record<string, unknown>);
          }}
          close={(saved) => {
            if (returnClassId) {
              if (!saved) setSelectedClass(findClass(returnClassId) ?? editClass);
              setReturnClassId(null);
            }
            setEditClass(null);
          }}
        />
      )}{" "}
      {teacherActionTarget && (() => {
        const teacher = teacherActionTarget.teacher;
        const restoring = teacherActionTarget.action === "restore";
        const assigned = data.classes.filter((row) => row.teacher_id === teacher.id);
        return <ConfirmationDialog
          title={restoring ? "Restore Teacher?" : "Remove Teacher?"}
          description={restoring
            ? <><strong>{String(teacher.english_name)}</strong><br />A new activation link will be created.</>
            : assigned.length
              ? <><strong>{String(teacher.english_name)}</strong><br />Login will be disabled. Assigned Classes will become Unassigned.</>
              : <><strong>{String(teacher.english_name)}</strong><br />Login will be disabled. This Teacher can be restored later.</>}
          confirmLabel={restoring ? "Restore" : "Remove"}
          workingLabel={restoring ? "Restoring…" : "Removing…"}
          icon={restoring ? RotateCcw : Archive}
          tone={restoring ? "success" : "warning"}
          onConfirm={() => restoring ? restoreTeacher(teacher) : removeTeacher(teacher)}
          close={() => setTeacherActionTarget(null)}
        />;
      })()}
      {deleteStudentTarget && <PermanentDeleteStudentDialog student={deleteStudentTarget} submit={post} close={() => setDeleteStudentTarget(null)} />}
      {restoreStudentTarget && <ConfirmationDialog title="Restore Student?" description={<><strong>{String(restoreStudentTarget.english_full_name)}</strong><br />Returns to active Students; enrolments are not restored.</>} confirmLabel="Restore" workingLabel="Restoring…" icon={RotateCcw} tone="success" onConfirm={()=>post({action:"archive_student",studentId:restoreStudentTarget.id,status:"ACTIVE"}).then(()=>undefined)} close={()=>setRestoreStudentTarget(null)}/>}
      {archiveStudentTarget && <ConfirmationDialog title="Archive Student?" description={<><strong>{String(archiveStudentTarget.english_full_name)}</strong><br />Attendance History is kept; active enrolments end.</>} confirmLabel="Archive" workingLabel="Archiving…" icon={Archive} tone="warning" onConfirm={()=>post({action:"archive_student",studentId:archiveStudentTarget.id}).then(()=>undefined)} close={()=>setArchiveStudentTarget(null)}/>}

      {deleteTeacherTarget && <PermanentDeleteTeacherDialog key={String(deleteTeacherTarget.id)} teacher={deleteTeacherTarget} submit={post} close={() => setDeleteTeacherTarget(null)} />}
      {removeClassTarget && <RemoveClassDialog classRow={removeClassTarget} submit={post} close={(removed) => {
        const returnId = returnClassId;
        setRemoveClassTarget(null);
        setReturnClassId(null);
        if (returnId) setSelectedClass(removed ? { ...removeClassTarget, status: "ARCHIVED" } : findClass(returnId) ?? removeClassTarget);
      }} />}
      {restoreClassTarget && <RestoreClassDialog classRow={restoreClassTarget} submit={post} close={() => setRestoreClassTarget(null)} />}
      {deleteClassTarget && <PermanentDeleteClassDialog classRow={deleteClassTarget} submit={post} close={() => setDeleteClassTarget(null)} />}
      {manageClass && <ManageEnrolmentDialog onBulk={handleStudentBulk} classRow={manageClass} data={data} post={post} addStudent={() => {
        setManageClass(null);
        setDialog("student");
      }} close={() => {
        setManageClass(null);
        restoreClassContext();
      }} />} {scheduleLessonTarget && <ScheduleLessonDialog classRow={scheduleLessonTarget.classRow} data={data} submit={post} originalLesson={scheduleLessonTarget.originalLesson} replacementOnly={scheduleLessonTarget.replacementOnly}
        canRequestZoom={user.role === "MAIN_ADMIN" || Boolean(user.zoomSchedulingEnabled)}
        requestZoomSlot={(handoff) => {
          const classId = String(scheduleLessonTarget.classRow.id);
          const timing = { teacherId: handoff.teacherId, lessonDate: handoff.lessonDate, startTime: handoff.startTime, endTime: handoff.endTime, calendarSyncEnabled: handoff.calendarSyncEnabled };
          // Existing Request Zoom Slot interface: account choice, occupancy checks, Submit Request and Main Admin approval.
          setZoomContext(handoff.type === "REPLACEMENT" && handoff.originalLesson
            ? { ...zoomReplacementContext(handoff.originalLesson, data.slotProviderMappings, ""), ...timing }
            : { classId, type: "EXTRA", ...timing });
          setScheduleLessonTarget(null);
          setReturnClassId(null);
          setView("zoom");
        }}
        close={() => {
        setScheduleLessonTarget(null);
        restoreClassContext();
      }} />}
      {weekPickerOpen && <WeekPickerDialog currentStart={dashboardWeekStart} select={(weekStart) => { setDashboardWeekStart(weekStart); setWeekPickerOpen(false); }} close={() => setWeekPickerOpen(false)} />}
    </div>
  );
}
