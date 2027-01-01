// Reproducible local audit. No live providers, staging connection or deployment.
// node scripts/measure-system-performance.mjs before|after [--browser]
import { sourceOf } from '../tests/support/app-source.mjs';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {systemPerformanceFixture,profileDatabase} from '../tests/support/system-performance-runtime.mjs';
import {zoomRepairFixture} from '../tests/support/zoom-repair-runtime.mjs';
import {compile} from '../tests/support/route-runtime.mjs';
import {strip} from '../tests/support/cross-account-runtime.mjs';
import {reportMonthWindow} from '../lib/report-month.mjs';
import {zoomMeetingJoinUrl} from '../lib/zoom-schedule-projection.mjs';
const phase=process.argv[2]??'after',baseline=process.env.PERFORMANCE_BASE_SHA??'14ca86c830363ed9e29cc46f86ab7041db9e85ce';
assert.ok(['before','after'].includes(phase));assert.match(baseline,/^[a-f0-9]{7,40}$/);
const source=async path=>phase==='before'?execFileSync('git',['show',`${baseline}:${path}`],{encoding:'utf8'}):sourceOf(path);
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const cleanups=[],measurements=[];const t={after:fn=>cleanups.push(fn)};
await mkdir('work/system-performance',{recursive:true});
try{
 const h=await systemPerformanceFixture(t,{appSource:await source('app/api/app/route.ts'),pdfSource:await source('app/api/reports/pdf/route.ts'),restoreSource:await source('lib/zoom-restore-provider.ts')});
 const profile=profileDatabase(h.db,40);
 const measure=async(actor,workflow,fn,{samples=5,expected=[200],providerCount=()=>h.providerCalls()}={})=>{
  const data=[];
  for(let i=0;i<samples;i++){
   await h.drain();profile.reset();const count=providerCount(),started=performance.now(),response=await fn(i);
   const completed=performance.now(),apiMs=completed-started;
   if(!expected.includes(response.status))assert.fail(`${workflow}: ${response.status} ${await response.text()}`);
   const bytes=(await response.arrayBuffer()).byteLength;
   // Finish deferred fake-provider work before the next measurement.
   const peak=profile.peak();await h.drain();
   const queries=profile.queries.filter(q=>q.start<=completed).map(q=>({...q,start:q.start-started,end:q.end-started}));
   data.push({apiMs,bytes,status:response.status,queryCount:queries.length,queryExecutionMs:queries.reduce((sum,q)=>sum+q.executionMs,0),peakQueries:peak,providerCalls:providerCount()-count,serverTiming:response.headers.get('server-timing'),queries});
  }
  const item={actor,workflow,apiMedianMs:median(data.map(d=>d.apiMs)),queryExecutionMedianMs:median(data.map(d=>d.queryExecutionMs)),samples:data};measurements.push(item);console.log(`${actor}: ${workflow} ${item.apiMedianMs.toFixed(1)} ms`);return item;
 };
 const get=(actor,date=h.today)=>h.callRequest(h.request(actor,`/api/app?weekStart=${date}`));
 const post=(actor,body)=>h.callRequest(h.request(actor,'/api/app',body));
 const slot=(id,date=h.today,time='09:00')=>({id,startDate:date,weekday:new Date(`${date}T00:00:00Z`).getUTCDay(),startTime:time,endTime:'10:00',assignmentMode:'FIXED',teacherIds:['qa-junwei'],platformType:'OTHER',platformOtherName:'QA Room',status:'ACTIVE'});
 if(!process.argv.includes('--mutations-only'))for(const actor of ['qa-admin','ngck']){
  await get(actor); // warm only, not a timing sample
  await measure(actor,'Dashboard / My Classes / Timetable bootstrap',()=>get(actor));
  await measure(actor,'Dashboard refresh',()=>get(actor));
  await measure(actor,'Timetable / Dashboard next week',()=>get(actor,h.deps.addDays(h.today,7)));
  await measure(actor,'Class Detail authoritative roster',()=>post(actor,{action:'class_roster',classId:'perf-class-0'}));
  await measure(actor,'Students server search',()=>post(actor,{action:'search_students',classId:'perf-class-0',query:'Performance'}));
  const month=reportMonthWindow(h.today.slice(0,7));
  for(const type of ['class','student','class_students',...(actor==='qa-admin'?['teacher']:[])]){
   const path=`/api/reports/pdf?type=${type}&id=all&month=${h.today.slice(0,7)}&start=${month.start}&end=${month.end}&layout=monthly`;
   await measure(actor,`Reports ${type} PDF`,()=>h.pdf(h.request(actor,path)));
  }
  const weekStart=h.deps.addDays(h.today,-((new Date(`${h.today}T00:00:00Z`).getUTCDay()+6)%7)),weekEnd=h.deps.addDays(weekStart,6);
  await measure(actor,'Reports Class weekly PDF',()=>h.pdf(h.request(actor,`/api/reports/pdf?type=class&id=all&start=${weekStart}&end=${weekEnd}&layout=weekly`)));
  await measure(actor,'Class Student List XLSX',()=>h.excel(h.request(actor,`/api/reports/excel?type=class_students&id=all&month=${h.today.slice(0,7)}`)),{samples:3});
 }
 // Mutations use one controlled observation and preserve their original order.
 for(const [actor,prefix]of [['qa-admin','perf-admin'],['ngck','perf-teacher']]){
  const classId=actor==='qa-admin'?'00000000-0000-4000-8000-000000000001':'00000000-0000-4000-8000-000000000002',future=h.deps.addDays(h.today,7),base={name:`Synthetic ${prefix}`,subject:'Math',teacherId:'qa-junwei',teacherIds:['qa-junwei','qa-ngck'],startDate:future,calendarSyncEnabled:false};
  await measure(actor,'Create Class / Save',()=>post(actor,{...base,action:'add_class',mutationId:classId,weeklySlots:[slot(`${classId}-slot`,future)]}),{samples:1,expected:[201]});
  await measure(actor,'Edit Class / Save',()=>post(actor,{...base,action:'edit_class',classId,name:`Updated ${prefix}`,weeklySlots:[slot(`${classId}-slot`,future)]}),{samples:1});
  const added=slot(`${classId}-added`,h.deps.addDays(future,1));
  await measure(actor,'Weekly Slot add',()=>post(actor,{...base,action:'edit_class',classId,weeklySlots:[slot(`${classId}-slot`,future),added]}),{samples:1});
  await measure(actor,'Weekly Slot update',()=>post(actor,{...base,action:'edit_class',classId,weeklySlots:[slot(`${classId}-slot`,future,'08:00'),added]}),{samples:1});
  await measure(actor,'Weekly Slot remove',()=>post(actor,{...base,action:'edit_class',classId,weeklySlots:[slot(`${classId}-slot`,future,'08:00')]}),{samples:1});
  await measure(actor,'Students enrolment',()=>post(actor,{action:'enrol_student',classId,studentId:'qa-student-3'}),{samples:1});
  await measure(actor,'Extra',()=>post(actor,{action:'schedule_lesson',classId,teacherId:'qa-ngck',type:'EXTRA',lessonDate:h.deps.addDays(future,2),startTime:'16:00',endTime:'17:00',calendarSyncEnabled:false}),{samples:1,expected:[201]});
  const original=(await h.exec("SELECT id,lesson_date FROM lesson_instances WHERE class_id=? AND type='REGULAR' AND status='ACTIVE' ORDER BY lesson_date LIMIT 1",[classId])).results[0];
  await measure(actor,'Replacement',()=>post(actor,{action:'schedule_lesson',classId,teacherId:'qa-ngck',type:'REPLACEMENT',originalOccurrenceId:original.id,originalOccurrenceDate:original.lesson_date,lessonDate:h.deps.addDays(future,3),startTime:'16:00',endTime:'17:00',calendarSyncEnabled:false}),{samples:1,expected:[201]});
  const extra=(await h.exec("SELECT id,lesson_date FROM lesson_instances WHERE class_id=? AND type='EXTRA'",[classId])).results[0];
  await measure(actor,'Cancel Extra',()=>post(actor,{action:'cancel_lesson',classId,occurrenceId:extra.id,lessonDate:extra.lesson_date,reason:'Synthetic performance test'}),{samples:1});
  await measure(actor,'Archive Class',()=>post(actor,{action:'remove_class',classId}),{samples:1});
  await measure(actor,'Restore Class',()=>post(actor,{action:'restore_class',classId}),{samples:1});
 }
 let session,token;
 await measure('ngck','Attendance / Open QR',async()=>{const r=await post('ngck',{action:'start_session',classId:'qa-fixed',occurrenceId:'qa-fixed-occ',lessonDate:h.today});const body=await r.clone().json();session=body.session;token=new URL(body.qrUrl).searchParams.get('token');return r;},{samples:1,expected:[201]});
 await measure('ngck','Attendance roster refresh',()=>post('ngck',{action:'session_roster',sessionId:session.id}));
 const qr=await measure('public','QR roster read',()=>h.callRequest(h.request('','/api/qr?token='+token)));
 assert.equal(qr.samples[0].providerCalls,0);
 await measure('public','QR confirmed check-in',()=>h.callRequest(h.request('','/api/qr',{token,englishFullName:'QA Student 1'})),{samples:1,expected:[201]});
 await measure('ngck','Attendance confirmed update',()=>post('ngck',{action:'set_attendance',sessionId:session.id,studentIds:['qa-student-2'],status:'PRESENT'}),{samples:1});
 await measure('ngck','Finalize',()=>post('ngck',{action:'close_session',sessionId:session.id,lessonNote:'Synthetic performance note'}),{samples:1});
 assert.equal((await h.callRequest(h.request('','/api/qr?token='+token))).status,410);
 const calendarAuth=compile(strip(await readFile('lib/google-calendar-oauth.ts','utf8')),h.deps,'return {requireCalendarTeacher};');
 const settings=compile((await readFile('app/api/google-calendar/route.ts','utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,''),{...h.deps,...calendarAuth},'return GET;');
 await measure('ngck','Settings Calendar status',()=>settings(h.request('ngck','/api/google-calendar')));
 // Separate account identity/provider fixture: real APIs, fake Zoom responses.
 const z=await zoomRepairFixture(t),zp=profileDatabase(z.db,40);
 const zrestore=compile((await source('lib/zoom-restore-provider.ts')).replace(/^import .*;\n/gm,'').replace(/^export /gm,''),{...z.deps,zoomMeetingJoinUrl},'return {restoredZoomLessonProjection};');
 const scheduleSource=await source('app/api/zoom-schedule/route.ts');
 // GET requires only these dependency modules. The original fixture supplies POSTs.
 const {zoomSchedulePermissions,zoomBookingTeacherScope,zoomBookableClassScope}=await import('../lib/zoom-schedule-permissions.mjs');
 const scheduling=await import('../lib/zoom-scheduling.mjs'),replacement=await import('../lib/zoom-replacement-booking.mjs'),occupancy=await import('../lib/zoom-account-occupancy.mjs'),accounts=await import('../lib/zoom-provider-accounts.mjs'),projection=await import('../lib/zoom-schedule-projection.mjs');
 const zd={...z.deps,...zrestore,...scheduling,...replacement,...occupancy,...accounts,...projection,zoomSchedulePermissions,zoomBookingTeacherScope,zoomBookableClassScope,requireUser:z.auth.requireUser,env:{}};delete zd.addDays;
 const zget=compile(scheduleSource.replace(/^import .*;\n/gm,'').replace(/^export /gm,''),zd,'return GET;');
 const zmeasure=async(actor,workflow,fn)=>{
  const samples=[];for(let i=0;i<5;i++){zp.reset();const count=z.calls.length,start=performance.now(),response=await fn();const apiMs=performance.now()-start;if(response.status!==200)assert.fail(await response.text());const bytes=(await response.arrayBuffer()).byteLength;samples.push({apiMs,bytes,queryCount:zp.queries.length,queryExecutionMs:zp.queries.reduce((sum,q)=>sum+q.executionMs,0),peakQueries:zp.peak(),providerCalls:z.calls.length-count,queries:zp.queries.map(q=>({...q,start:q.start-start,end:q.end-start}))});}
  measurements.push({actor,workflow,apiMedianMs:median(samples.map(s=>s.apiMs)),queryExecutionMedianMs:median(samples.map(s=>s.queryExecutionMs)),samples});
 };
 const zrequest=(actor,path)=>new Request(`http://qa.local${path}`,{headers:{cookie:z.cookies[actor]}});
 for(const actor of ['qa-admin','ngck']){
  await zmeasure(actor,'Zoom Schedule load',()=>zget(zrequest(actor,`/api/zoom-schedule?weekStart=${z.date}`)));
  await zmeasure(actor,'Zoom Schedule next week',()=>zget(zrequest(actor,`/api/zoom-schedule?weekStart=${z.deps.addDays(z.date,7)}`)));
  await zmeasure(actor,'Zoom Import listing (fake Zoom)',()=>z.imports.GET(zrequest(actor,'/api/zoom-import')));
 }
 const result={phase,baseline,conditions:{database:'migrated local SQLite',authentication:'real cookie auth routes',delayPerStatementMs:40,date:h.today,seed:{classes:12,students:144,closedSessions:96,historyRecords:1152},samples:'5 reads, 3 XLSX, 1 mutation observation',provider:'fake/local only',staging:'UNMEASURED'},measurements,browser:[]};
 await writeFile(`work/system-performance/${phase}.json`,JSON.stringify(result,null,2));
 if(process.argv.includes('--browser')){
  const {systemBrowserAudit}=await import('./system-performance-browser.mjs');
  // Use a fresh fixture so mutation observations cannot alter browser workload.
  const bh=await systemPerformanceFixture(t,{appSource:await source('app/api/app/route.ts'),pdfSource:await source('app/api/reports/pdf/route.ts'),restoreSource:await source('lib/zoom-restore-provider.ts')}),bz=await zoomRepairFixture(t);
  profileDatabase(bh.db,40);profileDatabase(bz.db,40);
  const browserRequest=(actor,path)=>new Request(`http://qa.local${path}`,{headers:{cookie:bz.cookies[actor]}});
  const browserRestore=compile(strip(await source('lib/zoom-restore-provider.ts')),{...bz.deps,zoomMeetingJoinUrl},'return {restoredZoomLessonProjection};');
  const browserZoomDeps={...zd,...bz.deps,...browserRestore,requireUser:bz.auth.requireUser,env:{}};delete browserZoomDeps.addDays;
  const browserZoomGet=compile(strip(scheduleSource),browserZoomDeps,'return GET;');
  result.browser=await systemBrowserAudit({h:bh,z:bz,source,zget:browserZoomGet,zrequest:browserRequest,cleanups,phase});
 }
 await writeFile(`work/system-performance/${phase}.json`,JSON.stringify(result,null,2));
 console.log(`Saved work/system-performance/${phase}.json`);
}finally{for(const fn of cleanups.reverse())await fn();}
