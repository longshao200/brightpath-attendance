"use client";

import { useState } from "react";
import { Eye, Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/components/home/view-helpers";
import { Field, ConfirmationDialog } from "@/components/home/form-controls";

export function TeacherAddDialog({ submit, close, viewTeacher, editTeacher }: { submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void; viewTeacher: (teacher: Record<string, unknown>) => void; editTeacher: (teacher: Record<string, unknown>) => void }) {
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