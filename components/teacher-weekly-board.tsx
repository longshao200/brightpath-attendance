"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { addTimetableDays, buildTimetableDataset, formatClock, isActionRequiredLesson, timetableClassColorIndex, timetableWeekStart, timeToMinutes, type TimetableLesson } from "@/lib/timetable";

import { qrWindow } from "@/lib/lesson-qr-window";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const UPCOMING_TONES = [
  "border-blue-300 bg-blue-100/80",
  "border-amber-300 bg-amber-100/80",
  "border-violet-300 bg-violet-100/80",
  "border-teal-300 bg-teal-100/80",
  "border-rose-300 bg-rose-100/80",
];
type PrimaryStatus = "NOW" | "UPCOMING" | "ATTENDANCE REQUIRED" | "COMPLETED" | "CANCELLED";
type Filter = "ALL" | "ACTION" | "TODAY" | "UPCOMING" | "COMPLETED" | "EXTRA" | "REPLACEMENT";

function malaysiaNow() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "00";
  return { date: `${value("year")}-${value("month")}-${value("day")}`, minutes: Number(value("hour")) * 60 + Number(value("minute")) + (Date.now()%60_000)/60_000 };
}

function mergeOccurrences(upcoming: Record<string, unknown>[], attendance: Record<string, unknown>[]) {
  const rows = new Map<string, Record<string, unknown>>();
  upcoming.forEach((row) => rows.set(String(row.occurrence_key), row));
  attendance.forEach((row) => rows.set(String(row.occurrence_key), row));
  return [...rows.values()];
}

function lessonScanWindow(lesson: TimetableLesson,today: string,minutes: number){
  return qrWindow({lesson_date:lesson.date,start_time:lesson.startTime,end_time:lesson.endTime,qr_expires_at:lesson.qrExpiresAt},new Date(`${today}T00:00:00+08:00`).getTime()+minutes*60_000);
}

function primaryStatus(lesson: TimetableLesson, today: string, minutes: number): PrimaryStatus {
  if (lesson.status === "CANCELLED") return "CANCELLED";
  if (lesson.attendanceState === "CLOSED") return "COMPLETED";
  const window=lessonScanWindow(lesson,today,minutes);
  if (window.active && !lesson.qrBlocked) return "NOW";
  if (Number.isFinite(window.start) && new Date(`${today}T00:00:00+08:00`).getTime()+minutes*60_000 >= window.start) return "ATTENDANCE REQUIRED";
  return "UPCOMING";
}

function secondaryBadge(lesson: TimetableLesson) {
  if (lesson.status === "CANCELLED") return lesson.type;
  return lesson.type === "EXTRA" || lesson.type === "REPLACEMENT" ? lesson.type : null;
}

function cardTone(lesson: TimetableLesson, status: PrimaryStatus) {
  if (status === "CANCELLED") return "border-slate-200 bg-slate-100 text-slate-500";
  if (status === "NOW") return "border-emerald-500 bg-emerald-100 text-emerald-950 shadow-sm ring-1 ring-emerald-200";
  if (status === "ATTENDANCE REQUIRED") return "border-orange-400 bg-orange-100 text-orange-950";
  if (status === "COMPLETED") return "border-slate-200 bg-slate-100/80 text-slate-500";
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

function formatWeekRange(start: string, end: string) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];
  const format = (date: string) => {
    const [, month, day] = date.split("-").map(Number);
    return `${day} ${months[month - 1]}`;
  };
  return `${format(start)} – ${format(end)}`;
}

