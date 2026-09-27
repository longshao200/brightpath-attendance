"use client";

import { useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { addTimetableDays, buildTimetableDataset, formatClock, timetableClassColorIndex, timetableWeekStart, timeToMinutes, type TimetableLesson } from "@/lib/timetable";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const UPCOMING_TONES = ["border-sky-200 bg-sky-50", "border-cyan-200 bg-cyan-50", "border-indigo-200 bg-indigo-50", "border-teal-200 bg-teal-50", "border-violet-200 bg-violet-50"];
type PrimaryStatus = "NOW" | "UPCOMING" | "ATTENDANCE REQUIRED" | "COMPLETED" | "CANCELLED";
type Filter = "ALL" | "ACTION" | "TODAY" | "EXTRA" | "REPLACEMENT" | "SUBSTITUTE" | "CANCELLED";

function malaysiaNow() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "00";
  return { date: `${value("year")}-${value("month")}-${value("day")}`, minutes: Number(value("hour")) * 60 + Number(value("minute")) };
}

function mergeOccurrences(upcoming: Record<string, unknown>[], attendance: Record<string, unknown>[]) {
  const rows = new Map<string, Record<string, unknown>>();
  upcoming.forEach((row) => rows.set(String(row.occurrence_key), row));
  attendance.forEach((row) => rows.set(String(row.occurrence_key), row));
  return [...rows.values()];
}

function primaryStatus(lesson: TimetableLesson, today: string, minutes: number): PrimaryStatus {
  if (lesson.status === "CANCELLED") return "CANCELLED";
  if (lesson.attendanceState === "CLOSED") return "COMPLETED";
  if (!lesson.isCovered && lesson.date === today && timeToMinutes(lesson.startTime) <= minutes && timeToMinutes(lesson.endTime) > minutes) return "NOW";
  if (!lesson.isCovered && (lesson.attendanceState === "AVAILABLE" || lesson.attendanceState === "OPEN")) return "NOW";
  if (lesson.attendanceState === "NOT_RECORDED") return "ATTENDANCE REQUIRED";
  return "UPCOMING";
}

function secondaryBadge(lesson: TimetableLesson) {
  if (lesson.isSubstitute) return "SUBSTITUTE";
  if (lesson.isCovered) return "COVERED";
  return lesson.type === "EXTRA" || lesson.type === "REPLACEMENT" ? lesson.type : null;
}

function cardTone(lesson: TimetableLesson, status: PrimaryStatus) {
  if (lesson.isCovered || status === "CANCELLED") return "border-slate-200 bg-slate-50 text-slate-500";
  if (status === "NOW") return "border-emerald-400 bg-emerald-50 text-emerald-950 shadow-sm ring-1 ring-emerald-100";
  if (status === "ATTENDANCE REQUIRED") return "border-orange-300 bg-orange-50 text-orange-950";
  if (status === "COMPLETED") return "border-slate-200 bg-slate-50 text-slate-500";
  return `${UPCOMING_TONES[timetableClassColorIndex(lesson.classId, UPCOMING_TONES.length)]} text-slate-800`;
}

function timeRange(lesson: TimetableLesson) {
  const start = formatClock(lesson.startTime); const end = formatClock(lesson.endTime);
  return `${start.endsWith(end.slice(-2)) ? start.slice(0, -3) : start}–${end}`;
}

