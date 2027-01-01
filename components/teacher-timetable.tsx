"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ExportFileButton } from "@/components/export-file-button";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { addTimetableDays, buildTimetableDataset, formatClock, positionTimetableOverlaps, TIMETABLE_DAYS, timetableWeekStart, visibleTimetableRange, type TimetableLesson } from "@/lib/timetable";
import { timetableDateHeaderOffset, timetableGridTemplate, timetableIntervalPixels } from "@/lib/timetable-geometry.mjs";
import type { LessonTeachers, TeacherChip, TeacherLabelColor } from "@/lib/teacher-label-colors";

const HOUR_COLUMN_WIDTH = 88;
const DAY_COLUMN_WIDTH = 84;
const LANE_HEIGHT = 84;
// Neutral card used when no teacher color resolver is supplied.
const TEACHER_TONE_FALLBACK = "border-slate-300 bg-slate-50 text-slate-900";
type TeacherColorResolver = (teacherId: string | null | undefined) => TeacherLabelColor;

function rangeLabel(start: string, end: string) {
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" };
  const first = new Date(`${start}T00:00:00Z`); const last = new Date(`${end}T00:00:00Z`);
  return `${first.toLocaleDateString("en-GB", { ...options, year: first.getUTCFullYear() === last.getUTCFullYear() ? undefined : "numeric" })}–${last.toLocaleDateString("en-GB", options)}`;
}

function mergeOccurrences(upcoming: Record<string, unknown>[], attendance: Record<string, unknown>[]) {
  const rows = new Map<string, Record<string, unknown>>();
  upcoming.forEach((row) => rows.set(String(row.occurrence_key), row));
  attendance.forEach((row) => rows.set(String(row.occurrence_key), row));
  return [...rows.values()];
}

function compactTimeRange(lesson: TimetableLesson) {
  const start = formatClock(lesson.startTime); const end = formatClock(lesson.endTime);
  return `${start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start}–${end}`;
}

// Lesson status and Attendance state tones take precedence; otherwise the card
// uses the assigned Teacher's color (by teacher_id), replacing the old
// class-ID palette.
function tone(lesson: TimetableLesson, teacherColor?: TeacherColorResolver): { className: string; style?: CSSProperties; teacherColor?: string } {
  if (lesson.status === "CANCELLED") return { className: "border-slate-300 bg-slate-100 text-slate-500" };
  if (lesson.attendanceState === "NOT_RECORDED") return { className: "border-orange-300 bg-orange-50 text-orange-950" };
  if (lesson.attendanceState === "AVAILABLE" || lesson.attendanceState === "OPEN") return { className: "border-emerald-500 bg-emerald-50 text-emerald-950 ring-2 ring-emerald-200" };
  if (lesson.attendanceState === "CLOSED") return { className: "border-slate-200 bg-slate-50 text-slate-600" };
  if (!teacherColor) return { className: TEACHER_TONE_FALLBACK, teacherColor: "fallback" };
  const color = teacherColor(lesson.teacherId);
  return { className: "", style: { backgroundColor: color.background, borderColor: color.border, color: color.text }, teacherColor: color.known ? color.background : "fallback" };
}

function typeBadge(lesson: TimetableLesson) {
  if (lesson.type === "EXTRA") return "bg-teal-100 text-teal-800";
  if (lesson.type === "REPLACEMENT") return "bg-amber-100 text-amber-800";
  return "bg-white/70 text-slate-600";
}

function compactPlatformLabel(platformType?: string) {
  if (platformType === "GOOGLE_MEET") return "MEET";
  if (platformType === "MICROSOFT_TEAMS") return "TEAMS";
  if (platformType === "ZOOM") return "ZOOM";
  return "OTHER";
}

