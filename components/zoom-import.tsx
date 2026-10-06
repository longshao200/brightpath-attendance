"use client";

import { useState } from "react";
import { CheckCircle2, Download, LoaderCircle, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { zoomImportIdentity } from "@/lib/zoom-import.mjs";

type Row = Record<string, unknown>;
type ImportData = { meetings: Row[]; accounts: Row[]; partial?: boolean };

export type ZoomClassPrefill = {
  mutationId: string;
  name: string;
  subject: string;
  teacherIds: string[];
  weeklySlots: Array<{
    id: string;
    weekday: number;
    startDate: string;
    startTime: string;
    endTime: string;
    platformType: "ZOOM";
    platformOtherName: "";
    providerAccountKey: string;
    status: "ACTIVE";
    teacherIds: string[];
  }>;
  importSource: {
    providerAccountKey: string;
    meetingId: string;
    hostId: string;
    topic: string;
  };
};

async function json(url: string) {
  const response = await fetch(url, { headers: { "content-type": "application/json" } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Unable to load Zoom meetings.");
  return body;
}

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const candidateKey = (meeting: Row) => zoomImportIdentity(meeting.providerAccountKey, meeting.meetingId);
function displayTime(value: unknown) { const match = String(value ?? "").match(/^(\d{2}):(\d{2})$/); if (!match) return "—"; const hour = Number(match[1]); return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`; }

function prefillFor(meeting: Row): ZoomClassPrefill {
  const providerAccountKey = String(meeting.providerAccountKey);
  return {
    mutationId: zoomImportMutationId(providerAccountKey, meeting.meetingId),
    name: String(meeting.topic ?? ""),
    subject: String(meeting.detectedSubject ?? ""),
    teacherIds: [],
    weeklySlots: ((meeting.weeklySchedules as Row[] | undefined) ?? []).map((schedule) => ({
      id: crypto.randomUUID(),
      weekday: Number(schedule.weekday),
      startDate: String(schedule.startDate),
      startTime: String(schedule.startTime),
      endTime: String(schedule.endTime),
      platformType: "ZOOM",
      platformOtherName: "",
      providerAccountKey,
      status: "ACTIVE",
      teacherIds: [],
    })),
    importSource: {
      providerAccountKey,
      meetingId: String(meeting.meetingId),
      hostId: String(meeting.hostId ?? ""),
      topic: String(meeting.topic ?? ""),
    },
  };
}

export function ZoomImport({ notify, openCreateClass, openClassDetail }: { notify: (message: string, kind?: "success" | "error") => void; openCreateClass: (drafts: ZoomClassPrefill[]) => void; openClassDetail?: (classId: string) => void }) {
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

  function review(meetings: Row[]) {
    const drafts = meetings.filter((meeting) => meeting.disposition === "UNLINKED" && meeting.supported).map(prefillFor);
    if (!drafts.length) return;
    setOpen(false);
    setChecked([]);
    openCreateClass(drafts);
  }

  const selectedMeetings = data.meetings.filter((meeting) => checked.includes(candidateKey(meeting)) && meeting.disposition === "UNLINKED" && meeting.supported);
  return <><Button size="sm" variant="outline" className="gap-1.5" onClick={() => { setOpen(true); void load(); }}><Download className="size-3.5"/>Import from Zoom</Button>
    <Sheet open={open} onOpenChange={setOpen}><SheetContent className="w-full overflow-y-auto p-0 sm:max-w-2xl"><SheetHeader className="border-b bg-slate-50 p-6"><SheetTitle>Import from Zoom</SheetTitle><SheetDescription>Select a recurring Zoom meeting, then review every detail in the normal Create Class editor before saving.</SheetDescription></SheetHeader>
      <div className="space-y-5 p-4 sm:p-6">
        {checked.length > 0 && <section className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 p-3 shadow-sm"><div><p className="text-sm font-semibold text-sky-950">{checked.length} Zoom {checked.length === 1 ? "Class" : "Classes"} selected</p><p className="text-xs text-sky-800">Each Class will be reviewed and saved separately.</p></div><Button size="sm" onClick={() => review(data.meetings.filter((meeting) => checked.includes(candidateKey(meeting))))}>Review {checked.length} {checked.length === 1 ? "Class" : "Classes"}</Button></section>}
        {loading && <p className="flex items-center gap-2 text-sm text-slate-600"><LoaderCircle className="size-4 animate-spin"/>Reading Zoom meetings…</p>}
        {!loading && loadError && <div role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-700"><p>{loadError}</p><Button className="mt-3" size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>}
        {!loading && !loadError && !data.meetings.length && <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-500">No upcoming Zoom meetings were found.</p>}
        {!loading && !loadError && accountSections.map((account) => <section key={String(account.providerAccountKey)} aria-label={String(account.label)} className="space-y-3"><div className="border-b border-slate-200 pb-2"><h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#123b57]">{String(account.label)}</h3></div>{data.meetings.filter((meeting) => meeting.providerAccountKey === account.providerAccountKey).map((meeting) => {
          const linked = meeting.disposition === "LINKED";
          const selected = checked.includes(candidateKey(meeting));
          return <article key={candidateKey(meeting)} className={`rounded-xl border p-4 transition ${selected ? "border-sky-300 bg-sky-50/40" : "border-slate-200 bg-white"}`}><div className="flex items-start gap-3">{!linked && meeting.supported && <input aria-label={`Select ${String(meeting.topic)}`} type="checkbox" className="mt-1 size-4" checked={selected} onChange={(event) => setChecked((current) => event.target.checked ? [...current, candidateKey(meeting)] : current.filter((key) => key !== candidateKey(meeting)))}/>}<div className="min-w-0 flex-1"><h3 className="font-semibold text-slate-900">{String(meeting.topic)}</h3>{meeting.supported ? <p className="mt-1 text-sm text-slate-700">{(meeting.weeklyDays as number[]).map((day) => days[day]).join(" & ")} · {displayTime(meeting.startTime)}–{displayTime(meeting.endTime)}</p> : <p className="mt-1 text-sm text-amber-700">{String(meeting.unsupportedReason)}</p>}<p className="mt-1 text-xs text-slate-500">{String(meeting.providerAccountLabel)} · Meeting ••••{String(meeting.meetingId).slice(-4)}</p>
            {linked ? <div className="mt-3 rounded-lg bg-emerald-50 p-3"><p className="flex items-center gap-1.5 text-sm font-medium text-emerald-800"><CheckCircle2 className="size-4"/>Already used by BrightPath</p><p className="mt-1 text-xs text-emerald-700">{String(meeting.className)}</p><Button className="mt-3" size="sm" variant="outline" disabled={!meeting.classId || !openClassDetail} onClick={() => openClassDetail?.(String(meeting.classId))}>Open Class Detail</Button></div> : meeting.supported && <Button className="mt-3" size="sm" variant="outline" onClick={() => review([meeting])}><Plus/>Create BrightPath Class</Button>}
          </div></div></article>;
        })}</section>)}
      </div></SheetContent></Sheet></>;
}
