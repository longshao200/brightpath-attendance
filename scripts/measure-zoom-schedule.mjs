// Local synthetic benchmark only: no staging, external database, or live Zoom calls.
// Run from the repository root: node scripts/measure-zoom-schedule.mjs before [base-ref]
// Then: node scripts/measure-zoom-schedule.mjs after
import { appRouteSource } from '../tests/support/app-source.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {WebSocketServer} from 'ws';
import {zoomRepairFixture} from '../tests/support/zoom-repair-runtime.mjs';
import {compile} from '../tests/support/route-runtime.mjs';
import * as permissions from '../lib/zoom-schedule-permissions.mjs';
import * as scheduling from '../lib/zoom-scheduling.mjs';
import * as replacement from '../lib/zoom-replacement-booking.mjs';
import * as occupancy from '../lib/zoom-account-occupancy.mjs';
import * as accounts from '../lib/zoom-provider-accounts.mjs';
import * as projection from '../lib/zoom-schedule-projection.mjs';
import * as lifecycle from '../lib/zoom-class-lifecycle.mjs';
import * as feedback from '../lib/class-lifecycle-feedback.mjs';
const label=process.argv[2]??'after',cleanups=[],samples=[],api=[],errors=[];
try{
 await mkdir('work',{recursive:true});
 const h=await zoomRepairFixture({after:fn=>cleanups.push(fn)}),prepare=h.db.prepare.bind(h.db);
 let reads=[];
 h.db.prepare=sql=>{const statement=prepare(sql);for(const method of ['first','all','run']){const execute=statement[method].bind(statement);statement[method]=async()=>{const start=performance.now();await new Promise(r=>setTimeout(r,40));const qstart=performance.now();try{return await execute();}finally{reads.push({sql:sql.replace(/\s+/g,' ').slice(0,120),start,query_ms:performance.now()-qstart,end:performance.now()});}};}return statement;};
 // Normalize the fake provider's GET contract for fresh restore verification.
 const sdk={...h.zoom,getZoomMeeting:async(...args)=>{const result=await h.zoom.getZoomMeeting(...args),meeting=result.data;return {...result,data:{...meeting,join_url:meeting.join_url??`https://zoom.us/j/${meeting.id}`,start_time:meeting.start_time&&!/(?:Z|[+-]\d\d:\d\d)$/.test(meeting.start_time)?meeting.start_time+'+08:00':meeting.start_time}};}};
 const providerTimes=[];for(const [name,fn] of Object.entries(sdk)){if(typeof fn==='function'&&name!=='ZoomApiError')sdk[name]=async(...args)=>{const start=performance.now();try{return await fn(...args);}finally{providerTimes.push({name,ms:performance.now()-start});}};}
 const restoreSync=compile((await readFile('lib/zoom-class-sync.ts','utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,''),{...h.deps,...sdk,...lifecycle,...feedback},'return {restoreZoomClassOccurrence};');
 const app=compile((await appRouteSource()).replace(/^import .*;\n/gm,'').replace(/^export /gm,''),{...h.deps,...h.auth,...sdk,...feedback,...restoreSync},'return {POST};');
 const source=label==='before'?execFileSync('git',['show',`${process.argv[3]??'c1bee36'}:app/api/zoom-schedule/route.ts`],{encoding:'utf8'}):await readFile('app/api/zoom-schedule/route.ts','utf8');
 const oneOff=compile((await readFile('lib/zoom-one-off-booking.ts','utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,''),{...h.deps,...sdk},'return {createOrVerifyZoomBookingMeeting};');
 const scheduleDeps={...h.deps,...sdk,...h.sync,...oneOff,...permissions,...scheduling,...replacement,...occupancy,...accounts,...projection,requireUser:h.auth.requireUser,env:{}};delete scheduleDeps.addDays;
 const schedule=compile(source.replace(/^import .*;\n/gm,'').replace(/^export /gm,''),scheduleDeps,'return {GET,POST};');
 const entry=`import React from 'react';import{createRoot}from'react-dom/client';import{ZoomSchedule}from'./components/zoom-schedule';window.qaReads=[];window.qaNotices=[];window.qaFrames=[];const base=window.fetch;window.fetch=async(...args)=>{const start=performance.now();const res=await base(...args);const json=res.json.bind(res);res.json=async()=>{const body=await json();window.qaReads.push({url:String(args[0]),method:args[1]?.method??'GET',start,end:performance.now(),status:res.status,body});return body};return res;};const root=document.getElementById('root');new MutationObserver(()=>{const cards=[...document.querySelectorAll('[data-zoom-card]')].map(c=>({text:c.innerText,date:c.parentElement.querySelector('[aria-label]')?.getAttribute('aria-label')}));window.qaFrames.push({at:performance.now(),cards,updating:root.innerText.includes('Updating…')});}).observe(root,{childList:true,subtree:true,characterData:true});createRoot(root).render(<ZoomSchedule currentUser={{id:'qa-admin',role:'MAIN_ADMIN'}} initialContext={null} clearContext={()=>{}} notify={(message,kind)=>window.qaNotices.push({message,kind})}/>);`;
 const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'}});
 const wss=new WebSocketServer({noServer:true});let revision=0,failGet=false,slowWeek=null;
 const publish=()=>{for(const ws of wss.clients)if(ws.readyState===1)ws.send(JSON.stringify({type:'changed',epoch:'qa',revision:++revision,scopes:['zoom'],committedAt:Date.now()}));};
 const server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,`http://127.0.0.1:${server.address().port}`);
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(url.pathname.startsWith('/api/')){
   const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks).toString(),request=new Request(url,{method:req.method,headers:req.headers,...(body?{body}:{})}),start=performance.now();
   if(req.method==='GET'&&url.pathname==='/api/zoom-schedule'){
    if(url.searchParams.get('weekStart')===slowWeek)await new Promise(r=>setTimeout(r,180));
    const response=failGet?Response.json({error:'Synthetic read failed'},{status:500}):await schedule.GET(request);
    const text=await response.text();api.push({method:'GET',week:url.searchParams.get('weekStart'),api_ms:performance.now()-start,status:response.status,body:JSON.parse(text)});res.writeHead(response.status,Object.fromEntries(response.headers));res.end(text);return;
   }
   const response=await (url.pathname==='/api/app'?app.POST(request):schedule.POST(request));const text=await response.text();api.push({method:req.method,action:JSON.parse(body).action,api_ms:performance.now()-start,status:response.status,body:JSON.parse(text)});res.writeHead(response.status,Object.fromEntries(response.headers));res.end(text);if(response.ok&&JSON.parse(body).action!=='meeting_link')publish();return;
  }
  res.setHeader('content-type','text/html');res.end('<html><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(e){errors.push(e.stack);res.statusCode=500;res.end(JSON.stringify({error:e.message}));}});
 server.on('upgrade',(req,socket,head)=>wss.handleUpgrade(req,socket,head,ws=>ws.send(JSON.stringify({type:'ready',epoch:'qa',revision}))));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));cleanups.push(()=>new Promise(r=>server.close(r)));cleanups.push(()=>{for(const ws of wss.clients)ws.terminate();wss.close();});
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium',args:['--no-sandbox']});cleanups.push(()=>browser.close());const context=await browser.newContext();const origin=`http://127.0.0.1:${server.address().port}`;await context.addCookies(h.cookies['qa-admin'].split(';').map(c=>{const [name,...v]=c.trim().split('=');return{name,value:v.join('='),url:origin};}));const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 const settled=async()=>{await page.waitForFunction(()=>window.qaFrames?.some(f=>f.cards.length)&&!document.getElementById('root').innerText.includes('Updating…'));await page.waitForTimeout(100);};
 const capture=async(operation,start)=>{const result=await page.evaluate(({operation,start})=>{const frames=window.qaFrames.filter(f=>f.at>=start),r=window.qaReads.filter(r=>r.start>=start&&r.method==='GET'),last=r.at(-1),frame=frames.find(f=>!f.updating&&(!last||f.at>=last.end));return{operation,visible_ms:frame?.at-start,reads:r.map(r=>({api_ms:r.end-r.start,status:r.status})),render_ms:last&&frame?frame.at-last.end:undefined};},{operation,start});samples.push(result);};
 for(let i=0;i<5;i++){
  await page.goto(origin);await settled();await capture('open',0);
  for(const account of [2,1]){const start=await page.evaluate(()=>performance.now()),count=api.length;await page.getByRole('radio',{name:`Zoom Account ${account}`,exact:true}).click();await page.waitForTimeout(40);assert.equal(api.length,count);const card=await page.locator('[data-zoom-card]').first().innerText();assert.match(card,account===2?/12:00/:/9:00/);await capture(`account ${account}`,start);}
  for(const name of ['Next week','Previous week']){const start=await page.evaluate(()=>performance.now());await page.getByRole('button',{name,exact:true}).click();await page.waitForFunction(start=>window.qaReads.some(r=>r.start>=start&&r.method==='GET'),start,{timeout:5000}).catch(()=>{});await settled();await capture(name,start);}
 }
 // Rapid navigation: first week is slower, final week must stay authoritative.
 const current=(await page.evaluate(()=>window.qaReads.filter(r=>r.method==='GET').at(-1).body.weekStart));slowWeek=h.deps.addDays(current,7);await page.getByRole('button',{name:'Next week',exact:true}).click();await page.waitForTimeout(30);await page.getByRole('radio',{name:'Zoom Account 2',exact:true}).click();await page.getByRole('button',{name:'Next week',exact:true}).click();await page.waitForTimeout(600);const finalWeek=h.deps.addDays(current,14);assert.equal(await page.locator('[data-zoom-card]').count(),api.filter(r=>r.method==='GET'&&r.week===finalWeek).at(-1).body.items.filter(r=>r.provider_account_key==='ZOOM_ACCOUNT_2').length);
 await page.getByRole('button',{name:'Previous week',exact:true}).click();await page.getByRole('button',{name:'Previous week',exact:true}).click();await settled();
 // Confirmed mutations and failures use the real route + fake Zoom provider.
 const mutate=async(operation,path,body)=>{
  const before=await page.evaluate(()=>performance.now()),beforeProvider=h.calls.length,beforeProviderTime=providerTimes.length;
  const response=await page.evaluate(async({path,body})=>{const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return{status:r.status,body:await r.json()};},{path,body});
  await page.waitForTimeout(350);await capture(operation,before);samples.at(-1).mutation_status=response.status;samples.at(-1).provider_calls=h.calls.length-beforeProvider;samples.at(-1).fake_provider_ms=providerTimes.slice(beforeProviderTime).reduce((total,row)=>total+row.ms,0);return response;
 };
 const regularCancelled=await mutate('cancel Regular','/api/app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:'qa-zoom-sibling',lessonDate:h.date,reason:'Synthetic performance verification'});assert.equal(regularCancelled.status,200);assert.equal(await page.locator('[data-zoom-card]').count(),0);
 const restored=await mutate('restore Regular','/api/app',{action:'restore_lesson',classId:'qa-fixed',occurrenceId:'qa-zoom-sibling'});assert.equal(restored.status,200);assert.match(await page.locator('[data-zoom-card]').first().innerText(),/12:00 pm/);
 const classRow=(await h.exec("SELECT * FROM classes WHERE id='qa-fixed'")).results[0];
 const edited=await mutate('edit Class metadata','/api/app',{action:'edit_class',classId:'qa-fixed',name:'QA Edited Zoom',subject:classRow.subject,teacherId:classRow.teacher_id,startDate:classRow.start_date,startTime:classRow.start_time,endTime:classRow.end_time,platformType:'ZOOM',calendarSyncEnabled:false});assert.equal(edited.status,200);assert.match(await page.locator('[data-zoom-card]').first().innerText(),/QA Edited Zoom/);
 const created=await mutate('create','/api/zoom-schedule',{action:'submit',bookingId:'qa-perf-extra',type:'EXTRA',classId:'qa-fixed',teacherId:'qa-ngck',lessonDate:h.date,startTime:'16:00',endTime:'17:00',providerAccountKey:'ZOOM_ACCOUNT_2',calendarSyncEnabled:false});assert.equal(created.status,201);assert.match(await page.locator('[data-zoom-card]').allTextContents().then(a=>a.join(' ')),/4:00 pm/);
 const extra=(await h.exec("SELECT id FROM lesson_instances WHERE type='EXTRA' AND class_id='qa-fixed' ORDER BY created_at DESC")).results[0];
 const cancelled=await mutate('cancel','/api/app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:extra.id,lessonDate:h.date,reason:'Synthetic performance verification'});assert.equal(cancelled.status,200);assert.doesNotMatch(await page.locator('[data-zoom-card]').allTextContents().then(a=>a.join(' ')),/4:00 pm/);
 h.fail(({method})=>method==='POST');const failed=await mutate('failed create','/api/zoom-schedule',{action:'submit',bookingId:'qa-perf-failure',type:'EXTRA',classId:'qa-fixed',teacherId:'qa-ngck',lessonDate:h.date,startTime:'18:00',endTime:'19:00',providerAccountKey:'ZOOM_ACCOUNT_2',calendarSyncEnabled:false});assert.equal(failed.status,502);assert.doesNotMatch(await page.locator('[data-zoom-card]').allTextContents().then(a=>a.join(' ')),/6:00 pm/);h.fail(null);
 failGet=true;await page.getByRole('button',{name:'Next week',exact:true}).click();await page.getByRole('alert').waitFor();assert.match(await page.getByRole('alert').innerText(),/Synthetic read failed/);failGet=false;await page.getByRole('button',{name:'Retry schedule',exact:true}).click();await page.waitForTimeout(350);assert.equal(await page.getByRole('alert').count(),0);
 assert.deepEqual(errors,[]);await writeFile(`work/browser-${label}.json`,JSON.stringify({conditions:'Local Chromium, real React component and SQLite/auth routes; 40ms per DB round trip; fake Zoom only; no live provider or staging',samples,api,reads,providerTimes,assertions:['both account projections','account switches issue zero requests','rapid account/week navigation ignores late old week','confirmed create/edit/cancel/restore appear','failed provider create adds no card','failed GET shows error; retry clears it'],errors},null,2));console.log(JSON.stringify(samples));
}finally{for(const fn of cleanups.reverse())await fn();}
