"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, GraduationCap, LoaderCircle } from "lucide-react";
import { QrStudentNamePicker } from "@/components/qr-student-name-picker";
import { Button } from "@/components/ui/button";
import { formatMalaysiaDate, formatMalaysiaTime } from "@/lib/malaysia-date-time";

export default function QrAttendancePage() {
  const [token, setToken] = useState(""); const [session, setSession] = useState<Record<string, unknown>|null>(null); const [error, setError] = useState(""); const [loading, setLoading] = useState(true); const [success, setSuccess] = useState<Record<string, unknown>|null>(null); const [busy, setBusy] = useState(false);
  const submissionLock = useRef(false);
  const [students, setStudents] = useState<{ englishFullName: string; selection:string }[]>([]);
  const [selectedStudent, setSelectedStudent] = useState<number | null>(null);
  const unavailable = useRef(false);
  const selectedValue = useRef("");
  const currentStudents = useRef<{englishFullName:string;selection:string}[]>([]);
  const revalidate = useRef<() => Promise<boolean>>(async()=>false);
  useEffect(()=>{
    const value = new URLSearchParams(window.location.search).get("token") ?? "";
    let alive=true, pending:Promise<boolean>|null=null;
    const controller=new AbortController();
    const check=():Promise<boolean>=>{
      if(unavailable.current||!alive)return Promise.resolve(false);
      if(pending)return pending;
      pending=(async()=>{
        try {
          const response=await fetch(`/api/qr?token=${encodeURIComponent(value)}`,{cache:"no-store",signal:controller.signal});
          const body=await response.json();
          if(!alive||unavailable.current)return false;
          if(!response.ok){
            if(response.status===404||response.status===410){
              unavailable.current=true;setSession(null);setSuccess(null);setStudents([]);setSelectedStudent(null);selectedValue.current="";
            }
            setError(body.error??"Unable to check attendance availability.");return false;
          }
          const rows=body.students as {englishFullName:string;selection:string}[];
          currentStudents.current=rows;
          const index=rows.findIndex(row=>row.selection===selectedValue.current);
          if(index<0)selectedValue.current="";
          setSelectedStudent(index<0?null:index);setSession(body.session);setStudents(rows);
          return true;
        }catch(e){if(alive)setError(e instanceof Error?e.message:"Unable to check attendance availability.");return false;}
        finally{if(alive)setLoading(false);pending=null;}
      })();
      return pending;
    };
    revalidate.current=check;
    const kickoff=window.setTimeout(()=>{setToken(value);void check();},0);
    const foreground=()=>{if(document.visibilityState!=="hidden")void check();};
    const timer=window.setInterval(foreground,5000);
    document.addEventListener("visibilitychange",foreground);
    window.addEventListener("focus",foreground);window.addEventListener("pageshow",foreground);
    return()=>{alive=false;controller.abort();window.clearTimeout(kickoff);window.clearInterval(timer);document.removeEventListener("visibilitychange",foreground);window.removeEventListener("focus",foreground);window.removeEventListener("pageshow",foreground);};
  },[]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();if(submissionLock.current||unavailable.current)return;
    setError("");const selection=selectedValue.current;
    if (!selection) {setError("Please select your name.");return;}
    submissionLock.current=true;setBusy(true);
    try{
      if(!await revalidate.current()||unavailable.current)return;
      if(!currentStudents.current.some(row=>row.selection===selection)){setError("Please select your name.");return;}
      const response=await fetch("/api/qr",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token,selection})});
      const body=await response.json();
      if(unavailable.current)return;
      if(!response.ok){
        if(response.status===404||response.status===410){unavailable.current=true;setSession(null);setStudents([]);setSelectedStudent(null);}
        throw new Error(body.error);
      }
      setSuccess(body);
    }catch(e){setError(e instanceof Error?e.message:"Unable to record attendance.");}
    finally{submissionLock.current=false;setBusy(false);}
  }
  return <main className="min-h-screen bg-[#eef6fa] px-5 py-8 sm:py-14"><div className="mx-auto max-w-md overflow-hidden rounded-[1.75rem] bg-white shadow-[0_24px_70px_rgba(15,57,88,.13)]"><div className="bg-[#0e3a5a] px-7 py-7 text-white"><div className="flex items-center gap-3"><div className="grid size-10 place-items-center rounded-xl bg-white/12"><GraduationCap /></div><div><div className="font-semibold">BrightPath Attendance</div><div className="text-xs text-sky-200">Tuition Centre</div></div></div></div><div className="p-7 sm:p-8">{loading?<div role="status" aria-live="polite" className="grid min-h-64 place-items-center"><span className="sr-only">Loading Attendance…</span><LoaderCircle className="size-7 animate-spin text-sky-700"/></div>:success?<div className="py-8 text-center"><div className="mx-auto grid size-16 place-items-center rounded-full bg-emerald-50 text-emerald-600"><CheckCircle2 className="size-9"/></div><h1 className="mt-5 text-2xl font-semibold">Attendance Recorded</h1><p className="mt-2 text-slate-500">{success.alreadyRecorded ? "Attendance was already recorded. Your teacher’s saved status is unchanged." : "You are marked present."}</p><dl className="mt-7 space-y-4 rounded-2xl bg-slate-50 p-5 text-left text-sm"><div><dt className="text-slate-400">Student</dt><dd className="mt-1 font-semibold">{String(success.studentName)}</dd></div><div><dt className="text-slate-400">Class</dt><dd className="mt-1 font-semibold">{String(success.className)}</dd></div><div><dt className="text-slate-400">Check-in</dt><dd className="mt-1 font-semibold">{formatMalaysiaTime(success.checkInTime)}</dd></div></dl></div>:session?<><p className="text-xs font-semibold uppercase tracking-[.16em] text-sky-700">Student check-in</p><h1 className="mt-2 text-2xl font-semibold">{String(session.className)}</h1><p className="mt-1 text-sm text-slate-500">{String(session.subject)}</p><div className="mt-6 grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4 text-sm"><div><div className="text-slate-400">Lesson</div><div className="mt-1 font-semibold">{formatMalaysiaDate(session.lessonDate)}</div></div><div><div className="text-slate-400">Time</div><div className="mt-1 font-semibold">{String(session.startTime)}–{String(session.endTime)}</div></div></div><form onSubmit={submit} className="mt-7" noValidate><fieldset disabled={busy} aria-describedby={error ? "qr-name-error" : undefined}>
  <legend className="text-sm font-medium text-slate-700">Select your name</legend>
  <QrStudentNamePicker students={students} selected={selectedStudent} onSelect={index=>{setSelectedStudent(index);selectedValue.current=index===null?"":students[index]?.selection??"";}} disabled={busy}/>

</fieldset>{error&&<p id="qr-name-error" role="alert" aria-live="polite" className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-700">{error}</p>}<Button className="mt-5 h-12 w-full rounded-xl bg-[#0e3a5a] hover:bg-[#0a304b]" disabled={busy || selectedStudent===null || students.length === 0}>{busy?"Confirming…":"Confirm Attendance"}</Button></form></>:<div className="py-10 text-center"><h1 className="text-xl font-semibold">Attendance unavailable</h1><p className="mt-3 text-sm leading-6 text-slate-500">{error||"This QR attendance link cannot be opened."}</p></div>}</div></div></main>;
}
