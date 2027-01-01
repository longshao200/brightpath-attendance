"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { ExportFileButton } from "@/components/export-file-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { addTimetableDays, buildTimetableDataset, centreCalendarHours, formatClock, mergeTimetableOccurrences, positionTimetableOverlaps, TIMETABLE_DAYS, timetableWeekStart, timeToMinutes, type TimetableLesson } from "@/lib/timetable";
import { classToneStyle, type LessonTeachers, type TeacherChip, type TeacherLabelColor } from "@/lib/teacher-label-colors";

type TeacherColorResolver = (teacherId: string | null | undefined) => TeacherLabelColor;
type View = "week" | "teacher";

/** Pixels per hour in the By teacher view, where cards keep their real length. */
const TEACHER_HOUR_HEIGHT = 64;
const NEUTRAL: TeacherLabelColor = { background: "#F1F5F9", border: "#CBD5E1", accent: "#94A3B8", text: "#0F172A", known: false };

// Attendance state labels. Cancelled and Replaced rows never reach the calendar (buildTimetableDataset hides them).
const STATUS: Record<string, { label: string; detail: string; className: string }> = {
  OPEN: { label: "Live", detail: "Live, QR open", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" },
  AVAILABLE: { label: "Ready", detail: "Ready to start attendance", className: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200" },
  NOT_RECORDED: { label: "Not marked", detail: "Attendance needed", className: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200" },
  CLOSED: { label: "Done", detail: "Attendance closed", className: "bg-slate-200/80 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
};

function malaysiaNow() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "00";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, minutes: Number(part("hour")) * 60 + Number(part("minute")) };
}

function rangeLabel(start: string, end: string) {
  const first = new Date(`${start}T00:00:00Z`); const last = new Date(`${end}T00:00:00Z`);
  const day = (value: Date, month: boolean) => value.toLocaleDateString("en-GB", { day: "numeric", month: month ? "short" : undefined, timeZone: "UTC" });
  return `${day(first, first.getUTCMonth() !== last.getUTCMonth())}–${day(last, true)} ${last.getUTCFullYear()}`;
}

function timeRange(lesson: TimetableLesson) {
  const start = formatClock(lesson.startTime); const end = formatClock(lesson.endTime);
  return `${start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start}–${end}`;
}

function hourLabel(minutes: number) {
  const hour = Math.floor(minutes / 60) % 24;
  return `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;
}

function initials(name: string) {
  const words = name.replace(/^(Mr|Ms|Mrs|Miss|Dr|Teacher)\.?\s+/i, "").trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
}

function dateLabel(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function TypeBadge({ type }: { type: string }) {
  if (type !== "EXTRA" && type !== "REPLACEMENT") return null;
  return <span className={`rounded px-1.5 py-px text-[9px] font-bold tracking-wide ${type === "EXTRA" ? "bg-teal-100 text-teal-800" : "bg-amber-100 text-amber-800"}`}>{type}</span>;
}

function StatusPill({ state }: { state?: string }) {
  const status = STATUS[state ?? ""];
  return status ? <span className={`shrink-0 rounded-full px-2 py-px text-[10px] font-bold ${status.className}`}>{status.label}</span> : null;
}

type CardLesson = TimetableLesson & { teacher: TeacherChip };

/**
 * Main Admin Centre calendar. Week view lists each hour's lessons one under another, so
 * cards never overlap however many teachers share a slot; By teacher gives each teacher
 * a column with true-length cards. Reads the same weekly dataset as the teacher timetable.
 */
export function CentreCalendar({ teachers, classes, upcoming, attendanceLessons, weekStart, setWeekStart, openLesson, lessonTeachers, teacherColor }: { teachers: Record<string, unknown>[]; classes: Record<string, unknown>[]; upcoming: Record<string, unknown>[]; attendanceLessons: Record<string, unknown>[]; weekStart: string; setWeekStart: (value: string) => void; openLesson?: (lesson: TimetableLesson) => void; lessonTeachers?: LessonTeachers; teacherColor?: TeacherColorResolver }) {
  const [now, setNow] = useState(malaysiaNow);
  useEffect(() => { const timer = window.setInterval(() => setNow(malaysiaNow()), 60000); return () => window.clearInterval(timer); }, []);
  const [view, setView] = useState<View>("week");
  const [teacherDay, setTeacherDay] = useState<string | null>(null);
  const [hiddenTeachers, setHiddenTeachers] = useState<Set<string>>(() => new Set());
  const [platformFilter, setPlatformFilter] = useState("ALL");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  useEffect(() => { if (!selectedKey) return; const close = (event: KeyboardEvent) => { if (event.key === "Escape") setSelectedKey(null); }; window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close); }, [selectedKey]);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [exporting, setExporting] = useState(false); const [exportError, setExportError] = useState("");
  const exportInProgress = useRef(false); const captureSource = useRef<HTMLDivElement>(null); const viewport = useRef<HTMLDivElement>(null);

  const weekEnd = addTimetableDays(weekStart, 6);
  const dates = TIMETABLE_DAYS.map((day, index) => ({ day, date: addTimetableDays(weekStart, index) }));
  const occurrences = mergeTimetableOccurrences(upcoming, attendanceLessons);
  const teamByKey = new Map(occurrences.map((row) => [String(row.occurrence_key ?? row.id), lessonTeachers?.(row) ?? []]));
  const chipFor = (lesson: TimetableLesson): TeacherChip => teamByKey.get(lesson.key)?.[0] ?? { id: lesson.teacherId, name: lesson.teacherName, color: teacherColor?.(lesson.teacherId) ?? NEUTRAL };
  const weekLessons: CardLesson[] = buildTimetableDataset(occurrences, classes, null, weekStart, weekEnd)
    .filter((lesson) => platformFilter === "ALL" || lesson.platformType === platformFilter)
    .map((lesson) => ({ ...lesson, teacher: chipFor(lesson) }));
  const lessons = weekLessons.filter((lesson) => !hiddenTeachers.has(lesson.teacher.id));
  const hours = centreCalendarHours(lessons);
  const activeDay = teacherDay && teacherDay >= weekStart && teacherDay <= weekEnd ? teacherDay : (now.date >= weekStart && now.date <= weekEnd ? now.date : weekStart);
  const selected = lessons.find((lesson) => lesson.key === selectedKey) ?? null;

  const teacherOptions = teachers.filter((row) => row.status !== "DISABLED").map((row) => {
    const id = String(row.id); const name = String(row.english_name ?? row.name ?? "Teacher");
    return { id, name, color: teacherColor?.(id) ?? NEUTRAL, count: weekLessons.filter((lesson) => lesson.teacher.id === id).length };
  });
  // Teaching Team lessons belong to no single teacher, so they get their own filter row.
  const teamLessons = weekLessons.filter((lesson) => lesson.teacher.name === "Teaching Team" && !lesson.teacher.id);
  if (teamLessons.length) teacherOptions.push({ id: "", name: "Teaching Team", color: teamLessons[0].teacher.color, count: teamLessons.length });
  const shownTeachers = teacherOptions.filter((option) => !hiddenTeachers.has(option.id));
  const teacherSummary = shownTeachers.length === teacherOptions.length ? "All teachers" : shownTeachers.length === 0 ? "No teachers" : `${shownTeachers.length} of ${teacherOptions.length} teachers`;
  const toggleTeacher = (id: string) => setHiddenTeachers((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const resetScroll = () => { if (viewport.current) { viewport.current.scrollTop = 0; viewport.current.scrollLeft = 0; } };
  const changeWeek = (amount: -7 | 7) => { setDatePickerOpen(false); setTeacherDay(null); setWeekStart(addTimetableDays(weekStart, amount)); resetScroll(); };
  const goToDate = (value: string) => { if (!value) return; setTeacherDay(value); setWeekStart(timetableWeekStart(value)); setDatePickerOpen(false); resetScroll(); };
  const showTeacherDay = (date: string) => { setTeacherDay(date); setView("teacher"); resetScroll(); };

  async function exportPng() {
    if (exportInProgress.current || !captureSource.current) return;
    exportInProgress.current = true; setExporting(true); setExportError("");
    try {
      const { exportTimetablePng } = await import("@/lib/timetable-png-export");
      await exportTimetablePng({ source: captureSource.current, weekStart });
    } catch { setExportError("Unable to generate timetable PNG. Please try again."); }
    finally { exportInProgress.current = false; setExporting(false); }
  }

  const card = (lesson: CardLesson, extra: { style?: CSSProperties; className?: string; showDetail?: boolean } = {}) => {
    const done = lesson.attendanceState === "CLOSED";
    const isSelected = lesson.key === selectedKey;
    return <button type="button" key={lesson.key} data-timetable-lesson data-centre-lesson={lesson.key} aria-pressed={isSelected} onClick={() => setSelectedKey(lesson.key)}
      title={`${lesson.className} · ${lesson.subject} · ${timeRange(lesson)} · ${lesson.teacher.name}`}
      style={{ ...(done ? {} : classToneStyle(lesson.teacher.color)), ...extra.style }}
      className={`flex w-full min-w-0 flex-col gap-0.5 rounded-[10px] border px-2 py-1.5 text-left transition-shadow hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 ${done ? "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" : "class-calm-card"} ${isSelected ? "ring-2 ring-[#0e3a5a] dark:ring-sky-300" : ""} ${extra.className ?? ""}`}>
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-medium"><span className="mr-auto whitespace-nowrap">{timeRange(lesson)}</span><StatusPill state={lesson.attendanceState} /><TypeBadge type={lesson.type} /></span>
      <strong className="text-[12.5px] font-bold leading-tight [overflow-wrap:anywhere]">{lesson.className}</strong>
      {extra.showDetail && <span className="text-[11px] opacity-80">{lesson.subject} · {lesson.platform}</span>}
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium"><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: lesson.teacher.color.background }} /><span className="truncate">{lesson.teacher.name}</span></span>
    </button>;
  };

  const nowMarker = <div key="now" data-centre-now className="flex items-center gap-1.5 text-[10px] font-bold text-red-700 dark:text-red-300"><span aria-hidden className="size-2 rounded-full bg-red-600" />NOW {formatClock(`${String(Math.floor(now.minutes / 60)).padStart(2, "0")}:${String(now.minutes % 60).padStart(2, "0")}`)}<span aria-hidden className="h-0.5 flex-1 rounded bg-red-600" /></div>;

  const weekGrid = <div className="min-w-[1000px]">
    <div data-timetable-time-header className="sticky top-0 z-20 grid grid-cols-[72px_repeat(7,minmax(0,1fr))] border-b border-[#dce7f3] bg-[#f3f7fc] shadow-[0_2px_6px_rgba(15,42,64,0.06)] dark:border-slate-700 dark:bg-slate-900">
      <div />
      {dates.map(({ day, date }) => {
        const count = lessons.filter((lesson) => lesson.date === date).length; const isToday = date === now.date;
        return <button type="button" key={date} onClick={() => showTeacherDay(date)} aria-label={`${day} ${date}, ${count} lessons, show by teacher`} aria-current={isToday ? "date" : undefined}
          className={`flex flex-col items-center gap-0.5 border-l border-[#e8eff7] px-2 py-3 hover:bg-sky-50 dark:border-slate-800 dark:hover:bg-slate-800 ${isToday ? "bg-[#e3f1f8] text-[#0e3a5a] dark:bg-slate-800 dark:text-sky-200" : "text-slate-900 dark:text-slate-100"}`}>
          <span className="text-xs font-semibold uppercase tracking-wider">{day}</span>
          <span className={`min-w-9 text-xl font-bold leading-tight ${isToday ? "rounded-full bg-[#0e3a5a] px-2 text-white dark:bg-sky-300 dark:text-slate-900" : ""}`}>{Number(date.slice(8))}</span>
          <span className="text-[11.5px] text-slate-500 dark:text-slate-400">{count ? `${count} lesson${count === 1 ? "" : "s"}` : "No lessons"}</span>
        </button>;
      })}
    </div>
    {hours.map((hour) => {
      const cells = dates.map(({ date }) => lessons.filter((lesson) => lesson.date === date && timeToMinutes(lesson.startTime) >= hour && timeToMinutes(lesson.startTime) < hour + 60));
      const busy = cells.some((cell) => cell.length);
      return <div key={hour} data-centre-hour={hour} className="grid grid-cols-[72px_repeat(7,minmax(0,1fr))] border-b border-[#e8eff7] last:border-b-0 dark:border-slate-800">
        <div className={`pr-2.5 text-right text-xs ${busy ? "pt-2.5 font-semibold text-slate-500" : "pt-2 text-slate-400"}`}>{hourLabel(hour)}</div>
        {dates.map(({ date }, index) => {
          const items = cells[index].map((lesson) => card(lesson));
          if (date === now.date && now.minutes >= hour && now.minutes < hour + 60) {
            const at = cells[index].findIndex((lesson) => timeToMinutes(lesson.startTime) > now.minutes);
            items.splice(at < 0 ? items.length : at, 0, nowMarker);
          }
          return <div key={date} className={`flex min-w-0 flex-col gap-1.5 border-l border-[#e8eff7] p-1.5 dark:border-slate-800 ${busy ? "" : "min-h-8"} ${date === now.date ? "bg-[#f7fbff] dark:bg-slate-900/60" : ""}`}>{items}</div>;
        })}
      </div>;
    })}
  </div>;

  const dayLessons = lessons.filter((lesson) => lesson.date === activeDay);
  const columns = [...new Map(dayLessons.map((lesson) => [lesson.teacher.id, lesson.teacher])).values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((teacher) => ({ teacher, lessons: positionTimetableOverlaps(dayLessons.filter((lesson) => lesson.teacher.id === teacher.id)) as (CardLesson & { lane: number; laneCount: number })[] }));
  const gridHeight = hours.length * TEACHER_HOUR_HEIGHT;
  const columnTemplate = `72px repeat(${Math.max(1, columns.length)}, minmax(170px, 1fr))`;
  const teacherGrid = <div>
    <div className="sticky left-0 top-0 z-30 flex flex-wrap gap-1.5 border-b border-[#dce7f3] bg-[#f3f7fc] px-3.5 py-3 dark:border-slate-700 dark:bg-slate-900">
      {dates.map(({ day, date }) => {
        const on = date === activeDay;
        return <button type="button" key={date} aria-pressed={on} onClick={() => setTeacherDay(date)}
          className={`h-9 rounded-[10px] border px-3 text-[13px] font-semibold ${on ? "border-[#0e3a5a] bg-[#0e3a5a] text-white dark:border-sky-300 dark:bg-sky-300 dark:text-slate-900" : "border-[#dce7f3] bg-white text-slate-800 hover:bg-sky-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"}`}>
          {day} {Number(date.slice(8))} · {lessons.filter((lesson) => lesson.date === date).length}
        </button>;
      })}
    </div>
    {!columns.length ? <p className="m-6 rounded-xl bg-slate-50 p-4 text-center text-sm text-slate-500 dark:bg-slate-900">No lessons scheduled for this day.</p> : <div style={{ minWidth: 72 + columns.length * 170 }}>
      <div data-timetable-time-header className="sticky top-[61px] z-20 grid border-b border-[#dce7f3] bg-white shadow-[0_2px_6px_rgba(15,42,64,0.06)] dark:border-slate-700 dark:bg-slate-950" style={{ gridTemplateColumns: columnTemplate }}>
        <div />
        {columns.map(({ teacher, lessons: list }) => <div key={teacher.id} className="flex flex-col items-center gap-0.5 border-l border-[#e8eff7] px-2 py-2.5 dark:border-slate-800">
          <span className="flex items-center gap-2 text-[13.5px] font-bold"><span aria-hidden className="size-2.5 rounded-full" style={{ background: teacher.color.background }} />{teacher.name}</span>
          <span className="text-[11.5px] text-slate-500 dark:text-slate-400">{list.length} lesson{list.length === 1 ? "" : "s"}</span>
        </div>)}
      </div>
      <div className="grid" style={{ gridTemplateColumns: columnTemplate }}>
        <div className="relative" style={{ height: gridHeight }}>
          {hours.map((hour, index) => <span key={hour} className="absolute right-2.5 text-xs font-semibold text-slate-500" style={{ top: index * TEACHER_HOUR_HEIGHT + 4 }}>{hourLabel(hour)}</span>)}
        </div>
        {columns.map(({ teacher, lessons: list }) => <div key={teacher.id} className="relative border-l border-[#e8eff7] dark:border-slate-800" style={{ height: gridHeight, backgroundImage: `repeating-linear-gradient(to bottom, var(--timetable-line, rgb(232 239 247)) 0, var(--timetable-line, rgb(232 239 247)) 1px, transparent 1px, transparent ${TEACHER_HOUR_HEIGHT}px)` }}>
          {activeDay === now.date && now.minutes >= hours[0] && now.minutes < hours[0] + gridHeight / TEACHER_HOUR_HEIGHT * 60 && <div aria-hidden data-centre-now className="absolute inset-x-0 z-0 h-0.5 bg-red-600" style={{ top: (now.minutes - hours[0]) / 60 * TEACHER_HOUR_HEIGHT }} />}
          {list.map((lesson) => {
            const top = (timeToMinutes(lesson.startTime) - hours[0]) / 60 * TEACHER_HOUR_HEIGHT + 2;
            const height = Math.max(30, (timeToMinutes(lesson.endTime) - timeToMinutes(lesson.startTime)) / 60 * TEACHER_HOUR_HEIGHT - 4);
            const width = 100 / lesson.laneCount;
            return card(lesson, { showDetail: height >= 76, className: "absolute z-10 overflow-hidden", style: { top, height, left: `calc(${lesson.lane * width}% + 4px)`, width: `calc(${width}% - 8px)` } });
          })}
        </div>)}
      </div>
    </div>}
  </div>;

  const selectedTeam = selected ? (teamByKey.get(selected.key) ?? []) : [];
  return <section aria-label="Centre Timetable">
    <div className="mb-4"><h2 className="text-2xl font-bold tracking-tight text-[#0f2a40] dark:text-slate-100">Centre Timetable</h2><p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Weekly schedule · Malaysia time</p></div>
    <div className="relative">
      <div className="min-w-0 rounded-2xl border border-[#dce7f3] bg-white shadow-[0_1px_2px_rgba(15,42,64,0.04)] dark:border-slate-700 dark:bg-slate-950">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3" aria-label="Timetable controls">
          <button type="button" aria-label="Previous week" onClick={() => changeWeek(-7)} className="grid size-9 place-items-center rounded-[10px] hover:bg-sky-50 dark:hover:bg-slate-800"><ChevronLeft className="size-4" /></button>
          <button type="button" aria-label="Next week" onClick={() => changeWeek(7)} className="grid size-9 place-items-center rounded-[10px] hover:bg-sky-50 dark:hover:bg-slate-800"><ChevronRight className="size-4" /></button>
          <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}>
            <PopoverTrigger asChild><button type="button" aria-label="Jump to date" className="h-9 rounded-[10px] px-2 text-base font-bold text-[#0f2a40] hover:bg-sky-50 dark:text-slate-100 dark:hover:bg-slate-800">{rangeLabel(weekStart, weekEnd)}</button></PopoverTrigger>
            <PopoverContent aria-label="Jump to date" className="w-64 p-3" align="start"><label className="block text-xs font-semibold text-slate-600">Select a date<input aria-label="Select a date" type="date" className="mt-2 block w-full rounded-md border border-slate-200 px-2 py-1.5 text-sm" onChange={(event) => goToDate(event.target.value)} /></label></PopoverContent>
          </Popover>
          <button type="button" onClick={() => goToDate(malaysiaNow().date)} className="h-8 rounded-full border border-[#dce7f3] bg-white px-3 text-[13px] font-semibold text-slate-700 hover:bg-sky-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">Today</button>
          <div className="flex-1" />
          <Popover>
            <PopoverTrigger asChild><button type="button" aria-label={`Teachers: ${teacherSummary}`} className="flex h-10 items-center gap-2.5 rounded-[10px] border border-[#dce7f3] bg-white pl-3 pr-2.5 text-[13px] font-semibold text-[#0f2a40] hover:bg-sky-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100">
              <span aria-hidden className="flex">{shownTeachers.slice(0, 4).map((option) => <span key={option.id} className="-ml-1.5 grid size-6 place-items-center rounded-full border-2 border-white text-[9.5px] font-bold first:ml-0 dark:border-slate-950" style={{ background: option.color.background, color: option.color.text }}>{initials(option.name)}</span>)}</span>
              {teacherSummary}<ChevronDown className="size-3.5 text-slate-500" />
            </button></PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-2" aria-label="Choose teachers">
              <div className="flex items-center justify-between px-2 pb-2 pt-1"><span className="text-xs font-bold tracking-wide text-slate-500">TEACHERS</span><button type="button" onClick={() => setHiddenTeachers(new Set())} className="rounded-md px-2 py-1 text-[12.5px] font-semibold text-[#0e3a5a] hover:bg-sky-50 dark:text-sky-300">Select all</button></div>
              <div className="max-h-80 overflow-y-auto">
                {teacherOptions.map((option) => { const on = !hiddenTeachers.has(option.id); return <button type="button" role="checkbox" aria-checked={on} key={option.id} onClick={() => toggleTeacher(option.id)} className="flex h-10 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] hover:bg-slate-50 dark:hover:bg-slate-800">
                  <span aria-hidden className={`grid size-[18px] place-items-center rounded-[5px] border ${on ? "border-[#0e3a5a] bg-[#0e3a5a] text-white" : "border-slate-300 bg-white"}`}>{on && <Check className="size-3" strokeWidth={3.2} />}</span>
                  <span aria-hidden className="grid size-[26px] place-items-center rounded-full text-[10px] font-bold" style={{ background: option.color.background, color: option.color.text, opacity: on ? 1 : 0.4 }}>{initials(option.name)}</span>
                  <span className="min-w-0 flex-1 truncate">{option.name}</span><span className="text-xs text-slate-500">{option.count}</span>
                </button>; })}
              </div>
            </PopoverContent>
          </Popover>
          <Select value={platformFilter} onValueChange={setPlatformFilter}><SelectTrigger aria-label="Platform" className="h-10 w-36 rounded-[10px] border-[#dce7f3] bg-white"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">All Platforms</SelectItem><SelectItem value="ZOOM">Zoom</SelectItem><SelectItem value="GOOGLE_MEET">Google Meet</SelectItem><SelectItem value="MICROSOFT_TEAMS">Microsoft Teams</SelectItem><SelectItem value="OTHER">Other</SelectItem></SelectContent></Select>
          <div role="group" aria-label="Calendar view" className="flex rounded-[11px] bg-[#eef3f8] p-[3px] dark:bg-slate-800">
            {([["week", "Week"], ["teacher", "By teacher"]] as const).map(([value, label]) => <button type="button" key={value} aria-pressed={view === value} onClick={() => { setView(value); resetScroll(); }}
              className={`h-[34px] rounded-[9px] px-4 text-[13px] font-semibold ${view === value ? "bg-white text-[#0e3a5a] shadow-[0_1px_3px_rgba(15,42,64,0.15)] dark:bg-slate-950 dark:text-sky-200" : "text-slate-500 dark:text-slate-400"}`}>{label}</button>)}
          </div>
          <ExportFileButton format="png" loading={exporting} onExport={exportPng} />
        </div>
        {exportError && <p role="alert" className="mx-4 mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{exportError}</p>}
        <div ref={viewport} data-centre-scroll className="h-[min(720px,calc(100vh-14rem))] min-h-[460px] overflow-auto rounded-b-2xl border-t border-[#dce7f3] dark:border-slate-700">
          <div ref={captureSource} data-timetable-capture-source="true" data-centre-view={view} className="bg-white dark:bg-slate-950">{view === "week" ? weekGrid : teacherGrid}</div>
        </div>
      </div>
      {selected && <aside aria-label="Lesson details" className="fixed bottom-4 right-4 top-20 z-40 flex w-[min(360px,calc(100vw-2rem))] flex-col gap-4 overflow-y-auto rounded-2xl border border-[#dce7f3] bg-white p-5 shadow-[0_16px_40px_rgba(15,42,64,0.18)] dark:border-slate-700 dark:bg-slate-950">
        <div className="flex items-center justify-between gap-2">
          {STATUS[selected.attendanceState ?? ""] ? <span className={`rounded-full px-3 py-1 text-xs font-bold ${STATUS[selected.attendanceState ?? ""].className}`}>{STATUS[selected.attendanceState ?? ""].detail}</span> : <span className="rounded-full bg-sky-50 px-3 py-1 text-xs font-bold text-sky-800">Upcoming</span>}
          <button type="button" aria-label="Close lesson details" onClick={() => setSelectedKey(null)} className="grid size-9 place-items-center rounded-[10px] border border-[#dce7f3] hover:bg-slate-50 dark:border-slate-700"><X className="size-4" /></button>
        </div>
        <div><h3 className="text-xl font-bold tracking-tight">{selected.className}</h3><p className="mt-1 text-sm text-slate-500">{selected.subject}</p></div>
        <dl className="grid grid-cols-[88px_1fr] gap-y-2.5 rounded-xl bg-[#f5faff] p-3.5 text-[13.5px] dark:bg-slate-900">
          <dt className="text-slate-500">Date</dt><dd className="font-medium">{dateLabel(selected.date)}</dd>
          <dt className="text-slate-500">Time</dt><dd className="font-medium">{timeRange(selected)}</dd>
          <dt className="text-slate-500">Teacher</dt><dd className="flex flex-wrap gap-x-3 gap-y-1 font-medium">{(selectedTeam.length ? selectedTeam : [selected.teacher]).map((member) => <span key={member.id} className="flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-full" style={{ background: member.color.background }} />{member.name}</span>)}</dd>
          <dt className="text-slate-500">Type</dt><dd className="font-medium">{selected.type}{selected.type === "REPLACEMENT" && selected.originalOccurrenceDate ? ` · replaces ${dateLabel(selected.originalOccurrenceDate)}` : ""}</dd>
          <dt className="text-slate-500">Platform</dt><dd className="font-medium">{selected.platform}</dd>
        </dl>
        {openLesson && <button type="button" onClick={() => openLesson(selected)} className="h-11 rounded-xl bg-[#0e3a5a] px-4 text-sm font-semibold text-white hover:bg-[#0a304b]">Open lesson</button>}
      </aside>}
    </div>
    <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-500">
      {Object.entries(STATUS).map(([key, status]) => <span key={key} className="flex items-center gap-1.5"><span className={`rounded-full px-2 py-px text-[10px] font-bold ${status.className}`}>{status.label}</span>{status.detail}</span>)}
      <span>Card colour = teacher.</span>
    </div>
  </section>;
}
