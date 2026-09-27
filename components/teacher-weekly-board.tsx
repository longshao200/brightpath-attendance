"use client";

import { useMemo, useState } from "react";
import { AlertCircle, CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { addTimetableDays, buildTimetableDataset, formatClock, timetableClassColorIndex, timetableWeekStart, timeToMinutes, type TimetableLesson } from "@/lib/timetable";

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const UPCOMING_TONES = [
  "border-sky-200 bg-sky-50/80", "border-teal-200 bg-teal-50/80", "border-violet-200 bg-violet-50/80",
  "border-indigo-200 bg-indigo-50/80", "border-cyan-200 bg-cyan-50/80", "border-emerald-200 bg-emerald-50/80",
];

type OperationalStatus = "NOW" | "UPCOMING" | "ATTENDANCE REQUIRED" | "COMPLETED" | "CANCELLED" | "COVERED";
type Filter = "ALL" | "ACTION" | "TODAY" | "EXTRA" | "REPLACEMENT" | "SUBSTITUTE" | "CANCELLED";

function malaysiaNow() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === name)?.value ?? "00";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, minutes: Number(part("hour")) * 60 + Number(part("minute")) };
}

function mergeOccurrences(upcoming: Record<string, unknown>[], attendance: Record<string, unknown>[]) {
  const rows = new Map<string, Record<string, unknown>>();
  upcoming.forEach((row) => rows.set(String(row.occurrence_key), row));
  attendance.forEach((row) => rows.set(String(row.occurrence_key), row));
  return [...rows.values()];
}

function statusFor(lesson: TimetableLesson, today: string, nowMinutes: number): OperationalStatus {
  if (lesson.status === "CANCELLED") return "CANCELLED";
  if (lesson.isCovered) return "COVERED";
  if (lesson.attendanceState === "NOT_RECORDED") return "ATTENDANCE REQUIRED";
  if (lesson.attendanceState === "CLOSED") return "COMPLETED";
  if (lesson.date === today && timeToMinutes(lesson.startTime) <= nowMinutes && timeToMinutes(lesson.endTime) > nowMinutes) return "NOW";
  if (lesson.attendanceState === "AVAILABLE" || lesson.attendanceState === "OPEN") return "NOW";
  return "UPCOMING";
}

function statusTone(status: OperationalStatus, classId: string) {
  if (status === "NOW") return "border-emerald-400 bg-emerald-50 text-emerald-950 shadow-sm ring-1 ring-emerald-200";
  if (status === "ATTENDANCE REQUIRED") return "border-orange-300 bg-orange-50 text-orange-950";
  if (status === "COMPLETED") return "border-slate-200 bg-slate-50/80 text-slate-500";
  if (status === "CANCELLED" || status === "COVERED") return "border-slate-200 bg-slate-50 text-slate-500";
  return `${UPCOMING_TONES[timetableClassColorIndex(classId, UPCOMING_TONES.length)]} text-slate-800`;
}

function shortTime(lesson: TimetableLesson) {
  const start = formatClock(lesson.startTime); const end = formatClock(lesson.endTime);
  return `${start.endsWith(end.slice(-2)) ? start.slice(0, -3) : start}–${end}`;
}

function secondaryBadge(lesson: TimetableLesson) {
  if (lesson.isSubstitute) return "SUBSTITUTE";
  if (lesson.isCovered) return "COVERED";
  if (lesson.type === "EXTRA" || lesson.type === "REPLACEMENT") return lesson.type;
  return null;
}

function LessonCard({ lesson, today, nowMinutes, select }: { lesson: TimetableLesson; today: string; nowMinutes: number; select: (lesson: TimetableLesson) => void }) {
  const status = statusFor(lesson, today, nowMinutes); const badge = secondaryBadge(lesson);
  return <button type="button" data-primary-status={status} onClick={() => select(lesson)} className={`block w-full rounded-xl border p-3 text-left transition hover:-translate-y-px hover:shadow-sm focus-visible:outline-2 focus-visible:outline-sky-600 ${statusTone(status, lesson.classId)}`}>
    <div className="flex items-start justify-between gap-2"><strong className={`text-sm leading-tight ${status === "CANCELLED" ? "line-through" : ""}`}>{lesson.className}</strong>{badge && <span data-secondary-badge className="rounded-full border border-current/15 bg-white/60 px-1.5 py-0.5 text-[9px] font-bold tracking-wide opacity-80">{badge}</span>}</div>
    <p className="mt-1 truncate text-xs opacity-75">{lesson.subject}</p><p className="mt-2 text-xs font-semibold">{shortTime(lesson)}</p>
    <span className="mt-2 inline-flex rounded-md bg-white/65 px-1.5 py-0.5 text-[9px] font-extrabold tracking-wide">{status}</span>
    {lesson.isCovered && lesson.substituteTeacherName && <p className="mt-1 text-[10px]">by {lesson.substituteTeacherName}</p>}
  </button>;
}

