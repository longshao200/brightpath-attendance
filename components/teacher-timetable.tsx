"use client";

import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { addTimetableDays, buildTimetableDataset, formatClock, positionTimetableOverlaps, TIMETABLE_DAYS, timeToMinutes, visibleTimetableRange, type TimetableLesson } from "@/lib/timetable";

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
  if (lesson.status === "CANCELLED") return "border-slate-300 bg-slate-100 text-slate-500";
  if (lesson.type === "EXTRA") return "border-teal-200 bg-teal-50 text-slate-800";
  if (lesson.type === "REPLACEMENT") return "border-amber-200 bg-amber-50 text-slate-800";
  return "border-sky-200 bg-sky-50 text-slate-800";
}

function LessonContent({ lesson }: { lesson: TimetableLesson }) {
  const status = lesson.status === "CANCELLED" ? "CANCELLED" : lesson.type !== "REGULAR" ? lesson.type : "";
  return <>
    <strong className="block leading-tight">{lesson.className}</strong>
    <span className="mt-0.5 block leading-tight text-slate-600">{lesson.subject}</span>
    <span className="mt-1 block whitespace-nowrap text-[10px] font-medium">{compactTimeRange(lesson)}</span>
    {status && <span className="mt-1 inline-block text-[9px] font-bold tracking-wide">{status}</span>}
  </>;
}

