"use client";

import { effectiveAttendance } from "@/lib/monthly-attendance.mjs";
import { useState } from "react";
import { History, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { attendanceMethodLabel } from "@/lib/attendance-occurrence.mjs";
import type { User, Data } from "@/components/home/types";
import { getMalaysiaDefaults } from "@/components/home/view-helpers";
import { StatusPill, EmptyState } from "@/components/home/app-client";
import { Field, PhoneField } from "@/components/home/form-controls";

export function StudentEditDialog({ student, user, submit, close }: { student: Record<string, unknown>; user: User; submit: (payload: Record<string, unknown>) => Promise<unknown>; close: (saved?: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await submit({
        action: "edit_student",
        studentId: student.id,
        ...Object.fromEntries(new FormData(event.currentTarget)),
      });
      close(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update Student.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(value) => !value && close(false)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit Student</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="English Full Name *" name="englishFullName" required defaultValue={String(student.english_full_name)} />
          <Field label="Chinese / Preferred Name" name="preferredName" defaultValue={String(student.preferred_name ?? "")} />
          <PhoneField defaultValue={String(student.phone ?? "")} />
          <Field label="Level / Form" name="level" defaultValue={String(student.level ?? "")} />
          <Field label="Father's Phone" name="fatherPhone" type="tel" defaultValue={String(student.father_phone ?? "")} />
          <Field label="Mother's Phone" name="motherPhone" type="tel" defaultValue={String(student.mother_phone ?? "")} />
          <Field label="School" name="school" defaultValue={String(student.school ?? "")} />
          <Field label="Notes" name="notes" defaultValue={String(student.notes ?? "")} />
          {user.role === "MAIN_ADMIN" && (
            <label className="text-sm font-medium text-slate-700">
              Status
              <Select name="status" defaultValue={String(student.status)}>
                <SelectTrigger className="mt-2 h-11 w-full rounded-xl">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ACTIVE">Active</SelectItem>
                  <SelectItem value="ARCHIVED">Archived</SelectItem>
                </SelectContent>
              </Select>
            </label>
          )}
          {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 sm:col-span-2">{error}</p>}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button disabled={busy}>
              <Pencil /> {busy ? "Saving…" : "Save Student"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function StudentDetail({ student, data, close, edit }: { student: Record<string, unknown>; data: Data; close: () => void; edit: () => void }) {
  const today=getMalaysiaDefaults().date;
  const records = effectiveAttendance(data.historyRecords.filter((row) => row.student_id === student.id),"0000-01-01",today,today);
  const attended = records.filter((row) => row.status === "PRESENT" || row.status === "LATE").length;
  const rate = records.length ? Math.round((attended / records.length) * 100) : null;
  return (
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{String(student.english_full_name)}</DialogTitle>
        </DialogHeader>
        <div>
          <Button variant="outline" onClick={edit} aria-label="Edit Student" title="Edit Student">
            <Pencil /> Edit Student
          </Button>
        </div>
        <div className="grid gap-4 rounded-2xl bg-slate-50 p-5 sm:grid-cols-3">
          <div>
            <div className="text-xs text-slate-500">Preferred Name</div>
            <div className="mt-1 font-medium">{String(student.preferred_name ?? "—")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Phone</div>
            <div className="mt-1 font-medium">{String(student.phone ?? "—")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Father&apos;s Phone</div>
            <div className="mt-1 break-words font-medium">{String(student.father_phone ?? "—")}</div>
          </div>
          <div><div className="text-xs text-slate-500">Mother&apos;s Phone</div><div className="mt-1 break-words font-medium">{String(student.mother_phone ?? "—")}</div></div>
          {Boolean(student.guardian_name || student.guardian_contact) && <div><div className="text-xs text-slate-500">Legacy Guardian Contact</div><div className="mt-1 break-words font-medium">{[student.guardian_name,student.guardian_contact].filter(Boolean).map(String).join(" · ")}</div></div>}
          <div>
            <div className="text-xs text-slate-500">School / Level</div>
            <div className="mt-1 font-medium">
              {String(student.school ?? "—")} · {String(student.level ?? "—")}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Enrolled Classes</div>
            <div className="mt-1 font-medium">{String(student.classes ?? "Not enrolled")}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Status</div>
            <div className="mt-1">
              <StatusPill value={student.status} />
            </div>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl bg-sky-50 p-4">
            <div className="text-xs text-slate-500">Attendance Rate</div>
            <div className="mt-1 text-2xl font-semibold text-sky-800">{rate === null ? "—" : `${rate}%`}</div>
          </div>
          <div className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
            <div className="text-xs text-slate-500">Finalized Lessons</div>
            <div className="mt-1 text-2xl font-semibold">{records.length}</div>
          </div>
        </div>
        {records.length ? (
          <div className="overflow-hidden rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Class</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Method</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {records.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell>{String(row.lesson_date)}</TableCell>
                    <TableCell>{String(row.class_name)}</TableCell>
                    <TableCell>
                      <StatusPill value={row.status} />
                    </TableCell>
                    <TableCell>{attendanceMethodLabel(row)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <EmptyState icon={History} title="No finalized Attendance" detail="This Student's closed lesson records will appear here." />
        )}
      </DialogContent>
    </Dialog>
  );
}