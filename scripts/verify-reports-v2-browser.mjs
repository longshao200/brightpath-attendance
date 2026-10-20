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
 const {data,pdf}=reportHandlers(h);
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{ReportsV2}from'./components/reports-v2.tsx';createRoot(document.getElementById('root')).render(<ReportsV2 results={location.pathname.endsWith('/results')}/>);`,resolveDir:root,loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env':'{}','process.env.NODE_ENV':'"production"'}});
 const css=(await postcss([tailwind()]).process(await readFile(`${root}/app/globals.css`,'utf8'),{from:`${root}/app/globals.css`})).css;
 const server=createServer(async(req,res)=>{try{const url=new URL(req.url,`http://127.0.0.1:${server.address().port}`);
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].contents);return;}
  if(url.pathname==='/style.css'){res.setHeader('content-type','text/css');res.end(css);return;}
  if(url.pathname.startsWith('/api/')){const r=await(url.pathname.endsWith('/pdf')?pdf:data)(new Request(url,{headers:req.headers}));res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));return;}
  res.setHeader('content-type','text/html');res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(e){errors.push(e.message);res.writeHead(500);res.end(JSON.stringify({error:e.message}));}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin=`http://127.0.0.1:${server.address().port}`,browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});t.after(()=>browser.close());
 for(const actor of ['qa-admin','junwei']){
  const ctx=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});t.after(()=>ctx.close());await ctx.addCookies([{name:'brightpath_session',value:h.cookies[actor].split('=')[1],url:origin}]);await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await ctx.newPage();page.on('pageerror',e=>{errors.push(e.message);console.error('Browser:',e.message);});let reads=0;page.on('request',r=>{if(r.url().includes('/api/reports?')&&!r.url().includes('options=1'))reads++;});
  await page.goto(`${origin}/reports`);await page.getByRole('heading',{name:'Reports',exact:true}).waitFor().catch(async e=>{console.error(await page.locator('body').innerText());throw e;});assert.equal(await page.getByRole('button',{name:/View \/ Export PDF/}).count(),actor==='qa-admin'?4:3);
  await page.screenshot({animations:'disabled',path:`${out}/${actor}-home-desktop.png`});
  await page.getByRole('button',{name:/Student List/}).click();await page.getByRole('dialog').waitFor();await page.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(reads,0);
  await page.getByRole('button',{name:/Student List/}).click();await page.getByRole('dialog').waitFor();await page.keyboard.press('Shift+Tab');assert.ok(await page.evaluate(()=>document.querySelector('[role=dialog]').contains(document.activeElement)));await page.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});assert.equal(reads,0);
  await page.getByRole('button',{name:/Student List/}).click();await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
  await page.getByRole('button',{name:/Student List/}).click();await page.getByLabel('Search Student (optional)').fill('Alex');await page.getByLabel('Report Month / Year').fill(month);await page.screenshot({animations:'disabled',path:`${out}/${actor}-modal.png`});
  await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:'Student List',exact:true}).waitFor();assert.ok(page.url().includes('/reports/results?'));assert.equal(await page.getByRole('dialog').count(),0);assert.equal(await page.locator('ol').count(),2);assert.equal(await page.locator('ol li').count(),4);assert.equal(await page.getByRole('button',{name:/CSV|Excel/}).count(),0);
  const save=async(label,name)=>{const pending=page.waitForEvent('download');await page.getByRole('button',{name:label,exact:true}).click();await(await pending).saveAs(`${out}/${name}`);};
  if(actor==='qa-admin'){await save('Export complete Student List PDF','searched-student-list.pdf');const button=page.getByRole('button',{name:/Export Student List PDF — 数学/});const pending=page.waitForEvent('download');await button.click();await(await pending).saveAs(`${out}/individual-class-list.pdf`);}
  if(actor!=='qa-admin')for(const label of ['Export complete Student List PDF',/Export Student List PDF — 数学/]){const pending=page.waitForEvent('download');await page.getByRole('button',{name:label}).first().click();const file=await pending;assert.equal(await file.failure(),null);assert.ok((await readFile(await file.path())).length>100);}
  await page.getByRole('link',{name:'Back to All Reports'}).click();await page.getByRole('button',{name:/Student List/}).click();assert.equal(await page.getByLabel('Search Student (optional)').inputValue(),'Alex');
  await page.getByLabel('Search Student (optional)').fill('no such student');await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByText('No records match these filters.',{exact:true}).waitFor();
  await page.getByRole('link',{name:'Back to All Reports'}).click();await page.getByRole('button',{name:/Student List/}).click();await page.getByLabel('Search Student (optional)').fill('');await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:'Student List',exact:true}).waitFor();
  if(actor==='qa-admin')await save('Export complete Student List PDF','complete-student-list.pdf');
  for(const [title,file] of [['Class Attendance','class-attendance.pdf'],['Student Attendance','student-attendance.pdf'],...(actor==='qa-admin'?[['Teacher Attendance','teacher-attendance.pdf']]:[])]){
   await page.getByRole('link',{name:'Back to All Reports'}).click();await page.getByRole('button',{name:new RegExp(`^${title}`)}).click();if(title==='Student Attendance')await page.getByLabel('Student',{exact:true}).selectOption('qa-student-1');await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:title,exact:true}).waitFor();
   if(title!=='Teacher Attendance'){await page.getByText('Lesson Times',{exact:true}).first().click();assert.ok(await page.getByText(/09:00–10:30/).count()>0);}
   if(actor==='qa-admin'){await save(`Export complete ${title} PDF`,file);const group=page.getByRole('button',{name:new RegExp(`^Export ${title} PDF — `)}).first();const pending=page.waitForEvent('download');await group.click();await(await pending).saveAs(`${out}/individual-${file}`);}
   await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({animations:'disabled',path:`${out}/${actor}-${title.toLowerCase().replaceAll(' ','-')}-mobile.png`});await page.setViewportSize({width:1440,height:1000});
  }
  // Result errors remain visible and retry the same authorized scope.
  let attempts=0;await ctx.route('**/api/reports?type=class&*',async route=>{if(attempts++===0)await route.fulfill({status:503,contentType:'application/json',body:'{"error":"Synthetic report failure"}'});else await route.continue();});
  await page.goto(`${origin}/reports/results?type=class&month=${month}`);await page.getByText('Synthetic report failure').waitFor();await page.getByRole('button',{name:'Retry',exact:true}).click();await page.getByRole('heading',{name:'Class Attendance',exact:true}).waitFor();
  await page.goto(`${origin}/reports`);await page.getByRole('heading',{name:'Reports',exact:true}).waitFor().catch(async e=>{console.error(await page.locator('body').innerText());throw e;});await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:/Student List/}).click();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));const box=await page.getByRole('dialog').boundingBox();assert.ok(box.x>=0&&box.x+box.width<=390&&box.y>=0);await page.screenshot({animations:'disabled',path:`${out}/${actor}-mobile-modal.png`});
  if(actor!=='qa-admin'){const response=await ctx.request.get(`${origin}/api/reports?type=teacher&month=${month}`);assert.equal(response.status(),403);const exportResponse=await ctx.request.get(`${origin}/api/reports/pdf?v=2&type=teacher&month=${month}`);assert.equal(exportResponse.status(),403);}
  checks.push({actor,homeCards:actor==='qa-admin'?4:3,cancelNoRun:true,escapeClose:true,closeIcon:true,dialogFocus:true,partialSearchAcrossClasses:true,homonymsSeparate:true,filtersRetained:true,emptyResult:true,combinedAndGroupPdf:true,responsive:true,retry:true});await ctx.close();
 }
 assert.deepEqual(errors,[]);assert.equal(h.providerCalls(),0);await writeFile(`${out}/checks.json`,JSON.stringify({checks,errors,providerCalls:0,scope:'Synthetic local QA; staging not run'},null,2));console.log(JSON.stringify({out,checks},null,2));
}finally{for(const fn of cleanups.reverse())await fn();}
