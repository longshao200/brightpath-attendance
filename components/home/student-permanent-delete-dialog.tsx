"use client";

import { useRef, useState } from "react";
import { Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

export function PermanentDeleteStudentDialog({ student, submit, close }: { student: Record<string, unknown>; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: () => void }) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function removePermanently() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await submit({ action: "permanent_delete_student", studentId: student.id });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to permanently delete this Student.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && !submitting.current && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className="mb-2 grid size-12 place-items-center rounded-xl bg-rose-100 text-rose-700"><TriangleAlert className="size-6" /></div>
          <AlertDialogTitle>Permanently Remove Student?</AlertDialogTitle>
          <AlertDialogDescription className="leading-6"><strong>{String(student.english_full_name)}</strong><br />Enrolments and Attendance are removed; Main Admin recovery lasts 90 days.</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="whitespace-pre-line rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy} onClick={removePermanently} variant="destructive"><Trash2 /> {busy ? "Removing…" : "Remove"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}