function LessonCard({ lesson, today, minutes, open, surface }: { surface?: import("react").CSSProperties; lesson: TimetableLesson; today: string; minutes: number; open: (lesson: TimetableLesson) => void }) {
  const status = primaryStatus(lesson, today, minutes); const badge = secondaryBadge(lesson);
  return <button type="button" data-primary-status={status} style={status === "UPCOMING" ? surface : undefined} onClick={() => open(lesson)} className={`w-full rounded-lg border p-2.5 text-left transition hover:shadow-sm focus-visible:outline-2 focus-visible:outline-sky-700 ${status === "UPCOMING" && surface ? "class-tone-card" : cardTone(lesson, status)}`}>
    <div className="flex items-start justify-between gap-1"><strong className={`text-xs ${status === "CANCELLED" ? "line-through" : ""}`}>{lesson.className}</strong>{badge && <span data-secondary-badge className="rounded border border-current/15 bg-white/60 px-1 py-0.5 text-[8px] font-bold tracking-wide opacity-80">{badge}</span>}</div>
    <p className="mt-0.5 truncate text-[11px] opacity-75">{lesson.subject}</p><p className="mt-1.5 text-[10px] font-semibold">{timeRange(lesson)}</p><div className="mt-2 flex flex-wrap items-center gap-1.5"><span className="max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">{lesson.teacherName}</span><span className="text-[9px] text-slate-500">{lesson.platformType?.replaceAll("_", " ")}</span></div><p className="mt-2 text-[9px] font-bold tracking-wide">{status === "ATTENDANCE REQUIRED" ? "QR Scan Closed" : status}</p>
  </button>;
}

