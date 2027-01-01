"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/home/form-controls";

export function TeacherEditDialog({ teacher, submit, close }: { teacher: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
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