export function TeacherTimetable({ role, effectiveTeacherId, setTeacherId, teachers, classes, upcoming, attendanceLessons, weekStart, setWeekStart, openLesson }: { role: "MAIN_ADMIN" | "TEACHER"; effectiveTeacherId: string | null; setTeacherId: (value: string) => void; teachers: Record<string, unknown>[]; classes: Record<string, unknown>[]; upcoming: Record<string, unknown>[]; attendanceLessons: Record<string, unknown>[]; weekStart: string; setWeekStart: (value: string) => void; openLesson?: (lesson: TimetableLesson) => void }) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const weekEnd = addTimetableDays(weekStart, 6);
  const selectedTeacher = effectiveTeacherId ?? "";
  const lessons = selectedTeacher ? buildTimetableDataset(mergeOccurrences(upcoming, attendanceLessons), classes, selectedTeacher, weekStart, weekEnd) : [];
  const { start, end } = visibleTimetableRange(lessons);
  const hours = Array.from({ length: (end - start) / 60 }, (_, index) => start + index * 60);
  const slots = (end - start) / 30;

  async function exportPdf() {
    setExporting(true);
    setExportError("");
    try {
      const teacherName = teachers.find((row) => String(row.id) === selectedTeacher)?.english_name ?? "My Timetable";
      const response = await fetch("/api/timetable/pdf", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ teacherId: selectedTeacher, teacherName, weekStart, weekEnd, lessons }) });
      if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(String(body.error ?? "The timetable PDF could not be generated.")); }
      if (!response.headers.get("content-type")?.includes("application/pdf")) throw new Error("The server returned an invalid timetable PDF.");
      const blob = await response.blob();
      if (!blob.size) throw new Error("The generated timetable PDF was empty.");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `brightpath-timetable-${weekStart}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "The timetable PDF could not be downloaded.");
    } finally {
      setExporting(false);
    }
  }

  const goToday = () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
    const day = new Date(`${today}T00:00:00Z`).getUTCDay();
    setWeekStart(addTimetableDays(today, -((day + 6) % 7)));
  };

  return <section>
    <div className="mb-4">
      <h2 className="text-2xl font-semibold text-slate-900">{role === "MAIN_ADMIN" ? "Teacher Timetable" : "My Timetable"}</h2>
      <p className="mt-1 text-sm text-slate-500">Weekly schedule · Malaysia time</p>
    </div>
    {role === "MAIN_ADMIN" && <label className="mb-4 block max-w-sm text-sm font-semibold text-slate-700">Teacher:<Select value={selectedTeacher} onValueChange={setTeacherId}><SelectTrigger className="mt-2 h-10 bg-white"><SelectValue placeholder="Select Teacher" /></SelectTrigger><SelectContent>{teachers.filter((row) => row.status !== "DISABLED").map((row) => <SelectItem key={String(row.id)} value={String(row.id)}>{String(row.english_name)}</SelectItem>)}</SelectContent></Select></label>}
    <div className="mb-4 flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-2" aria-label="Timetable week controls">
      <Button size="sm" variant="ghost" onClick={() => setWeekStart(addTimetableDays(weekStart, -7))}><ChevronLeft /> Previous Week</Button>
      <strong className="min-w-52 flex-1 text-center text-sm text-slate-700">{rangeLabel(weekStart, weekEnd)}</strong>
      <Button size="sm" variant="ghost" onClick={() => setWeekStart(addTimetableDays(weekStart, 7))}>Next Week <ChevronRight /></Button>
      <Button size="sm" variant="outline" onClick={goToday}><CalendarDays /> Today</Button>
      <Button size="sm" disabled={!selectedTeacher || exporting} onClick={() => void exportPdf()}><Download /> {exporting ? "Exporting…" : "Export PDF"}</Button>
    </div>
    {exportError && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{exportError} Please retry; if it continues, contact the Main Admin.</p>}
    {!selectedTeacher ? <div className="rounded-xl border border-dashed bg-white p-10 text-center text-slate-500">Select a Teacher to view their weekly timetable.</div> : <>
      {!lessons.length && <p className="mb-3 rounded-lg bg-slate-50 p-3 text-center text-sm text-slate-500">No lessons scheduled for this week.</p>}
      <div className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white md:block" data-timetable-layout="desktop-grid">
        <div className="min-w-[980px]" style={{ display: "grid", gridTemplateColumns: "72px 1fr" }}>
          <div className="flex items-center justify-center border-b border-r border-slate-200 bg-slate-100 px-2 text-xs font-bold text-slate-600">Day / Time</div>
          <div className="grid border-b border-slate-200 bg-slate-50" style={{ gridTemplateColumns: `repeat(${hours.length}, minmax(72px, 1fr))` }}>
            {hours.map((minute) => <div key={minute} className="flex h-12 flex-col items-center justify-center border-r border-slate-200/70 text-[10px] font-semibold leading-3 text-slate-600 last:border-r-0"><span>{formatClock(`${String(Math.floor(minute / 60)).padStart(2, "0")}:00`).replace(" ", "")}</span><span className="text-slate-400">to</span><span>{formatClock(`${String(Math.floor((minute + 60) / 60) % 24).padStart(2, "0")}:00`).replace(" ", "")}</span></div>)}
          </div>
          {TIMETABLE_DAYS.map((day, index) => {
            const date = addTimetableDays(weekStart, index);
            const dayLessons = positionTimetableOverlaps(lessons.filter((lesson) => lesson.date === date));
            const lanes = Math.max(1, ...dayLessons.map((lesson) => lesson.laneCount));
            const rowHeight = Math.max(66, lanes * 58);
            return [
              <div key={`${day}-label`} className={`flex items-center justify-center border-r border-t border-slate-200 bg-slate-50 px-2 text-center ${dayLessons.length ? "" : "text-slate-400"}`} style={{ height: rowHeight }}><div><strong className="block text-sm">{day}</strong><span className="text-[10px]">{date.slice(8)}</span></div></div>,
              <div key={day} className="relative border-t border-slate-200" style={{ height: rowHeight, backgroundImage: "linear-gradient(to right, rgb(226 232 240 / .45) 1px, transparent 1px)", backgroundSize: `${100 / slots}% 100%` }}>
                {dayLessons.map((lesson) => <button key={lesson.key} type="button" onClick={() => openLesson?.(lesson)} className={`absolute overflow-hidden rounded-[4px] border px-2 py-1 text-left text-[11px] transition hover:brightness-[.98] focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-sky-600 ${tone(lesson)}`} style={{ left: `${((timeToMinutes(lesson.startTime) - start) / (end - start)) * 100}%`, width: `${((timeToMinutes(lesson.endTime) - timeToMinutes(lesson.startTime)) / (end - start)) * 100}%`, top: lesson.lane * 58 + 5, height: 48 }} title={`${lesson.className} · ${lesson.subject} · ${compactTimeRange(lesson)}`}><LessonContent lesson={lesson} /></button>)}
              </div>,
            ];
          })}
        </div>
      </div>
      <div className="space-y-3 md:hidden" data-timetable-layout="mobile-agenda">
        {TIMETABLE_DAYS.map((day, index) => { const date = addTimetableDays(weekStart, index); const dayLessons = lessons.filter((lesson) => lesson.date === date); return <section key={day} className="rounded-xl border border-slate-200 bg-white"><header className="flex items-center justify-between border-b border-slate-100 px-3 py-2"><strong className="text-sm">{day}</strong><span className="text-xs text-slate-400">{date}</span></header><div className="space-y-2 p-2">{dayLessons.length ? dayLessons.map((lesson) => <button key={lesson.key} type="button" onClick={() => openLesson?.(lesson)} className={`block w-full rounded-md border p-3 text-left text-xs ${tone(lesson)}`}><LessonContent lesson={lesson} /></button>) : <p className="px-2 py-1 text-xs text-slate-400">No lessons</p>}</div></section>; })}
      </div>
    </>}
  </section>;
}
