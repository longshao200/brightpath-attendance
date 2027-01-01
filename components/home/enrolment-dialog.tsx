"use client";

import { compareStudentsByEnglishName } from "@/lib/student-order.mjs";
import { StudentBulkList, type StudentBulkExecutor } from "@/components/student-bulk-list";
import { useCallback, useEffect, useRef, useState } from "react";
import { UserMinus, UserRoundPlus, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Data } from "@/components/home/types";
import { activeRosterForClass } from "@/components/home/view-helpers";
import { api } from "@/components/home/app-client";
import { ConfirmationDialog } from "@/components/home/form-controls";

export function ManageEnrolmentDialog({ classRow, data, post, close, addStudent, onBulk }: { classRow: Record<string, unknown>; data: Data; post: (payload: Record<string, unknown>, refresh?: boolean) => Promise<Record<string, unknown>>; close: () => void; addStudent: () => void; onBulk?: StudentBulkExecutor }) {
  const [current, setCurrent] = useState<Record<string, unknown>[]>(() => activeRosterForClass(data, classRow.id));
  const [rosterLoading, setRosterLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [enrolEpoch,setEnrolEpoch] = useState(0);
  const [rosterEpoch,setRosterEpoch] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [removeTarget, setRemoveTarget] = useState<Record<string, unknown> | null>(null);
  const mutationInFlight = useRef(false);
  const rosterVersion = useRef(0);
  const refreshRoster = useCallback(async () => {
    const version = ++rosterVersion.current;
    setRosterLoading(true);
    try {
      const result = await api("/api/app", {
        method: "POST",
        body: JSON.stringify({ action: "class_roster", classId: classRow.id }),
      });
      if (version !== rosterVersion.current) return;
      if (!Array.isArray(result.roster)) throw new Error("Unable to confirm the current roster. Please refresh it.");
      setCurrent(result.roster);
      setError("");
    } catch (err) {
      if (version === rosterVersion.current) setError(err instanceof Error ? err.message : "Unable to load the current Class roster.");
    } finally {
      if (version === rosterVersion.current) setRosterLoading(false);
    }
  }, [classRow.id]);
  useEffect(() => {
    const kickoff = window.setTimeout(() => void refreshRoster(), 0);
    return () => window.clearTimeout(kickoff);
  }, [refreshRoster]);
  const enrolledIds = new Set(current.map((row) => String(row.student_id)));
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const results = data.students
    .filter((student) => student.status === "ACTIVE")
    .filter((student) => !normalizedQuery || `${String(student.english_full_name)} ${String(student.preferred_name ?? "")} ${String(student.phone ?? "")}`.toLocaleLowerCase().includes(normalizedQuery))
    .sort(compareStudentsByEnglishName);
  async function enrol(studentId: unknown) {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    ++rosterVersion.current;
    setRosterLoading(false);
    setBusy(String(studentId));
    setError("");
    try {
      // One mutation returns the authoritative roster; never serialize this behind a full /api/app refresh.
      const result = await post({ action: "enrol_student", classId: classRow.id, studentId }, false);
      if (result.ok !== true || !Array.isArray(result.roster)) throw new Error("The server did not confirm the updated roster. Refresh the roster before retrying.");
      setCurrent(result.roster as Record<string, unknown>[]);
      setRosterEpoch(value=>value+1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to enrol Student.");
    } finally {
      mutationInFlight.current = false;
      setBusy("");
    }
  }
  async function remove(studentId: unknown) {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    ++rosterVersion.current;
    setRosterLoading(false);
    setBusy(String(studentId));
    setError("");
    try {
      const result = await post({
        action: "remove_enrolment",
        classId: classRow.id,
        studentId,
      }, false);
      if (result.ok !== true || !Array.isArray(result.roster)) throw new Error("The server did not confirm the updated roster. Refresh the roster before retrying.");
      setCurrent(result.roster as Record<string, unknown>[]);
      setEnrolEpoch(value=>value+1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove Student.");
    } finally {
      mutationInFlight.current = false;
      setBusy("");
    }
  }
  return (
    <>
    <Dialog open onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Enrol Student</DialogTitle>
          <DialogDescription>{String(classRow.name)}</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={addStudent}><UserRoundPlus /> Create New Student</Button>
        </div>
        <div>
          <Input
            value={query}
            disabled={Boolean(busy)}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter Students by name or phone"
          />
        </div>
        <p className="text-xs text-slate-500">Central Student Database · Students are displayed automatically; search filters this list.</p>
        {onBulk ? <StudentBulkList key={`${data.user.id}:${data.user.role}:${data.user.teacherId??""}:${classRow.id}:enrol:${query}:${enrolEpoch}`} accountId={String(data.user.id)} scope={`enrol:${classRow.id}`} listLabel="Students available for enrolment" showFilter={false} students={results.filter(row=>!enrolledIds.has(String(row.id)))} classes={[classRow]} classId={String(classRow.id)} modes={["enrol"]} disabled={Boolean(busy)} onExecute={async(run,options)=>{
          if(mutationInFlight.current)throw new Error("Student changes are already processing.");
          mutationInFlight.current=true;setBusy("bulk");
          ++rosterVersion.current;setRosterLoading(false);
          try{return await onBulk(run,{...options,onConfirmed:(result,payload)=>{
            ++rosterVersion.current;
            const ids=new Set(result.studentIds as string[]);
            setCurrent(current=>[...current,...data.students.filter(row=>ids.has(String(row.id))&&!current.some(r=>String(r.student_id)===String(row.id))).map(row=>({...row,student_id:row.id,class_id:classRow.id,enrolment_status:"ACTIVE",student_status:"ACTIVE"}))]);
            setRosterEpoch(value=>value+1);
            options.onConfirmed?.(result,payload);
          }});}finally{mutationInFlight.current=false;setBusy("");void refreshRoster();}
        }} onEnrol={enrol}/> : (
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="font-medium">{String(row.english_full_name)}</TableCell>
                    <TableCell>{String(row.level ?? "—")}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" disabled={enrolledIds.has(String(row.id)) || Boolean(busy)} onClick={() => enrol(row.id)}>
                        {enrolledIds.has(String(row.id)) ? "Enrolled" : <><UserRoundPlus /> Enrol</>}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <section>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="font-semibold">Current Roster ({current.length})</h3>
            {rosterLoading && <span className="text-xs text-slate-500">Refreshing roster…</span>}
          </div>
          {onBulk ? <StudentBulkList key={`${data.user.id}:${data.user.role}:${data.user.teacherId??""}:${classRow.id}:roster:${rosterEpoch}`} accountId={String(data.user.id)} scope={`enrol-roster:${classRow.id}`} listLabel="Current Class roster" students={current} classes={[classRow]} classId={String(classRow.id)} modes={["remove"]} disabled={Boolean(busy)} onExecute={async(run,options)=>{
            if(mutationInFlight.current)throw new Error("Student changes are already processing.");
            mutationInFlight.current=true;setBusy("bulk");++rosterVersion.current;setRosterLoading(false);
            try{return await onBulk(run,{...options,onConfirmed:(result,payload)=>{
              ++rosterVersion.current;const ids=new Set(result.studentIds as string[]);
              setCurrent(current=>current.filter(row=>!ids.has(String(row.student_id))));
              setEnrolEpoch(value=>value+1);options.onConfirmed?.(result,payload);
            }});}finally{mutationInFlight.current=false;setBusy("");void refreshRoster();}
          }} single={(row,working)=><Button size="sm" variant="ghost" className="text-rose-700" disabled={working||Boolean(busy)} onClick={()=>setRemoveTarget(row)}><XCircle/> Remove</Button>}/> : (
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {current.map((row) => (
                  <TableRow key={String(row.student_id)}>
                    <TableCell className="font-medium">{String(row.english_full_name)}</TableCell>
                    <TableCell>{String(row.level ?? "—")}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="ghost" className="text-rose-700" disabled={Boolean(busy)} onClick={() => setRemoveTarget(row)}>
                        <XCircle /> Remove
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!rosterLoading && current.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={3} className="py-8 text-center text-sm text-slate-500">
                      No students are currently enrolled in this Class.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          )}
        </section>
        {error && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700"><p>{error}</p><Button type="button" variant="ghost" disabled={Boolean(busy) || rosterLoading} onClick={()=>void refreshRoster()}>Refresh roster</Button></div>}
      </DialogContent>
    </Dialog>
    {removeTarget && <ConfirmationDialog title="Remove Student from Class?" description={<><strong>{String(removeTarget.english_full_name)}</strong><br />From {String(classRow.name)}</>} confirmLabel="Remove" workingLabel="Removing…" icon={UserMinus} tone="warning" onConfirm={() => remove(removeTarget.student_id)} close={() => setRemoveTarget(null)} />}
    </>
  );
}