// Real React/Radix Class Detail and Zoom Schedule with isolated route/provider fixtures.
// Exposes the private ClassDetail component only in this in-memory test bundle.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {zoomRepairFixture} from '../tests/support/zoom-repair-runtime.mjs';
const cleanup=[],t={after:fn=>cleanup.push(fn)},errors=[],results=[],requests=[];
try{
 const h=await zoomRepairFixture(t,false,true);
 const weekday=new Date(h.date+'T00:00:00Z').getUTCDay();
 await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type)VALUES('qa-foreign','Foreign occupancy','Math','qa-outsider',?,?,'17:00','18:00','ZOOM')",[weekday,h.date]);
 await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type)VALUES('qa-foreign-slot','qa-foreign',?,?,'17:00','18:00','FIXED','ZOOM')",[weekday,h.date]);
 await h.exec("INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('qa-foreign-map','qa-foreign-slot','ZOOM','ZOOM_ACCOUNT_1','8080','ACTIVE')");
 await h.exec("INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state)VALUES('ZOOM_ACCOUNT_1','8080','qa-foreign','qa-foreign-slot','qa-host','Foreign occupancy · Math','LINKED','MATCHED')");
 const entry=`import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';import{ClassDetail}from'./components/workspace/brightpath-workspace.tsx';import{ZoomSchedule}from'./components/zoom-schedule.tsx';
 async function read(){const r=await fetch('/api/app');return r.json();}
 function Harness(){const[data,setData]=useState(null);useEffect(()=>{read().then(setData)},[]);if(!data)return null;
 if(new URLSearchParams(location.search).has('board'))return <ZoomSchedule currentUser={data.user} initialContext={null} clearContext={()=>{}} notify={()=>{}}/>;
 const refresh=async()=>{setData(await read());return true};const post=async payload=>{const r=await fetch('/api/app',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});const b=await r.json();if(!r.ok)throw Error(b.error);return b;};const noop=()=>{};
 return <ClassDetail classRow={data.classes.find(c=>c.id==='qa-fixed')} data={data} post={post} refresh={refresh} close={noop} schedule={noop} scheduleReplacement={noop} edit={noop} remove={noop} permanentDelete={noop} manage={noop} viewHistory={noop} viewAllHistory={noop} openLive={noop} editAttendance={noop} viewStudent={noop} editStudent={noop}/>;}
 createRoot(document.getElementById('root')).render(<Harness/>);`;
 const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixture-components',setup(b){
  b.onLoad({filter:/\/components\/workspace\/brightpath-workspace\.tsx$/},async a=>({contents:(await readFile(a.path,'utf8')).replace('function ClassDetail(','export function ClassDetail('),loader:'tsx'}));
  b.onResolve({filter:/\?url$/},a=>({path:a.path,namespace:'fixture-url'}));b.onLoad({filter:/.*/,namespace:'fixture-url'},()=>({contents:'export default "/unused.js";',loader:'js'}));
 }}]});
 const server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,`http://${req.headers.host}`);
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(url.pathname.startsWith('/api/')){
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=Buffer.concat(chunks).toString();const action=body?JSON.parse(body).action:null;
   requests.push({method:req.method,path:url.pathname,action});
   if(action==='retry_zoom_class_setup')await new Promise(r=>setTimeout(r,350));
   if(url.pathname==='/api/google-calendar'){res.setHeader('content-type','application/json');res.end('{"connected":false}');return;}
   const response=await(url.pathname==='/api/app'?h.app:h.schedule)[req.method](new Request(url,{method:req.method,headers:req.headers,...(body?{body}:{})}));
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());return;
  }
  res.setHeader('content-type','text/html');res.end('<!doctype html><html><head><style>body{font-family:Arial}[data-slot="dialog-content"],[data-slot="sheet-content"]{position:fixed;inset:20px;overflow:auto;background:white;z-index:60}[data-slot="dialog-overlay"],[data-slot="sheet-overlay"]{position:fixed;inset:0;z-index:50}button{margin:4px}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}</style></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(e){errors.push(e.message);res.statusCode=500;res.end('{}');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));cleanup.push(()=>new Promise(r=>server.close(r)));
 const origin=`http://127.0.0.1:${server.address().port}`;
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium'});cleanup.push(()=>browser.close());
 for(const role of ['qa-admin','ngck']){
  await h.exec("UPDATE class_slot_provider_mappings SET status='DISABLED' WHERE slot_id='qa-fixed-slot'");
  const ctx=await browser.newContext({viewport:{width:1500,height:1000}});cleanup.push(()=>ctx.close());
  await ctx.addCookies([{name:'brightpath_session',value:h.cookies[role].split('=')[1],url:origin}]);
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);const retry=page.getByRole('button',{name:'Retry Zoom setup',exact:true});await retry.waitFor();
  h.fail(c=>c.method==='GET'&&c.account==='ZOOM_ACCOUNT_1');let offset=requests.length;
  await retry.click();await page.getByText('Checking the original Zoom meeting and syncing setup…',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Retrying…',exact:true}).isDisabled(),true);
  await page.getByRole('alert').filter({hasText:'original association is retained'}).waitFor();
  assert.equal(requests.slice(offset).filter(r=>r.action==='retry_zoom_class_setup').length,1);
  assert.equal(requests.slice(offset).filter(r=>r.path==='/api/app'&&r.method==='GET').length,1);
  await retry.waitFor();h.fail(null);offset=requests.length;
  await retry.click();await page.getByRole('status').filter({hasText:'Zoom setup verified.'}).waitFor();
  assert.equal(await retry.count(),0,'authoritative V2 refresh removes failed badge and Retry');
  assert.equal(requests.slice(offset).filter(r=>r.action==='retry_zoom_class_setup').length,1);
  assert.equal(requests.slice(offset).filter(r=>r.path==='/api/app'&&r.method==='GET').length,1);
  results.push({role,retry_success_and_failure:'PASS',posts_per_click:1,authoritative_reads_per_outcome:1});
  if(role==='ngck'){
   // An enabled Teacher sees other Classes as occupancy, without private links.
   await page.goto(origin+'/?board=1');const foreign=page.locator('[data-zoom-card="true"]').filter({hasText:'Foreign occupancy'}).first();await foreign.waitFor();offset=requests.length;
   await foreign.evaluate(element=>element.click());await page.getByText('This slot is reserved. Meeting links are available to its Class teaching team.').waitFor();
   await page.waitForTimeout(500);assert.equal(requests.slice(offset).filter(r=>r.action==='meeting_link').length,0);
   results.push({role,foreign_occupancy_link_requests:0});
  }
  await ctx.close();
 }
 assert.deepEqual(errors,[]);console.log(JSON.stringify({fixture:'real local components/handlers, 350ms controlled mutation latency; no external traffic',results},null,2));
}finally{for(const fn of cleanup.reverse())await fn();}
