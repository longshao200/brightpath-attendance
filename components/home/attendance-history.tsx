"use client";

import { attendanceStatus } from "@/lib/attendance-status.mjs";
import { attendanceReportType } from "@/lib/monthly-attendance.mjs";
import { useState } from "react";
import { Eye, History, LoaderCircle, Pencil, Plus, RotateCcw, Trash2, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMalaysiaDate, formatMalaysiaDateTime } from "@/lib/malaysia-date-time";
import { attendanceMethodLabel } from "@/lib/attendance-occurrence.mjs";
import { StatusPill, EmptyState } from "@/components/home/app-client";

export function HistoryDetail({ session, records, close, edit }: { session: Record<string, unknown>; records: Record<string, unknown>[]; close: () => void; edit: () => void }) {
  const rows = records.filter((record) => record.session_id === session.id);
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{String(session.class_name)} · Attendance History</DialogTitle>
          <DialogDescription>
            {formatMalaysiaDate(session.lesson_date)} · {String(session.start_time)}–{String(session.end_time)} · {String(session.teacher_name??"Unassigned Teacher")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2"><StatusPill value={attendanceReportType(session.type)}/><StatusPill value="COMPLETED"/><span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">Session remains closed</span><Button className="ml-auto" size="sm" variant="outline" onClick={edit}><Pencil/> Edit Attendance</Button></div>
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="rounded-xl bg-sky-50 p-4">
            <div className="text-xs text-slate-500">Present</div>
            <div className="mt-1 text-2xl font-semibold text-sky-800">{String(session.present_count)}</div>
          </div>
          <div className="rounded-xl bg-rose-50 p-4">
            <div className="text-xs text-slate-500">Absent</div>
            <div className="mt-1 text-2xl font-semibold text-rose-700">{String(session.absent_count)}</div>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <div className="text-xs text-slate-500">Total</div>
            <div className="mt-1 text-2xl font-semibold">{String(session.total_count)}</div>
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Lesson Note</div>
          <p className="mt-2 text-sm leading-6 text-slate-700">{String(session.lesson_note ?? "—")}</p>
        </div>
        <div className="overflow-hidden rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Student</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Check-in</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={String(row.id)}>
                  <TableCell className="font-medium">{String(row.student_name)}</TableCell>
                  <TableCell>
                    <StatusPill value={row.status} />
                  </TableCell>
                  <TableCell>{attendanceMethodLabel(row)}</TableCell>
                  <TableCell>{formatMalaysiaDateTime(row.check_in_time)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Attendance History table. Main Admin can select rows to Remove, and see Removed rows to Restore.
// Teachers see the same table without checkboxes, Remove or the Removed view.
export function AttendanceHistoryTable({ rows, removedRows, isAdmin, onView, onEdit, onRemove, onRestore, onRecording }: {
  rows: Record<string, unknown>[];
  removedRows: Record<string, unknown>[];
  isAdmin: boolean;
  onView: (row: Record<string, unknown>) => void;
  onEdit: (row: Record<string, unknown>) => void;
  onRemove: (ids: string[]) => Promise<void>;
  onRestore: (ids: string[]) => Promise<void>;
  onRecording: (row: Record<string, unknown>) => void;
}) {
  const [showRemoved, setShowRemoved] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirming, setConfirming] = useState<Record<string, unknown>[] | null>(null);
  const [busy, setBusy] = useState(false);
  const removedView = isAdmin && showRemoved;
  const list = removedView ? removedRows : rows;
  const selectable = removedView ? list.filter(row => Number(row.recorded_again) !== 1) : list;
  const visibleIds = new Set(list.map(row => String(row.id)));
  const chosen = selected.filter(id => visibleIds.has(id));
  const allChosen = selectable.length > 0 && selectable.every(row => chosen.includes(String(row.id)));
  const toggle = (id: string, on: boolean) => setSelected(current => on ? [...new Set([...current, id])] : current.filter(item => item !== id));
  const switchView = (removed: boolean) => { setShowRemoved(removed); setSelected([]); };
  async function run(action: (ids: string[]) => Promise<void>, ids: string[]) {
    setBusy(true);
    try { await action(ids); setSelected(current => current.filter(id => !ids.includes(id))); setConfirming(null); }
    finally { setBusy(false); }
  }
  const lessonLine = (row: Record<string, unknown>) => `${String(row.class_name ?? "Class")} · ${String(row.lesson_date ?? "—")} · ${String(row.start_time ?? "")}–${String(row.end_time ?? "")}`;
  return <>
    {isAdmin && <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="flex rounded-xl border border-slate-200 bg-white p-1" role="tablist" aria-label="Attendance History view">
        <button role="tab" aria-selected={!removedView} onClick={() => switchView(false)} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${!removedView ? "bg-primary text-white" : "text-slate-600"}`}>Finalized</button>
        <button role="tab" aria-selected={removedView} onClick={() => switchView(true)} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${removedView ? "bg-primary text-white" : "text-slate-600"}`}>Removed ({removedRows.length})</button>
      </div>
      {chosen.length > 0 && <div className="flex items-center gap-2 rounded-xl bg-sky-50 px-3 py-1.5" role="toolbar" aria-label="Selected Attendance actions">
        <span className="text-sm font-semibold text-sky-900">{chosen.length} selected</span>
        {removedView
          ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(onRestore, chosen)}>{busy ? <LoaderCircle className="animate-spin"/> : <RotateCcw/>} Restore</Button>
          : <Button size="sm" variant="destructive" disabled={busy} onClick={() => setConfirming(rows.filter(row => chosen.includes(String(row.id))))}><Trash2/> Remove</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelected([])}>Clear</Button>
      </div>}
    </div>}
    {list.length ? <div data-sticky-actions className="overflow-x-auto rounded-2xl border bg-white"><Table><TableHeader><TableRow>
      {isAdmin && <TableHead className="w-10"><Checkbox aria-label="Select all shown" checked={allChosen} disabled={!selectable.length || busy} onCheckedChange={(on) => setSelected(current => on === true ? [...new Set([...current, ...selectable.map(row => String(row.id))])] : current.filter(id => !visibleIds.has(id)))}/></TableHead>}
      <TableHead>Date</TableHead><TableHead>Class</TableHead><TableHead>Lesson Type</TableHead><TableHead>Time</TableHead><TableHead>Present</TableHead><TableHead>Absent</TableHead><TableHead>{removedView ? "Removed" : "Status"}</TableHead>{!removedView && <TableHead>Recording</TableHead>}<TableHead className="text-right">Actions</TableHead>
    </TableRow></TableHeader><TableBody>{list.map((row) => {
      const id = String(row.id), again = removedView && Number(row.recorded_again) === 1;
      return <TableRow key={id} data-state={chosen.includes(id) ? "selected" : undefined}>
        {isAdmin && <TableCell data-row-select><Checkbox aria-label={`Select ${lessonLine(row)}`} checked={chosen.includes(id)} disabled={again || busy} onCheckedChange={(on) => toggle(id, on === true)}/></TableCell>}
        <TableCell data-label="Date">{String(row.lesson_date ?? "—")}</TableCell><TableCell data-row-title className="order-first min-w-40 whitespace-normal font-medium">{String(row.class_name ?? "—")}</TableCell><TableCell data-label="Lesson Type"><StatusPill value={attendanceReportType(row.type)}/></TableCell>
        <TableCell data-label="Time" className="whitespace-nowrap">{String(row.start_time ?? "")}–{String(row.end_time ?? "")}</TableCell><TableCell data-label="Present">{String(row.present_count)}</TableCell><TableCell data-label="Absent">{String(row.absent_count)}</TableCell>
        <TableCell data-label={removedView ? "Removed" : "Status"}>{removedView ? <span className="whitespace-nowrap text-sm text-slate-600">{formatMalaysiaDateTime(row.removed_at)}</span> : <StatusPill value="COMPLETED"/>}</TableCell>
        {!removedView && <TableCell data-label="Recording"><RecordingCell row={row} open={onRecording}/></TableCell>}
        <TableCell><div className="flex justify-end gap-1">{removedView
          ? (again ? <span className="px-2 text-xs text-slate-500" title="This lesson was recorded again, so this Attendance cannot come back.">Recorded again</span>
            : <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(onRestore, [id])}><RotateCcw/> Restore</Button>)
          : <><Button size="sm" variant="ghost" onClick={() => onView(row)}><Eye/> View</Button><Button size="sm" variant="ghost" onClick={() => onEdit(row)}><Pencil/> Edit</Button>
            {isAdmin && <Button size="icon" variant="ghost" className="text-rose-700" aria-label={`Remove ${lessonLine(row)}`} title="Remove" onClick={() => setConfirming([row])}><Trash2/></Button>}</>}
        </div></TableCell>
      </TableRow>;
    })}</TableBody></Table></div>
      : removedView ? <EmptyState icon={Trash2} title="Nothing removed" detail="Removed Attendance appears here and can be restored."/>
      : <EmptyState icon={History} title="Attendance history is empty" detail="Completed sessions will appear here."/>}
    {confirming && <Dialog open onOpenChange={(open) => !open && !busy && setConfirming(null)}><DialogContent className="rounded-2xl sm:max-w-md">
      <DialogHeader><DialogTitle>Remove {confirming.length === 1 ? "this Attendance" : `${confirming.length} Attendance records`}?</DialogTitle></DialogHeader>
      <ul className="max-h-64 space-y-1 overflow-y-auto rounded-xl border bg-slate-50 p-3 text-sm text-slate-700">{confirming.map(row => <li key={String(row.id)}>{lessonLine(row)}</li>)}</ul>
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setConfirming(null)}>Cancel</Button>
        <Button variant="destructive" disabled={busy} onClick={() => void run(onRemove, confirming.map(row => String(row.id)))}>{busy ? <LoaderCircle className="animate-spin"/> : <Trash2/>} Remove</Button></div>
    </DialogContent></Dialog>}
  </>;
}

