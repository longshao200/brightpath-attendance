"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Plus, Video, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { addDays, displayTime, malaysiaToday, minutes, monthDay, startOfWeek, weekday, weekRangeLabel } from "@/lib/zoom-schedule-formatters.mjs";
import { ZOOM_SCHEDULE_END_HOUR as END_HOUR, ZOOM_SCHEDULE_HOUR_HEIGHT as HOUR_HEIGHT, ZOOM_SCHEDULE_START_HOUR as START_HOUR, zoomScheduleGeometry, zoomScheduleLaneGeometry } from "@/lib/zoom-schedule-board.mjs";
import { lessonIdentity } from "@/lib/lesson-identity.mjs";
import { ZoomImport } from "@/components/zoom-import";
import { zoomAccountAvailability } from "@/lib/zoom-account-occupancy.mjs";

type Row = Record<string, unknown>;
type Context = { classId?: string; teacherId?: string; type?: "REPLACEMENT" | "EXTRA"; originalLessonId?: string } | null;
const HOURS = Array.from({ length: END_HOUR - START_HOUR }, (_, index) => index + START_HOUR);
const TIME_LABELS = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, index) => index + START_HOUR);
const timeValue = (total: number) => `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
const lessonType = (row: Row) => String(row.booking_type ?? row.type).replace("REGULAR", "Regular Class").replace("REPLACEMENT", "Replacement").replace("EXTRA", "Extra Lesson");
const eventTone = (row: Row) => {
  const status = String(row.status);
  if (["CANCELLED", "REPLACED"].includes(status)) return "border-slate-300 bg-slate-100 text-slate-500 before:bg-slate-400";
  if (status === "PENDING") return "border-amber-200 bg-[#fff9e9] text-amber-950 before:bg-amber-400";
  if (String(row.booking_type ?? row.type) === "REPLACEMENT") return "border-violet-200 bg-violet-50 text-violet-950 before:bg-violet-500";
  if (String(row.booking_type ?? row.type) === "EXTRA") return "border-teal-200 bg-teal-50 text-teal-950 before:bg-teal-500";
  return "border-sky-200 bg-[#eef8ff] text-sky-950 before:bg-sky-500";
};
const eventLabel = (row: Row) => ["CANCELLED", "REPLACED"].includes(String(row.status)) ? "Cancelled" : String(row.status) === "PENDING" ? "Pending" : lessonType(row);

async function request(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = await response.json() as Row;
  if (!response.ok) throw new Error(String(body.error ?? "Unable to update Zoom Schedule."));
  return body;
}

function AccountSelector({ availability, value, onChange, label = "Zoom availability" }: { availability: ReturnType<typeof zoomAccountAvailability>; value: string; onChange: (key: string) => void; label?: string }) {
  return <section aria-label={label} className="rounded-xl border border-slate-200 bg-slate-50 p-4"><div className="flex items-center justify-between"><h3 className="text-sm font-semibold text-slate-800">{label}</h3><strong className={`text-xs ${availability.full ? "text-rose-700" : "text-emerald-700"}`}>{availability.full ? "FULL" : `${availability.available} ${availability.available === 1 ? "account" : "accounts"} available`}</strong></div><div role="radiogroup" aria-label="Select Zoom account" className="mt-3 grid gap-2 sm:grid-cols-2">{availability.states.map((account) => { const chosen = value === account.key; return <button type="button" role="radio" aria-checked={chosen} key={account.key} disabled={account.busy} onClick={() => onChange(account.key)} className={`flex items-center justify-between rounded-lg px-3 py-2 text-xs ring-1 transition ${account.busy ? "cursor-not-allowed bg-slate-100 text-slate-400 ring-slate-200" : chosen ? "bg-sky-700 text-white ring-sky-700" : "bg-white text-slate-700 ring-slate-200 hover:ring-sky-400"}`}><span className="font-medium">{chosen && <Check className="mr-1 inline size-3"/>}{account.label}</span><span className="font-semibold">{account.busy ? "Busy" : chosen ? "Selected" : "Available"}</span></button>; })}</div>{value && <p className="mt-3 text-xs text-slate-600">Selected Zoom account<br/><strong className="text-slate-900">{availability.states.find((account) => account.key === value)?.label}</strong></p>}<p className="mt-3 text-xs text-slate-500">{availability.occupied} / 2 occupied</p></section>;
}

export function ZoomSchedule({ initialContext, clearContext, notify }: { initialContext: Context; clearContext: () => void; notify: (message: string, kind?: "success" | "error") => void }) {
  const today = malaysiaToday();
  const [weekStart, setWeekStart] = useState(() => startOfWeek(today));
  const [datePickerOpen, setDatePickerOpen] = useState(false), [focusDate, setFocusDate] = useState<string | null>(null);
  const [data, setData] = useState<Row | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [drawer, setDrawer] = useState(false), [busy, setBusy] = useState(false), [selected, setSelected] = useState<Row | null>(null), [approvalAccount, setApprovalAccount] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false), [substituteOpen, setSubstituteOpen] = useState(false), [substituteTeacherId, setSubstituteTeacherId] = useState("");
  const [form, setForm] = useState({ bookingId: crypto.randomUUID(), type: "EXTRA", classId: "", teacherId: "", lessonDate: "", startTime: "16:00", endTime: "17:00", originalLessonId: "", providerAccountKey: "", notes: "" });
  const loadVersion = useRef(0), mutationInFlight = useRef(false);
  const load = useCallback(async () => { const version = ++loadVersion.current; setLoading(true); setError(""); try { const nextData = await request(`/api/zoom-schedule?weekStart=${weekStart}`); if (version === loadVersion.current) setData(nextData); } catch (cause) { if (version === loadVersion.current) setError(cause instanceof Error ? cause.message : "Unable to load Zoom Schedule."); } finally { if (version === loadVersion.current) setLoading(false); } }, [weekStart]);
  useEffect(() => { const kickoff = window.setTimeout(() => void load(), 0); return () => { window.clearTimeout(kickoff); loadVersion.current += 1; }; }, [load]);
  const classes = (data?.classes as Row[] | undefined) ?? [], items = ((data?.items as Row[] | undefined) ?? []).filter((row) => !["CANCELLED", "REPLACED"].includes(String(row.status)));
  const bookableClasses = data?.teacherId ? classes.filter((row) => String(row.teacher_id) === String(data.teacherId)) : classes;
  const replacementSourceLessons = ((data?.replacementSourceLessons as Row[] | undefined) ?? []).filter((row) => String(row.class_id) === form.classId);
  const selectedAvailability = zoomAccountAvailability(items, { date: form.lessonDate, start: form.startTime, end: form.endTime });
  const availableAccountKeys = selectedAvailability.states.filter((account) => !account.busy).map((account) => account.key);
  const selectedAccountKey = availableAccountKeys.includes(form.providerAccountKey) ? form.providerAccountKey : "";
  const laneGeometry = zoomScheduleLaneGeometry(items);
  const reviewAvailability = selected ? zoomAccountAvailability(items.filter((row) => String(row.booking_id ?? "") !== String(selected.booking_id ?? "")), { date: String(selected.lesson_date), start: String(selected.start_time), end: String(selected.end_time) }) : null;
  const approvalAccountKey = reviewAvailability?.states.some((account) => account.key === approvalAccount && !account.busy) ? approvalAccount : "";
  const dates = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
  const scheduleViewport = useRef<HTMLDivElement>(null), initialScrollSet = useRef(false);

  useEffect(() => {
    if (!scheduleViewport.current || initialScrollSet.current) return;
    scheduleViewport.current.scrollTop = (14 - START_HOUR) * HOUR_HEIGHT;
    initialScrollSet.current = true;
  }, []);

  const changeWeek = (amount: -7 | 7) => { setFocusDate(null); setDatePickerOpen(false); setWeekStart(addDays(weekStart, amount)); };
  const chooseDate = (value: string) => { if (!value) return; setFocusDate(value); setWeekStart(startOfWeek(value)); setDatePickerOpen(false); };
  const goToday = () => { const malaysiaDate = malaysiaToday(); setFocusDate(malaysiaDate); setWeekStart(startOfWeek(malaysiaDate)); setDatePickerOpen(false); };

  function openSlot(date: string, minute: number, providerAccountKey: string) {
    const start = Math.max(START_HOUR * 60, Math.min((END_HOUR - 1) * 60, Math.round(minute / 30) * 30));
    const availability = zoomAccountAvailability(items, { date, start: timeValue(start), end: timeValue(start + 60) });
    if (availability.states.find((account) => account.key === providerAccountKey)?.busy) return;
    const selectedClass = bookableClasses.find((row) => String(row.id) === (initialContext?.classId ?? form.classId));
    setForm((current) => ({ ...current, bookingId: crypto.randomUUID(), classId: initialContext?.classId ?? current.classId, teacherId: initialContext?.teacherId ?? String(selectedClass?.teacher_id ?? current.teacherId), type: initialContext?.type ?? current.type, lessonDate: date, startTime: timeValue(start), endTime: timeValue(start + 60), originalLessonId: initialContext?.originalLessonId ?? current.originalLessonId, providerAccountKey }));
    setSelected(null); setDrawer(true);
  }
  function inspect(row: Row) { setSelected(row); setApprovalAccount(String(row.provider_account_key ?? "")); setDrawer(true); }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (mutationInFlight.current || !selectedAccountKey) return;
    mutationInFlight.current = true; setBusy(true);
    try { await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action: "submit", ...form, providerAccountKey: selectedAccountKey }) }); setDrawer(false); clearContext(); notify(data?.canApprove ? "Zoom lesson created." : "Zoom slot request submitted for approval."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Unable to submit booking.", "error"); }
    finally { mutationInFlight.current = false; setBusy(false); }
  }
  async function review(action: "approve" | "reject") {
    if (!selected?.booking_id || mutationInFlight.current) return;
    mutationInFlight.current = true; setBusy(true);
    try { await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action, bookingId: selected.booking_id, ...(action === "approve" ? { providerAccountKey: approvalAccountKey } : {}) }) }); setDrawer(false); notify(action === "approve" ? "Zoom booking approved." : "Zoom booking rejected."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Unable to review booking.", "error"); }
    finally { mutationInFlight.current = false; setBusy(false); }
  }

  async function cancelSelected() {
    if (!selected || mutationInFlight.current) return;
    mutationInFlight.current = true; setBusy(true);
    try {
      if (selected.status === "PENDING") await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action: "cancel", bookingId: selected.booking_id }) });
      else await request("/api/app", { method: "POST", body: JSON.stringify({ action: "cancel_lesson", classId: selected.class_id, occurrenceId: String(selected.id).startsWith("regular:") ? "" : selected.id, lessonDate: selected.lesson_date, reason: "Zoom lesson cancelled" }) });
      setCancelOpen(false); setDrawer(false); notify(selected.status === "PENDING" ? "Zoom request cancelled." : "Lesson cancelled."); await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Unable to cancel Zoom lesson.", "error"); }
    finally { mutationInFlight.current = false; setBusy(false); }
  }

  async function saveSubstitute(remove = false) {
    if (!selected || busy) return;
    setBusy(true);
    try {
      const result = await request("/api/app", { method: "POST", body: JSON.stringify(remove
        ? { action: "remove_substitute", occurrenceId: selected.id }
        : { action: "assign_substitute", classId: selected.class_id, occurrenceId: String(selected.id).startsWith("regular:") ? "" : selected.id, lessonDate: selected.lesson_date, startTime: selected.start_time, endTime: selected.end_time, substituteTeacherId }) });
      setSubstituteOpen(false); setDrawer(false);
      notify(String(result.calendarMessage ?? (remove ? "Substitute removed." : "Substitute Teacher assigned.")), result.calendarCleanupStatus === "FAILED" || result.calendarSync === "FAILED" ? "error" : "success");
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Unable to update the Substitute Teacher.", "error"); }
    finally { setBusy(false); }
  }

  return <section className="mx-auto max-w-[1480px]">
    <header className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h2 className="text-2xl font-semibold tracking-[-0.025em] text-[#123b57]">Zoom Schedule</h2>
        <p className="mt-0.5 text-sm text-slate-500">One shared view for every BrightPath Zoom lesson.</p>
      </div>
      {Boolean(data?.canApprove) && <ZoomImport notify={notify} onChanged={load}/>}
    </header>

    {error && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}

    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_12px_40px_rgba(14,58,90,0.07)]">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-[#f8fafc] px-4 py-2.5" aria-label="Zoom Schedule week controls">
        <div className="flex min-w-0 flex-1 items-center gap-1 sm:max-w-xl">
          <Button aria-label="Previous week" size="sm" variant="ghost" onClick={() => changeWeek(-7)}><ChevronLeft className="size-4"/><span className="hidden sm:inline">Previous</span></Button>
          <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}><div className="min-w-0 flex-1 text-center"><PopoverTrigger asChild><button type="button" aria-label="Jump to date" aria-expanded={datePickerOpen} className="w-full rounded-md px-2 py-1.5 text-xs font-semibold tabular-nums text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 sm:text-sm"><CalendarDays className="mr-1.5 inline size-3.5 -translate-y-px text-slate-400"/>{weekRangeLabel(weekStart, addDays(weekStart, 6))}</button></PopoverTrigger><PopoverContent role="dialog" aria-label="Jump to date" align="center" className="w-64 rounded-lg border-slate-200 bg-white p-3 text-left shadow-lg"><label className="block text-xs font-semibold text-slate-600">Select a date<input aria-label="Select a date" type="date" value={focusDate ?? ""} className="mt-2 block w-full rounded-md border border-slate-200 px-2 py-1.5 text-sm text-slate-800" onChange={(event) => chooseDate(event.target.value)}/></label><Button size="sm" variant="ghost" className="mt-2 w-full" onClick={goToday}>Today</Button></PopoverContent></div></Popover>
          <Button aria-label="Next week" size="sm" variant="ghost" onClick={() => changeWeek(7)}><span className="hidden sm:inline">Next</span><ChevronRight className="size-4"/></Button>
        </div>
        <div className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 text-xs text-slate-500 ring-1 ring-slate-200"><Video className="size-3.5 text-sky-700"/><strong className="font-semibold text-slate-800">2 accounts</strong><span>· one meeting each</span></div>
      </div>

      <div ref={scheduleViewport} data-schedule-scroll-viewport="true" className="h-[min(620px,calc(100dvh-17rem))] min-h-[420px] overflow-auto overscroll-contain scrollbar-thin">
        <div className="min-w-[1610px]">
          <div className="sticky top-0 z-30 grid grid-cols-[70px_repeat(7,minmax(220px,1fr))] border-b border-slate-200 bg-white/95 shadow-[0_1px_0_rgba(15,23,42,0.04)] backdrop-blur">
            <div className="flex items-center justify-center text-[9px] font-semibold uppercase tracking-[0.16em] text-slate-400">Time</div>
            {dates.map((date) => <div key={date} aria-current={date === focusDate ? "date" : undefined} className={`ml-1 rounded-t-lg px-1 py-2 text-center ${date === focusDate ? "bg-sky-100 ring-1 ring-inset ring-sky-300" : date === today ? "bg-[#eaf5fb]" : ""}`}><div className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${date === today ? "text-sky-700" : "text-slate-400"}`}>{weekday(date)}</div><div className={`mt-0.5 text-xs font-semibold tabular-nums ${date === today ? "text-[#123b57]" : "text-slate-700"}`}>{monthDay(date)}{date === today && <span className="ml-1 rounded bg-[#0e3a5a] px-1 py-0.5 text-[8px] uppercase tracking-wide text-white">Today</span>}</div><div aria-label="Zoom resource lanes" className="mt-1 grid grid-cols-2 gap-2 text-[9px] font-bold tracking-wide text-slate-500"><span className="rounded bg-slate-100 py-0.5" title="Zoom Account 1">A1</span><span className="rounded bg-slate-100 py-0.5" title="Zoom Account 2">A2</span></div></div>)}
          </div>
          <div className="grid grid-cols-[70px_repeat(7,minmax(220px,1fr))] bg-white">
            <div className="relative bg-[#fafbfd]" style={{ height: HOURS.length * HOUR_HEIGHT }}>{TIME_LABELS.map((hour) => {
              const boundary = hour === START_HOUR ? "start" : hour === END_HOUR ? "end" : undefined;
              const boundaryPosition = boundary === "start" ? "translate-y-1" : boundary === "end" ? "-translate-y-full -mt-1" : "-translate-y-1/2";
              return <span key={hour} data-time-boundary={boundary} className={`absolute right-3 text-[10px] font-medium tabular-nums text-slate-400 ${boundaryPosition}`} style={{ top: (hour - START_HOUR) * HOUR_HEIGHT }}>{displayTime(`${String(hour % 24).padStart(2, "0")}:00`)}</span>;
            })}</div>
            {dates.map((date) => <div key={date} data-selected-day-body={date === focusDate || undefined} className={`relative ml-1 bg-[linear-gradient(to_right,rgba(248,250,252,.75)_0,rgba(248,250,252,.75)_calc(50%-4px),transparent_calc(50%-4px),transparent_calc(50%+4px),rgba(248,250,252,.75)_calc(50%+4px))] ${date === focusDate ? "bg-sky-50/50 ring-1 ring-inset ring-sky-200" : date === today ? "bg-[#f7fbfd]" : ""}`} style={{ height: HOURS.length * HOUR_HEIGHT }}>
              {HOURS.flatMap((hour) => ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2"].map((providerAccountKey, laneIndex) => { const laneBusy = zoomAccountAvailability(items, { date, start: timeValue(hour * 60), end: timeValue(hour * 60 + 60) }).states.find((account) => account.key === providerAccountKey)?.busy; return <button key={`${hour}:${providerAccountKey}`} type="button" data-resource-lane={laneIndex + 1} disabled={laneBusy} aria-label={`${laneBusy ? "Busy" : "Book"} ${providerAccountKey === "ZOOM_ACCOUNT_1" ? "Zoom Account 1" : "Zoom Account 2"} on ${date} at ${displayTime(`${hour}:00`)}`} onClick={() => openSlot(date, hour * 60, providerAccountKey)} className={`group/slot absolute flex items-center justify-center border-t border-slate-100 transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-sky-600 ${laneBusy ? "cursor-not-allowed bg-slate-100/40" : "hover:bg-sky-50/70 focus-visible:bg-sky-50"}`} style={{ top: (hour - START_HOUR) * HOUR_HEIGHT, height: HOUR_HEIGHT, left: laneIndex ? "50%" : 0, width: "50%" }}><span className="grid size-5 scale-75 place-items-center rounded-full border border-sky-200 bg-white text-sky-700 opacity-0 shadow-sm transition-[opacity,transform] group-hover/slot:scale-100 group-hover/slot:opacity-100 group-focus-visible/slot:scale-100 group-focus-visible/slot:opacity-100"><Plus className="size-3"/></span></button>; }))}
              {items.filter((row) => String(row.lesson_date) === date).map((row) => {
                const start = minutes(row.start_time);
                const end = minutes(row.end_time);
                if (start === null || end === null) return null;
                const geometry = zoomScheduleGeometry(start, end);
                if (!geometry) return null;
                const { top, height } = geometry;
                const accountKey = String(row.provider_account_key ?? ""), laneStyle = laneGeometry.get(String(row.id)) ?? { left: 4, width: "calc(100% - 8px)", lane: 0 };
                return <button key={String(row.id)} type="button" data-zoom-card="true" data-resource-lane={laneStyle.lane} onClick={() => inspect(row)} className={`before:absolute before:inset-y-0 before:left-0 before:w-[3px] absolute z-20 overflow-hidden rounded-[6px] border py-1.5 pl-2.5 pr-1.5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.06)] transition-[transform,box-shadow] hover:-translate-y-px hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-600 ${accountKey ? "" : "border-dashed"} ${eventTone(row)}`} style={{ top, height, left: laneStyle.left, width: laneStyle.width }}>
                  <span className="line-clamp-2 block text-[10px] font-semibold leading-3" title={lessonIdentity(row)}>{lessonIdentity(row)}</span>
                  <span className="block whitespace-nowrap text-[8px] font-medium leading-3 tabular-nums">{displayTime(row.start_time)}–{displayTime(row.end_time)}</span>
                  <span className="block truncate text-[8px] leading-3 opacity-80">{String(row.teacher_name ?? "Unassigned")}</span>
                  <span className="mt-px inline-block max-w-full truncate rounded-sm bg-white/55 px-1 text-[7px] font-semibold leading-2.5 tracking-[0.04em] opacity-75">{eventLabel(row)}</span>
                </button>;
              })}
            </div>)}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between border-t border-slate-200 bg-[#f8fafc] px-4 py-2 text-[10px] text-slate-500"><span>Hover over an open hour to book</span><span>{loading ? "Updating schedule…" : `${items.length} scheduled ${items.length === 1 ? "item" : "items"}`}</span></div>
    </div>

    <Sheet open={drawer} onOpenChange={(open) => { setDrawer(open); if (!open) setSelected(null); }}><SheetContent className="flex w-full flex-col overflow-hidden p-0 sm:max-w-[480px]"><SheetHeader className="border-b border-slate-200 bg-[#f8fafc] px-6 pb-5 pt-6"><div className="mb-2 grid size-9 place-items-center rounded-lg bg-[#0e3a5a] text-white"><Video className="size-4"/></div><SheetTitle className="text-xl tracking-tight text-[#123b57]">{selected ? "Zoom lesson details" : data?.canApprove ? "Create Zoom Lesson" : "Request Zoom Slot"}</SheetTitle><SheetDescription>{selected ? "View the class, teacher and booking status." : "Confirm the lesson details for this open hour."}</SheetDescription></SheetHeader>
          {selected ? <div className="flex-1 overflow-y-auto p-6"><div className="overflow-hidden rounded-xl bg-[#0e3a5a] text-white shadow-[0_8px_24px_rgba(14,58,90,0.15)]"><div className="border-b border-white/10 px-5 py-4"><span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-sky-200">{eventLabel(selected)} · {String(selected.provider_account_label ?? "Account not assigned")}</span><p className="mt-1 text-lg font-semibold">{String(selected.class_name)}</p><p className="mt-0.5 text-sm text-sky-100">{String(selected.subject ?? "No subject")}</p></div><div className="grid grid-cols-2 divide-x divide-white/10"><div className="px-5 py-3"><span className="block text-[10px] text-sky-200">Date</span><strong className="mt-0.5 block text-sm">{weekday(String(selected.lesson_date))}, {monthDay(String(selected.lesson_date))}</strong></div><div className="px-5 py-3"><span className="block text-[10px] text-sky-200">Time</span><strong className="mt-0.5 block text-sm tabular-nums">{displayTime(selected.start_time)}–{displayTime(selected.end_time)}</strong></div></div></div><div className="mt-7"><p className="mb-4 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Lesson information</p><dl className="divide-y divide-slate-100 border-y border-slate-100 text-sm"><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Account</dt><dd className="font-medium text-slate-800">{String(selected.provider_account_label ?? "Account not assigned")}</dd></div><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Teacher</dt><dd className="font-medium text-slate-800">{String(selected.teacher_name ?? "Unassigned")}</dd></div>{Boolean(selected.substitute_teacher_id)&&<><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Substitute</dt><dd className="font-medium text-slate-800">Yes · {String(selected.substitute_teacher_name)}</dd></div><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Regular Teacher</dt><dd className="text-slate-700">{String(selected.regular_teacher_name)}</dd></div></>}<div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Type</dt><dd className="font-medium text-slate-800">{lessonType(selected)}</dd></div><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Status</dt><dd className="font-medium text-slate-800">{String(selected.status)}</dd></div>{Boolean(selected.zoom_meeting_id ?? selected.provider_meeting_id) && <div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Meeting ID</dt><dd className="font-mono text-slate-800">{String(selected.zoom_meeting_id ?? selected.provider_meeting_id)}</dd></div>}{Boolean(selected.notes) && <div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Notes</dt><dd className="text-slate-700">{String(selected.notes)}</dd></div>}</dl></div>{Boolean(data?.canApprove) && selected.status === "PENDING" && <><div className="mt-6"><AccountSelector label="Approval Zoom account" availability={reviewAvailability!} value={approvalAccountKey} onChange={setApprovalAccount}/></div><div className="mt-6 flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => void review("reject")}><X/>Reject</Button><Button className="bg-[#0e3a5a] hover:bg-[#164d72]" disabled={busy || !approvalAccountKey || Boolean(reviewAvailability?.states.find((account) => account.key === approvalAccountKey)?.busy)} onClick={() => void review("approve")}><Check/>Approve booking</Button></div></>}{selected.status === "ACTIVE" && Boolean(data?.canApprove) && <div className="mt-6 flex flex-wrap justify-end gap-2"><Button variant="outline" onClick={()=>{setSubstituteTeacherId(String(selected.substitute_teacher_id??""));setSubstituteOpen(true);}}>{selected.substitute_teacher_id?"Change Substitute":"Assign Substitute Teacher"}</Button>{selected.substitute_teacher_id&&<Button variant="ghost" disabled={busy} onClick={()=>void saveSubstitute(true)}>Remove Substitute</Button>}<Button variant="outline" className="text-rose-700" disabled={busy} onClick={()=>setCancelOpen(true)}><X/>Cancel Lesson</Button></div>}{selected.status === "PENDING" && !Boolean(data?.canApprove) && String(selected.teacher_id) === String(data?.teacherId) && <div className="mt-6 flex justify-end"><Button variant="outline" className="text-rose-700" disabled={busy} onClick={() => void cancelSelected()}><X/>Cancel Request</Button></div>}{selected.status === "ACTIVE" && ["EXTRA", "REPLACEMENT"].includes(String(selected.booking_type ?? selected.type)) && (Boolean(data?.canApprove) || String(selected.teacher_id) === String(data?.teacherId)) && <div className="mt-6 flex justify-end"><Button variant="outline" className="text-rose-700" disabled={busy} onClick={() => void cancelSelected()}><X/>Cancel Zoom Lesson</Button></div>}</div> : <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col"><div className="flex-1 space-y-5 overflow-y-auto p-6"><div className="grid grid-cols-[1fr_auto] items-center overflow-hidden rounded-xl border border-sky-100 bg-[#eef8fc]"><div className="px-4 py-3"><p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-sky-700">Selected slot</p><p className="mt-1 text-sm font-semibold text-[#123b57]">{form.lessonDate ? `${weekday(form.lessonDate)}, ${monthDay(form.lessonDate)}` : "Choose a date"}</p></div><div className="border-l border-sky-100 px-4 py-3 text-sm font-semibold tabular-nums text-[#123b57]">{displayTime(form.startTime)}–{displayTime(form.endTime)}</div></div><AccountSelector availability={selectedAvailability} value={selectedAccountKey} onChange={(providerAccountKey) => setForm({ ...form, providerAccountKey })}/><div><p className="mb-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Lesson details</p><div className="space-y-4"><label className="block text-sm font-medium text-slate-700">Lesson type<Select value={form.type} onValueChange={(type) => setForm({ ...form, type })}><SelectTrigger className="mt-1.5 w-full bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="REPLACEMENT">Replacement</SelectItem><SelectItem value="EXTRA">Extra Lesson</SelectItem></SelectContent></Select></label><label className="block text-sm font-medium text-slate-700">Class<Select value={form.classId} onValueChange={(classId) => { const row = bookableClasses.find((item) => String(item.id) === classId); setForm({ ...form, classId, teacherId: String(row?.teacher_id ?? ""), originalLessonId: "" }); }}><SelectTrigger className="mt-1.5 w-full bg-white"><SelectValue placeholder="Select Zoom Class"/></SelectTrigger><SelectContent>{bookableClasses.map((row) => <SelectItem key={String(row.id)} value={String(row.id)}>{String(row.name)}</SelectItem>)}</SelectContent></Select></label><label className="block text-sm font-medium text-slate-700">Teacher<Input className="mt-1.5 bg-slate-50 text-slate-600" readOnly value={String(bookableClasses.find((row) => String(row.id) === form.classId)?.teacher_name ?? "")}/></label>{form.type === "REPLACEMENT" && <div className="space-y-2"><label className="block text-sm font-medium text-slate-700">Replacement for<Select value={form.originalLessonId} onValueChange={(originalLessonId) => setForm({ ...form, originalLessonId })}><SelectTrigger className="mt-1.5 w-full bg-white"><SelectValue placeholder="Select an upcoming lesson"/></SelectTrigger><SelectContent>{replacementSourceLessons.map((lesson) => <SelectItem key={String(lesson.id)} value={String(lesson.id)}>{weekday(String(lesson.lesson_date))}, {monthDay(String(lesson.lesson_date))} · {displayTime(lesson.start_time)}–{displayTime(lesson.end_time)}</SelectItem>)}</SelectContent></Select></label>{replacementSourceLessons.length === 0 && <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500">No eligible upcoming lessons are available to replace.</p>}</div>}</div></div><div><p className="mb-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Date and time</p><div className="space-y-4"><label className="block text-sm font-medium text-slate-700">Date<Input className="mt-1.5" type="date" required value={form.lessonDate} onChange={(event) => setForm({ ...form, lessonDate: event.target.value })}/></label><div className="grid grid-cols-2 gap-3"><label className="block text-sm font-medium text-slate-700">Start time<Input className="mt-1.5" type="time" required step="1800" value={form.startTime} onChange={(event) => setForm({ ...form, startTime: event.target.value })}/></label><label className="block text-sm font-medium text-slate-700">End time<Input className="mt-1.5" type="time" required step="1800" value={form.endTime} onChange={(event) => setForm({ ...form, endTime: event.target.value })}/></label></div><p className="flex items-center gap-1.5 text-xs text-slate-400"><Clock3 className="size-3.5"/>Adjustments use 30-minute increments.</p></div></div><label className="block text-sm font-medium text-slate-700">Notes <span className="font-normal text-slate-400">(optional)</span><Textarea className="mt-1.5 min-h-20" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })}/></label></div><SheetFooter className="flex-row justify-end border-t border-slate-200 bg-white px-6 py-4"><Button type="button" variant="ghost" onClick={() => setDrawer(false)}>Cancel</Button><Button className="bg-[#0e3a5a] hover:bg-[#164d72]" disabled={busy || !form.classId || !form.lessonDate || !selectedAccountKey || selectedAvailability.full || (form.type === "REPLACEMENT" && !form.originalLessonId)}>{busy ? (data?.canApprove ? "Creating…" : "Submitting…") : data?.canApprove ? "Create Zoom Lesson" : "Submit Request"}</Button></SheetFooter></form>}
    </SheetContent></Sheet>
    <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Cancel Lesson?</AlertDialogTitle><AlertDialogDescription>Only this exact occurrence will be cancelled. The recurring Class and future lessons will remain active.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Back</AlertDialogCancel><AlertDialogAction className="bg-rose-700 hover:bg-rose-800" disabled={busy} onClick={()=>void cancelSelected()}>{busy?"Cancelling…":"Cancel Lesson"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <Dialog open={substituteOpen} onOpenChange={setSubstituteOpen}><DialogContent><DialogHeader><DialogTitle>{selected?.substitute_teacher_id?"Change Substitute":"Assign Substitute Teacher"}</DialogTitle><DialogDescription>Choose an Active Teacher for this occurrence only.</DialogDescription></DialogHeader><Select value={substituteTeacherId} onValueChange={setSubstituteTeacherId}><SelectTrigger><SelectValue placeholder="Select an Active Teacher"/></SelectTrigger><SelectContent>{((data?.teachers as Row[]|undefined)??[]).filter((teacher)=>String(teacher.id)!==String(selected?.teacher_id)).map((teacher)=><SelectItem key={String(teacher.id)} value={String(teacher.id)}>{String(teacher.english_name)}</SelectItem>)}</SelectContent></Select><DialogFooter><Button variant="ghost" onClick={()=>setSubstituteOpen(false)}>Back</Button><Button disabled={busy||!substituteTeacherId} onClick={()=>void saveSubstitute()}>{busy?"Saving…":"Save Substitute"}</Button></DialogFooter></DialogContent></Dialog>
  </section>;
}