function LessonContent({ lesson, members }: { lesson: TimetableLesson; members?: TeacherChip[] }) {
  const firstTeacher = members?.[0];
  return <>
    <strong className="block truncate text-xs leading-tight">{lesson.className}</strong>
    <span className="mt-0.5 block truncate text-[10px] leading-tight text-inherit">{lesson.subject}</span>
    {firstTeacher ? <span className="mt-1 block max-w-full truncate rounded border px-1 text-[10px] font-semibold" title={firstTeacher.name} style={{ backgroundColor: firstTeacher.color.background, color: firstTeacher.color.text, borderColor: firstTeacher.color.border }}>{firstTeacher.name}</span> : <span title={lesson.teacherName} className={lesson.status === "CANCELLED" ? "mt-0.5 block max-w-full truncate text-[10px] font-semibold leading-tight text-slate-700" : "mt-1 inline-block max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700"}>{lesson.teacherName}</span>}
    {lesson.status === "CANCELLED" ? <span className="mt-1 block text-[8px] font-bold leading-tight"><span>CANCELLED</span><span className="ml-1">{compactPlatformLabel(lesson.platformType)}</span><span className="block">{lesson.type}</span></span> : <><span className={`mt-1 inline-block rounded px-1 py-0.5 text-[8px] font-bold tracking-wide ${typeBadge(lesson)}`}>{lesson.type}</span><span className="ml-1 inline-block rounded bg-white/90 px-1 py-0.5 text-[8px] font-bold tracking-wide text-slate-800">{compactPlatformLabel(lesson.platformType)}</span></>}
  </>;
}

