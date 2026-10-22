"use client";
import {useRef,useState} from 'react';
import {FileText,FileSpreadsheet,FileImage,LoaderCircle} from 'lucide-react';
export function ExportFileButton({format='pdf',target,onExport,disabled=false,loading=false,showLabel=false,label:customLabel}:{format?:'pdf'|'excel'|'png';target?:string;onExport:()=>Promise<void>;disabled?:boolean;loading?:boolean;showLabel?:boolean;label?:string}) {
  const lock=useRef(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const label=customLabel??`Export ${format==='pdf'?'PDF':format==='png'?'PNG':'Excel'}${target?` · ${target}`:''}`;
  async function run(){if(lock.current||disabled||loading)return;lock.current=true;setBusy(true);setError('');try{await onExport();}catch(error){setError(error instanceof Error?error.message:'Export failed. Please retry.');}finally{lock.current=false;setBusy(false);}}
  const Icon=busy||loading?LoaderCircle:format==='pdf'?FileText:format==='png'?FileImage:FileSpreadsheet;
  return <div className="relative shrink-0"><button type="button" title={label} aria-label={label} aria-busy={busy||loading} disabled={disabled||busy||loading} onClick={()=>void run()} className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white ${showLabel?'px-3':''} hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 disabled:cursor-wait disabled:opacity-50 ${format==='pdf'?'text-red-600':format==='png'?'text-sky-700':'text-green-700'}`}><Icon aria-hidden className={`size-6 ${busy||loading?'animate-spin':''}`}/>{showLabel?<span className="text-sm font-medium">{format==='pdf'?'PDF':format==='png'?'PNG':'Excel'}</span>:<span className="sr-only">{label}</span>}</button>{error&&<div role="alert" className="absolute right-0 z-30 mt-1 w-64 rounded-lg border border-red-200 bg-white p-3 text-xs text-red-700 shadow-lg">{error}</div>}</div>;
}
export async function downloadReport(url:string,format:'pdf'|'excel') {
  const response=await fetch(url);
  if(!response.ok){const problem=await response.json().catch(()=>({}));throw new Error(String(problem.error??`Export failed (${response.status}). Please retry.`));}
  const blob=await response.blob(),expected=format==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if(blob.type!==expected||!blob.size)throw new Error('The report service returned an invalid or empty file.');
  const objectUrl=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=objectUrl;link.download=response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1]??`brightpath-report.${format==='pdf'?'pdf':'xlsx'}`;
  document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
}
