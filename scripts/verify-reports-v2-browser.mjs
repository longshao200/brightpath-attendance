// Real Reports V2 components + authenticated read/PDF handlers, synthetic local
// SQLite data, Chromium. No staging, provider API or deployment access.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import postcss from 'postcss';import tailwind from '@tailwindcss/postcss';
import {chromium} from 'playwright';
import {crossAccountFixture} from '../tests/support/cross-account-runtime.mjs';
import {reportHandlers} from '../tests/support/reports-v2-runtime.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),out=process.env.QA_OUTPUT_DIR??`${root}/work/reports-v2-evidence`;
await mkdir(out,{recursive:true});
const cleanups=[],t={after:fn=>cleanups.push(fn)},errors=[],checks=[];
try{
 const h=await crossAccountFixture(t),month=h.today.slice(0,7),date=`${month}-01`;
 for(const id of ['qa-fixed','qa-team']){
  await h.exec('UPDATE classes SET name=? WHERE id=?',[id==='qa-fixed'?'数学与科学 Mathematics — mixed English 中文 long Class name for readable report wrapping':'English 英文',id]);
  for(let n=1;n<=72;n++){
   if(n>3&&id==='qa-fixed')await h.exec("INSERT INTO students(id,english_full_name,normalized_english_name,level,status)VALUES(?,?,?,'F4','ACTIVE')",[`qa-student-${n}`,`学生姓名用于换行检查 ${n} English name with a long family name`,`QA SYNTHETIC ${n}`]);
   if(n>3)await h.exec("INSERT INTO enrolments(id,class_id,student_id,status)VALUES(?,?,?,'ACTIVE')",[`${id}-enrol-${n}`,id,`qa-student-${n}`]);
  }
  for(let n=1;n<=23;n++){
   const occ=`${id}-report-${n}`,session=`${occ}-session`;
   await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES(?,?,?,'qa-junwei',?,'COMPLETED',?,'09:00','10:30',0)",[occ,id,`${id}-slot`,n===23?'EXTRA':'REGULAR',date]);
   await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at,status)VALUES(?,?,?,'qa-junwei',?,?,?,'CLOSED')",[session,occ,id,session,session,`${date}T12:00:00Z`]);
   for(let student=1;student<=72;student++)if(student!==3)await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method) SELECT ?,?,?,?,english_full_name,?,'MANUAL' FROM students WHERE id=?",[`${session}-${student}`,session,`qa-student-${student}`,id,student%4===0?'ABSENT':'PRESENT',`qa-student-${student}`]);
  }
 }
 await h.exec("UPDATE students SET english_full_name='陈同名 Alex' WHERE id IN ('qa-student-1','qa-student-2')");
 await h.exec("UPDATE students SET preferred_name='小明' WHERE id='qa-student-1'");
 await h.exec("UPDATE class_weekly_slots SET weekday=2,start_time='19:45',end_time='21:15' WHERE id='qa-fixed-slot'");
 await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type)VALUES('report-second-slot','qa-fixed',4,?,'17:00','18:00','FIXED','OTHER')",[date]);
 await h.exec("UPDATE attendance_sessions SET lesson_note='代数 Algebra revision' WHERE id='qa-fixed-report-1-session'");
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('review-cancelled','qa-fixed','qa-junwei','REGULAR','CANCELLED',?,'09:00','10:30'),('review-unrecorded','qa-fixed','qa-junwei','EXTRA','ACTIVE',?,'09:00','10:30'),('review-open','qa-fixed','qa-junwei','EXTRA','ACTIVE',?,'09:00','10:30')",[date,date,date]);
 await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at,status)VALUES('review-open-session','review-open','qa-fixed','qa-junwei','review-open','review-open',?,'OPEN')",[`${date}T23:59:00Z`]);
 await h.exec("UPDATE lesson_instances SET type='REPLACEMENT',replaces_lesson_id='review-cancelled' WHERE id='qa-fixed-report-22'");
 for(const id of ['qa-fixed','qa-team'])for(let n=18;n<=23;n++)await h.exec("UPDATE attendance_records SET status='ABSENT' WHERE student_id='qa-student-2' AND attendance_session_id=?",[`${id}-report-${n}-session`]);
 const {data,pdf}=reportHandlers(h);
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Home from './app/page.tsx';createRoot(document.getElementById('root')).render(<Home reportPage={location.pathname==='/reports/results'?'results':location.pathname==='/reports'?'home':undefined}/>);`,resolveDir:root,loader:'tsx'},plugins:[{name:'pdf-worker-url',setup(build){build.onResolve({filter:/pdf\.worker\.min\.mjs\?url$/},()=>({path:'pdf-worker',namespace:'fixture-worker'}));build.onLoad({filter:/.*/,namespace:'fixture-worker'},()=>({contents:'export default "/pdf-worker.mjs";',loader:'js'}));}}],bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env':'{}','process.env.NODE_ENV':'"production"'}});
 const css=(await postcss([tailwind()]).process(await readFile(`${root}/app/globals.css`,'utf8'),{from:`${root}/app/globals.css`})).css;
 let connected=true,minutes=15,syncEnabled=true;const settingWrites=[];
 const server=createServer(async(req,res)=>{try{const url=new URL(req.url,`http://127.0.0.1:${server.address().port}`);
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].contents);return;}
  if(url.pathname==='/style.css'){res.setHeader('content-type','text/css');res.end(css);return;}
  if(url.pathname.startsWith('/api/zoom')){res.writeHead(503,{'content-type':'application/json'});res.end('{"error":"Synthetic"}');return;}
  if(url.pathname==='/api/updates'){res.writeHead(503);res.end();return;}
  if(url.pathname==='/api/google-calendar'||url.pathname==='/api/google-calendar/disconnect'||url.pathname==='/api/qr-settings'){
   const chunks=[];for await(const c of req)chunks.push(c);const body=chunks.length?JSON.parse(Buffer.concat(chunks)):{};
   if(req.method!=='GET'){settingWrites.push({path:url.pathname,body});if(url.pathname.endsWith('disconnect'))connected=false;else if(url.pathname.endsWith('qr-settings'))minutes=body.minutes;else syncEnabled=body.calendarSyncDefaultEnabled;}
   res.setHeader('content-type','application/json');res.end(JSON.stringify(url.pathname.endsWith('qr-settings')?{minutes}:{connected,googleAccountEmail:'synthetic@example.test',calendarName:'Primary calendar',calendarSyncDefaultEnabled:syncEnabled}));return;
  }
  if(url.pathname.startsWith('/api/')){
   const request=new Request(url,{headers:req.headers});
   const r=await(url.pathname==='/api/reports/pdf'?pdf:url.pathname==='/api/reports'?data:h.callRequest)(request);res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));return;
  }
  res.setHeader('content-type','text/html');res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(e){errors.push(e.message);res.writeHead(500);res.end(JSON.stringify({error:e.message}));}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin=`http://127.0.0.1:${server.address().port}`,browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});t.after(()=>browser.close());
 for(const actor of ['qa-admin','junwei']){
  const ctx=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true,reducedMotion:'reduce'});t.after(()=>ctx.close());await ctx.addCookies([{name:'brightpath_session',value:h.cookies[actor].split('=')[1],url:origin}]);await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
  const sidebar=async()=>{assert.equal(await page.locator('aside').count(),1);await page.locator('aside').waitFor({state:'visible'});assert.equal(await page.locator('aside button').filter({hasText:/^Reports$/}).getAttribute('aria-current'),'page');};
  const save=async(label,name)=>{const pending=page.waitForEvent('download');await page.getByRole('button',{name:label,exact:true}).click();await(await pending).saveAs(`${out}/${actor}-${name}`);};
  await page.goto(`${origin}/reports`);await page.getByRole('button',{name:/Student List/}).waitFor();await sidebar();
  await page.getByRole('button',{name:/Student List/}).click();assert.equal(await page.getByLabel('Search Student (optional)').count(),0);assert.equal(await page.getByRole('dialog').locator('input,select').count(),2);await page.getByLabel('Report Month / Year').fill(month);
  await page.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});
  for(const title of ['Student List','Class Attendance','Student Attendance',...(actor==='qa-admin'?['Teacher Attendance']:[]),'Attendance Health']){
   await page.getByRole('button',{name:new RegExp(`^${title}`)}).click();await page.getByLabel('Report Month / Year').fill(month);if(title==='Student Attendance'){assert.equal(await page.getByLabel('Class',{exact:true}).count(),0);assert.equal(await page.getByRole('dialog').locator('input,select').count(),2);await page.getByLabel('Student',{exact:true}).selectOption('qa-student-1');}if(title==='Attendance Health'){assert.equal(await page.getByLabel('Health Status',{exact:true}).count(),0);assert.equal(await page.getByRole('dialog').locator('input,select').count(),2);}
   const sidebarNode=await page.locator('aside').elementHandle();await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:title,exact:true}).waitFor();assert.ok(await sidebarNode.evaluate(el=>el.isConnected),'Run keeps the existing Sidebar mounted');await sidebar();assert.ok(page.url().includes('/reports/results?'));
   if(title==='Student List'){assert.equal(await page.locator('ol').count(),0);assert.equal(await page.locator('section table').count(),2);assert.deepEqual(await page.locator('section table').first().locator('thead th').allTextContents(),['No.','Student Name']);assert.equal(await page.getByText(/historical enrolment snapshot|Current roster/).count(),0);}
   if(title==='Class Attendance'){const table=page.locator('section table').first();assert.deepEqual(await table.locator('thead th').allTextContents(),['Student Name',...Array.from({length:Number(new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate())},(_,i)=>String(i+1))]);assert.equal(await page.getByText('Lesson Times',{exact:true}).count(),0);assert.equal(await table.locator('tbody tr').first().locator('td').first().locator('button > span').count(),23);}
   if(title==='Class Attendance'||title==='Student Attendance'){
    for(const width of [1024,1280,1440,1920]){await page.setViewportSize({width,height:1000});for(const grid of await page.locator('.reports-attendance-grid').all())assert.ok(await grid.evaluate(el=>el.scrollWidth<=el.clientWidth+1),`All calendar dates fit at ${width}px`);}
    await page.setViewportSize({width:1440,height:1000});
   }
   if(title==='Class Attendance'){
    await page.getByText('Tuesday · 7:45 PM – 9:15 PM',{exact:true}).waitFor();await page.getByText('Thursday · 5:00 PM – 6:00 PM',{exact:true}).waitFor();
    const notes=page.locator('details[aria-label$="Lesson Notes"]').filter({hasText:'代数 Algebra revision'});await notes.locator('summary').click();await notes.getByText('代数 Algebra revision',{exact:true}).waitFor();assert.ok(await notes.getByText('No Lesson Note',{exact:true}).count()>0);
    assert.ok(await page.locator('table tbody th').filter({hasText:'小明'}).count()>0);
   }
   if(title==='Student Attendance'){assert.equal(await page.locator('section table').first().locator('tbody tr').count(),2);assert.equal(await page.locator('section table').first().locator('thead th').last().textContent(),String(new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate()));}
   if(title==='Teacher Attendance'){
    const tables=page.locator('[aria-label$="teaching records"] table');assert.deepEqual(await tables.first().locator('thead th').allTextContents(),['Date','Class','Time','Type','Status','Duration']);
    assert.equal(await page.getByRole('button',{name:'Completed',exact:true}).getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'Needs Review',exact:true}).click();await page.getByText('Cancelled',{exact:true}).first().waitFor();await page.getByText('Open',{exact:true}).first().waitFor();await page.getByText('Unrecorded',{exact:true}).first().waitFor();
    await page.getByRole('button',{name:'All Records',exact:true}).click();assert.ok(await page.getByText(/Replacement · Original/).count()>0);assert.doesNotMatch(await tables.first().innerText(),/qa-fixed-report|T00:00:00|session-/);
    await save('Export complete Teacher Attendance PDF','Teacher-Attendance-All.pdf');await page.getByRole('button',{name:'Completed',exact:true}).click();
   }
   if(title==='Attendance Health'){assert.equal(await page.getByRole('img',{name:/Healthy: 52, Watch: 1, At Risk: 18/}).count(),1);}
   if(title!=='Attendance Health'){await save(`Export complete ${title} PDF`,`${title.replaceAll(' ','-')}.pdf`);const group=page.getByRole('button',{name:new RegExp(`^Export ${title} PDF — `)}).first();const pending=page.waitForEvent('download');await group.click();assert.equal(await(await pending).failure(),null);}
   await page.screenshot({animations:'disabled',path:`${out}/${actor}-${title.replaceAll(' ','-')}-desktop.png`});
   await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.locator('main > header button').first().click();await page.waitForFunction(()=>document.querySelector('aside').getBoundingClientRect().x>=0);await page.getByRole('button',{name:'Reports',exact:true}).click();await page.getByRole('button',{name:/Student List/}).waitFor();await page.setViewportSize({width:1440,height:1000});
   checks.push({actor,title,sidebar:true,mobile:true,pdf:title!=='Attendance Health'});
  }
  // New runs clear removed filters, even when an older bookmark retained them.
  await page.goto(`${origin}/reports?type=student&month=${month}&classId=qa-fixed`);await page.getByRole('button',{name:/Student Attendance/}).click();await page.getByLabel('Student',{exact:true}).selectOption('all');await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:'Student Attendance',exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.get('classId'),'all');assert.equal(await page.locator('section table').count(),71);assert.ok((await page.locator('section table').first().locator('tbody tr').count())===2);
  await page.goto(`${origin}/reports?type=health&month=${month}&healthStatus=at-risk`);await page.getByRole('button',{name:/Attendance Health/}).click();await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:'Attendance Health',exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.get('healthStatus'),'all');assert.equal(await page.getByRole('img',{name:/Healthy: 52, Watch: 1, At Risk: 18/}).count(),1);
  checks.push({actor,allStudentsGroupedAcrossClasses:true,removedFiltersCleared:true});
  // Back preserves the Run configuration, including after a transient result error.
  let attempts=0;await ctx.route('**/api/reports?type=class&*',async route=>{if(attempts++===0)await route.fulfill({status:503,contentType:'application/json',body:'{"error":"Synthetic report failure"}'});else await route.continue();});
  await page.goto(`${origin}/reports/results?type=class&month=${month}&classId=qa-fixed`);await page.getByText('Synthetic report failure').waitFor();await sidebar();await page.getByRole('button',{name:'Retry',exact:true}).click();await page.getByRole('heading',{name:'Class Attendance',exact:true}).waitFor();await sidebar();
  await page.getByRole('link',{name:'Back to All Reports'}).click();await page.getByRole('button',{name:/Class Attendance/}).click();assert.equal(await page.getByLabel('Report Month / Year').inputValue(),month);assert.equal(await page.getByLabel('Class',{exact:true}).inputValue(),'qa-fixed');await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
  checks.push({actor,retry:true,backFiltersRetained:true});
  if(actor==='junwei'){
   await page.goto(`${origin}/?view=settings`);await page.getByRole('heading',{name:'QR Expiry',exact:true}).waitFor();await page.getByText('CONNECTED',{exact:true}).waitFor();
   const qr=page.locator('section[aria-labelledby="qr-expiry-heading"]'),cal=page.locator('section[aria-labelledby="google-calendar-heading"]');
   const a=await qr.boundingBox(),b=await cal.boundingBox();assert.ok(Math.abs(a.height-b.height)<1);assert.ok(Math.abs(a.y-b.y)<1);const qf=await qr.locator('footer').boundingBox(),cf=await cal.locator('footer').boundingBox();assert.ok(Math.abs(qf.y-cf.y)<1);
   await page.getByLabel('QR validity').selectOption('20');await page.getByRole('button',{name:'Save QR Expiry',exact:true}).click();await page.getByText("Saved successfully",{exact:true}).waitFor();assert.equal(minutes,20);
   await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/google-calendar')&&r.request().method()==='PATCH'),page.getByRole('checkbox').click()]);assert.equal(syncEnabled,false);
   await page.screenshot({animations:'disabled',path:`${out}/settings-desktop.png`});await page.setViewportSize({width:390,height:844});const mobileA=await qr.boundingBox(),mobileB=await cal.boundingBox();assert.ok(mobileB.y>=mobileA.y+mobileA.height);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({animations:'disabled',path:`${out}/settings-mobile.png`});
   await page.getByRole('button',{name:'Disconnect',exact:true}).click();await page.getByRole('link',{name:'Connect Google Calendar',exact:true}).waitFor();assert.equal(connected,false);
   await page.setViewportSize({width:1440,height:1000});
   checks.push({actor,settings:true,equalHeights:true,alignedActions:true,mobileStack:true,save:true,autoSync:true,disconnect:true});
  }
  // A slow authentication bootstrap shows only the shared safe shell.
  let release;const gate=new Promise(resolve=>{release=resolve;});let held=false;
  await ctx.route('**/api/app?*',async route=>{held=true;await gate;await route.continue();});
  await page.goto(`${origin}/reports`);await page.getByText('Checking your session…',{exact:true}).waitFor();assert.equal(await page.locator('aside').count(),1);assert.equal(await page.getByRole('button',{name:'Teachers',exact:true}).count(),0);assert.equal(await page.getByText('Loading BrightPath…',{exact:true}).count(),0);assert.ok(held);release();await page.getByRole('button',{name:/Student List/}).waitFor();await ctx.unroute('**/api/app?*');
  // A same-account background refresh retains the Sidebar and current report.
  await page.getByRole('button',{name:/Student List/}).click();await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:'Student List',exact:true}).waitFor();
  let releaseRefresh;const refreshGate=new Promise(resolve=>{releaseRefresh=resolve;});await ctx.route('**/api/app?*',async route=>{await refreshGate;await route.continue();});
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.getByText('Updating…',{exact:true}).waitFor();await sidebar();assert.equal(await page.getByRole('heading',{name:'Student List',exact:true}).count(),1);releaseRefresh();await page.getByText('Updating…',{exact:true}).waitFor({state:'hidden'});await ctx.unroute('**/api/app?*');
  // A failed refresh preserves the page with an inline error; 401 clears it.
  await ctx.route('**/api/app?*',route=>route.fulfill({status:503,contentType:'application/json',body:'{"error":"Synthetic refresh failure"}'}));await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.getByRole('button',{name:'Retry refresh'}).waitFor();await sidebar();assert.equal(await page.getByRole('heading',{name:'Student List',exact:true}).count(),1);await ctx.unroute('**/api/app?*');
  await ctx.route('**/api/app?*',route=>route.fulfill({status:401,contentType:'application/json',body:'{"error":"Unauthorized"}'}));await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.getByRole('heading',{name:'Sign in to BrightPath'}).waitFor();assert.equal(await page.locator('aside').count(),0);await ctx.unroute('**/api/app?*');
  checks.push({actor,inlineBootstrap:true,protectedContentHiddenUntilAuthenticated:true,currentReportPreservedDuringRefresh:true,inlineRefreshFailure:true,expiredSessionClearsPage:true});
  await ctx.close();
 }
 assert.deepEqual(errors,[]);assert.equal(h.providerCalls(),0);await writeFile(`${out}/checks.json`,JSON.stringify({checks,errors,settingWrites,providerCalls:0,scope:'Synthetic local QA; staging not run'},null,2));console.log(JSON.stringify({out,checks},null,2));
}finally{for(const fn of cleanups.reverse())await fn();}