function recordingList(value: unknown): Record<string, unknown>[] {
  try { const parsed = JSON.parse(String(value ?? "[]")); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

function malaysiaTime(value: unknown) {
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit" });
}

// Recording column of Attendance History. Zoom lessons fill in by themselves after Finalize;
// other platforms, or a Zoom lesson with no cloud recording, take a pasted link.
function RecordingCell({ row, open }: { row: Record<string, unknown>; open: (row: Record<string, unknown>) => void }) {
  const status = String(row.recording_status ?? "");
  const links = recordingList(row.recording_links);
  if ((status === "READY" || status === "MANUAL") && links.length) return <div className="flex items-center gap-1">
    {links.map((link, index) => <a key={index} href={String(link.url)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-sm font-medium text-sky-800 hover:bg-sky-50 hover:underline"><Video className="size-4"/>{links.length > 1 ? `Part ${index + 1}` : "Watch"}</a>)}
    <Button size="icon" variant="ghost" className="size-7" aria-label="Change recording link" title="Change recording link" onClick={() => open(row)}><Pencil className="size-3.5"/></Button>
  </div>;
  if (status === "REVIEW") return <Button size="sm" variant="outline" className="border-amber-300 text-amber-800" onClick={() => open(row)}>Choose recording</Button>;
  // While Zoom is still being checked, the teacher can already paste a link; a pasted link stops the checks.
  if (status === "PENDING") return <div className="flex items-center gap-2 whitespace-nowrap">
    <span className="inline-flex items-center gap-1 text-xs text-slate-500"><LoaderCircle className="size-3.5 animate-spin"/> Waiting for Zoom</span>
    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => open(row)}><Plus className="size-3.5"/> Add link</Button>
  </div>;
  // Zoom was checked until 3 hours after the lesson and nothing was found.
  if (status === "NOT_FOUND") return <Button size="sm" variant="outline" className="border-amber-300 text-amber-800" title="No Zoom recording was found for this lesson." onClick={() => open(row)}><Plus/> Please attach link</Button>;
  return <div className="flex items-center gap-2">
    <Button size="sm" variant="ghost" onClick={() => open(row)}><Plus/> Add link</Button>
    {status === "NO_ACCESS" && <span className="text-xs text-amber-700" title="BrightPath could not read this Zoom account's recordings.">Zoom access</span>}
  </div>;
}

export function RecordingLinkDialog({ session, save, close }: { session: Record<string, unknown>; save: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const status = String(session.recording_status ?? "");
  const candidates = recordingList(session.recording_candidates);
  const current = status === "MANUAL" ? String(recordingList(session.recording_links)[0]?.url ?? "") : "";
  const [url, setUrl] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(payload: Record<string, unknown>) {
    setBusy(true); setError("");
    try { await save({ sessionId: session.id, ...payload }); close(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save the recording link."); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={(value) => !value && close()}><DialogContent className="rounded-2xl sm:max-w-lg">
    <DialogHeader><DialogTitle>Recording</DialogTitle><DialogDescription>{String(session.class_name)} · {formatMalaysiaDate(session.lesson_date)} · {String(session.start_time)}–{String(session.end_time)}</DialogDescription></DialogHeader>
    {status === "REVIEW" && candidates.length > 0 && <div className="space-y-2">
      <p className="text-sm text-slate-600">Zoom has more than one recording near this lesson. Pick the one for this lesson.</p>
      {candidates.map((candidate) => <button key={String(candidate.uuid)} disabled={busy} onClick={() => void run({ action: "choose_lesson_recording", recordingId: candidate.uuid })} className="flex w-full items-center justify-between rounded-xl border p-3 text-left text-sm hover:border-sky-300 hover:bg-sky-50 disabled:opacity-60">
        <span className="font-medium">Started {malaysiaTime(candidate.startTime)}</span><span className="text-slate-500">{Number(candidate.durationMinutes) || "—"} min</span>
      </button>)}
      <p className="pt-2 text-xs text-slate-500">Or paste the right link below.</p>
    </div>}
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void run({ action: "save_lesson_recording_link", url }); }}>
      <label className="block text-sm font-medium text-slate-700">Recording link<Input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://" className="mt-2" inputMode="url" autoFocus={status !== "REVIEW"}/></label>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {current && <Button type="button" variant="ghost" className="mr-auto text-rose-700" disabled={busy} onClick={() => void run({ action: "save_lesson_recording_link", url: "" })}><Trash2/> Remove link</Button>}
        <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={busy || !url.trim()}>{busy ? <LoaderCircle className="animate-spin"/> : null} Save</Button>
      </div>
    </form>
  </DialogContent></Dialog>;
}

export function EditClosedAttendanceDialog({ session, records, save, close }: { session: Record<string, unknown>; records: Record<string, unknown>[]; save: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const rows = records.filter((record) => record.session_id === session.id);
  const [statuses, setStatuses] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((row) => [String(row.student_id), attendanceStatus(row.status)])));
  const [note, setNote] = useState(String(session.lesson_note ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    setBusy(true); setError("");
    try {
      await save({ action: "edit_closed_attendance", sessionId: session.id, lessonNote: note, records: rows.filter(row=>statuses[String(row.student_id)]!==attendanceStatus(row.status)).map((row) => ({ studentId: row.student_id, status: statuses[String(row.student_id)] })) });
      close();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save Attendance correction."); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={(value)=>!value&&close()}><DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-3xl"><DialogHeader><DialogTitle>Edit Attendance / Lesson Note</DialogTitle><DialogDescription>{String(session.class_name)} · {formatMalaysiaDate(session.lesson_date)} · Attendance stays finalized. You can add or edit the Lesson Note here.</DialogDescription></DialogHeader><div className="space-y-3">{rows.map((row)=><div key={String(row.id)} className="flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between"><span className="font-medium">{String(row.student_name)}</span><Select value={statuses[String(row.student_id)]} onValueChange={(value)=>setStatuses((current)=>({...current,[String(row.student_id)]:value}))}><SelectTrigger className="w-full sm:w-44"><SelectValue/></SelectTrigger><SelectContent>{["PRESENT","ABSENT"].map((value)=><SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></div>)}</div><label className="text-sm font-medium text-slate-700">Lesson Note (optional)<Textarea value={note} onChange={(event)=>setNote(event.target.value)} className="mt-2"/></label>{error&&<p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}<div className="flex justify-end gap-2"><Button variant="outline" onClick={close}>Cancel</Button><Button disabled={busy} onClick={submit}>{busy?"Saving…":"Save Changes"}</Button></div></DialogContent></Dialog>;
}