"use client";
import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
const durations=[0,5,10,15,20,30];
export function QrExpirySettings(){
  const [minutes,setMinutes]=useState(0);const [saved,setSaved]=useState<number|null>(null);
  const [loading,setLoading]=useState(true);const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');
  const dirty=saved!==null&&minutes!==saved;
  useEffect(()=>{let stopped=false;void fetch('/api/qr-settings',{cache:'no-store'}).then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error||'Unable to load QR expiry.');if(!durations.includes(body.minutes))throw new Error('Unable to load QR expiry.');if(!stopped){setMinutes(body.minutes);setSaved(body.minutes);}}).catch(error=>{if(!stopped)setMessage(error instanceof Error?error.message:'Unable to load QR expiry.');}).finally(()=>{if(!stopped)setLoading(false);});return()=>{stopped=true;};},[]);
  async function save(){
    if(!dirty||loading||busy)return;
    setBusy(true);setMessage('');
    try{const response=await fetch('/api/qr-settings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({minutes})});const body=await response.json();if(!response.ok)throw new Error(body.error||'Unable to save QR expiry.');if(!durations.includes(body.minutes))throw new Error('Unable to confirm saved QR expiry.');setMinutes(body.minutes);setSaved(body.minutes);setMessage('Saved successfully');}
    catch(error){setMessage(error instanceof Error?error.message:'Unable to save QR expiry.');}finally{setBusy(false);}
  }
  return (
    <section aria-labelledby="qr-expiry-heading" className="flex h-full min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <header><h2 id="qr-expiry-heading" className="text-lg font-semibold text-slate-900">QR Expiry</h2></header>
      <div className="mt-3 space-y-2">
        <label className="block text-sm font-medium text-slate-600" htmlFor="qr-expiry-minutes">QR validity</label>
        <select id="qr-expiry-minutes" value={minutes} disabled={loading||busy||saved===null} onChange={event=>{setMinutes(Number(event.target.value));setMessage('');}} className="w-full rounded-lg border border-slate-200 bg-white p-2.5 text-sm disabled:opacity-50">
          {durations.map(value=><option key={value} value={value}>{value===0?'No Limit':`${value} minutes`}</option>)}
        </select>
        <p className="text-xs text-slate-500">No Limit follows the lesson start through end +15 minutes. Active countdowns keep their existing expiry.</p>
        <div role="status" aria-live="polite" className="text-sm text-slate-600">{loading?'Loading…':dirty?'Unsaved changes':null}{message&&<p>{message}</p>}</div>
      </div>
      <footer className="mt-auto border-t border-slate-100 pt-4"><Button disabled={loading||busy||!dirty} onClick={()=>void save()}>{busy?'Saving…':'Save QR Expiry'}</Button></footer>
    </section>
  );
}
