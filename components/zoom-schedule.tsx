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
const START_HOUR = 8, END_HOUR = 22, HOUR_HEIGHT = 64;
const addDays = (date: string, days: number) => { const next = new Date(`${date}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + days); return next.toISOString().slice(0, 10); };
const minutes = (time: unknown) => { const [hour, minute] = String(time).slice(0, 5).split(":").map(Number); return hour * 60 + minute; };
const timeValue = (total: number) => `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
const displayTime = (value: unknown) => new Intl.DateTimeFormat("en-MY", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }).format(new Date(`2000-01-01T${String(value).slice(0, 5)}:00Z`));
const dayLabel = (date: string) => new Intl.DateTimeFormat("en-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

async function request(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = await response.json() as Row;
  if (!response.ok) throw new Error(String(body.error ?? "Unable to update Zoom Schedule."));
  return body;
}

export function ZoomSchedule({ initialContext, clearContext, notify }: { initialContext: Context; clearContext: () => void; notify: (message: string, kind?: "success" | "error") => void }) {
  const [weekStart, setWeekStart] = useState(() => { const today = new Date().toISOString().slice(0, 10); const day = new Date(`${today}T00:00:00Z`).getUTCDay(); return addDays(today, -((day + 6) % 7)); });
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
  return <section className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div><h2 className="flex items-center gap-2 text-xl font-semibold text-slate-950"><Video className="size-5 text-sky-700"/>Shared Zoom Schedule</h2><p className="mt-1 text-sm text-slate-500">BrightPath bookings only · provider connection disabled</p></div>
      <div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="outline" onClick={() => setWeekStart(addDays(weekStart, -7))}><ChevronLeft/> Previous Week</Button><Button size="sm" variant="outline" onClick={() => { const today = new Date().toISOString().slice(0,10); const day = new Date(`${today}T00:00:00Z`).getUTCDay(); setWeekStart(addDays(today,-((day+6)%7))); }}>Today</Button><Button size="sm" variant="outline" onClick={() => setWeekStart(addDays(weekStart, 7))}>Next Week <ChevronRight/></Button></div>
    </div>
    <div className="flex items-center justify-between rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200"><span className="flex items-center gap-2 text-sm font-semibold"><CalendarDays className="size-4 text-sky-700"/>{dayLabel(weekStart)} – {dayLabel(addDays(weekStart,6))}</span><span className="text-xs text-slate-500">Capacity {String(data?.capacity ?? 1)}</span></div>
    {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
    <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="min-w-[980px]"><div className="grid grid-cols-[72px_repeat(7,minmax(124px,1fr))] border-b border-slate-200"><div/><>{dates.map((date)=><div key={date} className="border-l border-slate-200 px-2 py-3 text-center text-sm font-semibold">{dayLabel(date)}</div>)}</></div>
      <div className="grid grid-cols-[72px_repeat(7,minmax(124px,1fr))]">
        <div className="relative bg-slate-50/70" style={{height:(END_HOUR-START_HOUR)*HOUR_HEIGHT}}>{Array.from({length:END_HOUR-START_HOUR},(_,index)=><span key={index} className="absolute right-3 -translate-y-2 text-[11px] tabular-nums text-slate-400" style={{top:index*HOUR_HEIGHT}}>{displayTime(`${String(index+START_HOUR).padStart(2,"0")}:00`)}</span>)}</div>
        {dates.map((date)=><div key={date} className="group/day relative border-l border-slate-200" style={{height:(END_HOUR-START_HOUR)*HOUR_HEIGHT}} onClick={(event)=>{if(event.target===event.currentTarget)openSlot(date,START_HOUR*60+event.nativeEvent.offsetY/HOUR_HEIGHT*60);}}>
          {Array.from({length:END_HOUR-START_HOUR},(_,index)=><div key={index} className="pointer-events-none absolute inset-x-0 border-t border-slate-100" style={{top:index*HOUR_HEIGHT}}/>)}
          <button aria-label={`Book Zoom Slot on ${date}`} className="absolute inset-x-2 top-2 z-10 flex h-8 items-center justify-center rounded-lg border border-dashed border-transparent text-slate-300 opacity-0 transition hover:border-sky-200 hover:bg-sky-50 hover:text-sky-700 group-hover/day:opacity-100 focus:opacity-100" onClick={(event)=>{event.stopPropagation();openSlot(date,START_HOUR*60);}}><Plus className="size-4"/><span className="ml-1 text-xs">Book Zoom Slot</span></button>
          {items.filter((row)=>String(row.lesson_date)===date).map((row)=>{const top=(minutes(row.start_time)-START_HOUR*60)/60*HOUR_HEIGHT;const height=Math.max(34,(minutes(row.end_time)-minutes(row.start_time))/60*HOUR_HEIGHT-4);const cancelled=["CANCELLED","REPLACED"].includes(String(row.status));const pending=String(row.status)==="PENDING";return <button key={String(row.id)} onClick={(event)=>{event.stopPropagation();inspect(row);}} className={`absolute inset-x-1.5 z-20 overflow-hidden rounded-lg border p-2 text-left shadow-sm transition hover:-translate-y-px hover:shadow-md ${cancelled?"border-slate-200 bg-slate-100 text-slate-500 opacity-75":pending?"border-amber-200 bg-amber-50 text-amber-950":"border-sky-200 bg-sky-50 text-sky-950"}`} style={{top,height}}><strong className="block truncate text-xs">{String(row.class_name)}</strong><span className="mt-0.5 block truncate text-[10px] tabular-nums">{displayTime(row.start_time)} – {displayTime(row.end_time)}</span><span className="block truncate text-[10px]">{String(row.teacher_name??"Unassigned")}</span><span className="mt-1 block text-[9px] font-bold tracking-wider">{cancelled?"CANCELLED":String(row.type)}</span></button>})}
        </div>)}
      </div></div>
    </div>
    {loading && <p className="text-sm text-slate-500">Loading Zoom Schedule…</p>}
    <Sheet open={drawer} onOpenChange={(open)=>{setDrawer(open);if(!open)setSelected(null);}}><SheetContent className="w-full overflow-y-auto p-0 sm:max-w-md"><SheetHeader className="border-b p-6"><SheetTitle>{selected ? "Zoom booking details" : "Book Zoom Slot"}</SheetTitle><SheetDescription>{selected ? "Shared BrightPath Zoom usage." : "Request a Replacement or Extra Lesson. No Zoom meeting will be created."}</SheetDescription></SheetHeader>
      {selected ? <div className="space-y-5 p-6"><dl className="grid grid-cols-[92px_1fr] gap-x-3 gap-y-3 text-sm"><dt className="text-slate-500">Class</dt><dd className="font-medium">{String(selected.class_name)}</dd><dt className="text-slate-500">Teacher</dt><dd>{String(selected.teacher_name??"Unassigned")}</dd><dt className="text-slate-500">Type</dt><dd>{String(selected.booking_type??selected.type).replace("EXTRA","Extra Lesson")}</dd><dt className="text-slate-500">Date</dt><dd>{dayLabel(String(selected.lesson_date))}</dd><dt className="text-slate-500">Time</dt><dd>{displayTime(selected.start_time)} – {displayTime(selected.end_time)}</dd><dt className="text-slate-500">Status</dt><dd className="font-semibold">{String(selected.status)}</dd><dt className="text-slate-500">Provider</dt><dd>Disabled</dd>{Boolean(selected.notes)&&<><dt className="text-slate-500">Notes</dt><dd>{String(selected.notes)}</dd></>}</dl>{Boolean(data?.canApprove)&&selected.status==="PENDING"&&<div className="flex gap-2 border-t pt-5"><Button variant="outline" disabled={busy} onClick={()=>void review("reject")}><X/>Reject</Button><Button disabled={busy} onClick={()=>void review("approve")}><Check/>Approve</Button></div>}</div> : <form onSubmit={submit} className="space-y-4 p-6"><label className="block text-sm font-medium">Type<Select value={form.type} onValueChange={(type)=>setForm({...form,type})}><SelectTrigger className="mt-2 w-full"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="REPLACEMENT">Replacement</SelectItem><SelectItem value="EXTRA">Extra Lesson</SelectItem></SelectContent></Select></label><label className="block text-sm font-medium">Class<Select value={form.classId} onValueChange={(classId)=>{const row=bookableClasses.find((item)=>String(item.id)===classId);setForm({...form,classId,teacherId:String(row?.teacher_id??"")});}}><SelectTrigger className="mt-2 w-full"><SelectValue placeholder="Select Zoom Class"/></SelectTrigger><SelectContent>{bookableClasses.map((row)=><SelectItem key={String(row.id)} value={String(row.id)}>{String(row.name)}</SelectItem>)}</SelectContent></Select></label>
        <label className="block text-sm font-medium">Teacher<Input className="mt-2" readOnly value={String(bookableClasses.find((row)=>String(row.id)===form.classId)?.teacher_name??"")}/></label>{form.type==="REPLACEMENT"&&<label className="block text-sm font-medium">Regular lesson being replaced<Input className="mt-2" type="date" required value={form.originalOccurrenceDate} onChange={(event)=>setForm({...form,originalOccurrenceDate:event.target.value})}/></label>}<label className="block text-sm font-medium">Date<Input className="mt-2" type="date" required value={form.lessonDate} onChange={(event)=>setForm({...form,lessonDate:event.target.value})}/></label><div className="grid grid-cols-2 gap-3"><label className="block text-sm font-medium">Start Time<Input className="mt-2" type="time" required step="1800" value={form.startTime} onChange={(event)=>setForm({...form,startTime:event.target.value})}/></label><label className="block text-sm font-medium">End Time<Input className="mt-2" type="time" required step="1800" value={form.endTime} onChange={(event)=>setForm({...form,endTime:event.target.value})}/></label></div><div className="rounded-xl bg-slate-50 p-3 text-sm"><Clock3 className="mr-2 inline size-4 text-sky-700"/>{form.lessonDate||"Select date"} · {displayTime(form.startTime)} – {displayTime(form.endTime)}</div><label className="block text-sm font-medium">Notes<Textarea className="mt-2" value={form.notes} onChange={(event)=>setForm({...form,notes:event.target.value})}/></label><SheetFooter className="flex-row justify-end border-t pt-5"><Button type="button" variant="outline" onClick={()=>setDrawer(false)}>Cancel</Button><Button disabled={busy||!form.classId||!form.lessonDate}>{busy?"Submitting…":"Submit Booking"}</Button></SheetFooter></form>}
    </SheetContent></Sheet>
  </section>;
}
