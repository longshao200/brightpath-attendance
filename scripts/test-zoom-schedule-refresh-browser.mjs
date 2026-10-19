// Isolated real React/Radix + route fixtures. No staging or provider traffic.
// --root=/absolute/worktree permits a source-baseline replay with this harness.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {WebSocketServer} from 'ws';
const root=resolve(process.argv.find(a=>a.startsWith('--root='))?.slice(7)??'.');
const {zoomRepairFixture}=await import(pathToFileURL(`${root}/tests/support/zoom-repair-runtime.mjs`));
const cleanup=[],t={after:fn=>cleanup.push(fn)},errors=[],results=[];
try {
 const h=await zoomRepairFixture(t,false,true),requests=[];
 const entry=`import React from 'react';import{createRoot}from'react-dom/client';import{ZoomSchedule}from'./components/zoom-schedule.tsx';const role=new URLSearchParams(location.search).get('role');createRoot(document.getElementById('root')).render(<ZoomSchedule currentUser={{id:role,role:role==='qa-admin'?'MAIN_ADMIN':'TEACHER',teacherId:'qa-ngck',zoomSchedulingEnabled:true}} initialContext={null} clearContext={()=>{}} notify={()=>{}}/>);`;
 const home=process.argv.includes('--home');
 const homeEntry=`import React from 'react';import{createRoot}from'react-dom/client';import Home from './app/page.tsx';createRoot(document.getElementById('root')).render(<Home/>);`;
 const bundle=await build({stdin:{contents:home?homeEntry:entry,resolveDir:root,loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixture-assets',setup(b){b.onResolve({filter:/\?url$/},a=>({path:a.path,namespace:'fixture-url'}));b.onLoad({filter:/.*/,namespace:'fixture-url'},()=>({contents:'export default "/unused-local-worker.js";',loader:'js'}));}}]});
 const server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,`http://${req.headers.host}`);
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(url.pathname==='/api/google-calendar'){res.setHeader('content-type','application/json');res.end('{"connected":false}');return;}
  if(url.pathname.startsWith('/api/')){
   const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks).toString();
   const sample={role:req.headers.cookie?.includes(h.cookies['qa-admin'])?'qa-admin':'ngck',method:req.method,path:url.pathname,action:body?JSON.parse(body).action:null,start:performance.now(),aborted:false};requests.push(sample);
   res.on('close',()=>{if(!res.writableEnded)sample.aborted=true;});
   // Controlled latency reproduces passive triggers overlapping a valid read.
   if(req.method==='GET')await new Promise(r=>setTimeout(r,800));
   const r=new Request(url,{method:req.method,headers:req.headers,...(body?{body}:{})});
   const response=await (url.pathname==='/api/app'?h.app:h.schedule)[req.method](r);
   sample.ms=Math.round(performance.now()-sample.start);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());return;
  }
  res.setHeader('content-type','text/html');res.end('<!doctype html><html><head><style>body{font-family:Arial}[data-slot="sheet-content"],[data-slot="alert-dialog-content"]{position:fixed;background:white;inset:30px;overflow:auto;z-index:60}[data-slot="sheet-overlay"],[data-slot="alert-dialog-overlay"]{position:fixed;inset:0;z-index:50}button{margin:4px}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}</style></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(e){errors.push(e.message);res.statusCode=500;res.end('{}');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin=`http://127.0.0.1:${server.address().port}`,wss=new WebSocketServer({server});t.after(()=>{for(const ws of wss.clients)ws.terminate();wss.close();});
 wss.on('connection',ws=>setTimeout(()=>{if(ws.readyState===1)ws.send(JSON.stringify({type:'ready',epoch:'qa',revision:0}));},100));
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium'});t.after(()=>browser.close());
 for(const role of ['qa-admin','ngck']){
  const ctx=await browser.newContext({viewport:{width:1500,height:1000}});t.after(()=>ctx.close());
  await ctx.addCookies([{name:'brightpath_session',value:h.cookies[role].split('=')[1],url:origin}]);
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await ctx.newPage(),warnings=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.text().includes('Blocked aria-hidden'))warnings.push(m.text());});
  let offset=requests.length;await page.goto(`${origin}/?role=${role}`);
  if(home){await page.getByRole('button',{name:'Zoom Schedule',exact:true}).first().waitFor();await page.waitForTimeout(1100);offset=requests.length;await page.getByRole('button',{name:'Zoom Schedule',exact:true}).first().click();}
  const start=performance.now();
  for(let n=0;n<6;n++){await page.waitForTimeout(100);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));}
  await page.locator('[data-zoom-card="true"]').first().waitFor();
  const openMs=Math.round(performance.now()-start);await page.waitForTimeout(900);
  const initial=requests.slice(offset).filter(r=>r.method==='GET'&&r.path==='/api/zoom-schedule');
  const appReads=requests.slice(offset).filter(r=>r.method==='GET'&&r.path==='/api/app');
  const cards=page.locator('[data-zoom-card="true"]');const card=cards.filter({hasText:'QA Zoom'}).last();
  await card.click({force:true});await page.getByRole('heading',{name:'Zoom lesson details'}).waitFor();
  await page.waitForTimeout(300);
  const focusInSheet=await page.evaluate(()=>Boolean(document.activeElement?.closest('[data-slot="sheet-content"]')));
  for(let n=0;n<3;n++){await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForTimeout(1000);}
  const links=requests.slice(offset).filter(r=>r.action==='meeting_link').length;
  const cancel=page.getByRole('button',{name:'Cancel Lesson',exact:true});
  await cancel.click();await page.getByRole('alertdialog').waitFor();
  const focusInConfirm=await page.evaluate(()=>Boolean(document.activeElement?.closest('[role="alertdialog"]')));
  await page.getByRole('button',{name:'Back',exact:true}).click();await page.waitForTimeout(150);
  const backFocus=await cancel.evaluate(e=>e===document.activeElement);
  await page.keyboard.press('Escape');await page.waitForTimeout(150);
  const returnFocus=await card.evaluate(e=>e===document.activeElement);
  await card.click({force:true});await page.waitForTimeout(400);
  const reopenLinks=requests.slice(offset).filter(r=>r.action==='meeting_link').length;
  const result={role,home,open_ms:openMs,app_gets:appReads.length,app_aborts:appReads.filter(r=>r.aborted).length,initial_gets:initial.length,initial_aborts:initial.filter(r=>r.aborted).length,links_during_three_refreshes:links,links_after_reopen:reopenLinks,focusInSheet,focusInConfirm,backFocus,returnFocus,aria_hidden_warnings:warnings.length,compatMode:await page.evaluate(()=>document.compatMode)};results.push(result);
  assert.equal(links,1,'unchanged slot must keep the verified link');assert.equal(reopenLinks,2,'reopen must reverify');assert.equal(focusInSheet,true);assert.equal(focusInConfirm,true);
  if(!process.argv.includes('--baseline')){assert.equal(initial.length,1);assert.equal(backFocus,true);assert.equal(returnFocus,true);assert.equal(warnings.length,0);}
  await ctx.close();
 }
 assert.deepEqual(errors,[]);console.log(JSON.stringify({fixture:'800ms GET latency, six 100ms focus triggers plus WebSocket ready; real local routes; no external traffic',root,results},null,2));
}finally{for(const fn of cleanup.reverse())await fn();}
