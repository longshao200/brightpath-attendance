// Reproducible local QA audit, not a load test. No live provider/network credentials.
// node scripts/measure-local-performance.mjs before|after [--browser]
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { performanceQa } from '../tests/support/performance-qa-runtime.mjs';
import { calendarHarness } from '../tests/support/calendar-lifecycle-runtime.mjs';
const phase=process.argv[2]??'after';
if(!['before','after'].includes(phase))throw new Error('Use before or after');
const output=resolve('work/performance-qa');await mkdir(output,{recursive:true});
const baseline=process.env.PERFORMANCE_BASE_SHA??'83c050e472a249d8e984482719ae6b9028d229ec';
if(!/^[a-f0-9]{7,40}$/.test(baseline))throw new Error('PERFORMANCE_BASE_SHA must be a commit SHA');
const baselineSource=path=>execFileSync('git',['show',`${baseline}:${path}`],{encoding:'utf8'});
const before=phase==='before'?baselineSource('app/api/app/route.ts'):undefined;
const h=performanceQa({source:before});
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const request=path=>new Request(`http://127.0.0.1${path}`);
const measurements=[];
let start;
for(const role of ['MAIN_ADMIN','TEACHER']) {
  h.setRole(role);
  await h.get(request('/api/app?weekStart=2026-10-05')); // warmup
  for(const type of ['bootstrap','zoom','class_students','class','student',...(role==='MAIN_ADMIN'?['teacher']:[])]) {
    const samples=[];
    for(let i=0;i<5;i++) {
      h.reset();const start=performance.now();
      const response=await(type==='bootstrap'?h.get(request('/api/app?weekStart=2026-10-05')):type==='zoom'?h.zoom(request('/api/zoom-schedule?weekStart=2026-10-05')):h.pdf(request(`/api/reports/pdf?type=${type}&id=all&month=2026-10&start=2026-08-01&end=2026-10-31`)));
      assert.equal(response.status,200);const bytes=(await response.arrayBuffer()).byteLength;
      samples.push({totalMs:performance.now()-start,dbMs:h.stats.queries.reduce((sum,q)=>sum+q.ms,0),queryCount:h.stats.queries.length,bytes,serverTiming:response.headers.get('server-timing')});
    }
    measurements.push({role,scenario:type,medianMs:median(samples.map(s=>s.totalMs)),medianDbMs:median(samples.map(s=>s.dbMs)),queryCount:samples[0].queryCount,bytes:samples[0].bytes,samples});
  }
  const enrol=[];
  for(let i=0;i<5;i++){h.reset();const start=performance.now();const response=await h.call({action:'enrol_student',classId:'qa-class-0',studentId:`qa-student-1-${i+(role==='TEACHER'?5:0)}`});assert.equal(response.status,200);enrol.push({ms:performance.now()-start,dbMs:h.stats.queries.reduce((sum,q)=>sum+q.ms,0),queries:h.stats.queries.length,rosterCount:response.body.roster.length});}
  measurements.push({role,scenario:'enrol_save',medianMs:median(enrol.map(s=>s.ms)),medianDbMs:median(enrol.map(s=>s.dbMs)),samples:enrol,refresh:'server-confirmed mutation response; no full GET'});
  h.reset();const classIndex=role==='MAIN_ADMIN'?2:3;const classStarted=performance.now();const providerCount=h.requests.length;
  const saved=await h.call({action:'edit_class',classId:`qa-class-${classIndex}`,name:`QA Class ${classIndex+1}`,subject:'Math',teacherIds:['alice'],startDate:'2026-08-02',startTime:'10:00',endTime:'11:00',platformType:'OTHER',platformOtherName:'QA Room',calendarSyncEnabled:true,notes:'QA performance note'});
  assert.equal(saved.status,200);assert.equal(saved.body.classSaved,true);const saveMs=performance.now()-classStarted;
  await h.drain();measurements.push({role,scenario:'class_edit_note',ms:saveMs,backgroundCompletionMs:performance.now()-classStarted,calendarStatus:saved.body.calendarSync,providerRequests:h.requests.length-providerCount,note:'Single observation; local fake provider with no injected latency. Existing V2 slots preserved.'});
}
// Actual public QR and correction routes, with the same explicitly frozen QA clock.
h.setRole('TEACHER');h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE',lesson_date='2026-10-09',start_time='08:00',end_time='09:00' WHERE id='source'; INSERT INTO students(id,english_full_name,normalized_english_name)VALUES('qa-checkin','QA Checkin','QA CHECKIN'); INSERT INTO enrolments(id,class_id,student_id)VALUES('checkin-enrol','class','qa-checkin')");
start=performance.now();const opened=await h.call({action:'start_session',classId:'class',occurrenceId:'source',lessonDate:'2026-10-09',attendanceMode:'QR'});assert.equal(opened.status,201);measurements.push({scenario:'qr_session_open',ms:performance.now()-start,calendarStatus:opened.body.calendarSync,providerRequests:h.requests.length});
const token=new URL(opened.body.qrUrl).searchParams.get('token');
for(const scenario of ['qr_public_read','qr_checkin','qr_repeat','teacher_update']){h.reset();const began=performance.now();const response=scenario==='qr_public_read'?await h.qr.GET(request(`/api/qr?token=${token}`)):scenario==='teacher_update'?await h.call({action:'set_attendance',sessionId:opened.body.sessionId,studentIds:['qa-checkin'],status:'ABSENT'}):await h.qr.POST(new Request('http://127.0.0.1/api/qr',{method:'POST',body:JSON.stringify({token,englishFullName:'QA Checkin'})}));const status=response.status;assert.ok([200,201].includes(status),JSON.stringify(response.body));measurements.push({scenario,ms:performance.now()-began,dbMs:h.stats.queries.reduce((sum,q)=>sum+q.ms,0),queryCount:h.stats.queries.length,status});}
// Calendar latency is injected and explicitly labelled, never a staging speed claim.
const calendar=calendarHarness(null,{source:before,providerDelayMs:60});
calendar.sqlite.exec("UPDATE classes SET status='ARCHIVED'; UPDATE lesson_instances SET status='ACTIVE' WHERE id='source'; UPDATE lesson_instances SET status='CANCELLED' WHERE id='replacement'");
start=performance.now();const restored=await calendar.call({action:'restore_class',classId:'class'});const saveMs=performance.now()-start;await calendar.drain();
measurements.push({scenario:'restore_with_fake_calendar',injectedProviderDelayMs:60,saveMs,backgroundCompletionMs:performance.now()-start,status:restored.body.calendarSync,providerRequests:calendar.requests.length,liveEvents:calendar.live().length});calendar.sqlite.close();
const result={phase,baseline,fixture:{classes:12,students:144,closedSessions:96,historyRecords:1152,notes:'Plus the existing two-slot lifecycle fixture. Five sequential route samples and three browser refresh samples; no stress test. Auth is a local fixture, not real cookie/network timing.'},measurements,browser:[]};
if(process.argv.includes('--browser')) {
  const playwright=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH??createRequire(import.meta.url).resolve('playwright-core')).href);
  const {chromium}=playwright.default??playwright;
  const staticDir=resolve(output,'node_modules');await mkdir(staticDir,{recursive:true});
  const css=await postcss([tailwind()]).process(await readFile('app/globals.css','utf8'),{from:'app/globals.css'});
  await writeFile(staticDir+'/fixture.css',css.css);
  const pagePath=resolve('app/page.tsx');
  await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Home from ${JSON.stringify(pagePath)};createRoot(document.getElementById('root')).render(<Home/>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,outfile:staticDir+'/fixture.js',format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},tsconfig:'tsconfig.json',plugins:phase==='before'?[{name:'before-home',setup(b){b.onLoad({filter:/\/app\/page\.tsx$/},async()=>({contents:baselineSource('app/page.tsx'),loader:'tsx',resolveDir:resolve('app')}));}}]:[]});
  let requests=[],delay=0,refreshCounter=0;
  const server=createServer(async(req,res)=>{try {
    const began=performance.now(),url=new URL(req.url,'http://127.0.0.1');let response;
    if(url.pathname==='/api/app') {if(delay)await new Promise(resolve=>setTimeout(resolve,delay));response=req.method==='POST'?Response.json((await h.call(JSON.parse(await readBody(req)))).body):await h.get(request(req.url));if(delay&&req.method==='GET'){const body=await response.json();body.user.username=`QA_REFRESH_${++refreshCounter}`;response=Response.json(body);}}
    else if(url.pathname==='/api/reports/pdf')response=await h.pdf(request(req.url));
    else if(url.pathname==='/api/zoom-schedule')response=await h.zoom(request(req.url));
    else if(url.pathname==='/api/google-calendar')response=Response.json({connected:false,calendarSyncDefaultEnabled:false});
    else if(url.pathname==='/fixture.js'){res.setHeader('Content-Type','text/javascript');res.end(await readFile(staticDir+'/fixture.js'));return;}
    else if(url.pathname==='/fixture.css'){res.setHeader('Content-Type','text/css');res.end(await readFile(staticDir+'/fixture.css'));return;}
    else{res.setHeader('Content-Type','text/html');res.end('<link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>');return;}
    res.statusCode=response.status;for(const [key,value]of response.headers)res.setHeader(key,value);const bytes=Buffer.from(await response.arrayBuffer());res.end(bytes);requests.push({path:url.pathname,method:req.method,ms:performance.now()-began,bytes:bytes.length});
  }catch(error){res.statusCode=500;res.end(String(error));}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
  try {
    for(const role of ['MAIN_ADMIN','TEACHER']) {
      h.setRole(role);requests=[];const page=await browser.newPage({viewport:{width:1440,height:960}});const errors=[];page.on('pageerror',error=>errors.push(error.message));
      start=performance.now();await page.goto(`http://127.0.0.1:${server.address().port}`);await page.locator('main h1').waitFor();
      result.browser.push({role,scenario:'initial_dashboard_render',ms:performance.now()-start,requests:[...requests],errors});
      const navigation=['Students',role==='TEACHER'?'My Classes':'Classes','Timetable',role==='TEACHER'?'My Attendance':'QR Attendance','Attendance History','Reports','Zoom Schedule',...(role==='TEACHER'?['Settings']:[])];
      for(const label of navigation) {requests=[];start=performance.now();await page.locator('nav').getByRole('button',{name:label,exact:true}).click();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));result.browser.push({role,scenario:`navigate_${label}`,ms:performance.now()-start,requests:[...requests],errors:[...errors]});}
      for(let sample=0;sample<3;sample++) {requests=[];delay=200;refreshCounter=100+sample*10;start=performance.now();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await new Promise(resolve=>setTimeout(resolve,130));await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.getByText(`QA_REFRESH_${100+sample*10+(phase==='before'?2:1)}`,{exact:true}).waitFor();const acceptedRenderMs=performance.now()-start;await new Promise(resolve=>setTimeout(resolve,150));result.browser.push({role,scenario:'overlapping_focus_refresh',sample,injectedApiDelayMs:200,acceptedRenderMs,requests:[...requests]});delay=0;}
      assert.deepEqual(errors,[],'actual Home/child components must render without page errors');
      await page.close();
    }
  } finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
}
h.close();await writeFile(`${output}/${phase}.json`,JSON.stringify(result,null,2));console.log(`Local QA audit saved: work/performance-qa/${phase}.json`);
async function readBody(req){let body='';for await(const chunk of req)body+=chunk;return body;}
