"use client";
// Main Admin portal module (Phase 4 extraction, composed by the Admin portal and the
// legacy website; never by the Teacher portal). It owns the Main Admin-only screens:
// Teachers management (invite, edit, activation/reset links, remove/restore,
// permanent removal), Recovery Center / System Recovery and Enter / Return Teacher
// View. Every action still goes through the Shared API, whose Main Admin, portal
// audience and Teacher View checks remain authoritative; this file adds no permission.
import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, BookOpen, CheckCircle2, ChevronDown, Copy, Eye, GraduationCap, History, KeyRound, Pencil, Plus, RotateCcw, Trash2, TriangleAlert, UserRoundPlus } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMalaysiaDateTime } from "@/lib/malaysia-date-time";
import type { TeacherRemovalPreview } from "@/lib/teacher-permanent-removal";
import { TeacherPermanentRemovalMenu } from "@/components/admin/teacher-permanent-removal-menu";
import { ApiError, api, ConfirmationDialog, EmptyState, Field, StatusPill, type Data, type WorkspaceAdminContext, type WorkspaceAdminModule, type WorkspaceAdminSlots } from "@/components/workspace/brightpath-workspace";

function formatLastLogin(value: unknown, now = new Date()) {
  if (!value) return "Never";
  const date = new Date(String(value));
  const parts = (candidate: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(candidate);
  const time = new Intl.DateTimeFormat("en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "numeric", minute: "2-digit", hour12: true }).format(date);
  const today = parts(now);
  const yesterday = parts(new Date(now.getTime() - 86400000));
  const day = parts(date);
  if (day === today) return `Today, ${time}`;
  if (day === yesterday) return `Yesterday, ${time}`;
  return new Intl.DateTimeFormat("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

function SystemRecovery() {
  const [state,setState]=useState<Record<string,unknown>|null>(null); const [error,setError]=useState(""); const [selected,setSelected]=useState<Record<string,unknown>|null>(null); const [preview,setPreview]=useState<Record<string,unknown>|null>(null); const [domains,setDomains]=useState<string[]>([]); const [confirmation,setConfirmation]=useState(""); const [busy,setBusy]=useState(false);
  const load=useCallback(async()=>{try{const result=await api("/api/system-recovery");setError("");setState(result);}catch(err){setError(err instanceof Error?err.message:"Unable to load System Recovery.");}},[]);
  useEffect(()=>{const kickoff=window.setTimeout(()=>void load(),0);return()=>window.clearTimeout(kickoff);},[load]);
  async function view(point:Record<string,unknown>){setBusy(true);try{const value=await api(`/api/system-recovery?id=${encodeURIComponent(String(point.id))}`);setSelected(point);setPreview(value);setDomains([]);setConfirmation("");}catch(err){setError(err instanceof Error?err.message:"Unable to preview this recovery point.");}finally{setBusy(false)}}
  async function restore(mode:"SELECTIVE"|"FULL"){if(!selected)return;setBusy(true);try{await api("/api/system-recovery",{method:"POST",body:JSON.stringify({action:"restore",recoveryPointId:selected.id,mode,domains,confirmation})});setSelected(null);setPreview(null);await load();}catch(err){setError(err instanceof Error?err.message:"Restore could not start.");}finally{setBusy(false)}}
  const health=state?.health as Record<string,unknown>|undefined; const latest=state?.latest as Record<string,unknown>|null|undefined; const points=(state?.points as Record<string,unknown>[]|undefined)??[]; const counts=(preview?.backupCounts as Record<string,unknown>|undefined)??{}; const current=(preview?.currentCounts as Record<string,unknown>|undefined)??{};
  const countLabels:Record<string,string>={teachers:"Teachers",students:"Students",classes:"Classes",enrolments:"Enrolments",lesson_instances:"Lessons",attendance_sessions:"Attendance Sessions",attendance_records:"Attendance Records",accounts:"Accounts"};
  return <section className="space-y-6" data-system-recovery>
    {error&&<p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
    <article className="rounded-2xl border bg-white p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-bold tracking-[.16em] text-sky-700">SYSTEM RECOVERY</p><h3 className="mt-2 text-lg font-semibold">Latest Recovery Point</h3><p className="mt-1 text-sm text-slate-600">{latest?formatMalaysiaDateTime(latest.completedAt):"No successful recovery point"}</p><div className={`mt-3 inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${health?.status==="HEALTHY"?"bg-emerald-100 text-emerald-800":health?.status==="WARNING"?"bg-amber-100 text-amber-800":"bg-rose-100 text-rose-800"}`}>{String(health?.status??"UNKNOWN").replaceAll("_"," ")}</div><p className="mt-2 text-xs text-slate-500">Health reflects completed, validated backups—not schedule configuration.</p></div>{latest&&<Button variant="outline" onClick={()=>void view(latest)} disabled={busy}><Eye/> View Latest Recovery Point</Button>}</div><div className="mt-5 border-t pt-4"><p className="text-sm font-medium">Protected Data</p><div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-600">{["Students","Teachers","Classes","Enrolments","Lessons","Attendance","Settings"].map((label)=><span key={label} className="flex items-center gap-1"><CheckCircle2 className="size-3.5 text-emerald-600"/>{label}</span>)}</div></div></article>
    <section><h3 className="font-semibold">Recovery Points</h3><div className="mt-3 overflow-hidden rounded-2xl border bg-white">{points.length?points.map((point)=><div key={String(point.id)} className="flex flex-wrap items-center justify-between gap-3 border-b p-4 last:border-0"><div><p className="text-sm font-medium">{formatMalaysiaDateTime(point.createdAt)}</p><p className="mt-1 text-xs text-slate-500">{String(point.retentionTier).replaceAll("_"," ")} · {point.sizeBytes?`${Math.ceil(Number(point.sizeBytes)/1024)} KB`:"Size unavailable"} · Validation {String(point.validationStatus)}</p></div><div className="flex items-center gap-2"><StatusPill value={point.status}/><Button size="sm" variant="outline" disabled={busy||point.status!=="HEALTHY"} onClick={()=>void view(point)}>View</Button></div></div>):<div className="p-8 text-center text-sm text-slate-500">No recovery points yet. The scheduled Worker creates them independently of browser sessions.</div>}</div></section>
    {selected&&preview&&<Dialog open onOpenChange={(open)=>!open&&(setSelected(null),setPreview(null))}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>Recovery Point Preview</DialogTitle><DialogDescription>{formatMalaysiaDateTime(selected.createdAt)} · factual counts only; differences do not prove corruption.</DialogDescription></DialogHeader><div className="overflow-hidden rounded-xl border"><Table><TableHeader><TableRow><TableHead>Protected data</TableHead><TableHead>Current</TableHead><TableHead>Backup</TableHead></TableRow></TableHeader><TableBody>{Object.entries(countLabels).filter(([key])=>key in counts).map(([key,label])=><TableRow key={key}><TableCell>{label}</TableCell><TableCell>{String(current[key]??"—")}</TableCell><TableCell>{String(counts[key]??"—")}</TableCell></TableRow>)}</TableBody></Table></div><div><h4 className="font-semibold">Selective Restore</h4><p className="mt-1 text-xs text-slate-500">Choose logical domains. The server rejects sets missing required dependencies.</p><div className="mt-3 grid gap-2 sm:grid-cols-2">{(["IDENTITY","TEACHERS","STUDENTS","CLASSES_ENROLMENTS","LESSONS","ATTENDANCE","OPERATIONAL_SETTINGS"] as const).map((domain)=><label key={domain} className="flex items-center gap-2 rounded-lg border p-2 text-xs"><Checkbox checked={domains.includes(domain)} onCheckedChange={(checked)=>setDomains((value)=>checked?[...value,domain]:value.filter((item)=>item!==domain))}/>{domain.replaceAll("_"," ")}</label>)}</div><Button className="mt-3" variant="outline" disabled={busy||!domains.length} onClick={()=>void restore("SELECTIVE")}>Selective Restore</Button></div><div className="rounded-xl border border-rose-200 bg-rose-50 p-4"><h4 className="font-semibold text-rose-900">Full System Recovery</h4><p className="mt-1 text-xs text-rose-800">A verified emergency snapshot is mandatory before destructive restore. Newer data may be replaced and active sessions will not be restored.</p><Input className="mt-3 bg-white" value={confirmation} onChange={(event)=>setConfirmation(event.target.value)} placeholder="Type RESTORE"/><Button className="mt-3" variant="destructive" disabled={busy||confirmation!=="RESTORE"} onClick={()=>void restore("FULL")}>{busy?"Preparing…":"Full System Restore"}</Button></div></DialogContent></Dialog>}
  </section>;
}

function RecoveryCenter({ refreshApp }: { refreshApp: () => Promise<unknown> }) {
  const [recoveryTab,setRecoveryTab]=useState<"deleted"|"system">("deleted");
  const [items, setItems] = useState<Record<string, unknown>[]>([]);
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const [expanded,setExpanded] = useState<Record<string,boolean>>({CLASS:true,STUDENT:true});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const loadRecoverySnapshots = useCallback(async () => { try { const result = await api("/api/recovery"); setItems(result.snapshots ?? []); } catch (err) { setError(err instanceof Error ? err.message : "Unable to load recovery snapshots."); } }, []);
  useEffect(() => { void loadRecoverySnapshots(); }, [loadRecoverySnapshots]);
  async function restore(item: Record<string, unknown>) {
    setBusy(String(item.id)); setError("");
    try { const result = await api("/api/recovery", { method: "POST", body: JSON.stringify({ action: "restore", snapshotId: item.id }) }); await loadRecoverySnapshots(); await refreshApp(); setSelected({ ...item, restoreStatus: "RESTORED", warnings: result.warnings ?? [] }); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to restore this snapshot."); }
    finally { setBusy(""); }
  }
  const section = (entityType: string, title: string) => {
    const rows = items.filter((item) => item.entityType === entityType);
    const contentId=`deleted-${entityType.toLowerCase()}-records`,titleId=`${contentId}-heading`;
    return <section className="rounded-2xl border border-slate-200 bg-white"><h2><button id={titleId} type="button" aria-expanded={expanded[entityType]} aria-controls={contentId} onClick={()=>setExpanded(current=>({...current,[entityType]:!current[entityType]}))} className="flex min-h-12 w-full items-center justify-between gap-3 rounded-2xl p-4 text-left font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"><span>{title} ({rows.length})</span><ChevronDown aria-hidden className={`shrink-0 transition-transform ${expanded[entityType]?"rotate-180":""}`}/></button></h2><div id={contentId} role="region" aria-labelledby={titleId} hidden={!expanded[entityType]} className="space-y-3 border-t border-slate-200 p-4">{rows.length ? rows.map((item) => { const summary=item.summary as Record<string,unknown>; return <article key={String(item.id)} className="rounded-2xl border bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-4"><div><h3 className="font-semibold">{String(summary.name ?? item.entityId)}</h3><p className="mt-1 text-sm text-slate-500">{entityType === "CLASS" ? "Class" : "Student"} · Deleted {formatMalaysiaDateTime(item.deletedAt)}</p><p className="mt-1 text-xs text-slate-500">Deleted by {String(item.deletedBy)} · Retained until {formatMalaysiaDateTime(item.expiresAt)}</p><div className="mt-2 flex gap-2"><StatusPill value={item.restoreStatus}/>{entityType === "CLASS"&&<StatusPill value={`CALENDAR ${String(item.calendarCleanupStatus)}`}/>}</div></div><div className="flex gap-2"><Button size="sm" variant="outline" onClick={()=>setSelected(item)}><Eye/> View Snapshot</Button><Button size="sm" disabled={item.restoreStatus==="RESTORED"||busy===item.id} onClick={()=>void restore(item)}><RotateCcw/> {busy===item.id?"Restoring…":item.restoreStatus==="RESTORED"?"Restored":"Restore"}</Button></div></div></article>; }) : <EmptyState icon={RotateCcw} title={`No ${title}`} detail="Recovery snapshots inside the 90-day retention window appear here."/>}</div></section>;
  };
  return <><div className="space-y-6"><div><h2 className="text-xl font-semibold">Recovery Center</h2><p className="mt-1 text-sm text-slate-500">Recover an individual deletion or prepare for a wider operational incident.</p></div><div className="inline-flex rounded-xl border bg-white p-1" role="tablist"><Button role="tab" size="sm" variant={recoveryTab==="deleted"?"default":"ghost"} onClick={()=>setRecoveryTab("deleted")}>Deleted Data</Button><Button role="tab" size="sm" variant={recoveryTab==="system"?"default":"ghost"} onClick={()=>setRecoveryTab("system")}>System Recovery</Button></div>{recoveryTab==="deleted"?<div className="space-y-8" data-deleted-data-recovery><p className="text-sm text-slate-500">Individual permanent-delete snapshots retained for 90 days. Archive and Restore remain separate.</p>{error&&<p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{section("CLASS","Deleted Classes")}{section("STUDENT","Deleted Students")}</div>:<SystemRecovery/>}</div>{selected&&(() => { const summary=selected.summary as Record<string,unknown>; return <Dialog open onOpenChange={(open)=>!open&&setSelected(null)}><DialogContent><DialogHeader><DialogTitle>{String(summary.name??selected.entityId)}</DialogTitle><DialogDescription>{String(selected.entityType)} recovery summary</DialogDescription></DialogHeader><dl className="grid grid-cols-2 gap-3 text-sm">{Object.entries(summary).map(([key,value])=><div key={key} className="rounded-lg bg-slate-50 p-3"><dt className="text-xs font-medium uppercase text-slate-500">{key.replaceAll(/([A-Z])/g," $1")}</dt><dd className="mt-1 font-medium">{typeof value==="boolean"?(value?"On":"Off"):String(value??"—")}</dd></div>)}</dl>{Array.isArray(selected.warnings)&&selected.warnings.length>0&&<div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900"><strong>Warnings</strong><ul className="mt-1 list-disc pl-5">{selected.warnings.map((warning)=><li key={String(warning)}>{String(warning)}</li>)}</ul></div>}</DialogContent></Dialog>; })()}</>;
}

function TeacherEditDialog({ teacher, submit, close }: { teacher: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await submit({
        action: "edit_teacher",
        teacherId: teacher.id,
        ...Object.fromEntries(new FormData(event.currentTarget)),
      });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update teacher.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit Teacher</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="English Name *" name="englishName" required defaultValue={String(teacher.english_name)} />
          <Field label="Chinese Name" name="chineseName" defaultValue={String(teacher.chinese_name ?? "")} />
          <Field label="Email *" name="email" type="email" required defaultValue={String(teacher.email)} />
          <Field label="Phone" name="phone" defaultValue={String(teacher.phone ?? "")} />
          <label className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 text-sm font-medium sm:col-span-2"><Checkbox name="zoomSchedulingEnabled" defaultChecked={Number(teacher.zoom_scheduling_enabled) === 1} /> Allow access to Zoom Schedule</label>
          {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 sm:col-span-2">{error}</p>}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy}>{busy ? "Saving…" : "Save Changes"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TeacherAddDialog({ submit, close, viewTeacher, editTeacher }: { submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; viewTeacher: (teacher: Record<string, unknown>) => void; editTeacher: (teacher: Record<string, unknown>) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Record<string, unknown> | null>(null);
  const [code, setCode] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setConflict(null);
    try {
      await submit({
        action: "add_teacher",
        ...Object.fromEntries(new FormData(event.currentTarget)),
      });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to add teacher.");
      if (err instanceof ApiError && err.data.teacher) {
        setConflict(err.data.teacher as Record<string, unknown>);
        setCode(String(err.data.code ?? ""));
      }
    } finally {
      setBusy(false);
    }
  }
  async function restore() {
    if (!conflict) throw new Error("Inactive Teacher not found.");
    setBusy(true);
    try {
      await submit({ action: "restore_teacher", teacherId: conflict.id });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to restore teacher.");
      throw err;
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add Teacher</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="English Name *" name="englishName" required />
          <Field label="Chinese Name" name="chineseName" />
          <Field label="Email / Gmail *" name="email" type="email" required />
          <Field label="Phone" name="phone" />
          {error && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm sm:col-span-2">
              <p className="font-medium text-amber-900">{error}</p>
              {conflict && (
                <dl className="mt-3 grid grid-cols-2 gap-2 text-slate-700">
                  <div>
                    <dt className="text-xs text-slate-500">Teacher</dt>
                    <dd>{String(conflict.english_name)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Status</dt>
                    <dd>{String(conflict.status)}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-xs text-slate-500">Email</dt>
                    <dd>{String(conflict.email)}</dd>
                  </div>
                </dl>
              )}{" "}
              {conflict && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      close();
                      viewTeacher(conflict);
                    }}
                  >
                    <Eye /> View Teacher
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      close();
                      editTeacher(conflict);
                    }}
                  >
                    <Pencil /> Edit Existing
                  </Button>
                  {code === "TEACHER_INACTIVE" && (
                    <Button type="button" size="sm" disabled={busy} onClick={() => setConfirmRestore(true)}>
                      <RotateCcw /> Restore Teacher
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy}>{busy ? "Checking…" : "Add Teacher"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
    {confirmRestore && conflict && <ConfirmationDialog title="Restore Teacher?" description={<><strong>{String(conflict.english_name)}</strong><br />A new activation link will be created.</>} confirmLabel="Restore" workingLabel="Restoring…" icon={RotateCcw} tone="success" onConfirm={restore} close={() => setConfirmRestore(false)} />}
    </>
  );
}

function PermanentDeleteTeacherDialog({ teacher, submit, close }: { teacher: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  const [preview, setPreview] = useState<TeacherRemovalPreview | null>(null);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  useEffect(() => {
    let cancelled = false;
    api("/api/app", { method: "POST", body: JSON.stringify({ action: "preview_permanent_delete_teacher", teacherId: teacher.id }) })
      .then((result) => { if (!cancelled) setPreview(result.preview as TeacherRemovalPreview); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Unable to load the removal impact. Try again later."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [teacher.id]);
  async function removePermanently() {
    if (inFlight.current || !acknowledged || !preview?.previewToken || preview.blockers.length) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await submit({ action: "permanent_delete_teacher", teacherId: teacher.id, confirmed: true, previewToken: preview.previewToken });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to permanently remove this Teacher.");
      if (err instanceof ApiError && err.data.preview) setPreview(err.data.preview as TeacherRemovalPreview);
      setAcknowledged(false);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && close()}>
      <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
        <AlertDialogHeader>
          <div className="mb-2 grid size-12 place-items-center rounded-xl bg-rose-100 text-rose-700"><TriangleAlert className="size-6" /></div>
          <AlertDialogTitle>Permanently Remove Teacher?</AlertDialogTitle>
          <AlertDialogDescription asChild><div className="space-y-2 text-sm leading-6 text-slate-600">
            <strong className="text-slate-900">{String(teacher.english_name)}</strong>
            <p>This Teacher’s account and profile will be permanently removed from BrightPath.</p>
            <p>Their Attendance history, Lesson Notes and personal records will be deleted. Corresponding Reports data will decrease.</p>
            <p>Classes, Students, enrolments and other Teachers’ history will be retained.</p>
            <p>If needed again, this Teacher must register again with a new Teacher identity. This action cannot be undone and cannot Restore the old Teacher.</p>
          </div></AlertDialogDescription>
        </AlertDialogHeader>
        {loading && <p role="status" className="text-sm">Checking removal impact…</p>}
        {preview && <>
          <dl aria-label="Teacher removal impact" className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-xl bg-slate-50 p-3 text-sm">
            {Object.entries(preview.impact).map(([key,value]) => <div key={key} className="contents"><dt>{preview.labels[key]}</dt><dd className="font-semibold">{value}</dd></div>)}
          </dl>
          {preview.blockers.length > 0 && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm"><strong>Resolve these dependencies before removal:</strong><ul className="mt-2 space-y-2">{preview.blockers.map((blocker,index) => <li key={`${blocker.kind}:${blocker.id}:${index}`}><strong>{blocker.label}</strong> — {blocker.reason}</li>)}</ul></div>}
          {!preview.blockers.length && <label className="flex items-start gap-2 text-sm"><Checkbox checked={acknowledged} disabled={busy} onCheckedChange={(checked) => setAcknowledged(checked === true)} aria-label="Confirm irreversible Teacher removal"/><span>I have reviewed the impact and confirm irreversible permanent removal.</span></label>}
        </>}
        {error && <p role="alert" className="whitespace-pre-line rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy || loading || !acknowledged || !preview?.previewToken || Boolean(preview?.blockers.length)} onClick={removePermanently} variant="destructive"><Trash2 /> {busy ? "Removing…" : "Permanently Remove"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TeacherDetail({ teacher, data, close, edit, enterView, copyActivationLink, resendActivationEmail, activationLinkBusy, resetPassword, passwordResetBusy, remove, restore, openClass }: { teacher: Record<string, unknown>; data: Data; close: () => void; edit: () => void; enterView: () => void; copyActivationLink: () => void; resendActivationEmail: () => void; activationLinkBusy: boolean; resetPassword: () => void; passwordResetBusy: boolean; remove: () => void; restore: () => void; openClass: (classRow: Record<string, unknown>) => void }) {
  const classes = data.classes.filter((row) => row.teacher_id === teacher.id);
  const activity = data.history.filter((row) => row.teacher_id === teacher.id).slice(0, 5);
  const inactive = teacher.status === "DISABLED";
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{String(teacher.english_name)}</DialogTitle>
          <DialogDescription>Teacher Detail · identity, Classes and recent teaching activity</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {teacher.status === "ACTIVE" && <Button onClick={enterView}><Eye /> Enter Teacher View</Button>}
          <Button variant="outline" onClick={edit}>
            <Pencil /> Edit Teacher
          </Button>
          {(teacher.status === "PENDING" || teacher.status === "PENDING_ACTIVATION") && (
            <><Button variant="outline" disabled={activationLinkBusy} onClick={copyActivationLink}><Copy /> {activationLinkBusy ? "Working…" : "Copy / Regenerate Link"}</Button></>
          )}
          {!inactive && <Button variant="outline" disabled={activationLinkBusy} onClick={resendActivationEmail}>{activationLinkBusy ? "Sending…" : "Resend Email"}</Button>}
          {teacher.status === "ACTIVE" && (
            <Button variant="outline" disabled={passwordResetBusy} onClick={resetPassword}>
              <KeyRound /> {passwordResetBusy ? "Creating…" : "Reset Password"}
            </Button>
          )}
          {inactive ? (
            <Button onClick={restore}>
              <RotateCcw /> Restore Teacher
            </Button>
          ) : (
            <Button variant="outline" className="text-amber-700" onClick={remove}>
              <Archive /> Remove Teacher
            </Button>
          )}
        </div>
        <div className="grid gap-4 rounded-2xl bg-slate-50 p-5 sm:grid-cols-3">
          <div>
            <div className="text-xs text-slate-500">Username</div>
            <div className="mt-1 font-medium">{String(teacher.username ?? "Not activated")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Email / Gmail</div>
            <div className="mt-1 font-medium">{String(teacher.email)}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Phone</div>
            <div className="mt-1 font-medium">{String(teacher.phone ?? "—")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Chinese Name</div>
            <div className="mt-1 font-medium">{String(teacher.chinese_name ?? "—")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Teacher Status</div>
            <div className="mt-1">
              <StatusPill value={teacher.status} />
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Account Status</div>
            <div className="mt-1">
              <StatusPill value={teacher.account_status ?? "NOT ACTIVATED"} />
            </div>
          </div>
        </div>
        <section>
          <h3 className="mb-3 flex items-center gap-2 font-semibold">
            <BookOpen className="size-4 text-sky-700" />
            Assigned Classes
          </h3>
          {classes.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {classes.map((row) => (
                <button key={String(row.id)} onClick={() => openClass(row)} className="rounded-xl border border-slate-200 p-4 text-left hover:border-sky-300">
                  <div className="font-medium">{String(row.name)}</div>
                  <div className="mt-1 text-sm text-slate-500">
                    {String(row.subject)} · {String(row.start_time)}–{String(row.end_time)}
                  </div>
                  <div className="mt-2 text-sm font-medium text-sky-700">Open Class Detail →</div>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState icon={BookOpen} title="No assigned Classes" detail="Use Edit Class to assign this Teacher to an active Class." />
          )}
        </section>
        <section>
          <h3 className="mb-3 flex items-center gap-2 font-semibold">
            <History className="size-4 text-sky-700" />
            Recent Attendance Activity
          </h3>
          {activity.length ? (
            <div className="rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Class</TableHead>
                    <TableHead>Attendance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activity.map((row) => (
                    <TableRow key={String(row.id)}>
                      <TableCell>{String(row.lesson_date)}</TableCell>
                      <TableCell>{String(row.class_name)}</TableCell>
                      <TableCell>
                        {String(row.present_count)} / {String(row.total_count)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className="text-sm text-slate-500">No completed Attendance Sessions yet.</p>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

const NO_SLOTS: WorkspaceAdminSlots = Object.freeze({ banner: null, headerActions: null, teachersView: null, recoveryView: null, dialogs: null });

/** Main Admin state, handlers and rendered slots for the workspace core. */
function useMainAdminWorkspace(context: WorkspaceAdminContext | null): WorkspaceAdminSlots {
  const [addTeacherOpen, setAddTeacherOpen] = useState(false);
  const [editTeacher, setEditTeacher] = useState<Record<string, unknown> | null>(null);
  const [selectedTeacher, setSelectedTeacher] = useState<Record<string, unknown> | null>(null);
  const [teacherActionTarget, setTeacherActionTarget] = useState<{ teacher: Record<string, unknown>; action: "remove" | "restore" } | null>(null);
  const [deleteTeacherTarget, setDeleteTeacherTarget] = useState<Record<string, unknown> | null>(null);
  const [teacherFilter, setTeacherFilter] = useState<"active" | "inactive">("active");
  const [activationLinkBusy, setActivationLinkBusy] = useState("");
  const teacherEmailLock = useRef(false);
  const [passwordResetBusy, setPasswordResetBusy] = useState("");
  // Authoritative Teacher rows replace the selected/edited Teacher after every app
  // read; a Teacher no longer returned (e.g. permanently removed) closes its dialogs.
  const teachers = context?.data.teachers;
  useEffect(() => {
    if (!teachers) return;
    const timer = window.setTimeout(() => {
      setSelectedTeacher((current) => current ? teachers.find((row) => String(row.id) === String(current.id)) ?? null : null);
      setEditTeacher((current) => current && !teachers.some((row) => String(row.id) === String(current.id)) ? null : current);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [teachers]);
  function post(payload: Record<string, unknown>, refresh?: boolean, onStage?: (stage: string) => void) {
    if (!context) return Promise.reject(new Error("Sign in again to continue."));
    return context.post(payload, refresh, onStage);
  }
  function showNotice(message: string, kind: "success" | "error" = "success") {
    context?.showNotice(message, kind);
  }
  async function removeTeacher(teacher: Record<string, unknown>) {
    await post({
      action: "remove_teacher",
      teacherId: teacher.id,
      confirmed: true,
    });
  }
  async function copyActivationLink(teacher: Record<string, unknown>) {
    setActivationLinkBusy(String(teacher.id));
    try {
      await post({ action: "copy_activation_link", teacherId: teacher.id });
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to create an activation link.", "error");
    } finally {
      setActivationLinkBusy("");
    }
  }
  async function resendActivationEmail(teacher: Record<string, unknown>) {
    if (teacherEmailLock.current) return;
    teacherEmailLock.current = true;
    setActivationLinkBusy(String(teacher.id));
    try {
      await post({ action: "resend_activation_email", teacherId: teacher.id }, false);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to send the Teacher email.", "error");
    } finally {
      teacherEmailLock.current = false;
      setActivationLinkBusy("");
    }
  }
  async function resetTeacherPassword(teacher: Record<string, unknown>) {
    setPasswordResetBusy(String(teacher.id));
    try {
      await post({ action: "reset_teacher_password", teacherId: teacher.id });
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to create a password reset link.", "error");
    } finally {
      setPasswordResetBusy("");
    }
  }
  async function restoreTeacher(teacher: Record<string, unknown>) {
    await post({ action: "restore_teacher", teacherId: teacher.id });
    setSelectedTeacher(null);
    setTeacherFilter("active");
  }
  async function enterTeacherView(teacher: Record<string, unknown>) {
    await api("/api/auth/teacher-view", { method: "POST", body: JSON.stringify({ teacherId: teacher.id }) });
    setSelectedTeacher(null); await context?.reloadIdentity();
  }
  async function returnToMainAdmin() {
    await api("/api/auth/teacher-view", { method: "DELETE", body: "{}" });
    await context?.reloadIdentity();
  }
  if (!context) return NO_SLOTS;
  const { user, data, load, openClassDetail } = context;
  // Teacher View (effective TEACHER, actor MAIN_ADMIN) shows only the banner; the
  // Teachers and Recovery screens are reachable only with the effective Main Admin role.
  const mainAdmin = user.role === "MAIN_ADMIN";
  return {
    banner: user.viewingAsTeacher ? <div role="status" className="sticky top-0 z-40 flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2 text-sm text-amber-950 md:px-8"><strong>Viewing as {user.viewingAsTeacher.name}</strong><Button size="sm" variant="outline" onClick={()=>void returnToMainAdmin()}>Return to Main Admin</Button></div> : null,
    headerActions: mainAdmin ? <Button variant="outline" onClick={() => setAddTeacherOpen(true)}><UserRoundPlus /> Add Teacher</Button> : null,
    teachersView: mainAdmin ? (
            <section>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex rounded-xl border border-slate-200 bg-white p-1">
                  <button onClick={() => setTeacherFilter("active")} className={`rounded-lg px-3 py-2 text-sm font-medium ${teacherFilter === "active" ? "bg-[#0e3a5a] text-white" : "text-slate-600"}`}>
                    Active / Pending
                  </button>
                  <button onClick={() => setTeacherFilter("inactive")} className={`rounded-lg px-3 py-2 text-sm font-medium ${teacherFilter === "inactive" ? "bg-[#0e3a5a] text-white" : "text-slate-600"}`}>
                    Removed
                  </button>
                </div>
                <Button onClick={() => setAddTeacherOpen(true)}>
                  <Plus /> Add Teacher
                </Button>
              </div>
              {data.teachers.filter((t) => (teacherFilter === "inactive" ? t.status === "DISABLED" : t.status !== "DISABLED")).length ? (
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Teacher</TableHead>
                        <TableHead>Email</TableHead>
                        <TableHead>Phone</TableHead>
                        <TableHead>Classes</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Last Login</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.teachers
                        .filter((t) => (teacherFilter === "inactive" ? t.status === "DISABLED" : t.status !== "DISABLED"))
                        .map((t) => (
                          <TableRow key={String(t.id)}>
                            <TableCell>
                              <button className="font-medium text-sky-800 hover:underline" onClick={() => setSelectedTeacher(t)}>
                                {String(t.english_name)}
                              </button>
                            </TableCell>
                            <TableCell>{String(t.email)}</TableCell>
                            <TableCell>{String(t.phone ?? "—")}</TableCell>
                            <TableCell>{String(t.class_count ?? 0)}</TableCell>
                            <TableCell>
                              <StatusPill value={t.status} />
                            </TableCell>
                            <TableCell>{formatLastLogin(t.last_login_at)}</TableCell>
                            <TableCell>
                              <div className="flex justify-end gap-1">
                                <Button size="sm" variant="ghost" onClick={() => setSelectedTeacher(t)}>
                                  <Eye /> View
                                </Button>
                                {t.status === "ACTIVE" && <Button size="sm" variant="ghost" aria-label={`Enter Teacher View for ${String(t.english_name)}`} onClick={() => void enterTeacherView(t)}><Eye /> Enter Teacher View</Button>}
                                <Button size="sm" variant="ghost" aria-label="Edit teacher" onClick={() => setEditTeacher(t)}>
                                  <Pencil /> Edit
                                </Button>
                                {(t.status === "PENDING" || t.status === "PENDING_ACTIVATION") && (
                                  <><Button size="sm" variant="ghost" className="text-sky-700" aria-label="Copy Activation Link" disabled={activationLinkBusy === String(t.id)} onClick={() => void copyActivationLink(t)}><Copy /> {activationLinkBusy === String(t.id) ? "Working…" : "Copy / Regenerate Link"}</Button></>
                                )}
                                {t.status !== "DISABLED" && <Button size="sm" variant="ghost" className="text-sky-700" disabled={Boolean(activationLinkBusy)} onClick={() => void resendActivationEmail(t)}>{activationLinkBusy === String(t.id) ? "Sending…" : "Resend Email"}</Button>}
                                {t.status === "ACTIVE" && (
                                  <Button size="sm" variant="ghost" className="text-sky-700" aria-label="Reset Password" disabled={passwordResetBusy === String(t.id)} onClick={() => void resetTeacherPassword(t)}>
                                    <KeyRound /> {passwordResetBusy === String(t.id) ? "Creating…" : "Reset Password"}
                                  </Button>
                                )}
                                {t.status === "DISABLED" ? (
                                  <>
                                    <Button size="sm" variant="ghost" className="text-emerald-700" onClick={() => setTeacherActionTarget({ teacher: t, action: "restore" })}>
                                      <RotateCcw /> Restore
                                    </Button>
                                    <TeacherPermanentRemovalMenu teacher={t} role={user.role} onRemove={setDeleteTeacherTarget} />
                                  </>
                                ) : (
                                  <Button size="sm" variant="ghost" className="text-amber-700" aria-label="Remove Teacher" onClick={() => setTeacherActionTarget({ teacher: t, action: "remove" })}>
                                    <Archive /> Remove
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <EmptyState icon={GraduationCap} title={teacherFilter === "inactive" ? "No removed Teachers" : "No active Teachers"} detail={teacherFilter === "inactive" ? "Removed Teachers will appear here and can be restored." : "Create a Teacher to generate a one-time activation link."} />
              )}
            </section>
    ) : null,
    recoveryView: mainAdmin ? <RecoveryCenter refreshApp={load} /> : null,
    dialogs: mainAdmin ? <>
      {addTeacherOpen && <TeacherAddDialog submit={post} close={() => setAddTeacherOpen(false)} viewTeacher={setSelectedTeacher} editTeacher={setEditTeacher} />}
      {editTeacher && (
        <TeacherEditDialog
          teacher={editTeacher}
          submit={async (payload) => {
            await post(payload);
            setSelectedTeacher({
              ...editTeacher,
              english_name: payload.englishName,
              chinese_name: payload.chineseName,
              email: payload.email,
              phone: payload.phone,
            });
          }}
          close={() => setEditTeacher(null)}
        />
      )}
      {selectedTeacher && (
        <TeacherDetail
          teacher={selectedTeacher}
          data={data}
          close={() => setSelectedTeacher(null)}
          enterView={() => void enterTeacherView(selectedTeacher)}
          edit={() => {
            setEditTeacher(selectedTeacher);
            setSelectedTeacher(null);
          }}
          copyActivationLink={() => void copyActivationLink(selectedTeacher)}
          resendActivationEmail={() => void resendActivationEmail(selectedTeacher)}
          activationLinkBusy={activationLinkBusy === String(selectedTeacher.id)}
          resetPassword={() => void resetTeacherPassword(selectedTeacher)}
          passwordResetBusy={passwordResetBusy === String(selectedTeacher.id)}
          remove={() => {
            setTeacherActionTarget({ teacher: selectedTeacher, action: "remove" });
            setSelectedTeacher(null);
          }}
          restore={() => {
            setTeacherActionTarget({ teacher: selectedTeacher, action: "restore" });
            setSelectedTeacher(null);
          }}
          openClass={(row) => {
            openClassDetail(row);
            setSelectedTeacher(null);
          }}
        />
      )}
      {teacherActionTarget && (() => {
        const teacher = teacherActionTarget.teacher;
        const restoring = teacherActionTarget.action === "restore";
        const assigned = data.classes.filter((row) => row.teacher_id === teacher.id);
        return <ConfirmationDialog
          title={restoring ? "Restore Teacher?" : "Remove Teacher?"}
          description={restoring
            ? <><strong>{String(teacher.english_name)}</strong><br />A new activation link will be created.</>
            : assigned.length
              ? <><strong>{String(teacher.english_name)}</strong><br />Login will be disabled. Assigned Classes will become Unassigned.</>
              : <><strong>{String(teacher.english_name)}</strong><br />Login will be disabled. This Teacher can be restored later.</>}
          confirmLabel={restoring ? "Restore" : "Remove"}
          workingLabel={restoring ? "Restoring…" : "Removing…"}
          icon={restoring ? RotateCcw : Archive}
          tone={restoring ? "success" : "warning"}
          onConfirm={() => restoring ? restoreTeacher(teacher) : removeTeacher(teacher)}
          close={() => setTeacherActionTarget(null)}
        />;
      })()}
      {deleteTeacherTarget && <PermanentDeleteTeacherDialog key={String(deleteTeacherTarget.id)} teacher={deleteTeacherTarget} submit={post} close={() => setDeleteTeacherTarget(null)} />}
    </> : null,
  };
}

export const mainAdminWorkspace: WorkspaceAdminModule = Object.freeze({ useWorkspace: useMainAdminWorkspace });
