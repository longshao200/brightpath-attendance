"use client";

import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { addTimetableDays, buildTimetableDataset, formatClock, positionTimetableOverlaps, timetableClassColorIndex, timetablePlatformLabel, TIMETABLE_DAYS, timetableWeekStart, visibleTimetableRange, type TimetableLesson } from "@/lib/timetable";
import { timetableIntervalGeometry } from "@/lib/timetable-geometry.mjs";

const CLASS_TONES = [
  "border-sky-200 bg-sky-50 text-sky-950",
  "border-teal-200 bg-teal-50 text-teal-950",
  "border-violet-200 bg-violet-50 text-violet-950",
  "border-amber-200 bg-amber-50 text-amber-950",
  "border-indigo-200 bg-indigo-50 text-indigo-950",
  "border-emerald-200 bg-emerald-50 text-emerald-950",
] as const;

function rangeLabel(start: string, end: string) {
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" };
  const first = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  return `${first.toLocaleDateString("en-GB", { ...options, year: first.getUTCFullYear() === last.getUTCFullYear() ? undefined : "numeric" })}–${last.toLocaleDateString("en-GB", options)}`;
}

function mergeOccurrences(upcoming: Record<string, unknown>[], attendance: Record<string, unknown>[]) {
  const rows = new Map<string, Record<string, unknown>>();
  upcoming.forEach((row) => rows.set(String(row.occurrence_key), row));
  attendance.forEach((row) => rows.set(String(row.occurrence_key), row));
  return [...rows.values()];
}



function compactTimeRange(lesson: TimetableLesson) {
  const start = formatClock(lesson.startTime);
  const end = formatClock(lesson.endTime);
  const startPeriod = start.slice(-2);
  return `${startPeriod === end.slice(-2) ? start.slice(0, -3) : start}–${end}`;
}

