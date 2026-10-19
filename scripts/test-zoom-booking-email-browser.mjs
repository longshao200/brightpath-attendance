// Email deep-link / actual login / permission regression. Local fixtures only.
// Optional --root=/absolute/worktree selects another installed source checkout.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from '../tests/support/route-runtime.mjs';
import {strip} from '../tests/support/cross-account-runtime.mjs';
import * as security from '../lib/password-security.mjs';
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
 const homeEntry=`import React from 'react';import{createRoot}from'react-dom/client';import Home from './app/page.tsx';createRoot(document.getElementById('root')).render(<Home/>);`;
 const bundle=await build({stdin:{contents:homeEntry,resolveDir:root,loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixture-assets',setup(b){b.onResolve({filter:/\?url$/},a=>({path:a.path,namespace:'fixture-url'}));b.onLoad({filter:/.*/,namespace:'fixture-url'},()=>({contents:'export default "/unused-local-worker.js";',loader:'js'}));}}]});
 const auth=compile(strip(await readFile(`${root}/lib/server-auth.ts`,'utf8')),{env:{},getDatabase:()=>h.db,...security},'return {ensureInitialAdmin,getDb,normalizeUsername,verifyPassword,createSession,getUser};');
 const login=compile(strip(await readFile(`${root}/app/api/auth/login/route.ts`,'utf8')),auth,'return POST;');
 const secured=await security.hashPassword('qa-browser-password');
 await h.exec("UPDATE accounts SET password_hash=?,password_salt=? WHERE id='qa-admin'",[secured.hash,secured.salt]);
 const bookingId=crypto.randomUUID(),date=h.deps.addDays(h.date,28);
 assert.equal((await h.call('ngck','zoom-schedule',{action:'submit',bookingId,classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',lessonDate:date,startTime:'20:00',endTime:'21:00',providerAccountKey:'ZOOM_ACCOUNT_2',calendarSyncEnabled:false})).status,201);
 const server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,`http://${req.headers.host}`);
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(url.pathname==='/api/google-calendar'){res.setHeader('content-type','application/json');res.end('{"connected":false}');return;}
  if(url.pathname.startsWith('/api/')){
   const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks).toString();
   const sample={role:req.headers.cookie?.includes(h.cookies['qa-admin'])?'qa-admin':'ngck',method:req.method,path:url.pathname,weekStart:url.searchParams.get('weekStart'),action:body?JSON.parse(body).action:null,start:performance.now(),aborted:false};requests.push(sample);
   res.on('close',()=>{if(!res.writableEnded)sample.aborted=true;});
   const r=new Request(url,{method:req.method,headers:req.headers,...(body?{body}:{})});
   const response=url.pathname==='/api/auth/login'?await login(r):url.pathname==='/api/auth/me'?Response.json({user:await auth.getUser(r)}):await (url.pathname==='/api/app'?h.app:h.schedule)[req.method](r);
   sample.ms=Math.round(performance.now()-sample.start);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());return;
  }
  res.setHeader('content-type','text/html');res.end('<!doctype html><html><head><style>body{font-family:Arial}[data-slot="sheet-content"],[data-slot="alert-dialog-content"]{position:fixed;background:white;inset:30px;overflow:auto;z-index:60}[data-slot="sheet-overlay"],[data-slot="alert-dialog-overlay"]{position:fixed;inset:0;z-index:50}button{margin:4px}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}</style></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(e){errors.push(e.message);res.statusCode=500;res.end('{}');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin=`http://127.0.0.1:${server.address().port}`,wss=new WebSocketServer({server});t.after(()=>{for(const ws of wss.clients)ws.terminate();wss.close();});
 wss.on('connection',ws=>setTimeout(()=>{if(ws.readyState===1)ws.send(JSON.stringify({type:'ready',epoch:'qa',revision:0}));},100));
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium'});t.after(()=>browser.close());
 const link=`${origin}/?zoomBooking=${bookingId}&zoomDate=${date}`;
 for(const mode of ['login-required','signed-in-admin','teacher']){
  const ctx=await browser.newContext({viewport:{width:1500,height:1000}});t.after(()=>ctx.close());
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  if(mode!=='login-required')await ctx.addCookies([{name:'brightpath_session',value:h.cookies[mode==='teacher'?'ngck':'qa-admin'].split('=')[1],url:origin}]);
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(link);
  if(mode==='login-required'){
   await page.getByRole('button',{name:'Sign In',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Approve booking',exact:true}).count(),0);
   await page.getByLabel('Username',{exact:true}).fill('qa-admin');await page.getByLabel('Password',{exact:true}).fill('qa-browser-password');await page.getByRole('button',{name:'Sign In',exact:true}).click();
  }
  if(mode==='teacher'){
   await page.getByRole('button',{name:'Zoom Schedule',exact:true}).first().waitFor();await page.waitForTimeout(1200);
   assert.equal(await page.getByRole('heading',{name:'Zoom lesson details'}).count(),0);assert.equal(await page.getByRole('button',{name:'Approve booking',exact:true}).count(),0);
   const response=await page.evaluate(async bookingId=>(await fetch('/api/zoom-schedule',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'approve',bookingId})})).status,bookingId);assert.equal(response,403);
  }else{
   await page.getByRole('heading',{name:'Zoom lesson details'}).waitFor();await page.getByRole('button',{name:'Approve booking',exact:true}).waitFor();
   const row=(await h.exec('SELECT status FROM zoom_booking_requests WHERE id=?',[bookingId])).results[0];assert.equal(row.status,'PENDING','opening an email must never approve');
   const dates=requests.filter(r=>r.path==='/api/zoom-schedule'&&r.method==='GET');assert.ok(dates.length);assert.ok(dates.every(r=>r.weekStart<=date&&date<=new Date(Date.parse(r.weekStart+'T00:00:00Z')+6*86400000).toISOString().slice(0,10)),'link opens the request week');
   const sheet=page.locator('[data-slot="sheet-content"]');assert.ok((await sheet.innerText()).includes('PENDING'));assert.ok((await sheet.innerText()).includes('Zoom Account 2'));
   await page.keyboard.press('Escape');await page.waitForTimeout(1000);assert.equal(await page.getByRole('heading',{name:'Zoom lesson details'}).count(),0,'refresh cannot reopen an already reviewed link');
  }
  results.push({mode,passed:true});await ctx.close();
 }
 const row=(await h.exec('SELECT status FROM zoom_booking_requests WHERE id=?',[bookingId])).results[0];assert.equal(row.status,'PENDING');assert.equal(h.calls.length,0,'review links perform no Zoom operations');
 assert.deepEqual(errors,[]);console.log(JSON.stringify({fixture:'real Home/login/schedule handlers, isolated users, future-week request; no external traffic',root,results},null,2));
}finally{for(const fn of cleanup.reverse())await fn();}
