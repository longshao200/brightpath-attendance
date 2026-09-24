"use client";

import { CalendarDays, ChevronLeft, ChevronRight, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { buildTimetableDataset, formatClock, timeToMinutes, type TimetableLesson } from "@/lib/timetable";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function addDays(date: string, amount: number) { const value = new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + amount); return value.toISOString().slice(0, 10); }
function rangeLabel(start: string, end: string) { const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }; const a = new Date(`${start}T00:00:00Z`), b = new Date(`${end}T00:00:00Z`); return `${a.toLocaleDateString("en-GB", { ...options, year: a.getUTCFullYear() === b.getUTCFullYear() ? undefined : "numeric" })}–${b.toLocaleDateString("en-GB", options)}`; }
function mergeOccurrences(upcoming: Record<string, unknown>[], attendance: Record<string, unknown>[]) { const map = new Map<string, Record<string, unknown>>(); upcoming.forEach((row) => map.set(String(row.occurrence_key), row)); attendance.forEach((row) => map.set(String(row.occurrence_key), row)); return [...map.values()]; }

export function TeacherTimetable({ role, effectiveTeacherId, setTeacherId, teachers, classes, upcoming, attendanceLessons, weekStart, setWeekStart }: { role: "MAIN_ADMIN" | "TEACHER"; effectiveTeacherId: string | null; setTeacherId: (value: string) => void; teachers: Record<string, unknown>[]; classes: Record<string, unknown>[]; upcoming: Record<string, unknown>[]; attendanceLessons: Record<string, unknown>[]; weekStart: string; setWeekStart: (value: string) => void }) {
  const weekEnd = addDays(weekStart, 6);
  const selectedTeacher = role === "TEACHER" ? effectiveTeacherId ?? "" : effectiveTeacherId ?? "";
  const lessons = selectedTeacher ? buildTimetableDataset(mergeOccurrences(upcoming, attendanceLessons), classes, selectedTeacher, weekStart, weekEnd) : [];
  const earliest = lessons.length ? Math.floor(Math.min(...lessons.map((row) => timeToMinutes(row.startTime))) / 30) * 30 : 480;
  const latest = lessons.length ? Math.ceil(Math.max(...lessons.map((row) => timeToMinutes(row.endTime))) / 30) * 30 : 1080;
  const startMinute = Math.min(earliest, 480), endMinute = Math.max(latest, 1080), slots = (endMinute - startMinute) / 30;
  const ticks = Array.from({ length: Math.floor((endMinute - startMinute) / 60) + 1 }, (_, index) => startMinute + index * 60);
  async function exportPdf() {
    const teacherName = teachers.find((row) => String(row.id) === selectedTeacher)?.english_name ?? "My Timetable";
    const response = await fetch("/api/timetable/pdf", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ teacherId: selectedTeacher, teacherName, weekStart, weekEnd, lessons }) });
    if (!response.ok) return;
    const url = URL.createObjectURL(await response.blob()); const link = document.createElement("a"); link.href = url; link.download = `brightpath-timetable-${weekStart}.pdf`; link.click(); URL.revokeObjectURL(url);
  }
  return <section>
    <div className="mb-5"><h2 className="text-2xl font-semibold text-slate-900">{role === "MAIN_ADMIN" ? "Teacher Timetable" : "My Timetable"}</h2><p className="mt-1 text-sm text-slate-500">Weekly schedule · Malaysia time</p></div>
    {role === "MAIN_ADMIN" && <label className="mb-5 block max-w-sm text-sm font-semibold text-slate-700">Teacher:<Select value={selectedTeacher} onValueChange={setTeacherId}><SelectTrigger className="mt-2 h-11 bg-white"><SelectValue placeholder="Select Teacher" /></SelectTrigger><SelectContent>{teachers.filter((row) => row.status !== "DISABLED").map((row) => <SelectItem key={String(row.id)} value={String(row.id)}>{String(row.english_name)}</SelectItem>)}</SelectContent></Select></label>}
    <div className="mb-5 flex flex-wrap items-center gap-2"><Button variant="outline" onClick={() => setWeekStart(addDays(weekStart, -7))}><ChevronLeft /> Previous Week</Button><strong className="min-w-56 text-center text-sm">{rangeLabel(weekStart, weekEnd)}</strong><Button variant="outline" onClick={() => setWeekStart(addDays(weekStart, 7))}>Next Week <ChevronRight /></Button><Button variant="outline" onClick={() => { const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" }); const day = new Date(`${today}T00:00:00Z`).getUTCDay(); setWeekStart(addDays(today, -((day + 6) % 7))); }}><CalendarDays /> Today</Button><Button disabled={!selectedTeacher} onClick={() => void exportPdf()}><Download /> Export PDF</Button></div>
    {!selectedTeacher ? <div className="rounded-2xl border border-dashed bg-white p-12 text-center text-slate-500">Select a Teacher to view their weekly timetable.</div> : <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="min-w-[1050px]" style={{ display: "grid", gridTemplateColumns: "112px 1fr" }}>
      <div className="border-b border-r bg-slate-50 p-3 text-sm font-bold">Day / Time</div><div className="relative h-14 border-b bg-slate-50">{ticks.map((minute) => <span key={minute} className="absolute top-4 -translate-x-1/2 text-xs font-semibold text-slate-600" style={{ left: `${((minute - startMinute) / (endMinute - startMinute)) * 100}%` }}>{formatClock(`${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`)}</span>)}</div>
      {DAYS.map((day, index) => { const date = addDays(weekStart, index); const rows = lessons.filter((lesson) => lesson.date === date); return [<div key={`${day}-label`} className="flex min-h-28 flex-col justify-center border-b border-r bg-slate-50 p-3"><strong className="text-sm">{day}</strong><span className="text-xs text-slate-500">{date.slice(8)}</span></div>, <div key={day} className="relative min-h-28 border-b" style={{ backgroundImage: "linear-gradient(to right, rgb(226 232 240) 1px, transparent 1px)", backgroundSize: `${100 / slots}% 100%` }}>{rows.map((lesson, lessonIndex) => <LessonBlock key={lesson.key} lesson={lesson} start={startMinute} end={endMinute} lane={lessonIndex} />)}</div>]; })}
    </div></div>}
  </section>;
}

function LessonBlock({ lesson, start, end, lane }: { lesson: TimetableLesson; start: number; end: number; lane: number }) { const left = ((timeToMinutes(lesson.startTime) - start) / (end - start)) * 100; const width = ((timeToMinutes(lesson.endTime) - timeToMinutes(lesson.startTime)) / (end - start)) * 100; const cancelled = lesson.status === "CANCELLED"; return <article className={`absolute overflow-hidden rounded-lg border px-2 py-1.5 text-xs shadow-sm ${cancelled ? "border-rose-300 bg-rose-50 text-rose-800 opacity-80" : lesson.type === "EXTRA" ? "border-violet-300 bg-violet-50 text-violet-950" : lesson.type === "REPLACEMENT" ? "border-amber-300 bg-amber-50 text-amber-950" : "border-sky-300 bg-sky-50 text-sky-950"}`} style={{ left: `${left}%`, width: `${Math.max(width, 2)}%`, top: 8 + (lane % 2) * 48, minHeight: 42 }} title={`${lesson.className} · ${lesson.subject} · ${formatClock(lesson.startTime)}–${formatClock(lesson.endTime)}`}><strong className="block truncate">{lesson.className}</strong><span className="block truncate">{lesson.subject}</span><span className="block truncate">{formatClock(lesson.startTime)}–{formatClock(lesson.endTime)}</span>{(lesson.type !== "REGULAR" || cancelled) && <b className="block">{cancelled ? "CANCELLED" : lesson.type}</b>}</article>; }