function tone(lesson: TimetableLesson) {
  if (lesson.isCovered) return "border-slate-300 bg-slate-100 text-slate-500";
  if (lesson.attendanceState === "NOT_RECORDED") return "border-orange-300 bg-orange-50 text-orange-950";
  if (lesson.attendanceState === "AVAILABLE" || lesson.attendanceState === "OPEN") return "border-emerald-500 bg-emerald-50 text-emerald-950 ring-2 ring-emerald-200";
  if (lesson.attendanceState === "CLOSED") return "border-slate-200 bg-slate-50 text-slate-600";
  return CLASS_TONES[timetableClassColorIndex(lesson.classId, CLASS_TONES.length)];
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

function LessonContent({ lesson }: { lesson: TimetableLesson }) {
  return <>
    <strong className="block truncate text-xs leading-tight">{lesson.className}</strong>
    <span className="mt-1 block text-[11px] leading-tight text-slate-600">{lesson.subject}</span>
    <span className="mt-1 block truncate text-[10px] font-medium text-slate-700">{lesson.teacherName}</span>
    <span className={`mt-1.5 inline-block rounded px-1.5 py-0.5 text-[8px] font-bold tracking-wide ${typeBadge(lesson)}`}>{lesson.type}</span>
    <span className="ml-1 inline-block rounded bg-white/75 px-1.5 py-0.5 text-[8px] font-bold tracking-wide">{compactPlatformLabel(lesson.platformType)}</span>
    {lesson.isSubstitute && <span className="ml-1 inline-block rounded bg-violet-100 px-1.5 py-0.5 text-[8px] font-bold text-violet-800">SUBSTITUTE</span>}
    {lesson.isCovered && lesson.substituteTeacherName && <span className="mt-1 block text-[9px]">Covered by {lesson.substituteTeacherName}</span>}
  </>;
}

export function TeacherTimetable({ role, effectiveTeacherId, setTeacherId, teachers, classes, upcoming, attendanceLessons, weekStart, setWeekStart, openLesson }: { role: "MAIN_ADMIN" | "TEACHER"; effectiveTeacherId: string | null; setTeacherId: (value: string) => void; teachers: Record<string, unknown>[]; classes: Record<string, unknown>[]; upcoming: Record<string, unknown>[]; attendanceLessons: Record<string, unknown>[]; weekStart: string; setWeekStart: (value: string) => void; openLesson?: (lesson: TimetableLesson) => void }) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [focusDate, setFocusDate] = useState<string | null>(null);
  const [platformFilter, setPlatformFilter] = useState("ALL");
  const exportInProgress = useRef(false);
  const desktopTimetable = useRef<HTMLDivElement>(null);
  const weekEnd = addTimetableDays(weekStart, 6);
  const selectedTeacher = effectiveTeacherId ?? "ALL";
  const teacherScope = role === "TEACHER" ? effectiveTeacherId : selectedTeacher === "ALL" ? null : selectedTeacher;
  const weeklyLessons = buildTimetableDataset(mergeOccurrences(upcoming, attendanceLessons), classes, teacherScope, weekStart, weekEnd);
  const lessons = platformFilter === "ALL" ? weeklyLessons : weeklyLessons.filter((lesson) => lesson.platformType === platformFilter);
  const { start, end } = visibleTimetableRange(lessons);
  const hours = Array.from({ length: (end - start) / 60 }, (_, index) => start + index * 60);
  const slots = (end - start) / 30;
  const timetableTitle = role === "MAIN_ADMIN" ? "Centre Timetable" : "My Timetable";

  async function exportPdf() {
    if (exportInProgress.current || !desktopTimetable.current) return;
    exportInProgress.current = true;
    setExporting(true);
    setExportError("");
    const diagnosticsEnabled = process.env.NODE_ENV !== "production" || window.location.hostname.startsWith("brightpath-attendance-staging.");
    try {
      const teacherName = selectedTeacher === "ALL" ? "All Teachers" : teachers.find((row) => String(row.id) === selectedTeacher)?.english_name ?? "My Timetable";
      const { exportTimetablePdf } = await import("@/lib/timetable-pdf-export");
      await exportTimetablePdf({
        source: desktopTimetable.current,
        teacherName: String(teacherName),
        weekLabel: rangeLabel(weekStart, weekEnd),
        weekStart,
        platformLabel: platformFilter === "ALL" ? "All Platforms" : timetablePlatformLabel(platformFilter),
        onDiagnostic: diagnosticsEnabled ? (diagnostic) => console.debug("timetable_pdf_export_stage", { role, selectedTeacher, platformFilter, teacherName, ...diagnostic }) : undefined,
      });
    } catch (error) {
      if (diagnosticsEnabled) console.error("timetable_pdf_export_failed", { role, selectedTeacher, error });
      setExportError("Unable to generate timetable PDF. Please try again.");
    } finally {
      exportInProgress.current = false;
      setExporting(false);
    }
  }

  const goToday = () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
    setFocusDate(today);
    setWeekStart(timetableWeekStart(today));
    setDatePickerOpen(false);
  };

  const changeWeek = (amount: -7 | 7) => { setFocusDate(null); setDatePickerOpen(false); setWeekStart(addTimetableDays(weekStart, amount)); };
  const chooseDate = (value: string) => { if (!value) return; setFocusDate(value); setWeekStart(timetableWeekStart(value)); setDatePickerOpen(false); };

  return <section>
    <div className="mb-4">
      <h2 className="text-2xl font-semibold text-slate-900">{role === "TEACHER" ? "My Week" : timetableTitle}</h2>
      <p className="mt-1 text-sm text-slate-500">Weekly schedule · Malaysia time</p>
    </div>
    {role === "MAIN_ADMIN" && <div className="mb-4 grid max-w-2xl gap-3 sm:grid-cols-2"><label className="block text-sm font-semibold text-slate-700">Teacher:<Select value={selectedTeacher} onValueChange={setTeacherId}><SelectTrigger className="mt-2 h-10 bg-white"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">All Teachers</SelectItem>{teachers.filter((row) => row.status !== "DISABLED").map((row) => <SelectItem key={String(row.id)} value={String(row.id)}>{String(row.english_name)}</SelectItem>)}</SelectContent></Select></label><label className="block text-sm font-semibold text-slate-700">Platform:<Select value={platformFilter} onValueChange={setPlatformFilter}><SelectTrigger className="mt-2 h-10 bg-white"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">All Platforms</SelectItem><SelectItem value="ZOOM">Zoom</SelectItem><SelectItem value="GOOGLE_MEET">Google Meet</SelectItem><SelectItem value="MICROSOFT_TEAMS">Microsoft Teams</SelectItem><SelectItem value="OTHER">Other</SelectItem></SelectContent></Select></label></div>}
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-2.5 shadow-sm" aria-label="Timetable week controls">
      <Button size="sm" variant="ghost" onClick={() => changeWeek(-7)}><ChevronLeft /> Previous</Button>
      <div className="relative min-w-52 flex-1 text-center">
        <button type="button" aria-label="Jump to date" aria-expanded={datePickerOpen} className="w-full rounded-md px-3 py-1.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700" onClick={() => setDatePickerOpen((open) => !open)}>{rangeLabel(weekStart, weekEnd)}</button>
        {datePickerOpen && <div role="dialog" aria-label="Jump to date" className="absolute right-0 z-20 mt-2 w-64 rounded-lg border border-slate-200 bg-white p-3 shadow-lg"><label className="block text-xs font-semibold text-slate-600">Select a date<input aria-label="Select a date" type="date" value={focusDate ?? ""} className="mt-2 block w-full rounded-md border border-slate-200 px-2 py-1.5 text-sm text-slate-800" onChange={(event) => chooseDate(event.target.value)} /></label><Button size="sm" variant="ghost" className="mt-2 w-full" onClick={goToday}>Today</Button></div>}
      </div>
      <Button size="sm" variant="ghost" onClick={() => changeWeek(7)}>Next <ChevronRight /></Button>
      <Button size="sm" disabled={exporting} onClick={() => void exportPdf()}><Download /> {exporting ? "Generating PDF..." : "Export PDF"}</Button>
    </div>
    {exportError && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{exportError}</p>}
    <>
      {!lessons.length && <p className="mb-3 rounded-lg bg-slate-50 p-3 text-center text-sm text-slate-500">No lessons scheduled for this week.</p>}
      <div ref={desktopTimetable} className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white md:block" data-timetable-layout="desktop-grid" data-timetable-capture-source="true">
        <div className="min-w-[1180px]" style={{ display: "grid", gridTemplateColumns: "84px 1fr" }}>
          <div className="flex items-center justify-center border-b border-r border-slate-200 bg-slate-100 px-2 text-xs font-bold text-slate-600">Day / Time</div>
          <div className="grid border-b border-slate-200 bg-slate-50" style={{ gridTemplateColumns: `repeat(${hours.length}, minmax(88px, 1fr))` }}>
            {hours.map((minute) => <div key={minute} className="flex h-14 flex-col items-center justify-center border-r border-slate-200/70 text-[11px] font-semibold leading-3.5 text-slate-600 last:border-r-0"><span>{formatClock(`${String(Math.floor(minute / 60)).padStart(2, "0")}:00`).replace(" ", "")}</span><span className="text-[9px] font-normal text-slate-400">to</span><span>{formatClock(`${String(Math.floor((minute + 60) / 60) % 24).padStart(2, "0")}:00`).replace(" ", "")}</span></div>)}
          </div>
          {TIMETABLE_DAYS.map((day, index) => {
            const date = addTimetableDays(weekStart, index);
            const dayLessons = positionTimetableOverlaps(lessons.filter((lesson) => lesson.date === date));
            const lanes = Math.max(1, ...dayLessons.map((lesson) => lesson.laneCount));
            const rowHeight = Math.max(86, lanes * 84);
            return [
              <div key={`${day}-label`} data-browser-date-focus={date === focusDate || undefined} data-selected-day-header={date === focusDate || undefined} aria-current={date === focusDate ? "date" : undefined} className={`flex items-center justify-center border-r border-t border-slate-200 px-2 text-center ${date === focusDate ? "browser-selected-date border-y border-l border-y-sky-200 border-l-sky-200 bg-sky-50/40" : "bg-slate-50"} ${dayLessons.length ? "" : "text-slate-400"}`} style={{ height: rowHeight }}><div><strong className="block text-sm">{day}</strong><span className="text-[10px]">{date.slice(8)}</span></div></div>,
              <div key={day} data-browser-date-focus={date === focusDate || undefined} data-selected-day-body={date === focusDate || undefined} className={`relative border-t border-slate-200 ${date === focusDate ? "browser-selected-date border-y border-r border-y-sky-200 border-r-sky-200 bg-sky-50/40" : ""}`} style={{ height: rowHeight, backgroundImage: "linear-gradient(to right, rgb(226 232 240 / .45) 1px, transparent 1px)", backgroundSize: `${100 / slots}% 100%` }}>
                {dayLessons.map((lesson) => { const geometry = timetableIntervalGeometry(lesson.startTime, lesson.endTime, start, end); return <button key={lesson.key} type="button" onClick={() => openLesson?.(lesson)} className={`absolute overflow-hidden rounded-[2px] border px-2 py-1.5 text-left focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-sky-600 ${tone(lesson)}`} style={{ left: `${geometry.offset * 100}%`, width: `${geometry.span * 100}%`, top: lesson.lane * 84 + 1, height: 82 }} title={`${lesson.className} · ${lesson.subject} · ${compactTimeRange(lesson)}`}><LessonContent lesson={lesson} /></button>; })}
              </div>,
            ];
          })}
        </div>
      </div>
      <div className="space-y-3 md:hidden" data-timetable-layout="mobile-agenda">
        {TIMETABLE_DAYS.map((day, index) => { const date = addTimetableDays(weekStart, index); const dayLessons = lessons.filter((lesson) => lesson.date === date); const focused = date === focusDate; return <section key={day} data-browser-date-focus={focused || undefined} aria-current={focused ? "date" : undefined} className={`rounded-xl border bg-white ${focused ? "browser-selected-date border-sky-300 ring-1 ring-sky-200" : "border-slate-200"}`}><header className="flex items-center justify-between border-b border-slate-100 px-3 py-2"><strong className="text-sm">{day}</strong><span className="text-xs text-slate-400">{date}</span></header><div className="space-y-2 p-2">{dayLessons.length ? dayLessons.map((lesson) => <button key={lesson.key} type="button" onClick={() => openLesson?.(lesson)} className={`block w-full rounded-md border p-3 text-left text-xs ${tone(lesson)}`}><LessonContent lesson={lesson} /></button>) : <p className="px-2 py-1 text-xs text-slate-400">No lessons</p>}</div></section>; })}
      </div>
    </>
  </section>;
}
