// Attendance Health with real Reports V2 components + authenticated read/PDF handlers, synthetic local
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
const root=fileURLToPath(new URL('../',import.meta.url)),out=process.env.QA_OUTPUT_DIR??`${root}/work/attendance-health-evidence`;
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
   for(let student=1;student<=72;student++)if(student!==3)await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method) SELECT ?,?,?,?,english_full_name,?,'MANUAL' FROM students WHERE id=?",[`${session}-${student}`,session,`qa-student-${student}`,id,student===2?(n<=15?'PRESENT':'ABSENT'):student%4===0?'ABSENT':'PRESENT',`qa-student-${student}`]);
  }
 }
 await h.exec("UPDATE students SET english_full_name='陈同名 Alex' WHERE id IN ('qa-student-1','qa-student-2')");
 await h.exec("INSERT INTO enrolments(id,class_id,student_id,status)VALUES('health-insufficient','qa-fixed','qa-student-3','ACTIVE')");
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
  const ctx=await browser.newContext({viewport:{width:1440,height:1000}});t.after(()=>ctx.close());await ctx.addCookies([{name:'brightpath_session',value:h.cookies[actor].split('=')[1],url:origin}]);await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));let requests=0;page.on('request',r=>{if(r.url().includes('/api/reports?type=health'))requests++;});
  await page.goto(`${origin}/reports`);await page.getByRole('heading',{name:'Reports',exact:true}).waitFor();const card=()=>page.getByRole('button',{name:/^Attendance Health/});assert.equal(await card().count(),1);await page.screenshot({animations:'disabled',path:`${out}/${actor}-home.png`});
  await card().click();await page.getByRole('dialog').waitFor();assert.equal(await page.getByLabel('Health Status',{exact:true}).inputValue(),'all');assert.equal(await page.getByLabel('Class',{exact:true}).inputValue(),'all');await page.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(requests,0);
  await card().click();await page.getByLabel('Report Month / Year').fill(month);await page.screenshot({animations:'disabled',path:`${out}/${actor}-modal.png`});await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:'Attendance Health',exact:true}).waitFor();
  assert.ok(page.url().includes('/reports/results?'));assert.equal(await page.getByRole('dialog').count(),0);assert.equal(await page.getByRole('img',{name:/Attendance Health:/}).count(),1);assert.equal(await page.getByRole('button',{name:/PDF/}).count(),0);assert.equal(await page.getByRole('tab').count(),0);assert.equal(await page.locator('dl').count(),0);
  assert.equal(await page.getByLabel('Ranking order').inputValue(),'lowest');const ranking=page.getByRole('region',{name:'Student Ranking',exact:true});assert.match(await ranking.locator('details').first().innerText(),/0\.0% · At Risk/);
  await ranking.locator('summary').first().click();assert.equal(await ranking.locator('details[open] ol li').count(),23);assert.match(await ranking.locator('details[open] ol').innerText(),/A — Absent/);
  await page.getByLabel('Ranking order').selectOption('highest');assert.match(await ranking.locator('details').first().innerText(),/100\.0% · Healthy/);
  await page.getByLabel('Ranking order').selectOption('consecutive');assert.match(await ranking.locator('details').first().innerText(),/23 consecutive recorded absences/);
  assert.ok(await page.getByText(/Insufficient Data and is excluded/).count()>0);await page.screenshot({animations:'disabled',path:`${out}/${actor}-results-desktop.png`});
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({animations:'disabled',path:`${out}/${actor}-results-mobile.png`});
  await page.getByRole('link',{name:'Back to All Reports'}).click();await card().click();await page.getByLabel('Health Status',{exact:true}).selectOption('watch');await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:'Attendance Health',exact:true}).waitFor();assert.equal(await page.locator('details').count(),2);await page.getByRole('img',{name:/Healthy: 0, Watch: 1, At Risk: 0/}).waitFor();
  await page.getByRole('link',{name:'Back to All Reports'}).click();await card().click();assert.equal(await page.getByLabel('Health Status',{exact:true}).inputValue(),'watch');assert.equal(await page.getByLabel('Report Month / Year').inputValue(),month);await page.getByLabel('Class',{exact:true}).selectOption('qa-fixed');await page.getByRole('button',{name:'Run',exact:true}).click();await page.getByRole('heading',{name:'Attendance Health',exact:true}).waitFor();assert.equal(await page.locator('details').count(),1);
  const foreign=await ctx.request.get(`${origin}/api/reports?type=health&month=${month}&classId=foreign`);assert.equal(foreign.status(),403);assert.equal((await ctx.request.get(`${origin}/api/reports/pdf?v=2&type=health&month=${month}`)).status(),400);
  await page.goto(`${origin}/reports/results?type=health&month=2000-01&healthStatus=healthy`);await page.getByText('No students match these filters.',{exact:true}).waitFor();await page.getByRole('img',{name:/No students with eligible attendance/}).waitFor();
  checks.push({actor,card:true,cancelNoRun:true,modalRunResultsBack:true,oneDonut:true,noPdfTabsSummaryCards:true,full23LessonMonth:true,threeRankingOrders:true,expandPA:true,insufficient:true,distinctStudentChart:true,healthAndClassIntersection:true,retainedFilters:true,empty:true,mobileNoOverflow:true,serverScope:true});await ctx.close();
 }
 assert.deepEqual(errors,[]);assert.equal(h.providerCalls(),0);await writeFile(`${out}/checks.json`,JSON.stringify({checks,errors,providerCalls:0,environment:'Synthetic local Chromium/SQLite; staging NOT RUN'},null,2));console.log(JSON.stringify({out,checks},null,2));
}finally{for(const fn of cleanups.reverse())await fn();}
