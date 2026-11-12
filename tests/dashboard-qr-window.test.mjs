import test from 'node:test';
import assert from 'node:assert/strict';
import {compile,read} from './support/qr-workflow-runtime.mjs';
const time=compile(await read('lib/lesson-time.ts'),{},'return {malaysiaLessonWindow};');
const window=compile(await read('lib/lesson-qr-window.ts'),time,'return {qrWindow};');
const source=await read('components/teacher-weekly-board.tsx');
const start=source.indexOf('function lessonScanWindow'),end=source.indexOf('function secondaryBadge');
const {primaryStatus}=compile(source.slice(start,end),window,'return {primaryStatus};');
for(const type of ['REGULAR','REPLACEMENT','EXTRA'])test(`${type} Dashboard exact window, grace, saved earlier deadline, CLOSED and revoked`,()=>{
 const lesson={date:'2026-10-19',startTime:'18:00',endTime:'18:30',status:'ACTIVE',type,attendanceState:'NOT_RECORDED'};
 assert.equal(primaryStatus(lesson,'2026-10-19',1079.999),'UPCOMING');
 assert.equal(primaryStatus(lesson,'2026-10-19',1080),'NOW');
 assert.equal(primaryStatus(lesson,'2026-10-19',1124.999),'NOW');
 assert.equal(primaryStatus(lesson,'2026-10-19',1125),'ATTENDANCE REQUIRED');
 assert.equal(primaryStatus({...lesson,attendanceState:'OPEN'},'2026-10-20',0),'ATTENDANCE REQUIRED');
 assert.equal(primaryStatus({...lesson,qrExpiresAt:'2026-10-19T10:05:00Z'},'2026-10-19',1085),'ATTENDANCE REQUIRED');
 assert.equal(primaryStatus({...lesson,qrBlocked:true},'2026-10-19',1081),'ATTENDANCE REQUIRED');
 assert.equal(primaryStatus({...lesson,attendanceState:'CLOSED'},'2026-10-19',1081),'COMPLETED');
 assert.equal(primaryStatus({...lesson,status:'CANCELLED'},'2026-10-19',1081),'CANCELLED');
});
test('overnight Substitute uses exact occurrence schedule through next-day grace',()=>{
 const lesson={date:'2026-10-19',startTime:'23:30',endTime:'00:30',status:'ACTIVE',type:'EXTRA',substituteTeacherId:'sub',attendanceState:'OPEN'};
 assert.equal(primaryStatus(lesson,'2026-10-20',44.999),'NOW');
 assert.equal(primaryStatus(lesson,'2026-10-20',45),'ATTENDANCE REQUIRED');
});
test('Dashboard actual attendance handler selects QR during grace and Manual after cutoff',async()=>{
 const page=await read('components/workspace/brightpath-workspace.tsx');const start=page.indexOf('  async function openDashboardAttendance('),end=page.indexOf('  async function logout(',start);
 const row={occurrence_key:'lesson',class_id:'class',lesson_date:'2026-10-19',start_time:'18:00',end_time:'18:30',attendance_state:'NOT_RECORDED'};
 for(const [now,mode] of [['2026-10-19T10:44:59.999Z','QR'],['2026-10-19T10:45:00Z','MANUAL']]){
  const sent=[];const handler=compile(page.slice(start,end),{data:{attendanceLessons:[row]},qrWindow:row=>window.qrWindow(row,Date.parse(now)),malaysiaLessonTiming:()=>({ended:true}),dashboardAttendanceLock:{current:''},setDashboardBusy(){},resolveDashboardAttendanceOccurrence:async()=> 'lesson',post:async body=>{sent.push(body);return {session:{id:'session'}};},setActiveSession(){},load:async()=>{},showNotice(){}},'return openDashboardAttendance;');
  assert.equal(await handler({key:'lesson'}),true);assert.equal(sent[0].attendanceMode,mode);assert.equal(sent[0].occurrenceId,'lesson');
 }
});
test('Dashboard schedules an exact next QR expiry wake without disabling existing refresh',()=>{
 let now=Date.parse('2026-10-19T10:44:59.999Z'),delay,wake,updated;
 class Clock extends Date{static now(){return now;}}
 const start=source.indexOf('  const [clock,setClock]'),end=source.indexOf('  const dateInputRef',start);
 const row={lesson_date:'2026-10-19',start_time:'18:00',end_time:'18:30'};
 compile(source.slice(start,end),{Date:Clock,props:{upcoming:[row],attendanceLessons:[]},useState:()=>[now,value=>{updated=value;}],malaysiaNow:()=>({date:'2026-10-19',minutes:1124.999}),useEffect:fn=>fn(),...window,window:{setTimeout:(fn,ms)=>{wake=fn;delay=ms;},clearTimeout(){},addEventListener(){},removeEventListener(){}}});
 assert.equal(delay,1);now++;wake();assert.equal(updated,now);
});