export function TeacherWeeklyBoard(props: { lessonSurface?: (row: Record<string, unknown>) => import("react").CSSProperties; teacherId: string | null; teachers: Record<string, unknown>[]; classes: Record<string, unknown>[]; classStudents?: Record<string, unknown>[]; upcoming: Record<string, unknown>[]; attendanceLessons: Record<string, unknown>[]; weekStart: string; setWeekStart: (value: string) => void; openClass: (lesson: TimetableLesson) => void; openLesson: (lesson: TimetableLesson) => Promise<boolean>; attendanceBusy?: string }) {
  const [clock,setClock]=useState(()=>Date.now());
  const now = malaysiaNow();
  // Wake at exact QR boundaries, independently of server refresh/polling.
  useEffect(()=>{
    const current=Date.now();
    const boundaries=[...props.upcoming,...props.attendanceLessons].flatMap(row=>{
      const session=row.session as Record<string,unknown>|undefined;
      const window=qrWindow({...row,qr_expires_at:session?.qr_expires_at??row.qr_expires_at},current);
      return [window.start,window.expiry];
    }).filter(value=>Number.isFinite(value)&&value>current);
    const timer=boundaries.length?window.setTimeout(()=>setClock(Date.now()),Math.min(Math.min(...boundaries)-current,2_147_483_647)):undefined;
    const focus=()=>setClock(Date.now());window.addEventListener('focus',focus);
    return ()=>{window.clearTimeout(timer);window.removeEventListener('focus',focus);};
  },[props.upcoming,props.attendanceLessons,clock]);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<Filter>("ALL"); const [moreOpen, setMoreOpen] = useState(false); const [allActions, setAllActions] = useState(false); const [selectedSnapshot, setSelected] = useState<TimetableLesson | null>(null); const [selectedDate, setSelectedDate] = useState(() => timetableWeekStart(now.date) === props.weekStart ? now.date : props.weekStart);
  const weekEnd = addTimetableDays(props.weekStart, 6); const allRows = useMemo(() => mergeOccurrences(props.upcoming, props.attendanceLessons), [props.upcoming, props.attendanceLessons]);
  const rawByKey = useMemo(() => new Map(allRows.map((row) => [String(row.occurrence_key), row])), [allRows]);
  const lessons = useMemo(() => props.teacherId ? buildTimetableDataset(allRows, props.classes, props.teacherId, props.weekStart, weekEnd).map(lesson=>{
    const row=rawByKey.get(lesson.key);const session=row?.session as Record<string,unknown>|undefined;
    const expiry=session?.qr_expires_at??row?.qr_expires_at;
    return {...lesson,attendanceState:String(session?.status??lesson.attendanceState),qrExpiresAt:expiry?String(expiry):null,qrBlocked:Boolean(session?.qr_revoked)};
  }) : [], [allRows, rawByKey, props.classes, props.teacherId, props.weekStart, weekEnd]);
  const current = lessons.find((lesson) => primaryStatus(lesson, now.date, now.minutes) === "NOW");
  const next = lessons.find((lesson) => primaryStatus(lesson, now.date, now.minutes) === "UPCOMING" && timeToMinutes(lesson.startTime) > now.minutes);
  const focus = current ?? next; const todayLessons = lessons.filter((lesson) => lesson.date === now.date && lesson.status !== "CANCELLED");
  const actionPriority = (lesson: TimetableLesson) => primaryStatus(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED" ? 0 : primaryStatus(lesson, now.date, now.minutes) === "NOW" ? 1 : 2;
  const actions = lessons.filter((lesson) => isActionRequiredLesson(lesson, primaryStatus(lesson, now.date, now.minutes), String(rawByKey.get(lesson.key)?.calendar_sync_status ?? ""))).sort((a, b) => actionPriority(a) - actionPriority(b) || `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
  const filtered = lessons.filter((lesson) => filter === "ALL" || filter === "TODAY" && lesson.date === now.date || filter === "ACTION" && actions.includes(lesson) || filter === "UPCOMING" && primaryStatus(lesson, now.date, now.minutes) === "UPCOMING" || filter === "COMPLETED" && primaryStatus(lesson, now.date, now.minutes) === "COMPLETED" || filter === "EXTRA" && lesson.type === "EXTRA" || filter === "REPLACEMENT" && lesson.type === "REPLACEMENT");
  const selected = lessons.find((lesson) => lesson.key === selectedSnapshot?.key) ?? null;
  const raw = selected ? rawByKey.get(selected.key) : undefined; const focusRaw = focus ? rawByKey.get(focus.key) : undefined;
  const students = (lesson: TimetableLesson) => Number(props.classes.find((row) => String(row.id) === lesson.classId)?.student_count ?? props.classStudents?.filter((row) => String(row.class_id) === lesson.classId).length ?? 0);
  const completed = lessons.filter((lesson) => primaryStatus(lesson, now.date, now.minutes) === "COMPLETED").length; const pending = lessons.filter((lesson) => primaryStatus(lesson, now.date, now.minutes) === "ATTENDANCE REQUIRED").length;
  const range = formatWeekRange(props.weekStart, weekEnd);
  const canOpenClass = (lesson: TimetableLesson) => props.classes.some((row) => String(row.id) === lesson.classId);
  const openClass = (lesson: TimetableLesson) => { if (canOpenClass(lesson)) { setSelected(null); props.openClass(lesson); } };
  const attendanceLabel = (lesson: TimetableLesson) => {
    if (lesson.status === "CANCELLED" || lesson.status === "REPLACED" || lesson.attendanceState === "REPLACED") return null;
    if (lesson.attendanceState === "CLOSED") return "View Attendance";
    const status = primaryStatus(lesson, now.date, now.minutes);
    if (status === "NOW" && (lesson.attendanceState === "NOT_RECORDED" || lesson.attendanceState === "AVAILABLE")) return "Take Attendance";
    if (status === "ATTENDANCE REQUIRED") return "Complete Attendance";
    if (lesson.attendanceState === "OPEN") return "Continue Attendance";
    return null;
  };
  const openAttendance = async (lesson: TimetableLesson, closeDetails = false) => {
    if (!attendanceLabel(lesson) || props.attendanceBusy === lesson.key) return;
    const opened = await props.openLesson(lesson);
    if (opened && closeDetails) setSelected(null);
  };

  const chooseDate = (value: string) => { if (value) { setSelectedDate(value); props.setWeekStart(timetableWeekStart(value)); } };
  const changeWeek = (amount: -7 | 7) => { setSelectedDate(""); props.setWeekStart(addTimetableDays(props.weekStart, amount)); };
  const openDatePicker = () => {
    const input = dateInputRef.current;
    if (!input) return;
    if (typeof input.showPicker === "function") input.showPicker();
    else input.click();
  };

  return <section data-teacher-dashboard="daily-workspace" className="space-y-4">
    <header className="border-b border-slate-200 pb-3">
      <h2 className="text-2xl font-semibold tracking-tight text-slate-950">Schedule Board</h2>
    </header>

    <div className="grid items-start gap-3 lg:grid-cols-2">
    <section aria-labelledby="today-heading" className="rounded-xl border border-slate-200 bg-white p-3"><div className="sr-only"><h2 id="today-heading">Today</h2></div>
      {focus ? <article><p className="text-xs font-semibold text-slate-500">{current ? "Current Class" : "Next Class"}</p><div className="mt-2 flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold text-slate-950">{focus.className}</h3><p className="text-sm text-slate-600">{focus.subject}</p><p className="mt-2 text-sm font-medium tabular-nums text-slate-800">{formatClock(focus.startTime)} – {formatClock(focus.endTime)}</p><p className="mt-0.5 text-xs text-slate-500">{focus.platform} · {students(focus)} Students</p>{current && <p className="mt-1.5 text-xs font-semibold text-orange-700">{focus.attendanceState === "OPEN" ? "Attendance In Progress" : "Attendance Pending"}</p>}</div><div className="flex shrink-0 flex-wrap gap-2"><Button size="sm" variant="outline" disabled={!canOpenClass(focus)} title={canOpenClass(focus)?"Open Class Detail":"Class unavailable"} onClick={() => openClass(focus)}>Open Class</Button>{Boolean(focusRaw?.platform_url) && <Button size="sm" variant="outline" asChild><a href={String(focusRaw?.platform_url)} target="_blank" rel="noreferrer" aria-label="Open Platform"><ExternalLink/></a></Button>}{current && attendanceLabel(focus) && <Button size="sm" disabled={props.attendanceBusy===focus.key} onClick={() => void openAttendance(focus)}>{props.attendanceBusy===focus.key?"Opening…":attendanceLabel(focus)}</Button>}</div></div></article> : <p className="py-1 text-sm font-medium text-slate-600">{todayLessons.length ? "No more classes today" : "No class today"}</p>}
    </section>

    <section aria-labelledby="actions-heading" className="rounded-xl border border-slate-200 bg-white p-3"><div className="flex items-center justify-between"><h2 id="actions-heading" className="text-sm font-semibold">Action Required</h2>{actions.length > 3 && <button className="text-xs font-semibold text-sky-700" onClick={() => setAllActions((value) => !value)}>{allActions ? "Show less" : `View all (${actions.length})`}</button>}</div>{actions.length ? <div className="mt-1 divide-y">{actions.slice(0, allActions ? undefined : 3).map((lesson) => { const status=primaryStatus(lesson,now.date,now.minutes); const calendarIssue=["FAILED","PARTIAL_FAILED"].includes(String(rawByKey.get(lesson.key)?.calendar_sync_status)); return <div key={lesson.key} className="flex items-center gap-2 py-2"><span className={`size-2 rounded-full ${status==="ATTENDANCE REQUIRED"?"bg-orange-500":status==="NOW"?"bg-emerald-500":"bg-sky-500"}`}/><div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold">{status==="ATTENDANCE REQUIRED"?"Attendance not completed":status==="NOW"?"Current class":calendarIssue?"Calendar sync issue":"Action needed"}</p><p className="truncate text-[11px] text-slate-500">{lesson.className} · {lesson.subject} · {formatDay(lesson.date,now.date)}, {formatClock(lesson.startTime)}</p></div><Button size="sm" variant="ghost" disabled={status==="ATTENDANCE REQUIRED"&&props.attendanceBusy===lesson.key} onClick={() => status==="ATTENDANCE REQUIRED"?void openAttendance(lesson):setSelected(lesson)}>{status==="ATTENDANCE REQUIRED"?(props.attendanceBusy===lesson.key?"Opening…":"Complete Attendance"):calendarIssue?"Review":"View"}</Button></div>;})}</div> : <p className="mt-2 text-sm text-slate-500">No action required</p>}</section>
    </div>

    <section aria-labelledby="week-heading"><h2 id="week-heading" className="sr-only">Weekly schedule</h2>
      <div className="flex flex-wrap items-center gap-2" aria-label="Schedule board controls">
        <div className="flex flex-wrap items-center gap-2" aria-label="Lesson filters">{(["ALL","ACTION","TODAY"] as Filter[]).map((value)=><button key={value} onClick={()=>setFilter(value)} className={`rounded-md px-2.5 py-1 text-xs font-medium ${filter===value?"bg-slate-800 text-white":"border border-slate-200 bg-white text-slate-600"}`}>{value==="ALL"?"All":value==="ACTION"?"Action Needed":"Today"}</button>)}<button onClick={()=>setMoreOpen((value)=>!value)} aria-expanded={moreOpen} className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600">More filters</button>{moreOpen&&(["UPCOMING","COMPLETED","EXTRA","REPLACEMENT"] as Filter[]).map((value)=><button key={value} onClick={()=>setFilter(value)} className={`rounded-md px-2.5 py-1 text-xs ${filter===value?"bg-slate-700 text-white":"border border-slate-200 bg-white text-slate-500"}`}>{value[0]+value.slice(1).toLowerCase()}</button>)}</div>
        <nav className="ml-auto flex flex-wrap items-center justify-end gap-1 rounded-lg border border-slate-200 bg-white p-0.5" aria-label="Week navigation">
          <Button size="sm" variant="ghost" onClick={() => changeWeek(-7)}><ChevronLeft/>Previous</Button>
          <button type="button" aria-label="Choose week or date" onClick={openDatePicker} className="whitespace-nowrap rounded-md px-2 py-1.5 text-center text-xs font-semibold tabular-nums text-slate-700 transition hover:bg-slate-50 hover:text-sky-800 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-700"><span aria-live="polite">{range}</span></button>
          <input ref={dateInputRef} aria-label="Choose week or date" tabIndex={-1} type="date" value={selectedDate} onChange={(event)=>chooseDate(event.target.value)} className="sr-only"/>
          <Button size="sm" variant="ghost" onClick={() => changeWeek(7)}>Next<ChevronRight/></Button>
          <Button size="sm" variant="ghost" onClick={() => { const current = malaysiaNow(); setSelectedDate(current.date); props.setWeekStart(timetableWeekStart(current.date)); setFilter("ALL"); setMoreOpen(false); }}>Reset</Button>
        </nav>
      </div>
      <div className="mt-3 hidden grid-cols-7 gap-1.5 md:grid" data-week-layout="desktop-grid">{DAYS.map((day,index)=>{const date=addTimetableDays(props.weekStart,index);const today=date===now.date;const isSelected=date===selectedDate;const dayLessons=filtered.filter((lesson)=>lesson.date===date);return <section key={day} data-today-column={today||undefined} data-selected-column={isSelected||undefined} aria-current={isSelected?"date":undefined} className={`min-h-36 rounded-lg border p-1.5 ${isSelected?"border-sky-300 bg-sky-50/60":"border-slate-200 bg-slate-50/40"}`}><header className="mb-1.5 px-1 py-1"><p className={`text-xs font-semibold ${isSelected?"text-sky-900":"text-slate-700"}`}>{day}</p><p className={`text-[9px] ${today?"font-bold text-sky-700":"text-slate-400"}`}>{today?"TODAY · ":""}{date.slice(8)}</p></header><div className="space-y-1.5">{dayLessons.map((lesson)=><LessonCard key={lesson.key} surface={props.lessonSurface?.(rawByKey.get(lesson.key) ?? {})} lesson={lesson} today={now.date} minutes={now.minutes} open={setSelected}/>)}{!dayLessons.length&&<p className="px-1 py-2 text-[10px] text-slate-400">No lessons</p>}</div></section>})}</div>
      <div className="mt-3 space-y-2.5 md:hidden" data-week-layout="mobile-agenda">{DAYS.map((day,index)=>{const date=addTimetableDays(props.weekStart,index);const isSelected=date===selectedDate;const dayLessons=filtered.filter((lesson)=>lesson.date===date);return <section key={day} data-selected-day={isSelected||undefined} aria-current={isSelected?"date":undefined} className={`rounded-lg border p-2.5 ${isSelected?"border-sky-300 bg-sky-50/50":"bg-white"}`}><header className="mb-2 flex justify-between"><strong className="text-sm">{formatDay(date,now.date)}</strong><span className="text-xs text-slate-400">{date}</span></header><div className="space-y-1.5">{dayLessons.map((lesson)=><LessonCard key={lesson.key} surface={props.lessonSurface?.(rawByKey.get(lesson.key) ?? {})} lesson={lesson} today={now.date} minutes={now.minutes} open={setSelected}/>)}{!dayLessons.length&&<p className="py-1 text-xs text-slate-400">No lessons</p>}</div></section>})}</div>
      <div className="mt-3 flex flex-wrap gap-x-5 border-t pt-2 text-xs text-slate-500"><span>This week: <strong className="text-slate-700">{lessons.length} lessons</strong></span><span>Completed: <strong className="text-slate-700">{completed}</strong></span><span>Attendance pending: <strong className={pending?"text-orange-700":"text-slate-700"}>{pending}</strong></span></div>
    </section>

    <Dialog open={Boolean(selected)} onOpenChange={(open)=>!open&&setSelected(null)}><DialogContent className="sm:max-w-lg">{selected&&<><DialogHeader><DialogTitle>{selected.className} · {selected.subject}</DialogTitle><DialogDescription>Lesson details</DialogDescription></DialogHeader><dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-sm"><dt className="text-slate-500">Class</dt><dd>{selected.className}</dd><dt className="text-slate-500">Subject</dt><dd>{selected.subject}</dd><dt className="text-slate-500">Date</dt><dd>{selected.date}</dd><dt className="text-slate-500">Start time</dt><dd>{formatClock(selected.startTime)}</dd><dt className="text-slate-500">End time</dt><dd>{formatClock(selected.endTime)}</dd><dt className="text-slate-500">Platform</dt><dd>{selected.platform}</dd><dt className="text-slate-500">Students</dt><dd>{students(selected)}</dd><dt className="text-slate-500">Status</dt><dd>{primaryStatus(selected,now.date,now.minutes) === "ATTENDANCE REQUIRED" ? "QR Scan Closed" : primaryStatus(selected,now.date,now.minutes)}</dd><dt className="text-slate-500">Lesson type</dt><dd>{selected.type}</dd>{selected.type==="REPLACEMENT"&&selected.originalOccurrenceDate&&<><dt className="text-slate-500">Replaces</dt><dd>{new Date(`${selected.originalOccurrenceDate}T00:00:00Z`).toLocaleDateString("en-MY",{weekday:"long",day:"numeric",month:"short",year:"numeric",timeZone:"UTC"})}</dd></>}<dt className="text-slate-500">Lesson note</dt><dd>{String(raw?.lesson_note??raw?.notes??"—")}</dd><dt className="text-slate-500">Calendar</dt><dd>{String(raw?.calendar_sync_status??"—").replaceAll("_"," ")}</dd></dl><div className="flex flex-wrap justify-end gap-2">{selected.status !== "CANCELLED" && Boolean(raw?.platform_url)&&<Button variant="outline" asChild><a href={String(raw?.platform_url)} target="_blank" rel="noreferrer">Open Platform</a></Button>}<Button variant="outline" disabled={!canOpenClass(selected)} title={canOpenClass(selected)?"Open Class Detail":"Class unavailable"} onClick={()=>openClass(selected)}>Open Class</Button>{attendanceLabel(selected)&&<Button disabled={props.attendanceBusy===selected.key} onClick={()=>void openAttendance(selected,true)}>{props.attendanceBusy===selected.key?"Opening…":attendanceLabel(selected)}</Button>}</div></>}</DialogContent></Dialog>
  </section>;
}
