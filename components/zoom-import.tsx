"use client";

import { useRef, useState } from "react";
import { CheckCircle2, Download, LoaderCircle, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, isZoomProviderAccountSelectable, zoomProviderAccountLabel } from "@/lib/zoom-provider-accounts.mjs";
import { zoomImportIdentity } from "@/lib/zoom-import.mjs";
import { forwardZoomImportReview, importReviewReturn } from "@/lib/zoom-import-prefill.mjs";

type Row = Record<string, unknown>;
export type ZoomMovedLesson = { date: string; startTime: string; endTime: string };
type AccountLoad = { status: "LOADING" | "LOADED" | "ERROR"; error?: string };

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
  movedLessons?: ZoomMovedLesson[];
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
const candidateKey = (meeting: Row) => JSON.stringify([zoomImportIdentity(meeting.providerAccountKey, meeting.meetingId), meeting.hostId]);
function displayDate(value: unknown) { const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!match) return "—"; const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))); return `${days[date.getUTCDay()]}, ${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`; }
function displayTime(value: unknown) { const match = String(value ?? "").match(/^(\d{2}):(\d{2})$/); if (!match) return "—"; const hour = Number(match[1]); return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`; }

/** One line per Weekly Schedule row when the rows differ in time or dates; one line for the meeting otherwise. */
function scheduleLines(meeting: Row) {
  const rows = (meeting.weeklySchedules ?? []) as Row[], weekdays = meeting.weeklyDays as number[];
  if (meeting.oneTime) return [`One-time · ${displayDate(meeting.startDate)} · ${displayTime(meeting.startTime)}–${displayTime(meeting.endTime)}`];
  if (rows.length <= weekdays.length && rows.every((row) => row.startTime === meeting.startTime && row.endTime === meeting.endTime)) {
    return [`${weekdays.map((day) => days[day]).join(" & ")} · ${displayTime(meeting.startTime)}–${displayTime(meeting.endTime)}`];
  }
  return rows.map((row) => `${days[Number(row.weekday)]} · ${displayTime(row.startTime)}–${displayTime(row.endTime)} · from ${displayDate(row.startDate).replace(/^\w+, /, "")}${row.endDate ? ` to ${displayDate(row.endDate).replace(/^\w+, /, "")}` : ""}`);
}

/** Single lessons moved on Zoom. Saving sets the meeting to the weekly rows, so they must be added again. */
export function ZoomMovedLessonsNotice({ lessons }: { lessons?: ZoomMovedLesson[] }) {
  if (!lessons?.length) return null;
  return <div className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-800"><p className="text-sm font-medium">{lessons.length === 1 ? "1 single lesson is" : `${lessons.length} single lessons are`} not in the weekly schedule</p>
    <ul className="mt-1">{lessons.map((lesson) => <li key={`${lesson.date}-${lesson.startTime}`}>{displayDate(lesson.date)} · {displayTime(lesson.startTime)}–{displayTime(lesson.endTime)}</li>)}</ul>
    <p className="mt-1">Saving the Class may remove {lessons.length === 1 ? "it" : "them"} from Zoom. Add {lessons.length === 1 ? "it" : "them"} again as Extra or Replacement after saving.</p></div>;
}

export function createZoomImportClickHandler(meeting: Row, review: (meetings: Row[]) => void) {
  return () => review([meeting]);
}

export function ZoomImportCreateClassButton({ onClick }: { onClick: () => void }) {
  return <Button type="button" className="mt-3" size="sm" variant="outline" onClick={onClick}><Plus/>Create BrightPath Class</Button>;
}

export function ZoomImport({ notify, openCreateClass, openClassDetail }: { notify: (message: string, kind?: "success" | "error") => void; openCreateClass: (drafts: ZoomClassPrefill[], resume: (savedCount: number) => void) => void; openClassDetail?: (classId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [meetings, setMeetings] = useState<Row[]>([]);
  const [accountLoads, setAccountLoads] = useState<Record<string, AccountLoad>>({});
  const [checked, setChecked] = useState<string[]>([]);
  // Each account request carries the generation it was started in, so a reply that
  // arrives after the panel was reopened (or the account retried) is dropped.
  const generations = useRef<Record<string, number>>({});
  // Hidden accounts (old Zoom Account 2) are not offered for import: a new Class should
  // not be created on them. Their existing mappings are untouched.
  const accountSections = ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map(({ key, label }) => ({ providerAccountKey: key, label, ...(accountLoads[key] ?? { status: "LOADING" }) }))
    .filter((account) => isZoomProviderAccountSelectable(account.providerAccountKey));
  const visibleMeetings = meetings.filter((meeting) => isZoomProviderAccountSelectable(meeting.providerAccountKey));
  const allSettled = accountSections.every((account) => account.status !== "LOADING");

  async function loadAccount(key: string) {
    const generation = (generations.current[key] ?? 0) + 1;
    generations.current[key] = generation;
    setAccountLoads((current) => ({ ...current, [key]: { status: "LOADING" } }));
    let loaded: Row[] = [], next: AccountLoad;
    try {
      const body = await json(`/api/zoom-import?account=${encodeURIComponent(key)}`);
      const account = (body.accounts as Row[] | undefined)?.find((row) => row.providerAccountKey === key);
      loaded = (body.meetings as Row[]).filter((meeting) => meeting.providerAccountKey === key);
      next = account?.status === "ERROR" ? { status: "ERROR", error: "Unable to load meetings for this account." } : { status: "LOADED" };
    } catch (error) {
      next = { status: "ERROR", error: error instanceof Error ? error.message : "Unable to load Zoom meetings." };
    }
    if (generations.current[key] !== generation) return;
    setMeetings((current) => [...current.filter((meeting) => meeting.providerAccountKey !== key), ...loaded]);
    setAccountLoads((current) => ({ ...current, [key]: next }));
    if (next.status === "ERROR") notify(`${zoomProviderAccountLabel(key)}: ${next.error}`, "error");
  }

  function load() {
    setMeetings([]); setChecked([]);
    for (const { key } of ZOOM_SELECTABLE_PROVIDER_ACCOUNTS) void loadAccount(key);
  }

  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [restoreTop, setRestoreTop] = useState<number | null>(null);

  function review(meetings: Row[]) {
    const top = panel?.scrollTop ?? 0;
    forwardZoomImportReview(meetings, {
      closePanel: () => setOpen(false),
      clearSelection: () => setChecked([]),
      openCreateClass: (drafts: ZoomClassPrefill[]) => openCreateClass(drafts, (savedCount) => {
        // Earlier drafts in a batch have already been saved. Never offer them again.
        const { saved, selection } = importReviewReturn(drafts, savedCount, checked, candidateKey);
        if (saved.size) setMeetings(rows => rows.filter(row => !saved.has(candidateKey(row))));
        setChecked(selection);
        setRestoreTop(top);
        setOpen(true);
      }),
    });
  }

  const selectedMeetings = meetings.filter((meeting) => checked.includes(candidateKey(meeting)) && meeting.disposition === "UNLINKED" && meeting.supported);
  return <><Button size="sm" variant="outline" className="gap-1.5" onClick={() => { setOpen(true); void load(); }}><Download className="size-3.5"/>Import from Zoom</Button>
    <Sheet open={open} onOpenChange={setOpen}><SheetContent ref={setPanel} onOpenAutoFocus={(event) => {
      if (restoreTop === null || !panel) return;
      event.preventDefault();
      panel.focus({ preventScroll: true });
      panel.scrollTo({ top: restoreTop, behavior: "instant" });
      setRestoreTop(null);
    }} className="w-full overflow-y-auto p-0 sm:max-w-2xl"><SheetHeader className="border-b bg-slate-50 p-6"><SheetTitle>Import from Zoom</SheetTitle><SheetDescription>Select a recurring or one-time Zoom meeting, then review every detail in the normal Create Class editor before saving.</SheetDescription></SheetHeader>
      <div className="space-y-5 p-4 sm:p-6">
        {checked.length > 0 && <section className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 p-3 shadow-sm"><div><p className="text-sm font-semibold text-sky-950">{checked.length} Zoom {checked.length === 1 ? "Class" : "Classes"} selected</p><p className="text-xs text-sky-800">Each Class will be reviewed and saved separately.</p></div><Button size="sm" onClick={() => review(meetings.filter((meeting) => checked.includes(candidateKey(meeting))))}>Review {checked.length} {checked.length === 1 ? "Class" : "Classes"}</Button></section>}
        {allSettled && !visibleMeetings.length && !accountSections.some((account) => account.status === "ERROR") && <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-500">No upcoming Zoom meetings were found.</p>}
        {accountSections.map((account) => <section key={String(account.providerAccountKey)} aria-label={String(account.label)} aria-busy={account.status === "LOADING"} className="space-y-3"><div className="border-b border-slate-200 pb-2"><h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#123b57]">{String(account.label)}</h3></div>{account.status === "LOADING" && <p className="flex items-center gap-2 text-sm text-slate-600"><LoaderCircle className="size-4 animate-spin"/>Reading Zoom meetings…</p>}{account.status === "ERROR" && <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-rose-700"><p>{account.error ?? "Unable to load meetings for this account."}</p><Button className="mt-2" size="sm" variant="outline" onClick={() => void loadAccount(account.providerAccountKey)}>Retry</Button></div>}{visibleMeetings.filter((meeting) => meeting.providerAccountKey === account.providerAccountKey).map((meeting) => {
          const linked = meeting.disposition === "LINKED";
          const needsReview = meeting.disposition === "REVIEW_REQUIRED";
          const selected = checked.includes(candidateKey(meeting));
          return <article key={candidateKey(meeting)} className={`rounded-xl border p-4 transition ${selected ? "border-sky-300 bg-sky-50/40" : "border-slate-200 bg-white"}`}><div className="flex items-start gap-3">{!linked && !needsReview && meeting.supported && <input aria-label={`Select ${String(meeting.topic)}`} type="checkbox" className="mt-1 size-4" checked={selected} onChange={(event) => setChecked((current) => event.target.checked ? [...current, candidateKey(meeting)] : current.filter((key) => key !== candidateKey(meeting)))}/>}<div className="min-w-0 flex-1"><h3 className="font-semibold text-slate-900">{String(meeting.topic)}</h3>{meeting.supported ? scheduleLines(meeting).map((line) => <p key={line} className="mt-1 text-sm text-slate-700">{line}</p>) : <p className="mt-1 text-sm text-amber-700">{String(meeting.unsupportedReason)}</p>}<p className="mt-1 text-xs text-slate-500">{String(meeting.providerAccountLabel)} · Meeting ••••{String(meeting.meetingId).slice(-4)}</p>
            {needsReview ? <div className="mt-3 rounded-lg bg-amber-50 p-3"><p className="text-sm font-medium text-amber-800">Meeting mapping needs review</p><p className="mt-1 text-xs text-amber-700">The saved association could not be verified. Ask the Main Admin to review this meeting.</p></div> : linked ? <div className="mt-3 rounded-lg bg-emerald-50 p-3"><p className="flex items-center gap-1.5 text-sm font-medium text-emerald-800"><CheckCircle2 className="size-4"/>Already used by BrightPath</p><p className="mt-1 text-xs text-emerald-700">{String(meeting.className)}</p><Button className="mt-3" size="sm" variant="outline" disabled={!meeting.classId || !openClassDetail} onClick={() => openClassDetail?.(String(meeting.classId))}>Open Class Detail</Button></div> : meeting.supported && <><ZoomMovedLessonsNotice lessons={meeting.movedLessons as ZoomMovedLesson[] | undefined}/><ZoomImportCreateClassButton onClick={createZoomImportClickHandler(meeting, review)}/></>}
          </div></div></article>;
        })}</section>)}
      </div></SheetContent></Sheet></>;
}