export function TeacherWeeklyBoard(props: {
  teacherId: string | null; teachers: Record<string, unknown>[]; classes: Record<string, unknown>[];
  classStudents?: Record<string, unknown>[]; upcoming: Record<string, unknown>[]; attendanceLessons: Record<string, unknown>[];
  weekStart: string; setWeekStart: (value: string) => void; openLesson: (lesson: TimetableLesson) => void;
}) {
  const [filter, setFilter] = useState<Filter>("ALL"); const [moreOpen, setMoreOpen] = useState(false); const [attentionExpanded, setAttentionExpanded] = useState(false); const [selected, setSelected] = useState<TimetableLesson | null>(null);
  const now = malaysiaNow(); const weekEnd = addTimetableDays(props.weekStart, 6);
  // One authoritative, bounded occurrence collection powers focus, attention, desktop and mobile views.
  const lessons = useMemo(() => props.teacherId ? buildTimetableDataset(mergeOccurrences(props.upcoming, props.attendanceLessons), props.classes, props.teacherId, props.weekStart, weekEnd) : [], [props.teacherId, props.upcoming, props.attendanceLessons, props.classes, props.weekStart, weekEnd]);
  const rawByKey = useMemo(() => new Map(mergeOccurrences(props.upcoming, props.attendanceLessons).map((row) => [String(row.occurrence_key), row])), [props.upcoming, props.attendanceLessons]);
  const active = lessons.find((lesson) => statusFor(lesson, now.date, now.minutes) === "NOW" && !lesson.isCovered);
  const next = lessons.find((lesson) => !lesson.isCovered && statusFor(lesson, now.date, now.minutes) === "UPCOMING" && (`${lesson.date} ${lesson.startTime}` > `${now.date} ${String(Math.floor(now.minutes / 60)).padStart(2, "0")}:${String(now.minutes % 60).padStart(2, "0")}`));
  const focus = active ?? next;
  const attention = [...lessons].filter((lesson) => {
    const status = statusFor(lesson, now.date, now.minutes);
    return status === "ATTENDANCE REQUIRED" || status === "NOW" || lesson.isSubstitute || lesson.type === "REPLACEMENT";
  }).sort((a, b) => {
    const priority = (lesson: TimetableLesson) => statusFor(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED" ? 0 : statusFor(lesson, now.date, now.minutes) === "NOW" ? 1 : lesson.isSubstitute || lesson.type === "REPLACEMENT" ? 2 : 3;
    return priority(a) - priority(b) || `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`);
  });
  const filtered = lessons.filter((lesson) => filter === "ALL" || filter === "TODAY" && lesson.date === now.date || filter === "ACTION" && ["NOW", "ATTENDANCE REQUIRED"].includes(statusFor(lesson, now.date, now.minutes)) || filter === "EXTRA" && lesson.type === "EXTRA" || filter === "REPLACEMENT" && lesson.type === "REPLACEMENT" || filter === "SUBSTITUTE" && lesson.isSubstitute || filter === "CANCELLED" && lesson.status === "CANCELLED");
  const completed = lessons.filter((lesson) => statusFor(lesson, now.date, now.minutes) === "COMPLETED").length;
  const pending = lessons.filter((lesson) => statusFor(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED").length;
  const studentCount = (lesson: TimetableLesson) => props.classes.find((row) => String(row.id) === lesson.classId)?.student_count ?? props.classStudents?.filter((row) => String(row.class_id) === lesson.classId).length ?? 0;
  const selectedRaw = selected ? rawByKey.get(selected.key) : undefined;
  const focusRaw = focus ? rawByKey.get(focus.key) : undefined;

  return <section data-teacher-dashboard="focused-workspace" className="space-y-8">
    <header><p className="text-xs font-bold tracking-[.18em] text-sky-700">TODAY FOCUS</p><h2 className="mt-1 text-2xl font-semibold text-slate-950">Your teaching day, at a glance</h2><p className="mt-1 text-sm text-slate-500">Malaysia time</p></header>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(300px,.65fr)]">
      <section className={`rounded-2xl border p-5 sm:p-6 ${active ? "border-emerald-300 bg-emerald-50/70 shadow-sm" : "border-slate-200 bg-white"}`} aria-label={active ? "Happening Now" : "Next Class"}>
        {focus ? <><div className="flex items-center gap-2 text-xs font-extrabold tracking-[.16em] text-slate-600">{active && <span className="size-2 rounded-full bg-emerald-500"/>}{active ? "HAPPENING NOW" : "NEXT CLASS"}</div><div className="mt-5"><h3 className="text-2xl font-semibold text-slate-950">{focus.className}</h3><p className="mt-1 text-base text-slate-600">{focus.subject}</p><p className="mt-4 flex items-center gap-2 text-sm font-medium text-slate-700"><Clock3 className="size-4"/>{focus.date !== now.date && <span>{new Date(`${focus.date}T00:00:00Z`).toLocaleDateString("en-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })} · </span>}{shortTime(focus)}</p><p className="mt-2 text-sm text-slate-600">{studentCount(focus)} Students · {focus.platform}</p>{active && <p className="mt-3 text-sm font-medium text-orange-700">Attendance: {focus.attendanceState === "OPEN" ? "In progress" : focus.attendanceState === "CLOSED" ? "Completed" : "Pending"}</p>}</div><div className="mt-6 flex flex-wrap gap-2">{focusRaw?.platform_url && <Button asChild variant="outline"><a href={String(focusRaw.platform_url)} target="_blank" rel="noreferrer">Open Platform <ExternalLink/></a></Button>}<Button onClick={() => props.openLesson(focus)}>{active ? focus.attendanceState === "OPEN" ? "Continue Attendance" : "Take Attendance" : "Open Class"}</Button></div></> : <div className="py-8 text-center"><Check className="mx-auto size-8 text-emerald-600"/><h3 className="mt-3 font-semibold">No more classes scheduled</h3><p className="mt-1 text-sm text-slate-500">Your teaching time is clear for this week.</p></div>}
      </section>
      <section className="rounded-2xl border border-slate-200 bg-white p-5" aria-labelledby="attention-title"><div className="flex items-center gap-2"><AlertCircle className="size-4 text-orange-600"/><h3 id="attention-title" className="font-semibold">Needs Attention</h3>{attention.length > 0 && <span className="ml-auto rounded-full bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-800">{attention.length}</span>}</div>{attention.length ? <div className="mt-3 divide-y divide-slate-100">{attention.slice(0, attentionExpanded ? undefined : 3).map((lesson) => <button key={lesson.key} onClick={() => setSelected(lesson)} className="flex w-full items-center gap-3 py-3 text-left"><span className={`size-2 shrink-0 rounded-full ${statusFor(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED" ? "bg-orange-500" : "bg-violet-400"}`}/><span className="min-w-0 flex-1"><strong className="block truncate text-sm">{statusFor(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED" ? "Attendance Not Completed" : lesson.isSubstitute ? "Substitute Lesson" : lesson.type === "REPLACEMENT" ? "Replacement Lesson" : "Current Lesson"}</strong><span className="block truncate text-xs text-slate-500">{lesson.className} · {lesson.subject} · {lesson.date} {formatClock(lesson.startTime)}</span></span><span className="text-xs font-semibold text-sky-700">{statusFor(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED" ? "Complete" : "View"}</span></button>)}</div> : <div className="mt-5 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-3 text-sm text-emerald-800"><Check className="size-4"/>All caught up.</div>}{attention.length > 3 && <button className="mt-2 text-sm font-semibold text-sky-700" onClick={() => setAttentionExpanded((value) => !value)}>{attentionExpanded ? "Show less" : `View all (${attention.length})`}</button>}</section>
    </div>

    <section aria-labelledby="week-title"><div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-bold tracking-[.18em] text-sky-700">THIS WEEK</p><h2 id="week-title" className="mt-1 text-xl font-semibold">Weekly Teaching Board</h2></div><div className="flex items-center rounded-xl border bg-white p-1" aria-label="Week navigation"><Button size="sm" variant="ghost" aria-label="Previous Week" onClick={() => props.setWeekStart(addTimetableDays(props.weekStart, -7))}><ChevronLeft/><span className="hidden sm:inline">Previous</span></Button><Button size="sm" variant="ghost" onClick={() => props.setWeekStart(timetableWeekStart(now.date))}><CalendarDays/>Today</Button><Button size="sm" variant="ghost" aria-label="Next Week" onClick={() => props.setWeekStart(addTimetableDays(props.weekStart, 7))}><span className="hidden sm:inline">Next</span><ChevronRight/></Button></div></div>
      <div className="mt-4 flex flex-wrap items-center gap-2" aria-label="Lesson filters">{(["ALL", "ACTION", "TODAY"] as Filter[]).map((value) => <button key={value} onClick={() => setFilter(value)} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${filter === value ? "bg-slate-900 text-white" : "border bg-white text-slate-600"}`}>{value === "ACTION" ? "Action Needed" : value === "TODAY" ? "Today" : "All"}</button>)}<button aria-expanded={moreOpen} onClick={() => setMoreOpen((value) => !value)} className="rounded-full border bg-white px-3 py-1.5 text-xs font-semibold text-slate-600">More filters</button>{moreOpen && (["EXTRA", "REPLACEMENT", "SUBSTITUTE", "CANCELLED"] as Filter[]).map((value) => <button key={value} onClick={() => setFilter(value)} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${filter === value ? "bg-slate-700 text-white" : "border bg-white text-slate-500"}`}>{value[0] + value.slice(1).toLowerCase()}</button>)}<details className="ml-auto text-xs text-slate-500"><summary className="cursor-pointer font-medium">Status guide</summary><p className="absolute right-6 z-10 mt-2 max-w-xs rounded-xl border bg-white p-3 shadow-lg">Green: now · Orange: attendance required · Soft colour: upcoming · Grey: completed, cancelled or covered.</p></details></div>
      <div className="mt-4 hidden grid-cols-7 gap-2 md:grid" data-week-layout="desktop-grid">{DAY_NAMES.map((day, index) => { const date = addTimetableDays(props.weekStart, index); const isToday = date === now.date; const dayLessons = filtered.filter((lesson) => lesson.date === date); return <section key={day} data-today-column={isToday || undefined} className={`min-h-48 rounded-2xl border p-2 ${isToday ? "border-sky-300 bg-sky-50/60 ring-1 ring-sky-100" : "border-slate-200 bg-slate-50/50"}`}><header className="mb-2 px-1 py-1"><strong className="block text-xs text-slate-700">{day}</strong><span className={`text-[10px] ${isToday ? "font-bold text-sky-700" : "text-slate-400"}`}>{isToday ? "TODAY · " : ""}{date.slice(8)}</span></header><div className="space-y-2">{dayLessons.map((lesson) => <LessonCard key={lesson.key} lesson={lesson} today={now.date} nowMinutes={now.minutes} select={setSelected}/>)}{!dayLessons.length && <p className="px-1 py-3 text-[11px] text-slate-400">No lessons</p>}</div></section>; })}</div>
      <div className="mt-4 space-y-3 md:hidden" data-week-layout="mobile-agenda">{DAY_NAMES.map((day, index) => { const date = addTimetableDays(props.weekStart, index); const isToday = date === now.date; const tomorrow = date === addTimetableDays(now.date, 1); const dayLessons = filtered.filter((lesson) => lesson.date === date); return <section key={day} className={`rounded-2xl border p-3 ${isToday ? "border-sky-300 bg-sky-50/60" : "bg-white"}`}><header className="mb-2 flex items-center justify-between"><strong className="text-sm">{isToday ? "Today" : tomorrow ? "Tomorrow" : day}</strong><span className="text-xs text-slate-400">{date}</span></header><div className="space-y-2">{dayLessons.map((lesson) => <LessonCard key={lesson.key} lesson={lesson} today={now.date} nowMinutes={now.minutes} select={setSelected}/>)}{!dayLessons.length && <p className="py-2 text-xs text-slate-400">No lessons</p>}</div></section>; })}</div>
      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 border-t pt-3 text-xs text-slate-500"><span>Lessons this week: <strong className="text-slate-700">{completed} / {lessons.length} completed</strong></span><span>Attendance pending: <strong className={pending ? "text-orange-700" : "text-slate-700"}>{pending}</strong></span></div>
    </section>

    <Dialog open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}><DialogContent className="sm:max-w-lg">{selected && <><DialogHeader><DialogTitle>{selected.className} · {selected.subject}</DialogTitle><DialogDescription>{selected.date} · {shortTime(selected)}</DialogDescription></DialogHeader><dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-sm"><dt className="text-slate-500">Platform</dt><dd>{selected.platform}</dd><dt className="text-slate-500">Students</dt><dd>{studentCount(selected)}</dd><dt className="text-slate-500">Attendance</dt><dd>{statusFor(selected, now.date, now.minutes)}</dd>{secondaryBadge(selected) && <><dt className="text-slate-500">Responsibility</dt><dd>{secondaryBadge(selected)}{selected.isCovered && selected.substituteTeacherName ? ` by ${selected.substituteTeacherName}` : ""}</dd></>}<dt className="text-slate-500">Lesson note</dt><dd>{String(selectedRaw?.lesson_note ?? selectedRaw?.notes ?? "No note")}</dd><dt className="text-slate-500">Google Calendar</dt><dd>{String(selectedRaw?.calendar_sync_status ?? "Not available")}</dd></dl><div className="mt-2 flex justify-end gap-2"><Button variant="outline" onClick={() => setSelected(null)}>Close</Button><Button onClick={() => { setSelected(null); props.openLesson(selected); }}>{selected.attendanceState === "OPEN" ? "Continue Attendance" : selected.attendanceState === "CLOSED" ? "View Attendance" : selected.attendanceState === "NOT_RECORDED" ? "Complete Attendance" : "Open Class"}</Button></div></>}</DialogContent></Dialog>
  </section>;
}
