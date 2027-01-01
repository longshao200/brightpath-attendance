"use client";

import { useRef, useState } from "react";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { malaysiaWeek, weekForDate, formatWeekRange } from "@/components/home/view-helpers";

export function Field({ label, name, type = "text", required = false, defaultValue }: { label: string; name: string; type?: string; required?: boolean; defaultValue?: string }) {
  return (
    <label className="block text-sm font-medium text-slate-700">
      {label}
      <Input name={name} type={type} required={required} defaultValue={defaultValue} className="mt-2 h-11 rounded-xl" />
    </label>
  );
}

export function PhoneField({ defaultValue = "" }: { defaultValue?: string }) {
  const [value, setValue] = useState(defaultValue);
  return <label className="block text-sm font-medium text-slate-700">Phone<Input name="phone" type="tel" inputMode="tel" autoComplete="tel" value={value} onChange={(event) => setValue(event.target.value)} placeholder="0161234567 or +60161234567" className="mt-2 h-11 rounded-xl" /></label>;
}

export function ConfirmationDialog({
  title,
  description,
  confirmLabel,
  workingLabel,
  icon: Icon,
  tone = "danger",
  children,
  onConfirm,
  close,
}: {
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  workingLabel: string;
  icon: typeof Users;
  tone?: "danger" | "warning" | "success";
  children?: React.ReactNode;
  onConfirm: () => Promise<void>;
  close: () => void;
}) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toneClass = tone === "success" ? "bg-emerald-50 text-emerald-700" : tone === "warning" ? "bg-amber-50 text-amber-700" : "bg-rose-100 text-rose-700";
  async function confirm() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to complete this action.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && !submitting.current && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className={`mb-2 grid size-12 place-items-center rounded-xl ${toneClass}`}><Icon className="size-6" /></div>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="leading-6">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        {error && <p role="alert" className="whitespace-pre-line rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm leading-6 text-rose-800">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={busy} onClick={confirm} variant={tone === "danger" ? "destructive" : "default"} className={tone === "warning" ? "bg-amber-600 text-white hover:bg-amber-700" : undefined}>
            <Icon /> {busy ? workingLabel : confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function WeekPickerDialog({ currentStart, select, close }: { currentStart: string; select: (weekStart: string) => void; close: () => void }) {
  const [date, setDate] = useState(currentStart);
  const week = weekForDate(date);
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Select Week</DialogTitle>
        </DialogHeader>
        <label className="text-sm font-medium text-slate-700">Date in week<Input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="mt-2 h-11 rounded-xl" /></label>
        <div className="rounded-xl bg-sky-50 px-4 py-3 text-center font-medium text-sky-900">{formatWeekRange(week.start, week.end)}</div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>Cancel</Button>
          <Button type="button" variant="outline" onClick={() => select(malaysiaWeek(0).start)}>Current Week</Button>
          <Button type="button" onClick={() => select(week.start)}>Select Week</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}