"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { CheckCircle2, Download, Link2, LoaderCircle, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { zoomImportMutationId } from "@/lib/zoom-import.mjs";

type Row = Record<string, unknown>;
type EditorMode = "link" | "create";
type ImportData = { meetings: Row[]; classes: Row[]; teachers: Row[] };

async function json(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "content-type": "application/json" } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Unable to import Zoom meeting.");
  return body;
}

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function displayTime(value: unknown) { const match = String(value ?? "").match(/^(\d{2}):(\d{2})$/); if (!match) return "—"; const hour = Number(match[1]); return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`; }
function displayDate(value: unknown) { const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!match) return "—"; return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`)); }

export function ZoomImport({ notify, onChanged }: { notify: (message: string, kind?: "success" | "error") => void; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false), [loading, setLoading] = useState(false);
  const [data, setData] = useState<ImportData>({ meetings: [], classes: [], teachers: [] });
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<Row | null>(null), [mode, setMode] = useState<EditorMode | null>(null);
  const [classId, setClassId] = useState(""), [teacherId, setTeacherId] = useState(""), [name, setName] = useState(""), [subject, setSubject] = useState("");
  const [busy, setBusy] = useState(false), [editorError, setEditorError] = useState(""), [pendingCreatedClassId, setPendingCreatedClassId] = useState("");
  const [checked, setChecked] = useState<string[]>([]), [bulkTeacherId, setBulkTeacherId] = useState("");
  const [subjects, setSubjects] = useState<Record<string, string>>({});
  const editorFocusRef = useRef<HTMLInputElement | HTMLSelectElement>(null);

  async function load() {
    setLoading(true); setLoadError("");
    try { setData(await json("/api/zoom-import")); }
    catch (error) { const message = error instanceof Error ? error.message : "Unable to load Zoom meetings."; setLoadError(message); notify(message, "error"); }
    finally { setLoading(false); }
  }

  function choose(meeting: Row, nextMode: EditorMode) {
    if (busy) return;
    setSelected(meeting); setMode(nextMode); setClassId(""); setTeacherId("");
    setName(String(meeting.topic)); setSubject(subjects[String(meeting.meetingId)] ?? "");
    setEditorError(""); setPendingCreatedClassId("");
  }

  function cancel() {
    if (busy) return;
    setSelected(null); setMode(null); setEditorError(""); setPendingCreatedClassId("");
  }

  useEffect(() => {
    if (!selected || !mode) return;
    const timer = window.setTimeout(() => editorFocusRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [selected, mode]);

  async function action(actionName: "ignore" | "link", meeting: Row, targetClassId?: string) {
    return json("/api/zoom-import", { method: "POST", body: JSON.stringify({ action: actionName, meetingId: meeting.meetingId, hostId: meeting.hostId, topic: meeting.topic, classId: targetClassId, meeting }) });
  }

  function markMeeting(meeting: Row, disposition: "IGNORED" | "LINKED", className?: string, outcome?: string) {
    setData((current) => ({ ...current, meetings: current.meetings.map((row) => String(row.meetingId) === String(meeting.meetingId) ? { ...row, disposition, className, importOutcome: outcome } : row) }));
  }

  async function ignore(meeting: Row) {
    if (busy) return;
    setBusy(true);
    try { await action("ignore", meeting); markMeeting(meeting, "IGNORED"); notify("Zoom meeting ignored."); }
    catch (error) { notify(error instanceof Error ? error.message : "Unable to ignore meeting.", "error"); }
    finally { setBusy(false); }
  }

  async function importCandidate(meeting: Row, assignedTeacherId: string, assignedSubject: string) {
    const created = await json("/api/app", { method: "POST", body: JSON.stringify({ action: "add_class", mutationId: zoomImportMutationId(meeting.meetingId), name: String(meeting.topic), subject: assignedSubject.trim(), teacherId: assignedTeacherId, startDate: meeting.startDate, startTime: meeting.startTime, endTime: meeting.endTime, platformType: "ZOOM", skipZoomProviderSetup: true, calendarSyncEnabled: false, notes: `Imported from Zoom meeting ${meeting.meetingId}.` }) });
    await action("link", meeting, String(created.id));
    markMeeting(meeting, "LINKED", String(meeting.topic), "Already imported");
  }

  async function bulkImport() {
    const candidates = data.meetings.filter((meeting) => checked.includes(String(meeting.meetingId)) && meeting.disposition === "UNLINKED");
    if (!bulkTeacherId || candidates.some((meeting) => !subjects[String(meeting.meetingId)]?.trim())) return;
    setBusy(true);
    let imported = 0;
    try {
      for (const meeting of candidates) { await importCandidate(meeting, bulkTeacherId, subjects[String(meeting.meetingId)]); imported += 1; }
      setChecked([]); notify(`Imported ${imported} Zoom ${imported === 1 ? "Class" : "Classes"}.`); await onChanged();
    } catch (error) { notify(`${imported} imported. ${error instanceof Error ? error.message : "Unable to finish bulk import."}`, "error"); }
    finally { setBusy(false); }
  }

  const createValid = Boolean(selected?.supported && teacherId && name.trim() && subject.trim());
  const confirmValid = mode === "create" ? createValid : Boolean(classId);

  async function confirm() {
    if (!selected || !mode || busy || !confirmValid) return;
    setBusy(true); setEditorError("");
    try {
      let targetClassId = classId || pendingCreatedClassId;
      let targetClassName = data.classes.find((row) => String(row.id) === targetClassId)?.name;
      if (mode === "create" && !targetClassId) {
        const created = await json("/api/app", { method: "POST", body: JSON.stringify({ action: "add_class", mutationId: zoomImportMutationId(selected.meetingId), name: name.trim(), subject: subject.trim(), teacherId, startDate: selected.startDate, startTime: selected.startTime, endTime: selected.endTime, platformType: "ZOOM", skipZoomProviderSetup: true, calendarSyncEnabled: false, notes: `Imported from Zoom meeting ${selected.meetingId}.` }) });
        targetClassId = String(created.id); targetClassName = name.trim(); setPendingCreatedClassId(targetClassId);
      }
      await action("link", selected, targetClassId);
      markMeeting(selected, "LINKED", String(targetClassName ?? name), mode === "create" ? "Created" : "Linked");
      notify(mode === "create" ? "Zoom Class created and linked." : "Zoom meeting linked to BrightPath Class.");
      setSelected(null); setMode(null); setPendingCreatedClassId("");
      void onChanged().catch(() => notify("The link was saved, but the schedule could not refresh. Retry the schedule refresh.", "error"));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to import meeting.";
      setEditorError(message); notify(message, "error");
    } finally { setBusy(false); }
  }

  function editor(meeting: Row) {
    if (!selected || !mode || String(selected.meetingId) !== String(meeting.meetingId)) return null;
    return <section aria-label={`${mode === "create" ? "Create Class" : "Link existing Class"} for ${String(meeting.topic)}`} className="mt-4 rounded-lg border-2 border-sky-200 bg-sky-50/50 p-4">
      <h4 className="font-semibold text-slate-900">{mode === "create" ? "Review new Class" : "Link existing Class"}</h4>
      <p className="mt-1 text-xs text-slate-600">{String(meeting.topic)} · Meeting ••••{String(meeting.meetingId).slice(-4)}</p>
      {mode === "link" ? <label className="mt-3 block text-sm font-medium">BrightPath Zoom Class
        <select ref={editorFocusRef as React.RefObject<HTMLSelectElement>} className="mt-1.5 h-10 w-full rounded-md border bg-white px-3 focus-visible:outline-2 focus-visible:outline-sky-600" value={classId} disabled={busy} onChange={(event) => setClassId(event.target.value)}>
          <option value="">Select Class</option>
          {data.classes.filter((row) => row.platform_type === "ZOOM").map((row) => <option key={String(row.id)} value={String(row.id)}>{String(row.name)} · {days[Number(row.weekly_day)]} {String(row.start_time).slice(0, 5)}–{String(row.end_time).slice(0, 5)}</option>)}
        </select>
      </label> : <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium">Class name<Input ref={editorFocusRef as React.RefObject<HTMLInputElement>} className="mt-1" value={name} disabled={busy} onChange={(event) => setName(event.target.value)}/></label>
        <label className="text-sm font-medium">Subject<Input className="mt-1" value={subject} disabled={busy} onChange={(event) => setSubject(event.target.value)}/></label>
        <label className="text-sm font-medium sm:col-span-2">Teacher<select className="mt-1 h-10 w-full rounded-md border bg-white px-3" value={teacherId} disabled={busy || Boolean(pendingCreatedClassId)} onChange={(event) => setTeacherId(event.target.value)}><option value="">Select Teacher</option>{data.teachers.map((row) => <option key={String(row.id)} value={String(row.id)}>{String(row.english_name)}</option>)}</select></label>
        <dl className="grid grid-cols-2 gap-2 rounded-lg bg-white p-3 text-xs text-slate-600 sm:col-span-2 sm:grid-cols-3">
          <div><dt className="font-medium text-slate-400">Start date</dt><dd>{displayDate(meeting.startDate)}</dd></div><div><dt className="font-medium text-slate-400">Weekly day</dt><dd>{days[Number(meeting.weeklyDay)]}</dd></div><div><dt className="font-medium text-slate-400">Platform</dt><dd>Zoom</dd></div><div><dt className="font-medium text-slate-400">Start time</dt><dd>{displayTime(meeting.startTime)}</dd></div><div><dt className="font-medium text-slate-400">End time</dt><dd>{displayTime(meeting.endTime)}</dd></div>
        </dl>
      </div>}
      {editorError && <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{editorError} Your entries have been kept; you can retry.</p>}
      <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button><Button disabled={busy || !confirmValid} onClick={() => void confirm()}>{busy ? <><LoaderCircle className="animate-spin"/>Saving…</> : mode === "create" ? "Create and link" : "Confirm link"}</Button></div>
    </section>;
  }

  return <><Button size="sm" variant="outline" className="gap-1.5" onClick={() => { setOpen(true); void load(); }}><Download className="size-3.5"/>Import from Zoom</Button>
    <Sheet open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}><SheetContent className="w-full overflow-y-auto p-0 sm:max-w-2xl"><SheetHeader className="border-b bg-slate-50 p-6"><SheetTitle>Import Zoom Classes</SheetTitle><SheetDescription>One recurring Zoom series becomes one BrightPath Class. Select a Teacher and provide only the missing Subject.</SheetDescription></SheetHeader>
      <div className="space-y-4 p-4 sm:p-6">{checked.length > 0 && <section className="sticky top-0 z-10 rounded-xl border border-sky-200 bg-sky-50 p-3 shadow-sm"><p className="text-sm font-semibold text-sky-950">{checked.length} recurring {checked.length === 1 ? "Class" : "Classes"} selected</p><div className="mt-2 flex flex-wrap gap-2"><select aria-label="Assign selected to Teacher" className="h-9 flex-1 rounded-md border bg-white px-2 text-sm" value={bulkTeacherId} onChange={(event)=>setBulkTeacherId(event.target.value)}><option value="">Assign selected to Teacher</option>{data.teachers.map((row)=><option key={String(row.id)} value={String(row.id)}>{String(row.english_name)}</option>)}</select><Button size="sm" disabled={busy || !bulkTeacherId || data.meetings.filter((meeting)=>checked.includes(String(meeting.meetingId))).some((meeting)=>!subjects[String(meeting.meetingId)]?.trim())} onClick={()=>void bulkImport()}>Import {checked.length} Classes</Button></div></section>}{loading && <div aria-live="polite" className="space-y-3"><p className="flex items-center gap-2 text-sm text-slate-600"><LoaderCircle className="size-4 animate-spin"/>Reading Zoom meetings…</p>{[0, 1, 2].map((item) => <div key={item} className="h-28 animate-pulse rounded-xl bg-slate-100"/>)}</div>}{!loading && loadError && <div role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-700"><p>{loadError}</p><Button className="mt-3" size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>}{!loading && !loadError && !data.meetings.filter((meeting) => meeting.disposition !== "IGNORED").length && <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-500">No upcoming Zoom meetings were found.</p>}
        {!loading && !loadError && data.meetings.filter((meeting) => meeting.disposition !== "IGNORED").sort((a,b)=>String(a.hostName).localeCompare(String(b.hostName))).map((meeting, index, rows) => <Fragment key={String(meeting.meetingId)}>{(index === 0 || rows[index-1].hostId !== meeting.hostId) && <h3 className="pt-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Zoom Host: {String(meeting.hostName)}</h3>}<article key={String(meeting.meetingId)} className={`rounded-xl border p-4 transition-colors ${String(selected?.meetingId) === String(meeting.meetingId) ? "border-sky-300 bg-sky-50/20" : "border-slate-200"}`}><div className="flex items-start gap-3">{meeting.disposition === "UNLINKED" && Boolean(meeting.supported) && <input aria-label={`Select ${String(meeting.topic)}`} type="checkbox" className="mt-1 size-4" checked={checked.includes(String(meeting.meetingId))} onChange={(event)=>setChecked((current)=>event.target.checked?[...current,String(meeting.meetingId)]:current.filter((id)=>id!==String(meeting.meetingId)))}/>}<div className="min-w-0 flex-1"><div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-slate-900">{String(meeting.topic)}</h3>{meeting.supported ? <><p className="mt-1 text-sm font-medium text-slate-700">Weekly · {days[Number(meeting.weeklyDay)]} · {displayTime(meeting.startTime)} – {displayTime(meeting.endTime)}</p><p className="mt-1 text-xs text-slate-500">Starts {displayDate(meeting.startDate)} · {String(meeting.durationMinutes)} min · {String(meeting.timezone)}</p></> : <p className="mt-1 text-sm text-amber-700">{String(meeting.unsupportedReason ?? "Schedule information unavailable")}</p>}<p className="mt-1 text-xs text-slate-400">Host: {String(meeting.hostName)} · Meeting ••••{String(meeting.meetingId).slice(-4)}</p>{Array.isArray(meeting.occurrences) && meeting.occurrences.length > 0 && <p className="mt-2 text-xs text-slate-600">Next occurrences: {(meeting.occurrences as Row[]).slice(0,5).map((row)=>displayDate(String(row.startTime).slice(0,10))).join(" · ")}</p>}</div><span className={`rounded px-2 py-1 text-[10px] font-semibold ${meeting.disposition === "LINKED" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{meeting.disposition === "LINKED" ? <span className="inline-flex items-center gap-1"><CheckCircle2 className="size-3"/>Already imported · {String(meeting.className)}</span> : "Not imported"}</span></div>{meeting.disposition === "UNLINKED" && Boolean(meeting.supported) && <label className="mt-3 block text-sm font-medium">Subject *<Input className="mt-1" value={subjects[String(meeting.meetingId)] ?? ""} onChange={(event)=>setSubjects((current)=>({...current,[String(meeting.meetingId)]:event.target.value}))} placeholder="Enter BrightPath Subject"/></label>}
          {meeting.reconciliationState === "SCHEDULE_MISMATCH" && <p className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-800">Zoom schedule differs from BrightPath. BrightPath was not changed.</p>}
          {meeting.disposition === "UNLINKED" && <div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={!meeting.supported || busy} onClick={() => choose(meeting, "link")}><Link2/>Link existing Class</Button><Button size="sm" disabled={!meeting.supported || busy} onClick={() => choose(meeting, "create")}><Video/>Create Class</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void ignore(meeting)}>Ignore</Button></div>}
          {editor(meeting)}</div></div>
        </article></Fragment>)}
      </div></SheetContent></Sheet></>;
}
