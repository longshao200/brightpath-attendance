"use client";

import { Eye, Pencil, UserMinus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function ClassStudentsDialog({ students, studentProfiles, removed, busy, close, viewStudent, editStudent, removeStudent }: { students: Record<string, unknown>[]; studentProfiles: Record<string, unknown>[]; removed: boolean; busy: string; close: () => void; viewStudent: (student: Record<string, unknown>) => void; editStudent: (student: Record<string, unknown>) => void; removeStudent: (student: Record<string, unknown>) => void }) {
  const studentProfile = (studentId: unknown) => studentProfiles.find((student) => student.id === studentId);
  return <Dialog open onOpenChange={(open)=>!open&&close()}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{removed ? "Student History" : "Current Students"} ({students.length})</DialogTitle><DialogDescription>{removed ? "Students associated with this Class." : "View and manage enrolled Students."}</DialogDescription></DialogHeader>
    <div className="space-y-2">{students.map((row)=>{const student=studentProfile(row.student_id);return <article key={String(row.student_id)} className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3"><div className="min-w-0"><p className="truncate font-medium">{String(row.english_full_name)}</p><p className="mt-1 text-xs text-slate-500">{String(row.level??"No level")}</p></div><div className="flex shrink-0 items-center gap-1"><Button size="icon" variant="ghost" disabled={!student} aria-label="View Student" title="View Student" onClick={()=>student&&viewStudent(student)}><Eye/></Button>{!removed&&<><Button size="icon" variant="ghost" disabled={!student} aria-label="Edit Student" title="Edit Student" onClick={()=>student&&editStudent(student)}><Pencil/></Button><Button size="icon" variant="ghost" className="text-rose-700" disabled={busy===`student:${String(row.student_id)}`} aria-label="Remove Student" title="Unenrol Student" onClick={()=>removeStudent(row)}><UserMinus/></Button></>}</div></article>;})}</div>
  </DialogContent></Dialog>;
}
