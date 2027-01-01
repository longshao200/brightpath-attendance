"use client";
import {useEffect,useRef,useState,type MouseEvent} from 'react';
import {ArrowLeft,ChevronLeft,ChevronRight,Download,QrCode} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {AlertDialog,AlertDialogCancel,AlertDialogContent,AlertDialogDescription,AlertDialogFooter,AlertDialogHeader,AlertDialogTitle} from '@/components/ui/alert-dialog';
import {currentMalaysiaDate} from '@/lib/regular-lesson-dates.mjs';
import {QR_PAGE_SIZE,qrSelectionPreset,type QrDownloadOccurrence} from '@/lib/qr-download-selection';
import {buildQrDownload,type QrImageLesson} from '@/lib/qr-image-export';

// Inside the app, Class Detail stays loaded underneath: onBack and onContinue return to it
// without reopening the website. Opened by its own address, the links below load the app.
type QrDownloadViewProps={classId?:string;onBack?:()=>void;onContinue?:(lessonId:string)=>Promise<void>;onChanging?:()=>void;onChanged?:()=>void};
const plainClick=(event:MouseEvent)=>event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey;
export default function QrDownloadView({classId:openClassId,onBack,onContinue,onChanging,onChanged}:QrDownloadViewProps={}){
  const [classId,setClassId]=useState('');const [className,setClassName]=useState('Class');
  const [rows,setRows]=useState<QrDownloadOccurrence[]>([]);const [selected,setSelected]=useState<Set<string>>(new Set());
  const [startTarget,setStartTarget]=useState<QrDownloadOccurrence|null>(null);
  const [page,setPage]=useState(1);const [loading,setLoading]=useState(true);const [busy,setBusy]=useState(false);const [error,setError]=useState('');const lock=useRef(false);
  const [opening,setOpening]=useState('');
  useEffect(()=>{const controller=new AbortController();const id=openClassId??new URLSearchParams(window.location.search).get('classId')??'';
    queueMicrotask(()=>{if(!controller.signal.aborted)setClassId(id);});
    void fetch(`/api/qr-download?classId=${encodeURIComponent(id)}`,{signal:controller.signal,cache:'no-store'}).then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error);setClassId(id);setClassName(String(body.class.name));setRows(body.occurrences);}).catch(err=>{if(!controller.signal.aborted)setError(err.message??'Unable to load lessons.');}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();},[openClassId]);
  const totalPages=Math.max(1,Math.ceil(rows.length/QR_PAGE_SIZE));const visible=rows.slice((page-1)*QR_PAGE_SIZE,page*QR_PAGE_SIZE);
  function add(ids:string[]){setSelected(current=>new Set([...current,...ids]));}
  function toggle(id:string){setSelected(current=>{const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);return next;});}
  async function download(occurrenceId?:string){
    const ids=occurrenceId?[occurrenceId]:[...selected];
    if(lock.current||!ids.length)return;lock.current=true;setBusy(true);setError('');
    try{
      const response=await fetch('/api/qr-download',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({classId,occurrenceIds:ids})});
      const body=await response.json();if(!response.ok){const failures=(body.rejected??[]).map((failure:{id:string;label:string;error:string})=>{const row=rows.find(row=>row.id===failure.id);return `${failure.label}: ${row?`${row.lesson_date} ${row.start_time}–${row.end_time} (${row.type})`:'Selected lesson'}: ${failure.error}`;});throw new Error([body.error,...failures].join('\n'));}
      const file=await buildQrDownload(body.exports as QrImageLesson[]);
      const url=URL.createObjectURL(new Blob([new Uint8Array(file.bytes)],{type:file.type}));const link=document.createElement('a');link.href=url;link.download=file.filename;document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
    }catch(err){setError(err instanceof Error?err.message:'Unable to download QR images.');}
    finally{lock.current=false;setBusy(false);}
  }
  async function startQr(row:QrDownloadOccurrence){
    if(lock.current)return;
    if(row.lesson_date>currentMalaysiaDate()&&startTarget?.id!==row.id){setError('');setStartTarget(row);return;}
    lock.current=true;setBusy(true);setError('');onChanging?.();
    try{
      const response=await fetch('/api/qr-download',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'start',classId,occurrenceIds:[row.id]})});
      const body=await response.json();if(!response.ok)throw new Error(body.error??'Unable to start QR.');
      setRows(current=>current.map(item=>item.id===row.id?{...item,status:'OPEN',sessionId:body.sessionId}:item));setStartTarget(null);
    }catch(err){setError(err instanceof Error?err.message:'Unable to start QR.');}
    finally{lock.current=false;setBusy(false);onChanged?.();}
  }
  async function continueAttendance(lessonId:string){
    if(lock.current||!onContinue)return;lock.current=true;setBusy(true);setOpening(lessonId);setError('');
    try{await onContinue(lessonId);}
    catch(err){setError(err instanceof Error?err.message:'Unable to open Live Attendance.');}
    finally{lock.current=false;setBusy(false);setOpening('');}
  }
  // Reset QR replaces the QR and restarts the round; the old QR is permanently invalid.
  async function resetQr(row:QrDownloadOccurrence){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');onChanging?.();
    try {
      const response=await fetch('/api/app',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'reset_qr',occurrenceId:row.id,sessionId:row.sessionId})});
      const body=await response.json();if(!response.ok)throw new Error(body.error??'Unable to reset QR.');
      setRows(current=>current.map(item=>item.id===row.id?{...item,status:'UPCOMING',sessionId:undefined,qrDeactivated:false,hasPreviousRound:true}:item));
      const refreshed=await fetch(`/api/qr-download?classId=${encodeURIComponent(classId)}`,{cache:'no-store'});
      if(!refreshed.ok)throw new Error('QR reset. Unable to refresh lessons.');
      setRows((await refreshed.json()).occurrences);
    }catch(err){setError(err instanceof Error?err.message:'Unable to reset QR.');}
    finally{lock.current=false;setBusy(false);onChanged?.();}
  }
  // Deactivate / Activate QR pause and resume the same QR: no new token, same expiry, Attendance untouched.
  async function setQrPaused(row:QrDownloadOccurrence,pause:boolean){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');onChanging?.();
    try {
      const response=await fetch('/api/app',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:pause?'deactivate_qr':'activate_qr',occurrenceId:row.id,sessionId:row.sessionId})});
      const body=await response.json();if(!response.ok)throw new Error(body.error??(pause?'Unable to deactivate QR.':'Unable to activate QR.'));
      setRows(current=>current.map(item=>item.id===row.id?{...item,qrDeactivated:pause}:item));
    }catch(err){setError(err instanceof Error?err.message:pause?'Unable to deactivate QR.':'Unable to activate QR.');}
    finally{lock.current=false;setBusy(false);onChanged?.();}
  }
  return <main className="min-h-screen bg-slate-50 px-4 py-6 sm:px-8"><div className="mx-auto max-w-5xl">
    <a className="mb-6 inline-flex items-center gap-2 text-sm font-medium text-sky-800" href={`/?qrClass=${encodeURIComponent(classId)}`} onClick={event=>{if(onBack&&plainClick(event)){event.preventDefault();onBack();}}}><ArrowLeft className="size-4"/>Back to Class Detail</a>
    <header className="mb-6 flex flex-wrap items-center justify-between gap-4"><div><h1 className="flex items-center gap-2 text-2xl font-semibold text-slate-900"><QrCode/>Download QR</h1><p className="mt-1 text-slate-600">{className} · Choose individual lessons for PNG images.</p></div><Button disabled={loading||busy||selected.size===0} onClick={()=>void download()}><Download/>{busy?'Preparing images…':`Download Selected QR (${selected.size})`}</Button></header>
    {error&&!startTarget&&<p role="alert" className="mb-4 whitespace-pre-line rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="mb-4 flex flex-wrap gap-2">{([['week','This Week'],['month','This Month']] as const).map(([preset,label])=><Button key={preset} variant="outline" disabled={loading||busy} onClick={()=>add(qrSelectionPreset(rows,preset))}>{label}</Button>)}
      <Button variant="outline" disabled={loading||busy} onClick={()=>add(visible.map(row=>row.id))}>Select This Page</Button><Button variant="outline" disabled={loading||busy} onClick={()=>add(rows.map(row=>row.id))}>Select All Results</Button><Button variant="ghost" disabled={busy} onClick={()=>setSelected(new Set())}>Clear Selection</Button></div>
      <p className="mb-4 text-sm text-slate-500">{selected.size} selected · Week and month buttons add selections. You can add or remove any lesson.</p>
      {loading?<p role="status">Loading lessons…</p>:!rows.length?<p className="py-8 text-center text-slate-500">No lessons are currently available for QR download.</p>:<div className="space-y-3">{visible.map(row=><div key={row.id} className={`flex flex-wrap cursor-pointer items-start gap-4 rounded-xl border p-4 ${selected.has(row.id)?'border-sky-300 bg-sky-50':'border-slate-200'}`}><label className="flex min-w-0 flex-1 cursor-pointer items-start gap-4"><input type="checkbox" className="mt-1 size-5 shrink-0 accent-sky-700" checked={selected.has(row.id)} disabled={busy} onChange={()=>toggle(row.id)} aria-label={`Select ${row.lesson_date} ${row.start_time} ${row.type}`}/><div className="min-w-0 flex-1"><p className="font-semibold text-slate-900">{new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'long',year:'numeric'}).format(new Date(`${row.lesson_date}T12:00:00+08:00`))}</p><p className="mt-1 text-sm text-slate-600">{row.start_time.slice(0,5)} – {row.end_time.slice(0,5)}</p><div className="mt-2 flex flex-wrap gap-2 text-xs"><span className="rounded-lg bg-slate-100 px-2 py-1 capitalize">{row.type.toLowerCase()}</span>{row.teacher_name&&<span className="px-2 py-1 text-slate-600">{row.teacher_name}</span>}<span className="px-2 py-1 text-slate-500">{row.status==='OPEN'?'Attendance open':'Not Started'}</span>{row.qrDeactivated&&<span className="rounded-lg bg-amber-100 px-2 py-1 text-amber-900">QR deactivated</span>}</div>{row.status==='OPEN'&&row.hasPreviousRound&&<p role="status" className="mt-2 text-sm font-medium text-sky-800">QR restarted. Please download a new QR code.</p>}</div></label><div className="flex flex-wrap items-center gap-2">{row.status==='OPEN'&&row.hasPreviousRound&&<Button size="sm" disabled={busy||row.qrDeactivated} onClick={()=>void download(row.id)}><Download/>Download New QR</Button>}{row.canStart&&<Button size="sm" variant="outline" disabled={busy||row.status==='OPEN'} onClick={()=>void startQr(row)}><QrCode/>{row.status==='OPEN'?'QR Started':'Start QR'}</Button>}{row.qrDeactivated&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void setQrPaused(row,false)}>Activate QR</Button>}{!row.qrDeactivated&&row.status==='OPEN'&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void setQrPaused(row,true)}>Deactivate QR</Button>}{row.status==='OPEN'&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void resetQr(row)}>Reset QR</Button>}{row.status==='OPEN'&&<Button size="sm" variant="ghost" asChild><a href={`/?qrLesson=${encodeURIComponent(row.id)}`} aria-disabled={onContinue&&busy||undefined} onClick={event=>{if(onContinue&&plainClick(event)){event.preventDefault();void continueAttendance(row.id);}}}>{opening===row.id?'Opening…':'Continue Attendance'}</a></Button>}</div></div>)}</div>}
      <nav aria-label="Lesson pages" className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t pt-4"><p className="text-sm text-slate-500">Page {page} of {totalPages} · {rows.length} results</p><div className="flex gap-2"><Button variant="outline" disabled={page===1||busy} onClick={()=>setPage(page=>page-1)}><ChevronLeft/>Previous</Button><Button variant="outline" disabled={page===totalPages||busy} onClick={()=>setPage(page=>page+1)}>Next<ChevronRight/></Button></div></nav>
    </section>
    <AlertDialog open={Boolean(startTarget)} onOpenChange={open=>{if(!open&&!lock.current){setStartTarget(null);setError('');}}}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Start future lesson QR?</AlertDialogTitle>
          <AlertDialogDescription>Confirm to activate QR attendance for this lesson now.</AlertDialogDescription>
        </AlertDialogHeader>
        {startTarget&&<div className="rounded-xl bg-slate-50 p-4 text-sm text-slate-700"><p className="font-semibold">{new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'long',year:'numeric'}).format(new Date(`${startTarget.lesson_date}T12:00:00+08:00`))}</p><p>{startTarget.start_time.slice(0,5)} – {startTarget.end_time.slice(0,5)}</p><p className="capitalize">{startTarget.type.toLowerCase()}</p></div>}
        {error&&<p role="alert" className="text-sm text-rose-800">{error}</p>}
        <AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel><Button disabled={busy} onClick={()=>startTarget&&void startQr(startTarget)}><QrCode/>{busy?'Starting…':'Confirm & Start QR'}</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </div></main>;
}
