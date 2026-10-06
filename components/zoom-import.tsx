"use client";

import { useState } from "react";
import { CheckCircle2, Download, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { zoomImportIdentity } from "@/lib/zoom-import.mjs";

type Row = Record<string, unknown>;
type ImportData = { meetings: Row[]; accounts: Row[]; partial?: boolean };

async function json(url: string) {
  const response = await fetch(url, { headers: { "content-type": "application/json" } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Unable to load Zoom meetings.");
  return body;
}

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const candidateKey = (meeting: Row) => zoomImportIdentity(meeting.providerAccountKey, meeting.meetingId);
function displayTime(value: unknown) { const match = String(value ?? "").match(/^(\d{2}):(\d{2})$/); if (!match) return "—"; const hour = Number(match[1]); return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`; }
function displayDate(value: unknown) { const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!match) return "—"; return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`)); }

export function ZoomImport({ notify, reviewClasses, openClass }: { notify: (message: string, kind?: "success" | "error") => void; reviewClasses: (meetings: Row[]) => void; openClass: (classId: string) => void }) {
  const [open, setOpen] = useState(false), [loading, setLoading] = useState(false);
  const [data, setData] = useState<ImportData>({ meetings: [], accounts: [] });
  const [loadError, setLoadError] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const accountSections = data.accounts.length ? data.accounts : [{ providerAccountKey: "ZOOM_ACCOUNT_1", label: "Zoom Account 1", status: "LOADED" }, { providerAccountKey: "ZOOM_ACCOUNT_2", label: "Zoom Account 2", status: "LOADED" }];

  async function load() {
    setLoading(true); setLoadError("");
    try { setData(await json("/api/zoom-import")); }
    catch (error) { const message = error instanceof Error ? error.message : "Unable to load Zoom meetings."; setLoadError(message); notify(message, "error"); }
    finally { setLoading(false); }
  }

  function beginReview(meetings: Row[]) {
    if (!meetings.length) return;
    setOpen(false);
    setChecked([]);
    reviewClasses(meetings);
  }

  const selectedMeetings = data.meetings.filter((meeting) => checked.includes(candidateKey(meeting)) && meeting.disposition === "UNLINKED" && meeting.supported);
  return <><Button size="sm" variant="outline" className="gap-1.5" onClick={() => { setOpen(true); void load(); }}><Download className="size-3.5"/>Import from Zoom</Button>
    <Sheet open={open} onOpenChange={setOpen}><SheetContent className="w-full overflow-y-auto p-0 sm:max-w-2xl"><SheetHeader className="border-b bg-slate-50 p-6"><SheetTitle>Import from Zoom</SheetTitle><SheetDescription>Use Zoom meeting details to pre-fill the normal Create Class form. Nothing is created until you review and save each Class.</SheetDescription></SheetHeader>
      <div className="space-y-4 p-4 sm:p-6">{checked.length > 0 && <section className="sticky top-0 z-10 rounded-xl border border-sky-200 bg-sky-50 p-3 shadow-sm"><p className="text-sm font-semibold text-sky-950">{checked.length} Zoom {checked.length === 1 ? "Class" : "Classes"} selected</p><Button className="mt-2" size="sm" disabled={!selectedMeetings.length} onClick={() => beginReview(selectedMeetings)}>Review {selectedMeetings.length} {selectedMeetings.length === 1 ? "Class" : "Classes"}</Button></section>}
        {loading && <div aria-live="polite" className="space-y-3"><p className="flex items-center gap-2 text-sm text-slate-600"><LoaderCircle className="size-4 animate-spin"/>Reading Zoom meetings…</p>{[0, 1, 2].map((item) => <div key={item} className="h-28 animate-pulse rounded-xl bg-slate-100"/>)}</div>}
        {!loading && loadError && <div role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-700"><p>{loadError}</p><Button className="mt-3" size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>}
        {!loading && !loadError && !data.meetings.length && <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-500">No upcoming Zoom meetings were found.</p>}
        {!loading && !loadError && accountSections.map((account) => <section key={String(account.providerAccountKey)} aria-label={String(account.label)} className="space-y-3"><div className="flex items-center justify-between border-b border-slate-200 pb-2"><div><h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#123b57]">{String(account.label)}</h3><p className="mt-0.5 text-xs text-slate-500">{account.status === "ERROR" ? "Unable to load provider meetings" : `${String(account.candidateCount ?? 0)} recurring Classes loaded`}</p></div>{account.status === "ERROR" && <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}</div>
          {account.status === "LOADED" && data.meetings.filter((meeting) => meeting.providerAccountKey === account.providerAccountKey).sort((a,b)=>String(a.topic).localeCompare(String(b.topic))).map((meeting) => <article key={candidateKey(meeting)} className="rounded-xl border border-slate-200 p-4"><div className="flex items-start gap-3">{meeting.disposition === "UNLINKED" && Boolean(meeting.supported) && <input aria-label={`Select ${String(meeting.topic)}`} type="checkbox" className="mt-1 size-4" checked={checked.includes(candidateKey(meeting))} onChange={(event)=>setChecked((current)=>event.target.checked?[...current,candidateKey(meeting)]:current.filter((id)=>id!==candidateKey(meeting)))}/>}<div className="min-w-0 flex-1"><div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-slate-900">{String(meeting.topic)}</h3>{meeting.supported ? <><p className="mt-1 text-sm font-medium text-slate-700">Weekly · {(meeting.weeklyDays as number[]).map((day) => days[day]).join(" & ")} · {displayTime(meeting.startTime)} – {displayTime(meeting.endTime)}</p><p className="mt-1 text-xs text-slate-500">Starts {displayDate(meeting.startDate)} · {String(meeting.durationMinutes)} min · {String(meeting.timezone)}</p></> : <p className="mt-1 text-sm text-amber-700">{String(meeting.unsupportedReason ?? "Schedule information unavailable")}</p>}<p className="mt-1 text-xs text-slate-400">{String(meeting.providerAccountLabel)} · Host: {String(meeting.hostName)} · Meeting ••••{String(meeting.meetingId).slice(-4)}</p></div>{meeting.disposition === "LINKED" && <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700"><CheckCircle2 className="size-3"/>Already used by BrightPath</span>}</div>
            {meeting.disposition === "LINKED" ? <div className="mt-3"><p className="text-sm text-slate-600">Already used by BrightPath: <strong>{String(meeting.className)}</strong></p><Button className="mt-2" size="sm" variant="outline" disabled={!meeting.classId} onClick={() => { setOpen(false); openClass(String(meeting.classId)); }}>Open Class Detail</Button></div> : <div className="mt-3"><Button size="sm" disabled={!meeting.supported} onClick={() => beginReview([meeting])}>Create BrightPath Class</Button></div>}
          </div></div></article>)}</section>)}
      </div></SheetContent></Sheet></>;
}
