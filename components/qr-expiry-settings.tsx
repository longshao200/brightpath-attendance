"use client";
import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
export function QrExpirySettings(){
  const [minutes,setMinutes]=useState(15);const [loading,setLoading]=useState(true);const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');
  useEffect(()=>{let stopped=false;void fetch('/api/qr-settings',{cache:'no-store'}).then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error);if(!stopped)setMinutes(body.minutes);}).catch(error=>{if(!stopped)setMessage(error.message);}).finally(()=>{if(!stopped)setLoading(false);});return()=>{stopped=true;};},[]);
  async function save(){setBusy(true);setMessage('');try{const response=await fetch('/api/qr-settings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({minutes})});const body=await response.json();if(!response.ok)throw new Error(body.error);setMessage('QR expiry saved. Active countdowns keep their existing expiry.');}catch(error){setMessage(error instanceof Error?error.message:'Unable to save QR expiry.');}finally{setBusy(false);}}
  return (
    <section aria-labelledby="qr-expiry-heading" className="flex h-full min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <header><h2 id="qr-expiry-heading" className="text-lg font-semibold text-slate-900">QR Expiry</h2></header>
      <div className="flex-1 py-6">
        <div className="space-y-2">
          <label className="block text-sm font-medium text-slate-600" htmlFor="qr-expiry-minutes">QR validity</label>
          <select id="qr-expiry-minutes" value={minutes} disabled={loading||busy} onChange={event=>setMinutes(Number(event.target.value))} className="w-full rounded-lg border border-slate-200 bg-white p-2.5 text-sm disabled:opacity-50">
            {[5,10,15,20,30].map(value=><option key={value} value={value}>{value} minutes</option>)}
          </select>
        </div>
        {message&&<p role="status" className="mt-3 text-sm text-slate-600">{message}</p>}
      </div>
      <footer className="border-t border-slate-100 pt-4"><Button disabled={loading||busy} onClick={()=>void save()}>{busy?'Saving…':'Save QR Expiry'}</Button></footer>
    </section>
  );
}
