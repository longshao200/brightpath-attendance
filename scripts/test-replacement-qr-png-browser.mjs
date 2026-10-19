// Synthetic PostgreSQL + real PNG pixels + real student page and HTTP cache.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {replacementTimeline} from '../tests/support/replacement-qr-timeline.mjs';

const entry=`import React from 'react';import{createRoot}from'react-dom/client';import Page from './app/qr/page.tsx';import{renderQrPng}from'./lib/qr-image-export.ts';import jsQR from 'jsqr';window.qa={renderQrPng,jsQR};createRoot(document.getElementById('root')).render(<Page/>);`;
const bundle=await build({stdin:{contents:entry,resolveDir:resolve('.'),loader:'tsx'},bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
let h,apiGets=0,legacyResponse=false;
const server=createServer(async(req,res)=>{
 try {
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(url.pathname==='/api/qr'){
   if(req.method==='GET')apiGets++;
   let raw='';for await(const part of req)raw+=part;
   // Preserve actual route headers: error cache policy is part of this test.
   const response=await h.qrResponse(new Request(url,raw?{method:'POST',headers:{'content-type':'application/json'},body:raw}:{}));
   const headers=Object.fromEntries(response.headers);
   if(legacyResponse){delete headers['cache-control'];legacyResponse=false;}
   res.writeHead(response.status,headers);res.end(await response.text());return;
  }
  res.setHeader('content-type','text/html');res.end('<html><div id="root"></div><script type="module" src="/bundle.js"></script></html>');
 }catch(error){res.statusCode=500;res.end(String(error));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
let browser;
try {
 browser=await chromium.launch({headless:true,...(existsSync('/usr/bin/chromium')?{executablePath:'/usr/bin/chromium'}:{}),args:['--no-sandbox']});
 for(const originalDate of ['2026-10-19','2026-10-27']){
  const cleanup=[];
  try {
   const fixture=await replacementTimeline({after:cb=>cleanup.push(cb)},{originalDate});h=fixture.h;apiGets=0;
   const page=await browser.newPage();await page.goto(origin);
   const row={...fixture.replacement,url:fixture.replacement.url.replace('https://qa.example.test',origin)};
   const scannedUrl=await page.evaluate(async row=>{
    const bytes=await window.qa.renderQrPng(row);const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
    return window.qa.jsQR(pixels.data,canvas.width,canvas.height)?.data;
   },row);
   assert.equal(scannedUrl,row.url);assert.equal(new URL(scannedUrl).searchParams.get('token'),fixture.token);
   h.clock('2026-10-19T18:29:59Z');await page.goto(scannedUrl);await page.getByText('This lesson has not started yet.',{exact:false}).waitFor();
   // Seed the old deployment's cacheable 410, then prove it really is cached.
   legacyResponse=true;
   assert.equal(await page.evaluate(()=>fetch(`/api/qr${location.search}`).then(r=>r.status)),410);
   const initialGets=apiGets;
   h.clock('2026-10-19T18:31:00Z');
   assert.equal(await page.evaluate(()=>fetch(`/api/qr${location.search}`).then(r=>r.status)),410);
   assert.equal(apiGets,initialGets,'The legacy 410 must be served from browser cache');
   await page.reload();
   await page.getByText('Student check-in',{exact:true}).waitFor({timeout:5000});
   assert.ok(apiGets>initialGets,'Rescanning must revalidate the previously unavailable QR');
   const roster=await page.evaluate(()=>fetch(`/api/qr${location.search}`,{cache:'no-store'}).then(r=>r.json()));
   assert.equal(roster.session.lessonDate,'2026-10-20');assert.equal(roster.session.type,'REPLACEMENT');
   const status=await page.evaluate(async({token,selection})=>(await fetch('/api/qr',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,selection})})).status,{token:fixture.token,selection:roster.students[0].selection});assert.equal(status,201);
   h.clock('2026-10-19T18:36:00Z');assert.deepEqual(await h.auto(),{finalized:1});
   const session=(await h.exec('SELECT * FROM attendance_sessions')).results[0];assert.equal(session.lesson_instance_id,'replacement');assert.equal(session.status,'CLOSED');
   await page.close();console.log(`PASS: PNG scan before start, rescan at 02:31, Replacement attendance/timer/finalize; source ${originalDate}`);
  }finally{for(const cb of cleanup)await cb();}
 }
}finally{await browser?.close();await new Promise(r=>server.close(r));}
