"use client";

import { useEffect, useRef, useState } from "react";
import { Archive, BookOpen, Copy, Eye, History, KeyRound, MoreVertical, Pencil, RotateCcw, Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { TeacherRemovalPreview } from "@/lib/teacher-permanent-removal";
import type { Data } from "@/components/home/types";
import { ApiError } from "@/components/home/view-helpers";
import { api, StatusPill, EmptyState } from "@/components/home/app-client";

export function TeacherPermanentRemovalMenu({ teacher, role, onRemove }: { teacher: Record<string, unknown>; role: string; onRemove: (teacher: Record<string, unknown>) => void }) {
  if (role !== "MAIN_ADMIN" || teacher.status !== "DISABLED") return null;
  return <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon" variant="ghost" aria-label={`More Actions for ${String(teacher.english_name)}`} title="More Actions"><MoreVertical /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onSelect={() => onRemove(teacher)}><Trash2 /> Permanently Remove</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;
}

export function PermanentDeleteTeacherDialog({ teacher, submit, close }: { teacher: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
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

export function TeacherDetail({ teacher, data, close, edit, enterView, copyActivationLink, resendActivationEmail, activationLinkBusy, resetPassword, passwordResetBusy, remove, restore, openClass }: { teacher: Record<string, unknown>; data: Data; close: () => void; edit: () => void; enterView: () => void; copyActivationLink: () => void; resendActivationEmail: () => void; activationLinkBusy: boolean; resetPassword: () => void; passwordResetBusy: boolean; remove: () => void; restore: () => void; openClass: (classRow: Record<string, unknown>) => void }) {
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