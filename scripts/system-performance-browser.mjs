// Local real-component browser audit; imported only by measure-system-performance.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import {chromium} from 'playwright';
import {WebSocketServer} from 'ws';
import {compile} from '../tests/support/route-runtime.mjs';
import {strip} from '../tests/support/cross-account-runtime.mjs';

export async function systemBrowserAudit({h,z,source,zget,zrequest,cleanups,phase}){
 await h.exec("UPDATE teachers SET zoom_scheduling_enabled=1 WHERE id IN ('qa-junwei','qa-ngck')");
 const css=(await postcss([tailwind()]).process(await readFile('app/globals.css','utf8'),{from:'app/globals.css'})).css;
 const entry=`import React from 'react';import{createRoot}from'react-dom/client';import Home from'./app/page.tsx';window.qaReads=[];window.qaPending=0;window.qaDom=[];const fetchBase=window.fetch;window.fetch=async(...args)=>{const start=performance.now();window.qaPending++;let completed=false;const done=()=>{if(!completed){completed=true;window.qaPending--;}};try{const response=await fetchBase(...args),json=response.json.bind(response);response.json=async()=>{try{const body=await json();window.qaReads.push({url:String(args[0]),method:args[1]?.method??'GET',start,end:performance.now(),status:response.status,week:body.attendanceLessons?new URL(String(args[0]),location.href).searchParams.get('weekStart'):body.weekStart,username:body.user?.username});return body;}finally{done();}};return response;}catch(error){done();throw error;}};new MutationObserver(()=>window.qaDom.push(performance.now())).observe(document.getElementById('root'),{subtree:true,childList:true,characterData:true});createRoot(document.getElementById('root')).render(<Home/>);`;
 const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'audited-source',setup(b){b.onResolve({filter:/\?url$/},args=>({path:args.path,namespace:'fixture-url'}));b.onLoad({filter:/.*/,namespace:'fixture-url'},()=>({contents:'export default \"/fixture-pdf-worker.mjs\";',loader:'js'}));b.onLoad({filter:/\/app\/page\.tsx$/},async()=>({contents:await source('app/page.tsx'),loader:'tsx',resolveDir:process.cwd()+'/app'}));}}]});
 const calendarAuth=compile(strip(await readFile('lib/google-calendar-oauth.ts','utf8')),h.deps,'return {requireCalendarTeacher};');
 const settings=compile(strip(await readFile('app/api/google-calendar/route.ts','utf8')),{...h.deps,...calendarAuth},'return GET;');
 // The unused host-list read has an explicitly simulated 60 ms provider delay.
 let hostReads=0;
 const hosts=compile(strip(await readFile('app/api/zoom-hosts/route.ts','utf8')),{...h.deps,...z.zoom,listZoomUsers:async(...args)=>{hostReads++;await new Promise(r=>setTimeout(r,60));return z.zoom.listZoomUsers(...args);}},'return GET;');
 const records=[],errors=[],samples=[];let failGet=false,slowWeek=null,markWeeks=false;
 const wss=new WebSocketServer({noServer:true}),revisions=new Map();
 cleanups.push(()=>{for(const ws of wss.clients)ws.terminate();wss.close();});
 const server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,`http://127.0.0.1:${server.address().port}`),path=url.pathname;
  if(path==='/fixture.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(path==='/fixture-pdf-worker.mjs'){res.setHeader('content-type','text/javascript');res.end(await readFile('node_modules/pdfjs-dist/build/pdf.worker.min.mjs','utf8'));return;}
  if(path==='/fixture.css'){res.setHeader('content-type','text/css');res.end(css);return;}
  if(path.startsWith('/fonts/')){res.end(await readFile('public'+path));return;}
  if(!path.startsWith('/api/')){res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>');return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=Buffer.concat(chunks).toString(),request=new Request(url,{method:req.method,headers:req.headers,...(body?{body}:{})}),began=performance.now();
  let response;
  if(path==='/api/app'){
   if(req.method==='GET'&&url.searchParams.get('weekStart')===slowWeek)await new Promise(r=>setTimeout(r,200));
   response=req.method==='GET'&&failGet?Response.json({error:'Synthetic unavailable read'},{status:500}):await h.callRequest(request);
   if(markWeeks&&req.method==='GET'&&response.ok){const data=await response.json();data.user.username=`PERF_WEEK_${url.searchParams.get('weekStart')}`;response=Response.json(data);}
  }else if(path==='/api/google-calendar')response=await settings(request);
  else if(path==='/api/zoom-hosts')response=await hosts(request);
  else if(path==='/api/reports/pdf')response=await h.pdf(request);
  else if(path==='/api/qr')response=await h.callRequest(request);
  else if(path==='/api/zoom-schedule'||path==='/api/zoom-import'){
   const actor=await h.auth.requireUser(request),alias=actor.role==='MAIN_ADMIN'?'qa-admin':'ngck';
   response=path==='/api/zoom-schedule'?await zget(zrequest(alias,url.pathname+url.search)):await z.imports.GET(zrequest(alias,url.pathname+url.search));
  }else response=Response.json({error:'Unexpected local route'},{status:404});
  const bytes=Buffer.from(await response.arrayBuffer());records.push({path,method:req.method,apiMs:performance.now()-began,status:response.status,bytes:bytes.length,week:url.searchParams.get('weekStart')});res.writeHead(response.status,Object.fromEntries(response.headers));res.end(bytes);
 }catch(error){errors.push(error.message);res.statusCode=500;res.end(JSON.stringify({error:error.message}));}});
 server.on('upgrade',async(req,socket,head)=>{try{const user=await h.auth.requireUser(new Request(`http://qa.local${req.url}`,{headers:req.headers}));wss.handleUpgrade(req,socket,head,ws=>{ws.actor=user.id;ws.send(JSON.stringify({type:'ready',epoch:'system-qa',revision:revisions.get(user.id)??0}));});}catch{socket.destroy();}});
 h.publisher(async(account,scopes,committedAt,mutationId)=>{const revision=(revisions.get(account)??0)+1;revisions.set(account,revision);for(const ws of wss.clients)if(ws.actor===account&&ws.readyState===1)ws.send(JSON.stringify({type:'changed',epoch:'system-qa',revision,scopes,committedAt,mutationId}));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));cleanups.push(()=>new Promise(r=>server.close(r)));
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium',args:['--no-sandbox']});cleanups.push(()=>browser.close());const origin=`http://127.0.0.1:${server.address().port}`;
 for(const actor of ['qa-admin','ngck']){
  const context=await browser.newContext({viewport:{width:1440,height:960}});
  const [name,...value]=h.cookies[actor].split('=');await context.addCookies([{name,value:value.join('='),url:origin}]);
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  const settled=async()=>{await page.waitForFunction(()=>window.qaReads?.some(r=>r.url.startsWith('/api/app'))&&window.qaPending===0&&document.querySelector('main h1'));await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
  const nav=label=>page.locator('nav').getByRole('button',{name:label,exact:true}).click();
  const timed=async(workflow,operation,readPath)=>{
   await settled();const offset=records.length,hostBefore=hostReads,start=await page.evaluate(()=>performance.now());await operation();if(readPath)await page.waitForFunction(({start,path})=>window.qaReads.some(r=>r.start>=start&&r.url.startsWith(path)),{start,path:readPath});await settled();
   const result=await page.evaluate(({start})=>{const read=window.qaReads.filter(r=>r.start>=start),dom=window.qaDom.filter(at=>at>=start),last=read.at(-1);return{reactionMs:performance.now()-start,domChanges:dom.length,clientReads:read,renderAfterJsonMs:last?dom.find(at=>at>=last.end)-last.end:undefined};},{start});
   samples.push({actor,workflow,...result,serverReads:records.slice(offset),hostProviderReads:hostReads-hostBefore});
  };
  for(let i=0;i<3;i++){
   const offset=records.length,start=performance.now();await page.goto(origin);await settled();samples.push({actor,workflow:'Dashboard opening',sample:i,reactionMs:performance.now()-start,serverReads:records.slice(offset)});
   await timed('Dashboard focus refresh',()=>page.evaluate(()=>window.dispatchEvent(new Event('focus'))),'/api/app');
  }
  await timed('Students navigation',()=>nav('Students'));
  for(let i=0;i<3;i++){await timed('Students local search',()=>page.getByPlaceholder('Search Student',{exact:true}).fill('Performance Student 1'));assert.equal(samples.at(-1).serverReads.length,0);await page.getByPlaceholder('Search Student',{exact:true}).fill('');}
  const classLabel=actor==='qa-admin'?'Classes':'My Classes';await timed('My Classes navigation',()=>nav(classLabel));
  for(let i=0;i<3;i++){
   await timed('Non-Zoom Class Detail settled',async()=>{await page.locator('article').filter({has:page.getByText('Performance Class 1',{exact:true})}).getByRole('button',{name:'Open Class Detail',exact:true}).click();await page.getByRole('dialog').waitFor();});
   assert.equal(await page.getByLabel('Zoom Host',{exact:true}).count(),0);
   await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  }
  for(const label of ['Timetable',actor==='qa-admin'?'QR Attendance':'My Attendance','Attendance History','Reports'])await timed(`${label} navigation`,()=>nav(label));
  await nav('Timetable');await settled();
  for(let i=0;i<3;i++){await timed('Timetable Next week',()=>page.getByRole('button',{name:'Next',exact:true}).click(),'/api/app');await timed('Timetable Previous week',()=>page.getByRole('button',{name:'Previous',exact:true}).click(),'/api/app');}
  // Delay an older GET and ensure the newer selected week remains authoritative.
  const current=await page.evaluate(()=>window.qaReads.filter(r=>r.url.startsWith('/api/app?')).at(-1).week),next=h.deps.addDays(current,7),final=h.deps.addDays(current,14);
  markWeeks=true;slowWeek=next;await page.getByRole('button',{name:'Next',exact:true}).click();await page.waitForTimeout(40);await page.getByRole('button',{name:'Next',exact:true}).click();await settled();await page.getByText(`PERF_WEEK_${final}`,{exact:true}).waitFor();await page.waitForTimeout(350);assert.equal(await page.getByText(`PERF_WEEK_${final}`,{exact:true}).count(),1);assert.equal(await page.getByText(`PERF_WEEK_${next}`,{exact:true}).count(),0);slowWeek=null;markWeeks=false;
  const dates=await page.locator('[data-timetable-day-row]').evaluateAll(rows=>rows.map(r=>r.getAttribute('data-date')));assert.ok(dates.every(date=>date>=final&&date<=h.deps.addDays(final,6)));
  await nav('Zoom Schedule');await settled();
  for(let i=0;i<3;i++)for(const account of [2,1]){await timed(`Zoom Account ${account} switch`,()=>page.getByRole('radio',{name:`Zoom Account ${account}`,exact:true}).click());assert.equal(samples.at(-1).serverReads.length,0);}
  for(let i=0;i<3;i++){await timed('Zoom Next week',()=>page.getByRole('button',{name:'Next week',exact:true}).click(),'/api/zoom-schedule');await timed('Zoom Previous week',()=>page.getByRole('button',{name:'Previous week',exact:true}).click(),'/api/zoom-schedule');}
  await timed('Zoom Import listing',async()=>{await page.getByRole('button',{name:'Import from Zoom',exact:true}).click();await page.getByRole('dialog').waitFor();},'/api/zoom-import');
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  await page.locator('nav').getByRole('button',{name:classLabel,exact:true}).waitFor();
  if(actor==='ngck')await timed('Settings navigation',()=>nav('Settings'),'/api/google-calendar');
  // A rejected authoritative refresh cannot erase already-confirmed Class data.
  failGet=true;const readsBefore=records.length,failedStart=await page.evaluate(()=>performance.now());await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForFunction(start=>window.qaReads.some(r=>r.start>=start&&r.url.startsWith('/api/app')&&r.status===500),failedStart);await settled();assert.ok(records.slice(readsBefore).some(r=>r.path==='/api/app'&&r.status===500));await page.locator('nav').getByRole('button',{name:classLabel,exact:true}).waitFor();assert.equal(await page.locator('nav').getByRole('button',{name:classLabel,exact:true}).count(),1);
  failGet=false;await nav(classLabel);await timed('Retry after failed refresh',()=>page.evaluate(()=>window.dispatchEvent(new Event('focus'))),'/api/app');assert.ok(samples.at(-1).serverReads.some(r=>r.path==='/api/app'&&r.status===200));
  await context.close();
 }
 assert.deepEqual(errors,[]);
 samples.push({workflow:'Browser consistency checks',phase,checks:['rapid navigation ignores older response','both Zoom accounts switch without API reads','confirmed Class data survives HTTP 500; fresh read retries','ordinary navigation/search reuses authorized data','non-Zoom Class Detail has no Zoom host selector'],errors,hostFakeProviderDelayMs:60});
 return samples;
}
