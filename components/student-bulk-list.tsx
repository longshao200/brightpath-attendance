"use client";
import { compareStudentsByEnglishName } from "@/lib/student-order.mjs";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { dismissHistoricalRemovalNotice, historicalRemovalNoticeDismissed } from "@/lib/historical-removal-notice.mjs";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { newStudentBulkRun, retryStudentBulk, savedStudentBulkRun, savedStudentBulkHistory, studentBulkRunResults, studentBulkVerificationBlocked, studentBulkDisplayName, STUDENT_BULK_PENDING_KEY, type BulkMode, type BulkResult, type BulkRun } from "@/lib/student-bulk-client.mjs";
export type StudentBulkExecutor = (run: BulkRun, options: {checkOnly?:boolean;onSettled?:(outcome:{run:BulkRun;results:BulkResult[];complete:boolean})=>void;onProgress:(progress:{completed:number;total:number;results:BulkResult[]})=>void;onConfirmed?:(result:Record<string,unknown>,payload:Record<string,unknown>)=>void}) => Promise<{run:BulkRun;results:BulkResult[];complete:boolean}>;
const labels:Record<BulkMode,string>={enrol:"Enrol to Class",remove:"Remove from Class",archive:"Archive",permanent:"Permanent Remove"};
export function StudentBulkList({ students, accountId, scope, classes=[], classId="", modes=["enrol","remove","archive","permanent"], onExecute, single, onEnrol, showFilter=true, layout="cards", listLabel="Student list", disabled=false }: {students:Record<string,unknown>[];accountId:string;scope:string;classes?:Record<string,unknown>[];classId?:string;modes?:BulkMode[];onExecute:StudentBulkExecutor;single?:(student:Record<string,unknown>,busy:boolean)=>ReactNode;onEnrol?:(studentId:unknown)=>Promise<void>;showFilter?:boolean;layout?:"cards"|"table";listLabel?:string;disabled?:boolean}) {
  const [query,setQuery]=useState("");const [page,setPage]=useState(0);const [selected,setSelected]=useState<string[]>([]);
  const [processed,setProcessed]=useState<string[]>([]);const [confirm,setConfirm]=useState<BulkMode|null>(null);const [target,setTarget]=useState(classId);
  const [busy,setBusy]=useState(false);const [progress,setProgress]=useState<{completed:number;total:number}|null>(null);
  const [failures,setFailures]=useState<BulkResult[]>([]);const [error,setError]=useState("");const [retry,setRetry]=useState<BulkRun|null>(null);
  const [supersededNotice,setSupersededNotice]=useState(false);
  const [historicalRuns,setHistoricalRuns]=useState<BulkRun[]>([]);
  const [dismissedNotices,setDismissedNotices]=useState<Record<string,string>>({});
  const retainHistory=(run:BulkRun)=>setHistoricalRuns(current=>[...current.filter(old=>old.batches.map(b=>b.operationId).join(':')!==run.batches.map(b=>b.operationId).join(':')),run]);
  function dismissNotice(run:BulkRun){
    const markers=dismissHistoricalRemovalNotice(typeof localStorage==='undefined'?undefined:localStorage,run);
    setDismissedNotices(current=>({...current,...markers}));
  }
  const lock=useRef(false);
  const identity=(row:Record<string,unknown>)=>String(row.student_id??row.id);
  const filtered=students.filter(s=>!processed.includes(identity(s))&&`${s.english_full_name} ${s.preferred_name??""} ${s.phone??""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())).sort(compareStudentsByEnglishName);
  const maxPage=Math.max(0,Math.ceil(filtered.length/25)-1),currentPage=Math.min(page,maxPage),visible=filtered.slice(currentPage*25,(currentPage+1)*25);
  const unavailable=disabled||busy;
  const blocked=studentBulkVerificationBlocked(retry);
  const unresolved=Boolean(!blocked&&retry?.batches.some(batch=>batch.state==="unconfirmed"||batch.state==="running"));
  async function apply(run:BulkRun,checkOnly=false){
    if(lock.current)return;lock.current=true;setBusy(true);setError("");setFailures([]);setProgress({completed:0,total:run.total});
    run.studentNames={...Object.fromEntries(students.filter(s=>run.batches.some(b=>b.studentIds.includes(identity(s)))).map(s=>[identity(s),String(s.english_full_name??"")])),...run.studentNames};
    const settled=(outcome:{run:BulkRun;results:BulkResult[];complete:boolean})=>{
      if(outcome.run.journalHistory||studentBulkVerificationBlocked(outcome.run)){retainHistory(outcome.run);setFailures([]);setRetry(null);setProgress(null);setConfirm(null);return;}
      setProgress({completed:outcome.results.filter(row=>row.status==="SUCCEEDED").length,total:outcome.run.total});setSupersededNotice(outcome.run.batches.some(batch=>batch.state==="superseded"));const incomplete=outcome.results.filter(r=>!["SUCCEEDED","SUPERSEDED"].includes(r.status));setFailures(incomplete);setRetry(outcome.complete?null:outcome.run);if(outcome.complete){setConfirm(null);setProgress(null);setSelected([]);}};
    try {
      const outcome=await onExecute(run,{checkOnly,onSettled:settled,onProgress:setProgress,onConfirmed:(result)=>{const ids=result.studentIds as string[];setSelected(current=>current.filter(id=>!ids.includes(id)));setProcessed(current=>[...new Set([...current,...ids])]);}});
      settled(outcome);
    }catch(err){if(err&&typeof err==="object"&&"superseded" in err&&err.superseded){setRetry(null);setFailures([]);setError("");}else{setError(err instanceof Error?err.message:"Unable to update Students.");setRetry(run);}}
    finally{lock.current=false;setBusy(false);}
  }
  useEffect(()=>{
    const timer=window.setTimeout(()=>{
      try{
        setHistoricalRuns(savedStudentBulkHistory(localStorage,accountId,scope));
        const saved=savedStudentBulkRun(localStorage,accountId,scope)??savedStudentBulkRun(sessionStorage,accountId,scope);
        if(saved?.accountId===accountId&&saved.scope===scope&&Array.isArray(saved.batches)&&modes.includes(saved.mode)){
          if(!localStorage.getItem(`${STUDENT_BULK_PENDING_KEY}:${accountId}`)){localStorage.setItem(`${STUDENT_BULK_PENDING_KEY}:${accountId}`,JSON.stringify(saved));sessionStorage.removeItem(`${STUDENT_BULK_PENDING_KEY}:${accountId}`);}
          if(studentBulkVerificationBlocked(saved)){retainHistory(saved);}else if(saved.mode==='permanent'){saved.journalHistory=true;retainHistory(saved);void apply(saved,true);}else{setRetry(saved);setTarget(saved.classId);void apply(saved,true);}
        }
      }catch{setError("Saved operation could not be read. Do not repeat an unconfirmed Permanent Remove.");}
    },0);
    return()=>window.clearTimeout(timer);
    // Scope/account are frozen by the parent's component key. Recovery only reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  useEffect(()=>{
    const update=(event:Event)=>{
      const outcome=(event as CustomEvent<{run:BulkRun;results:BulkResult[];complete:boolean}>).detail;
      if(outcome.run.accountId!==accountId||outcome.run.scope!==scope)return;
      if(outcome.run.journalHistory||studentBulkVerificationBlocked(outcome.run)){retainHistory(outcome.run);return;}
      setProgress({completed:outcome.results.filter(row=>row.status==="SUCCEEDED").length,total:outcome.run.total});setError("");setSupersededNotice(outcome.run.batches.some(batch=>batch.state==="superseded"));setFailures(outcome.results.filter(row=>!["SUCCEEDED","SUPERSEDED"].includes(row.status)));setRetry(outcome.complete?null:outcome.run);
      if(outcome.complete){setConfirm(null);setSelected([]);setProgress(null);}
    };
    window.addEventListener("brightpath:student-bulk-state",update);
    return()=>window.removeEventListener("brightpath:student-bulk-state",update);
  },[accountId,scope]);
  function choose(mode:BulkMode){if(unresolved)return;setSupersededNotice(false);setRetry(null);setFailures([]);setTarget(classId);setConfirm(mode);setError("");}
  function submit(){
    if(!confirm||(!target&&["enrol","remove"].includes(confirm)))return;
    void apply(newStudentBulkRun(accountId,scope,confirm,[...selected],target));
  }
  return <div role="group" aria-label={listLabel} className="min-w-0 space-y-3" aria-busy={busy}>
    {showFilter&&<Input aria-label="Filter Student list" placeholder="Filter Students by name or phone" value={query} disabled={unavailable} onChange={e=>{setQuery(e.target.value);setSelected([]);setPage(0);setConfirm(null);}}/>}
    {(selected.length>0||busy)&&<div role="toolbar" aria-label="Selected Student actions" className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 p-3">
      <strong className="w-full text-sm sm:w-auto">{selected.length} selected across this filtered list</strong>
      {modes.map(mode=><Button key={mode} className="min-h-11" size="sm" variant={mode==="permanent"?"destructive":"outline"} disabled={unavailable||unresolved} onClick={()=>choose(mode)}>{labels[mode]}</Button>)}
      <Button className="min-h-11" size="sm" variant="ghost" disabled={unavailable} onClick={()=>setSelected([])}>Clear selection</Button>
    </div>}
    {busy&&progress&&<p role="status" aria-live="polite" className="text-sm font-medium">Processing… Completed {progress.completed} / {progress.total}</p>}
    {supersededNotice&&<p role="status" className="text-sm">Previous pending verification was superseded by a newer completed Permanent Remove. The original outcome remains unconfirmed and saved for diagnosis.</p>}
    {error&&<p role="alert" className="break-words text-sm text-rose-700">{error}</p>}
    {failures.length>0&&<div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm"><p className="font-medium">{progress?.completed??0} confirmed successful · {failures.filter(row=>row.status==="FAILED").length} failed · {failures.filter(row=>row.status==="UNCONFIRMED").length} pending verification. Completed Students will not be submitted again.</p>{unresolved&&<p role="status" className="mt-1">Receipt verification is retrying. No deletion will be submitted by these checks.</p>}<details className="mt-2"><summary className="cursor-pointer focus-visible:outline-2">Show individual reasons</summary><ul className="mt-2 max-h-48 overflow-auto space-y-1">{failures.map(r=><li key={r.studentId}>{studentBulkDisplayName(retry,r.studentId,students)}: {r.status==="UNCONFIRMED"?"Unconfirmed — ":""}{r.reason}</li>)}</ul></details></div>}
    {blocked&&retry&&<p role="status">Verification is blocked. The original outcome remains UNCONFIRMED and requires investigation.</p>}
    {retry&&!busy&&retry.batches.some(batch=>batch.state==='unconfirmed')&&<Button className="min-h-11" variant="outline" onClick={()=>void apply(retry,true)}>Check result</Button>}
    {historicalRuns.filter(run=>run.accountId===accountId&&run.scope===scope&&!historicalRemovalNoticeDismissed(typeof localStorage==='undefined'?undefined:localStorage,run,dismissedNotices)).map(run=>{
      const results=studentBulkRunResults(run),unconfirmed=results.filter(row=>row.status==='UNCONFIRMED').length+Math.max(0,run.total-results.length);
      const reason=run.batches.find(batch=>batch.verificationBlocked)?.verificationBlocked?.reason;
      return <div key={run.batches.map(batch=>batch.operationId).join(':')} role="status" className="relative rounded-xl border border-amber-200 bg-amber-50 p-3 pr-10 text-sm">
        <Button type="button" size="icon" variant="ghost" className="absolute right-2 top-2 size-7 text-lg text-slate-500 hover:bg-amber-100" title="Dismiss notification" aria-label="Dismiss notification" onClick={()=>dismissNotice(run)}><span aria-hidden="true">×</span></Button>
        <p className="font-medium">Historical Permanent Remove · {run.total} Students</p>
        <p>{results.filter(row=>row.status==='SUCCEEDED').length} confirmed successful · {results.filter(row=>row.status==='FAILED').length} failed · {unconfirmed} pending verification</p>
        <p>{unconfirmed?(studentBulkVerificationBlocked(run)?`Verification is paused. The original outcome remains UNCONFIRMED. ${reason??'The original receipt requires investigation.'}`:'Receipt verification is retrying. The original outcome remains UNCONFIRMED; no deletion will be submitted by these checks.'):run.batches.some(batch=>batch.state==='superseded')?'A newer covering receipt superseded verification; the original outcome remains unconfirmed.':'The original result was confirmed by authoritative evidence.'}</p>
        {unconfirmed>0&&<Button className="mt-2 min-h-11" size="sm" variant="outline" disabled={unavailable} onClick={()=>void apply(run,true)}>Check result</Button>}
      </div>;
    })}
    {retry&&!busy&&retry.batches.some(batch=>batch.results.some(row=>row.status==="FAILED")||batch.state==="pending")&&<Button className="min-h-11" variant="outline" onClick={()=>void apply(retryStudentBulk(retry))}>Retry incomplete Students</Button>}
    {layout==="cards"&&visible.length>0&&<label className="flex min-h-11 items-center gap-2 text-sm"><Checkbox disabled={unavailable||unresolved} aria-label="Select Students on this page" checked={visible.every(s=>selected.includes(identity(s)))} onCheckedChange={checked=>setSelected(current=>checked?[...new Set([...current,...visible.map(identity)])]:current.filter(id=>!visible.some(s=>identity(s)===id)))}/>Select this page ({visible.length})</label>}
    {layout==="table"?<div data-sticky-actions className="max-w-full overflow-x-auto rounded-2xl border bg-white shadow-sm" tabIndex={0} aria-label="Students table"><table className="w-full sm:min-w-[850px] text-left text-sm"><thead className="bg-slate-50"><tr><th className="w-12 p-3"><Checkbox disabled={unavailable||unresolved||!visible.length} aria-label="Select Students on this page" checked={visible.length>0&&visible.every(s=>selected.includes(identity(s)))} onCheckedChange={checked=>setSelected(current=>checked?[...new Set([...current,...visible.map(identity)])]:current.filter(id=>!visible.some(s=>identity(s)===id)))}/></th>{["English Name","Chinese / Preferred Name","School","Level / Form","Actions"].map(label=><th key={label} scope="col" className="p-3 font-semibold">{label}</th>)}</tr></thead><tbody>{visible.map(student=><tr key={identity(student)} className="border-t"><td data-row-select className="p-3"><Checkbox disabled={unavailable||unresolved} aria-label={`Select ${student.english_full_name}`} checked={selected.includes(identity(student))} onCheckedChange={checked=>setSelected(current=>checked?[...new Set([...current,identity(student)])]:current.filter(id=>id!==identity(student)))}/></td><th data-row-title scope="row" className="max-w-64 break-words p-3 font-medium">{String(student.english_full_name)}</th>{[student.preferred_name,student.school,student.level].map((value,index)=><td key={index} data-label={["Preferred Name","School","Level / Form"][index]} className="max-w-52 break-words p-3">{String(value??"—")}</td>)}<td className="p-2"><div className="flex flex-wrap items-center gap-1">{onEnrol&&<Button size="sm" disabled={unavailable} onClick={()=>void onEnrol(student.id)}>Enrol</Button>}{single?.(student,unavailable)}</div></td></tr>)}</tbody></table></div>:<div className="space-y-2">{visible.map(student=><article key={identity(student)} className="flex flex-wrap items-center gap-3 rounded-xl border bg-white p-3">
      <Checkbox disabled={unavailable||unresolved} aria-label={`Select ${student.english_full_name}`} checked={selected.includes(identity(student))} onCheckedChange={checked=>setSelected(current=>checked?[...new Set([...current,identity(student)])]:current.filter(id=>id!==identity(student)))}/>
      <div className="min-w-0 flex-1"><p className="break-words font-medium">{String(student.english_full_name)}</p><p className="break-words text-xs text-slate-500">{String(student.level??"—")}{student.classes?` · ${student.classes}`:""}</p></div>
      {onEnrol&&<Button size="sm" disabled={unavailable} onClick={()=>void onEnrol(student.id)}>Enrol</Button>}
      {single&&<div className="flex max-w-full flex-wrap items-center gap-1">{single(student,unavailable)}</div>}
    </article>)}</div>}
    {!visible.length&&<p className="p-3 text-sm text-slate-500">No Students in this list.</p>}
    {filtered.length>25&&<nav aria-label="Student list pages" className="flex flex-wrap items-center justify-between gap-2"><Button className="min-h-11" variant="outline" disabled={unavailable||currentPage===0} onClick={()=>setPage(currentPage-1)}>Previous</Button><span className="text-sm">Page {currentPage+1} / {maxPage+1} · {selected.length} selected across pages</span><Button className="min-h-11" variant="outline" disabled={unavailable||currentPage===maxPage} onClick={()=>setPage(currentPage+1)}>Next</Button></nav>}
    {confirm&&<AlertDialog open onOpenChange={open=>!open&&!busy&&setConfirm(null)}><AlertDialogContent className="max-h-[90vh] overflow-y-auto"><AlertDialogHeader><AlertDialogTitle>{labels[confirm]} {selected.length} Student{selected.length===1?"":"s"}?</AlertDialogTitle><AlertDialogDescription>{confirm==="permanent"?"Enrolments and Attendance are removed; Main Admin recovery lasts 90 days.":confirm==="archive"?"Archive the selected Students and end their active enrolments. Historical Attendance is preserved.":confirm==="remove"?"End active enrolment in this Class only. Student identities, other Classes and historical Attendance are preserved.":"Enrol the selected active Students. Existing enrolments will not be duplicated."}</AlertDialogDescription></AlertDialogHeader>
      {["enrol","remove"].includes(confirm)&&<label className="text-sm">Class<Select value={target} onValueChange={setTarget} disabled={busy||Boolean(classId)}><SelectTrigger className="mt-2 min-h-11"><SelectValue placeholder="Select Class"/></SelectTrigger><SelectContent>{classes.map(c=><SelectItem key={String(c.id)} value={String(c.id)}>{String(c.name)}</SelectItem>)}</SelectContent></Select></label>}
      {busy&&progress&&<p role="status">Processing… Completed {progress.completed} / {progress.total}</p>}
      {failures.length>0&&<p role="alert">{failures.length} Students remain incomplete. Close this dialog to review their reasons.</p>}
      {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
      <AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel><Button className="min-h-11" variant={confirm==="permanent"?"destructive":"default"} disabled={busy||Boolean(retry)||(["enrol","remove"].includes(confirm)&&!target)} onClick={submit}>{busy?"Processing…":labels[confirm]}</Button></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>}
  </div>;
}
