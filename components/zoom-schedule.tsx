"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Plus, Video, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";

type Row = Record<string, unknown>;
type Context = { classId?: string; teacherId?: string; type?: "REPLACEMENT" | "EXTRA"; originalOccurrenceDate?: string } | null;
const START_HOUR = 8, END_HOUR = 22, HOUR_HEIGHT = 52;
const HOURS = Array.from({ length: END_HOUR - START_HOUR }, (_, index) => index + START_HOUR);
const addDays = (date: string, days: number) => { const next = new Date(`${date}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + days); return next.toISOString().slice(0, 10); };
const startOfWeek = (date: string) => { const day = new Date(`${date}T00:00:00Z`).getUTCDay(); return addDays(date, -((day + 6) % 7)); };
const minutes = (time: unknown) => { const [hour, minute] = String(time).slice(0, 5).split(":").map(Number); return hour * 60 + minute; };
const timeValue = (total: number) => `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
const displayTime = (value: unknown) => new Intl.DateTimeFormat("en-MY", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }).format(new Date(`2000-01-01T${String(value).slice(0, 5)}:00Z`));
const weekRangeDate = (date: string) => new Intl.DateTimeFormat("en-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
const weekday = (date: string) => new Intl.DateTimeFormat("en-MY", { weekday: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
const monthDay = (date: string) => new Intl.DateTimeFormat("en-MY", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
const lessonType = (row: Row) => String(row.booking_type ?? row.type).replace("REGULAR", "Regular Class").replace("REPLACEMENT", "Replacement").replace("EXTRA", "Extra Lesson");

async function request(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = await response.json() as Row;
  if (!response.ok) throw new Error(String(body.error ?? "Unable to update Zoom Schedule."));
  return body;
}

export function ZoomSchedule({ initialContext, clearContext, notify }: { initialContext: Context; clearContext: () => void; notify: (message: string, kind?: "success" | "error") => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [weekStart, setWeekStart] = useState(() => startOfWeek(today));
  const [data, setData] = useState<Row | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [drawer, setDrawer] = useState(false), [busy, setBusy] = useState(false), [selected, setSelected] = useState<Row | null>(null);
  const [form, setForm] = useState({ type: "EXTRA", classId: "", teacherId: "", lessonDate: "", startTime: "16:00", endTime: "17:00", originalOccurrenceDate: "", notes: "" });
  const load = useCallback(async () => { setLoading(true); setError(""); try { setData(await request(`/api/zoom-schedule?weekStart=${weekStart}`)); } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load Zoom Schedule."); } finally { setLoading(false); } }, [weekStart]);
  useEffect(() => { const kickoff = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(kickoff); }, [load]);
  const classes = (data?.classes as Row[] | undefined) ?? [], items = (data?.items as Row[] | undefined) ?? [];
  const bookableClasses = data?.teacherId ? classes.filter((row) => String(row.teacher_id) === String(data.teacherId)) : classes;
  const dates = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));

  function openSlot(date: string, minute: number) {
    const start = Math.max(START_HOUR * 60, Math.min((END_HOUR - 1) * 60, Math.round(minute / 30) * 30));
    const selectedClass = bookableClasses.find((row) => String(row.id) === (initialContext?.classId ?? form.classId));
    setForm((current) => ({ ...current, classId: initialContext?.classId ?? current.classId, teacherId: initialContext?.teacherId ?? String(selectedClass?.teacher_id ?? current.teacherId), type: initialContext?.type ?? current.type, lessonDate: date, startTime: timeValue(start), endTime: timeValue(start + 60), originalOccurrenceDate: initialContext?.originalOccurrenceDate ?? current.originalOccurrenceDate }));
    setSelected(null); setDrawer(true);
  }
  function inspect(row: Row) { setSelected(row); setDrawer(true); }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true);
    try { await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action: "submit", ...form }) }); setDrawer(false); clearContext(); notify("Zoom booking submitted for approval."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Unable to submit booking.", "error"); }
    finally { setBusy(false); }
  }
  async function review(action: "approve" | "reject") {
    if (!selected?.booking_id) return; setBusy(true);
    try { await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action, bookingId: selected.booking_id }) }); setDrawer(false); notify(action === "approve" ? "Zoom booking approved." : "Zoom booking rejected."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Unable to review booking.", "error"); }
    finally { setBusy(false); }
  }

  return <section className="mx-auto max-w-[1480px] space-y-4">
    <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-wide text-sky-700"><span className="grid size-7 place-items-center rounded-lg bg-sky-100"><Video className="size-3.5"/></span>WEEKLY BOARD</div>
        <h2 className="text-2xl font-semibold tracking-tight text-slate-950">Zoom Schedule</h2>
        <p className="mt-1 max-w-xl text-sm leading-6 text-slate-500">View shared Zoom classes and request an open time for a replacement or extra lesson.</p>
      </div>
      <nav aria-label="Week navigation" className="flex w-fit items-center rounded-xl border border-slate-200 bg-white p-1 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <Button size="sm" variant="ghost" className="gap-1.5 px-2.5 text-slate-600" onClick={() => setWeekStart(addDays(weekStart, -7))}><ChevronLeft className="size-4"/><span className="hidden sm:inline">Previous Week</span><span className="sm:hidden">Previous</span></Button>
        <Button size="sm" variant="ghost" className="border-x border-slate-200 px-3 text-sky-700" onClick={() => setWeekStart(startOfWeek(today))}>Today</Button>
        <Button size="sm" variant="ghost" className="gap-1.5 px-2.5 text-slate-600" onClick={() => setWeekStart(addDays(weekStart, 7))}><span className="hidden sm:inline">Next Week</span><span className="sm:hidden">Next</span><ChevronRight className="size-4"/></Button>
      </nav>
    </header>

    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-2.5">
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-800"><CalendarDays className="size-4 text-sky-700"/><span className="tabular-nums">{weekRangeDate(weekStart)} — {weekRangeDate(addDays(weekStart, 6))}</span></p>
      <div className="flex items-center gap-2 text-xs text-slate-500"><span className="size-1.5 rounded-full bg-emerald-500"/><span><strong className="font-semibold text-slate-700">{String(data?.capacity ?? 1)}</strong> simultaneous Zoom {Number(data?.capacity ?? 1) === 1 ? "slot" : "slots"}</span></div>
    </div>

    {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}

    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_8px_30px_rgba(15,23,42,0.05)]">
      <div className="max-h-[min(68vh,760px)] overflow-auto scrollbar-thin">
        <div className="min-w-[900px]">
          <div className="sticky top-0 z-30 grid grid-cols-[64px_repeat(7,minmax(112px,1fr))] border-b border-slate-200 bg-white/95 backdrop-blur">
            <div className="flex items-center justify-center text-[10px] font-semibold uppercase tracking-widest text-slate-400">Time</div>
            {dates.map((date) => <div key={date} className={`border-l border-slate-200 px-2 py-2.5 text-center ${date === today ? "bg-sky-50/80" : ""}`}><span className={`block text-[11px] font-semibold uppercase tracking-wide ${date === today ? "text-sky-700" : "text-slate-400"}`}>{weekday(date)}</span><span className={`mt-0.5 block text-sm font-semibold tabular-nums ${date === today ? "text-sky-950" : "text-slate-800"}`}>{monthDay(date)}</span></div>)}
          </div>
          <div className="grid grid-cols-[64px_repeat(7,minmax(112px,1fr))]">
            <div className="relative bg-slate-50/70" style={{ height: HOURS.length * HOUR_HEIGHT }}>{HOURS.map((hour) => <span key={hour} className="absolute right-2.5 -translate-y-1/2 text-[10px] font-medium tabular-nums text-slate-400" style={{ top: (hour - START_HOUR) * HOUR_HEIGHT }}>{displayTime(`${String(hour).padStart(2, "0")}:00`)}</span>)}</div>
            {dates.map((date) => <div key={date} className={`relative border-l border-slate-200 ${date === today ? "bg-sky-50/20" : ""}`} style={{ height: HOURS.length * HOUR_HEIGHT }}>
              {HOURS.map((hour) => <button key={hour} type="button" aria-label={`Book Zoom Slot on ${date} at ${displayTime(`${hour}:00`)}`} onClick={() => openSlot(date, hour * 60)} className="group/slot absolute inset-x-0 flex items-center justify-center border-t border-slate-100 text-slate-300 transition-colors hover:bg-sky-50/70 hover:text-sky-700 focus-visible:z-10 focus-visible:bg-sky-50 focus-visible:outline-2 focus-visible:outline-sky-500" style={{ top: (hour - START_HOUR) * HOUR_HEIGHT, height: HOUR_HEIGHT }}><span className="flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold opacity-0 transition-opacity group-hover/slot:opacity-100 group-focus-visible/slot:opacity-100"><Plus className="size-3"/>Book</span></button>)}
              {items.filter((row) => String(row.lesson_date) === date).map((row) => {
                const top = (minutes(row.start_time) - START_HOUR * 60) / 60 * HOUR_HEIGHT;
                const height = Math.max(34, (minutes(row.end_time) - minutes(row.start_time)) / 60 * HOUR_HEIGHT - 3);
                const cancelled = ["CANCELLED", "REPLACED"].includes(String(row.status));
                const pending = String(row.status) === "PENDING";
                return <button key={String(row.id)} type="button" onClick={() => inspect(row)} className={`absolute inset-x-1 z-20 overflow-hidden rounded-md border px-2 py-1.5 text-left shadow-[0_1px_3px_rgba(15,23,42,0.08)] transition-[transform,box-shadow] hover:-translate-y-px hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-600 ${cancelled ? "border-slate-200 bg-slate-100 text-slate-500 opacity-80" : pending ? "border-amber-200 bg-amber-50 text-amber-950" : "border-sky-200 bg-sky-50 text-sky-950"}`} style={{ top, height }}>
                  <strong className="block truncate text-[11px] font-semibold leading-4">{String(row.class_name)}</strong>
                  <span className="block truncate text-[9px] leading-3.5 tabular-nums opacity-75">{displayTime(row.start_time)}–{displayTime(row.end_time)} · {String(row.teacher_name ?? "Unassigned")}</span>
                  {height >= 46 && <span className="mt-0.5 inline-flex rounded border border-current/10 bg-white/50 px-1 py-px text-[8px] font-semibold leading-3 tracking-wide">{cancelled ? "Cancelled" : pending ? "Pending" : lessonType(row)}</span>}
                </button>;
              })}
            </div>)}
          </div>
        </div>
      </div>
      {loading && <div className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">Loading schedule…</div>}
    </div>

    <Sheet open={drawer} onOpenChange={(open) => { setDrawer(open); if (!open) setSelected(null); }}><SheetContent className="w-full overflow-y-auto p-0 sm:max-w-md"><SheetHeader className="border-b border-slate-100 bg-slate-50/60 p-6"><div className="mb-1 flex size-9 items-center justify-center rounded-xl bg-sky-100 text-sky-700"><Video className="size-4"/></div><SheetTitle className="text-xl">{selected ? "Booking details" : "Book Zoom Slot"}</SheetTitle><SheetDescription>{selected ? "Review this scheduled Zoom lesson." : "Request a replacement or extra lesson in this time slot."}</SheetDescription></SheetHeader>
      {selected ? <div className="space-y-5 p-6"><div className="rounded-xl border border-slate-200 bg-slate-50 p-4"><p className="text-xs font-medium text-slate-500">Selected booking</p><p className="mt-1 font-semibold text-slate-950">{String(selected.class_name)}</p><p className="mt-1 text-sm tabular-nums text-slate-600">{weekday(String(selected.lesson_date))}, {monthDay(String(selected.lesson_date))} · {displayTime(selected.start_time)}–{displayTime(selected.end_time)}</p></div><dl className="grid grid-cols-[80px_1fr] gap-x-3 gap-y-3 text-sm"><dt className="text-slate-500">Teacher</dt><dd>{String(selected.teacher_name ?? "Unassigned")}</dd><dt className="text-slate-500">Type</dt><dd>{lessonType(selected)}</dd><dt className="text-slate-500">Status</dt><dd className="font-semibold">{String(selected.status)}</dd>{Boolean(selected.notes) && <><dt className="text-slate-500">Notes</dt><dd>{String(selected.notes)}</dd></>}</dl>{Boolean(data?.canApprove) && selected.status === "PENDING" && <div className="flex justify-end gap-2 border-t pt-5"><Button variant="outline" disabled={busy} onClick={() => void review("reject")}><X/>Reject</Button><Button disabled={busy} onClick={() => void review("approve")}><Check/>Approve</Button></div>}</div> : <form onSubmit={submit} className="space-y-4 p-6"><div className="rounded-xl border border-sky-100 bg-sky-50/70 p-4"><p className="text-xs font-medium text-sky-700">Selected slot</p><p className="mt-1 text-sm font-semibold tabular-nums text-sky-950">{form.lessonDate ? `${weekday(form.lessonDate)}, ${monthDay(form.lessonDate)}` : "Select a date"} · {displayTime(form.startTime)}–{displayTime(form.endTime)}</p></div><label className="block text-sm font-medium">Lesson type<Select value={form.type} onValueChange={(type) => setForm({ ...form, type })}><SelectTrigger className="mt-2 w-full"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="REPLACEMENT">Replacement</SelectItem><SelectItem value="EXTRA">Extra Lesson</SelectItem></SelectContent></Select></label><label className="block text-sm font-medium">Class<Select value={form.classId} onValueChange={(classId) => { const row = bookableClasses.find((item) => String(item.id) === classId); setForm({ ...form, classId, teacherId: String(row?.teacher_id ?? "") }); }}><SelectTrigger className="mt-2 w-full"><SelectValue placeholder="Select Zoom Class"/></SelectTrigger><SelectContent>{bookableClasses.map((row) => <SelectItem key={String(row.id)} value={String(row.id)}>{String(row.name)}</SelectItem>)}</SelectContent></Select></label>
        <label className="block text-sm font-medium">Teacher<Input className="mt-2 bg-slate-50" readOnly value={String(bookableClasses.find((row) => String(row.id) === form.classId)?.teacher_name ?? "")}/></label>{form.type === "REPLACEMENT" && <label className="block text-sm font-medium">Regular lesson being replaced<Input className="mt-2" type="date" required value={form.originalOccurrenceDate} onChange={(event) => setForm({ ...form, originalOccurrenceDate: event.target.value })}/></label>}<label className="block text-sm font-medium">Date<Input className="mt-2" type="date" required value={form.lessonDate} onChange={(event) => setForm({ ...form, lessonDate: event.target.value })}/></label><div className="grid grid-cols-2 gap-3"><label className="block text-sm font-medium">Start time<Input className="mt-2" type="time" required step="1800" value={form.startTime} onChange={(event) => setForm({ ...form, startTime: event.target.value })}/></label><label className="block text-sm font-medium">End time<Input className="mt-2" type="time" required step="1800" value={form.endTime} onChange={(event) => setForm({ ...form, endTime: event.target.value })}/></label></div><p className="flex items-center gap-2 text-xs text-slate-500"><Clock3 className="size-3.5"/>Times can be adjusted in 30-minute increments.</p><label className="block text-sm font-medium">Notes <span className="font-normal text-slate-400">(optional)</span><Textarea className="mt-2" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })}/></label><SheetFooter className="flex-row justify-end border-t pt-5"><Button type="button" variant="ghost" onClick={() => setDrawer(false)}>Cancel</Button><Button disabled={busy || !form.classId || !form.lessonDate}>{busy ? "Submitting…" : "Submit booking"}</Button></SheetFooter></form>}
    </SheetContent></Sheet>
  </section>;
}