function formatDay(date: string, today: string) {
  if (date === today) return "Today";
  if (date === addTimetableDays(today, 1)) return "Tomorrow";
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

function LessonCard({ lesson, today, minutes, open }: { lesson: TimetableLesson; today: string; minutes: number; open: (lesson: TimetableLesson) => void }) {
  const status = primaryStatus(lesson, today, minutes); const badge = secondaryBadge(lesson);
  return <button type="button" data-primary-status={status} onClick={() => open(lesson)} className={`w-full rounded-lg border p-2.5 text-left transition hover:shadow-sm focus-visible:outline-2 focus-visible:outline-sky-700 ${cardTone(lesson, status)}`}>
    <div className="flex items-start justify-between gap-1"><strong className={`text-xs ${status === "CANCELLED" ? "line-through" : ""}`}>{lesson.className}</strong>{badge && <span data-secondary-badge className="rounded border border-current/15 bg-white/60 px-1 py-0.5 text-[8px] font-bold tracking-wide opacity-80">{badge}</span>}</div>
    <p className="mt-0.5 truncate text-[11px] opacity-75">{lesson.subject}</p><p className="mt-1.5 text-[10px] font-semibold">{timeRange(lesson)}</p><p className="mt-1 text-[9px] font-bold tracking-wide">{status}</p>
    {lesson.isCovered && lesson.substituteTeacherName && <p className="mt-1 text-[9px]">Covered by {lesson.substituteTeacherName}</p>}
  </button>;
}

export function TeacherWeeklyBoard(props: { teacherId: string | null; teachers: Record<string, unknown>[]; classes: Record<string, unknown>[]; classStudents?: Record<string, unknown>[]; upcoming: Record<string, unknown>[]; attendanceLessons: Record<string, unknown>[]; weekStart: string; setWeekStart: (value: string) => void; openLesson: (lesson: TimetableLesson) => void }) {
  const [filter, setFilter] = useState<Filter>("ALL"); const [moreOpen, setMoreOpen] = useState(false); const [allActions, setAllActions] = useState(false); const [selected, setSelected] = useState<TimetableLesson | null>(null);
  const now = malaysiaNow(); const weekEnd = addTimetableDays(props.weekStart, 6); const allRows = useMemo(() => mergeOccurrences(props.upcoming, props.attendanceLessons), [props.upcoming, props.attendanceLessons]);
  const lessons = useMemo(() => props.teacherId ? buildTimetableDataset(allRows, props.classes, props.teacherId, props.weekStart, weekEnd) : [], [allRows, props.classes, props.teacherId, props.weekStart, weekEnd]);
  const rawByKey = useMemo(() => new Map(allRows.map((row) => [String(row.occurrence_key), row])), [allRows]);
  const current = lessons.find((lesson) => primaryStatus(lesson, now.date, now.minutes) === "NOW");
  const next = lessons.find((lesson) => !lesson.isCovered && primaryStatus(lesson, now.date, now.minutes) === "UPCOMING" && `${lesson.date} ${lesson.startTime}` > `${now.date} ${String(Math.floor(now.minutes / 60)).padStart(2, "0")}:${String(now.minutes % 60).padStart(2, "0")}`);
  const focus = current ?? next; const todayLessons = lessons.filter((lesson) => lesson.date === now.date && lesson.status !== "CANCELLED");
  const actionPriority = (lesson: TimetableLesson) => primaryStatus(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED" ? 0 : primaryStatus(lesson, now.date, now.minutes) === "NOW" ? 1 : lesson.isSubstitute ? 2 : lesson.type === "REPLACEMENT" ? 3 : 4;
  const actions = lessons.filter((lesson) => ["ATTENDANCE REQUIRED", "NOW"].includes(primaryStatus(lesson, now.date, now.minutes)) || lesson.isSubstitute || lesson.type === "REPLACEMENT" || String(rawByKey.get(lesson.key)?.calendar_sync_status) === "FAILED").sort((a, b) => actionPriority(a) - actionPriority(b) || `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
  const filtered = lessons.filter((lesson) => filter === "ALL" || filter === "TODAY" && lesson.date === now.date || filter === "ACTION" && actions.includes(lesson) || filter === "EXTRA" && lesson.type === "EXTRA" || filter === "REPLACEMENT" && lesson.type === "REPLACEMENT" || filter === "SUBSTITUTE" && lesson.isSubstitute || filter === "CANCELLED" && lesson.status === "CANCELLED");
  const raw = selected ? rawByKey.get(selected.key) : undefined; const focusRaw = focus ? rawByKey.get(focus.key) : undefined;
  const students = (lesson: TimetableLesson) => Number(props.classes.find((row) => String(row.id) === lesson.classId)?.student_count ?? props.classStudents?.filter((row) => String(row.class_id) === lesson.classId).length ?? 0);
  const completed = lessons.filter((lesson) => primaryStatus(lesson, now.date, now.minutes) === "COMPLETED").length; const pending = lessons.filter((lesson) => primaryStatus(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED").length;
  const range = `${new Date(`${props.weekStart}T00:00:00Z`).toLocaleDateString("en-MY", { day: "numeric", month: "short", timeZone: "UTC" })} – ${new Date(`${weekEnd}T00:00:00Z`).toLocaleDateString("en-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`;

  return <section data-teacher-dashboard="daily-workspace" className="space-y-6">
    <section aria-labelledby="today-heading"><div><h2 id="today-heading" className="text-xl font-semibold text-slate-950">Today</h2><p className="text-sm text-slate-500">{new Date(`${now.date}T00:00:00Z`).toLocaleDateString("en-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}</p></div>
      {focus ? <article className={`mt-3 max-w-3xl rounded-xl border p-4 ${current ? "border-emerald-300 bg-emerald-50/70 shadow-sm" : "border-slate-200 bg-white"}`}><p className="text-xs font-bold uppercase tracking-wide text-slate-500">{current ? "Current Class" : "Next Class"}</p><div className="mt-3 sm:flex sm:items-start sm:justify-between sm:gap-5"><div><h3 className="text-lg font-semibold text-slate-950">{focus.className}</h3><p className="text-sm text-slate-600">{focus.subject}</p><p className="mt-3 text-sm font-medium text-slate-800">{focus.date !== now.date && `${formatDay(focus.date, now.date)} · `}{formatClock(focus.startTime)} – {formatClock(focus.endTime)}</p><p className="mt-1 text-xs text-slate-500">{focus.platform} · {students(focus)} Students</p>{current && <p className="mt-2 text-sm font-semibold text-orange-700">{focus.attendanceState === "OPEN" ? "Attendance In Progress" : "Attendance Pending"}</p>}</div><div className="mt-4 flex shrink-0 flex-wrap gap-2 sm:mt-0"><Button size="sm" variant="outline" onClick={() => setSelected(focus)}>Open Class</Button>{focusRaw?.platform_url && <Button size="sm" variant="outline" asChild><a href={String(focusRaw.platform_url)} target="_blank" rel="noreferrer">Open Platform<ExternalLink/></a></Button>}{current && <Button size="sm" onClick={() => props.openLesson(focus)}>{focus.attendanceState === "OPEN" ? "Continue Attendance" : "Take Attendance"}</Button>}</div></div></article> : <p className="mt-3 rounded-lg border bg-white px-4 py-3 text-sm font-medium text-slate-600">{todayLessons.length ? "No more classes today" : "No class today"}</p>}
    </section>

    <section aria-labelledby="actions-heading"><div className="flex items-center justify-between"><h2 id="actions-heading" className="text-base font-semibold">Action Required</h2>{actions.length > 3 && <button className="text-xs font-semibold text-sky-700" onClick={() => setAllActions((value) => !value)}>{allActions ? "Show less" : `View all (${actions.length})`}</button>}</div>{actions.length ? <div className="mt-2 max-w-3xl divide-y rounded-xl border bg-white px-3">{actions.slice(0, allActions ? undefined : 3).map((lesson) => { const status=primaryStatus(lesson,now.date,now.minutes); const calendarIssue=String(rawByKey.get(lesson.key)?.calendar_sync_status)==="FAILED"; return <div key={lesson.key} className="flex items-center gap-3 py-2.5"><span className={`size-2 rounded-full ${status==="ATTENDANCE REQUIRED"?"bg-orange-500":status==="NOW"?"bg-emerald-500":"bg-sky-400"}`}/><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{status==="ATTENDANCE REQUIRED"?"Attendance not completed":status==="NOW"?"Current class":lesson.isSubstitute?"Substitute lesson":lesson.type==="REPLACEMENT"?"Replacement lesson":calendarIssue?"Calendar sync issue":"View lesson"}</p><p className="truncate text-xs text-slate-500">{lesson.className} · {lesson.subject} · {formatDay(lesson.date,now.date)}, {formatClock(lesson.startTime)}</p></div><Button size="sm" variant="ghost" onClick={() => status==="ATTENDANCE REQUIRED"?props.openLesson(lesson):setSelected(lesson)}>{status==="ATTENDANCE REQUIRED"?"Complete":calendarIssue?"Review":"View"}</Button></div>;})}</div> : <p className="mt-2 text-sm text-slate-500">No action required</p>}</section>

    <section aria-labelledby="week-heading"><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 id="week-heading" className="text-lg font-semibold">This Week</h2><p className="text-xs text-slate-500">{range}</p></div><div className="flex rounded-lg border bg-white p-0.5" aria-label="Week navigation"><Button size="sm" variant="ghost" onClick={() => props.setWeekStart(addTimetableDays(props.weekStart,-7))}><ChevronLeft/>Previous</Button><Button size="sm" variant="ghost" onClick={() => props.setWeekStart(timetableWeekStart(now.date))}><CalendarDays/>Today</Button><Button size="sm" variant="ghost" onClick={() => props.setWeekStart(addTimetableDays(props.weekStart,7))}>Next<ChevronRight/></Button></div></div>
      <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Lesson filters">{(["ALL","ACTION","TODAY"] as Filter[]).map((value)=><button key={value} onClick={()=>setFilter(value)} className={`rounded-md px-2.5 py-1 text-xs font-medium ${filter===value?"bg-slate-800 text-white":"border bg-white text-slate-600"}`}>{value==="ALL"?"All":value==="ACTION"?"Action Needed":"Today"}</button>)}<button onClick={()=>setMoreOpen((value)=>!value)} aria-expanded={moreOpen} className="rounded-md border bg-white px-2.5 py-1 text-xs font-medium text-slate-600">More filters</button>{moreOpen&&(["EXTRA","REPLACEMENT","SUBSTITUTE","CANCELLED"] as Filter[]).map((value)=><button key={value} onClick={()=>setFilter(value)} className={`rounded-md px-2.5 py-1 text-xs ${filter===value?"bg-slate-700 text-white":"border bg-white text-slate-500"}`}>{value[0]+value.slice(1).toLowerCase()}</button>)}<details className="ml-auto text-xs text-slate-500"><summary className="cursor-pointer font-medium">Status guide</summary><p className="absolute right-6 z-10 mt-2 rounded-lg border bg-white p-2 shadow-sm">Green: now · Orange: attendance required · Grey: completed or cancelled</p></details></div>
      <div className="mt-3 hidden grid-cols-7 gap-1.5 md:grid" data-week-layout="desktop-grid">{DAYS.map((day,index)=>{const date=addTimetableDays(props.weekStart,index);const today=date===now.date;const dayLessons=filtered.filter((lesson)=>lesson.date===date);return <section key={day} data-today-column={today||undefined} className={`min-h-36 rounded-lg border p-1.5 ${today?"border-sky-300 bg-sky-50/60":"border-slate-200 bg-slate-50/40"}`}><header className="mb-1.5 px-1 py-1"><p className={`text-xs font-semibold ${today?"text-sky-900":"text-slate-700"}`}>{day}</p><p className={`text-[9px] ${today?"font-bold text-sky-700":"text-slate-400"}`}>{today?"TODAY · ":""}{date.slice(8)}</p></header><div className="space-y-1.5">{dayLessons.map((lesson)=><LessonCard key={lesson.key} lesson={lesson} today={now.date} minutes={now.minutes} open={setSelected}/>)}{!dayLessons.length&&<p className="px-1 py-2 text-[10px] text-slate-400">No lessons</p>}</div></section>})}</div>
      <div className="mt-3 space-y-2.5 md:hidden" data-week-layout="mobile-agenda">{DAYS.map((day,index)=>{const date=addTimetableDays(props.weekStart,index);const dayLessons=filtered.filter((lesson)=>lesson.date===date);return <section key={day} className={`rounded-lg border p-2.5 ${date===now.date?"border-sky-300 bg-sky-50/50":"bg-white"}`}><header className="mb-2 flex justify-between"><strong className="text-sm">{formatDay(date,now.date)}</strong><span className="text-xs text-slate-400">{date}</span></header><div className="space-y-1.5">{dayLessons.map((lesson)=><LessonCard key={lesson.key} lesson={lesson} today={now.date} minutes={now.minutes} open={setSelected}/>)}{!dayLessons.length&&<p className="py-1 text-xs text-slate-400">No lessons</p>}</div></section>})}</div>
      <div className="mt-3 flex flex-wrap gap-x-5 border-t pt-2 text-xs text-slate-500"><span>This week: <strong className="text-slate-700">{lessons.length} lessons</strong></span><span>Completed: <strong className="text-slate-700">{completed}</strong></span><span>Attendance pending: <strong className={pending?"text-orange-700":"text-slate-700"}>{pending}</strong></span></div>
    </section>

    <Dialog open={Boolean(selected)} onOpenChange={(open)=>!open&&setSelected(null)}><DialogContent className="sm:max-w-lg">{selected&&<><DialogHeader><DialogTitle>{selected.className} · {selected.subject}</DialogTitle><DialogDescription>{selected.date} · {formatClock(selected.startTime)} – {formatClock(selected.endTime)}</DialogDescription></DialogHeader><dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-sm"><dt className="text-slate-500">Platform</dt><dd>{selected.platform}</dd><dt className="text-slate-500">Students</dt><dd>{students(selected)}</dd><dt className="text-slate-500">Attendance</dt><dd>{primaryStatus(selected,now.date,now.minutes)}</dd><dt className="text-slate-500">Lesson note</dt><dd>{String(raw?.lesson_note??raw?.notes??"—")}</dd><dt className="text-slate-500">Calendar</dt><dd>{String(raw?.calendar_sync_status??"—").replaceAll("_"," ")}</dd>{selected.substituteTeacherName&&<><dt className="text-slate-500">Substitute</dt><dd>{selected.substituteTeacherName}</dd></>}</dl><div className="flex justify-end gap-2"><Button variant="outline" onClick={()=>setSelected(null)}>Close</Button>{raw?.platform_url&&<Button variant="outline" asChild><a href={String(raw.platform_url)} target="_blank" rel="noreferrer">Open Platform</a></Button>}<Button onClick={()=>{setSelected(null);props.openLesson(selected)}}>{selected.attendanceState==="OPEN"?"Continue Attendance":selected.attendanceState==="CLOSED"?"View Attendance":selected.attendanceState==="NOT_RECORDED"?"Complete Attendance":primaryStatus(selected,now.date,now.minutes)==="NOW"?"Take Attendance":"Open Class"}</Button></div></>}</DialogContent></Dialog>
  </section>;
}