export function TeacherTimetable({ lessonTeachers, teacherColor, role, effectiveTeacherId, setTeacherId, teachers, classes, upcoming, attendanceLessons, weekStart, setWeekStart }: { role: "MAIN_ADMIN" | "TEACHER"; effectiveTeacherId: string | null; setTeacherId: (value: string) => void; teachers: Record<string, unknown>[]; classes: Record<string, unknown>[]; upcoming: Record<string, unknown>[]; attendanceLessons: Record<string, unknown>[]; weekStart: string; setWeekStart: (value: string) => void; openLesson?: (lesson: TimetableLesson) => void; lessonTeachers?: LessonTeachers; teacherColor?: TeacherColorResolver }) {
  const [today, setToday] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" }));
  useEffect(() => { const timer = window.setInterval(() => setToday(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" })), 60000); return () => window.clearInterval(timer); }, []);
  const [exporting, setExporting] = useState(false); const [exportError, setExportError] = useState("");
  const [datePickerOpen, setDatePickerOpen] = useState(false); const [focusDate, setFocusDate] = useState<string | null>(null);
  const [platformFilter, setPlatformFilter] = useState("ALL"); const [toolbarHeight, setToolbarHeight] = useState(0);
  const exportInProgress = useRef(false); const desktopTimetable = useRef<HTMLDivElement>(null); const toolbar = useRef<HTMLDivElement>(null); const timetableViewport = useRef<HTMLDivElement>(null);
  const weekEnd = addTimetableDays(weekStart, 6); const selectedTeacher = effectiveTeacherId ?? "ALL";
  const teacherScope = role === "TEACHER" ? effectiveTeacherId : selectedTeacher === "ALL" ? null : selectedTeacher;
  const occurrences = mergeOccurrences(upcoming, attendanceLessons);
  const membersByKey = new Map(occurrences.map(row => [String(row.occurrence_key ?? row.id), lessonTeachers?.(row)]));
  const weeklyLessons = buildTimetableDataset(occurrences, classes, teacherScope, weekStart, weekEnd);
  const lessons = platformFilter === "ALL" ? weeklyLessons : weeklyLessons.filter((lesson) => lesson.platformType === platformFilter);
  const { start, end } = visibleTimetableRange(lessons); const hours = Array.from({ length: (end - start) / 60 }, (_, index) => start + index * 60);
  const timeGridWidth = hours.length * HOUR_COLUMN_WIDTH;
  const dates = TIMETABLE_DAYS.map((day, index) => ({ day, date: addTimetableDays(weekStart, index) }));
  const timetableTitle = role === "MAIN_ADMIN" ? "Centre Timetable" : "My Timetable";

  useLayoutEffect(() => {
    const viewport = timetableViewport.current;
    if (viewport) {
      viewport.scrollTop = 0;
      viewport.scrollLeft = 0;
    }
    if (!toolbar.current) return;
    const observer = new ResizeObserver(([entry]) => setToolbarHeight(timetableDateHeaderOffset(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height)));
    observer.observe(toolbar.current); return () => observer.disconnect();
  }, []);

  async function exportPng() {
    if (exportInProgress.current || !desktopTimetable.current) return;
    exportInProgress.current = true; setExporting(true); setExportError("");
    const diagnosticsEnabled = process.env.NODE_ENV !== "production" || window.location.hostname.startsWith("brightpath-attendance-staging.");
    try {
      const { exportTimetablePng } = await import("@/lib/timetable-png-export");
      await exportTimetablePng({ source: desktopTimetable.current, weekStart, onDiagnostic: diagnosticsEnabled ? (diagnostic) => console.debug("timetable_png_export_stage", { role, selectedTeacher, platformFilter, ...diagnostic }) : undefined });
    } catch (error) { if (diagnosticsEnabled) console.error("timetable_png_export_failed", { role, selectedTeacher, error }); setExportError("Unable to generate timetable PNG. Please try again."); }
    finally { exportInProgress.current = false; setExporting(false); }
  }

  const goToday = () => { const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" }); setFocusDate(today); setWeekStart(timetableWeekStart(today)); setDatePickerOpen(false); };
  const changeWeek = (amount: -7 | 7) => { setFocusDate(null); setDatePickerOpen(false); setWeekStart(addTimetableDays(weekStart, amount)); };
  const chooseDate = (value: string) => { if (!value) return; setFocusDate(value); setWeekStart(timetableWeekStart(value)); setDatePickerOpen(false); };
  const sectionStyle = { "--timetable-toolbar-height": `${toolbarHeight}px` } as CSSProperties;
  const gridTemplateColumns = timetableGridTemplate(DAY_COLUMN_WIDTH, timeGridWidth, 1);

  return <section style={sectionStyle}>
    <div className="mb-4"><h2 className="text-2xl font-semibold text-slate-900">{role === "TEACHER" ? "My Week" : timetableTitle}</h2><p className="mt-1 text-sm text-slate-500">Weekly schedule · Malaysia time</p></div>
    <div ref={timetableViewport} data-timetable-scroll-container className="max-h-[calc(100vh-5rem)] overflow-auto rounded-xl border border-slate-200 bg-white">
      <div ref={toolbar} data-timetable-toolbar className="sticky left-0 top-0 z-50 border-b border-slate-200 bg-white p-2.5 shadow-sm" aria-label="Timetable week controls">
        {role === "MAIN_ADMIN" && <div className="mb-2 grid gap-2 border-b border-slate-100 pb-2 sm:grid-cols-2"><label className="text-xs font-semibold text-slate-600">Teacher:<Select value={selectedTeacher} onValueChange={setTeacherId}><SelectTrigger className="mt-1 h-9 bg-white"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">All Teachers</SelectItem>{teachers.filter((row) => row.status !== "DISABLED").map((row) => <SelectItem key={String(row.id)} value={String(row.id)}>{String(row.english_name)}</SelectItem>)}</SelectContent></Select></label><label className="text-xs font-semibold text-slate-600">Platform:<Select value={platformFilter} onValueChange={setPlatformFilter}><SelectTrigger className="mt-1 h-9 bg-white"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">All Platforms</SelectItem><SelectItem value="ZOOM">Zoom</SelectItem><SelectItem value="GOOGLE_MEET">Google Meet</SelectItem><SelectItem value="MICROSOFT_TEAMS">Microsoft Teams</SelectItem><SelectItem value="OTHER">Other</SelectItem></SelectContent></Select></label></div>}
        <div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="ghost" onClick={() => changeWeek(-7)}><ChevronLeft /> Previous</Button><div className="min-w-52 flex-1 text-center"><Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}><PopoverTrigger asChild><button type="button" aria-label="Jump to date" className="w-full rounded-md px-3 py-1.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700">{rangeLabel(weekStart, weekEnd)}</button></PopoverTrigger><PopoverContent aria-label="Jump to date" className="w-64 p-3" align="center"><label className="block text-xs font-semibold text-slate-600">Select a date<input aria-label="Select a date" type="date" value={focusDate ?? ""} className="mt-2 block w-full rounded-md border border-slate-200 px-2 py-1.5 text-sm" onChange={(event) => chooseDate(event.target.value)} /></label><Button size="sm" variant="ghost" className="mt-2 w-full" onClick={goToday}>Today</Button></PopoverContent></Popover></div><Button size="sm" variant="ghost" onClick={() => changeWeek(7)}>Next <ChevronRight /></Button><ExportFileButton format="png" loading={exporting} onExport={exportPng}/></div>
      </div>
      {exportError && <p role="alert" className="m-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{exportError}</p>}
      {!lessons.length && <p className="m-3 rounded-lg bg-slate-50 p-3 text-center text-sm text-slate-500">No lessons scheduled for this week.</p>}
      <div ref={desktopTimetable} className="bg-white" data-timetable-layout="weekly-time-grid" data-timetable-capture-source="true">
        <div className="relative min-w-max" style={{ width: DAY_COLUMN_WIDTH + timeGridWidth }}>
          <div data-timetable-time-header className="sticky z-30 grid border-b border-slate-200 bg-white" style={{ top: "var(--timetable-toolbar-height)", gridTemplateColumns }}>
            <div data-timetable-corner className="sticky left-0 z-40 flex h-14 items-center justify-center border-r border-slate-200 bg-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-600">Day / Time</div>
            <div className="grid bg-white" style={{ gridTemplateColumns: `repeat(${hours.length}, ${HOUR_COLUMN_WIDTH}px)` }}>{hours.map((minute) => <div key={minute} className="flex h-14 flex-col items-center justify-center border-r border-slate-200/80 text-[10px] font-semibold leading-3 text-slate-600 last:border-r-0"><span>{formatClock(`${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:00`).replace(" ", "")}</span><span className="font-normal text-slate-400">to</span><span>{formatClock(`${String(Math.floor((minute + 60) / 60) % 24).padStart(2, "0")}:00`).replace(" ", "")}</span></div>)}</div>
          </div>
          <div data-timetable-grid-body>
            {dates.map(({ day, date }) => {
              const dayLessons = positionTimetableOverlaps(lessons.filter((lesson) => lesson.date === date));
              const lanes = Math.max(1, ...dayLessons.map((lesson) => lesson.laneCount));
              const rowHeight = Math.max(86, lanes * LANE_HEIGHT);
              return <div key={date} data-timetable-day-row data-date={date} data-lanes={lanes} className="grid border-b border-slate-200 last:border-b-0" style={{ gridTemplateColumns }}>
                <div data-timetable-day-axis data-browser-date-focus={date === focusDate || date === today || undefined} data-selected-day-header={date === focusDate || undefined} data-today={date === today || undefined} aria-current={date === today ? "date" : undefined} className={`sticky left-0 z-20 flex items-center justify-center border-r border-slate-200 px-2 text-center ${date === focusDate || date === today ? "browser-selected-date bg-sky-100 ring-1 ring-inset ring-sky-200" : "bg-slate-50"}`} style={{ height: rowHeight }}><div><strong className="block text-sm text-slate-700">{day}{date === today && <span data-timetable-today-label className="block text-[9px] text-sky-700">Today</span>}</strong><span className="text-[10px] tabular-nums text-slate-400">{date.slice(8)}</span></div></div>
                <div data-browser-date-focus={date === focusDate || date === today || undefined} data-selected-day-body={date === focusDate || undefined} className={`relative ${date === focusDate || date === today ? "browser-selected-date bg-sky-50/40" : ""}`} style={{ height: rowHeight, backgroundImage: "repeating-linear-gradient(to right, var(--timetable-line, rgb(226 232 240 / .8)) 0, var(--timetable-line, rgb(226 232 240 / .8)) 1px, transparent 1px, transparent 44px)", backgroundSize: "44px 100%" }}>
                  {dayLessons.map((lesson) => { const geometry = timetableIntervalPixels(lesson.startTime, lesson.endTime, start, end, timeGridWidth); const members = (membersByKey.get(lesson.key) ?? []).slice(0, 1); const lessonTone = tone(lesson, members.length ? () => members[0].color : teacherColor); return <article data-timetable-lesson data-lane={lesson.lane} data-teacher-color={lessonTone.teacherColor} key={lesson.key} className={`absolute z-10 overflow-hidden rounded-[3px] border px-1.5 py-1 text-left shadow-[0_1px_2px_rgba(15,23,42,0.08)] ${lessonTone.className}`} style={{ ...lessonTone.style, left: geometry.offset + 1, width: Math.max(22, geometry.span - 2), top: lesson.lane * LANE_HEIGHT + 1, height: LANE_HEIGHT - 2 }} title={`${lesson.className} · ${lesson.subject} · ${compactTimeRange(lesson)}`}><LessonContent lesson={lesson} members={members} /></article>; })}
                </div>
              </div>;
            })}
          </div>
        </div>
      </div>
      </div>
  </section>;
}
