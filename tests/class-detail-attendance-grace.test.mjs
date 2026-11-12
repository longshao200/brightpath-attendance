import assert from 'node:assert/strict';
import test from 'node:test';
import {read, compile, qrHarness} from './support/qr-workflow-runtime.mjs';
import {intervalsOverlap} from '../lib/zoom-scheduling.mjs';
import {component, elements, text, primitives} from './support/component-runtime.mjs';
import {strictZoomOverlap} from '../lib/zoom-account-occupancy.mjs';
const time = compile(await read('lib/lesson-time.ts'), {}, 'return {malaysiaLessonWindow, malaysiaLessonTiming};');
const {qrWindow} = compile(await read('lib/lesson-qr-window.ts'), time, 'return {qrWindow};');
const source = await read('lib/class-detail-attendance.ts');
const {classDetailAttendanceState: state} = compile(source, {qrWindow}, 'return {classDetailAttendanceState};');
const end = Date.parse('2026-10-19T10:30:00Z');
const cutoff = end + 15 * 60_000;
const row = {lesson_date:'2026-10-19',start_time:'18:00',end_time:'18:30',attendance_state:'NOT_RECORDED'};
for (const type of ['REGULAR','REPLACEMENT','EXTRA']) test(`${type}: exact attendance boundaries reuse QR cutoff without changing lesson timing`, () => {
  const lesson = {...row,type};
  for (const now of [end-1000,end,end+1,end+5*60_000,cutoff-1]) {
    assert.equal(state(lesson,now),'AVAILABLE');
    assert.equal(qrWindow(lesson,now).active,true);
  }
  for (const now of [cutoff,cutoff+1]) assert.equal(state(lesson,now),'NOT_RECORDED');
  assert.equal(state(lesson,end-31*60_000),'UPCOMING');
  assert.equal(time.malaysiaLessonTiming(row.lesson_date,row.start_time,row.end_time,end).ended,true);
  assert.equal(time.malaysiaLessonWindow(row.lesson_date,row.start_time,row.end_time).end.getTime(),end);
});
test('overnight effective end and PostgreSQL seconds retain the same 15-minute UI cutoff', () => {
  const lesson={...row,start_time:'23:00:00',end_time:'01:00:00'};
  const deadline=Date.parse('2026-10-20T01:15:00+08:00');
  assert.equal(state(lesson,deadline-1),'AVAILABLE');
  assert.equal(state(lesson,deadline),'NOT_RECORDED');
});
test('OPEN, expired/revoked QR, CLOSED and cancelled/replaced states never become a fresh start', () => {
  for (const now of [end,cutoff-1,cutoff,cutoff+60_000]) {
    for (const qr of [{},{qr_expires_at:new Date(end-1).toISOString()},{revoked:1}]) {
      const session={id:'session',status:'OPEN',...qr};
      assert.equal(state({...row,session,session_id:session.id},now),'OPEN');
      assert.equal(qrWindow({...row,...qr},cutoff).active,false);
    }
    assert.equal(state({...row,session:{status:'CLOSED'}},now),'CLOSED');
    assert.equal(state({...row,attendance_state:'CLOSED'},now),'CLOSED');
    for (const status of ['CANCELLED','REPLACED']) {
      assert.equal(state({...row,occurrence_status:status,session:{status:'OPEN'}},now),status);
      assert.equal(state({...row,attendance_state:status},now),status);
    }
  }
});
test('clock schedules an automatic render at end+15 and cleans up on unmount', () => {
  let now=end, value=now, effect, timer, listener, cleared=false, removed=false;
  class Clock extends Date { static now(){return now;} }
  const window={setTimeout(fn,delay){timer={fn,delay};return 7;},clearTimeout(id){assert.equal(id,7);cleared=true;},addEventListener(name,fn){assert.equal(name,'focus');listener=fn;},removeEventListener(name,fn){assert.equal(fn,listener);removed=true;}};
  const {useClassDetailAttendanceClock: hook}=compile(source,{qrWindow,Date:Clock,window,useState:()=>[value,next=>{value=next;}],useEffect:fn=>{effect=fn;}},'return {useClassDetailAttendanceClock};');
  assert.equal(state(row,hook([row])),'AVAILABLE');
  const cleanup=effect();assert.equal(timer.delay,0);timer.fn();assert.equal(timer.delay,15*60_000);
  now=cutoff;timer.fn();assert.equal(value,cutoff);
  assert.equal(state(row,hook([row])),'NOT_RECORDED');
  cleanup();assert.ok(cleared&&removed);
});
test('Class Detail uses projected actions but leaves Calendar and cancellation availability on existing lesson state', async () => {
  const page=await read('components/workspace/brightpath-workspace.tsx');
  const detail=page.slice(page.indexOf('function ClassDetail('),page.indexOf('function ClassDetail(')+35000);
  assert.match(detail,/classDetailAttendanceState\(row, attendanceNow\)/);
  assert.match(detail,/useClassDetailAttendanceClock\(data.attendanceLessons\)/);
  assert.match(detail,/row.lesson_action_state === "AVAILABLE"/);
  assert.match(detail,/includes\(String\(row.lesson_action_state\)\)/);
  assert.match(detail,/state === "OPEN" && session[\s\S]*openLive\(session\)/);
});
test('12:00–15:00 and 15:00–16:00 Zoom bookings remain adjacent', () => {
  for (const overlaps of [intervalsOverlap,strictZoomOverlap]) {
    assert.equal(overlaps('12:00','15:00','15:00','16:00'),false);
    assert.equal(overlaps('12:00','15:00','14:59','16:00'),true);
  }
});
for(const type of ['REGULAR','REPLACEMENT','EXTRA']) test(`${type}: Start QR API accepts grace and rejects exactly cutoff`,async t=>{
  const h=await qrHarness(t);
  if(type==='EXTRA') await h.exec("UPDATE lesson_instances SET type='EXTRA' WHERE id='lesson'");
  if(type==='REPLACEMENT') {
    await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='lesson'");
    await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id) VALUES('replacement','class','alice','REPLACEMENT','2026-10-19','18:00','18:30','lesson')");
  }
  const occurrenceId=type==='REPLACEMENT'?'replacement':'lesson';
  h.clock('2026-10-19T10:45:00Z');
  assert.equal((await h.app({action:'start_session',classId:'class',lessonDate:'2026-10-19',occurrenceId,attendanceMode:'QR'})).status,400);
  h.clock('2026-10-19T10:44:59Z');
  const started=await h.app({action:'start_session',classId:'class',lessonDate:'2026-10-19',occurrenceId,attendanceMode:'QR'});
  assert.equal(started.status,201,JSON.stringify(started));
  assert.equal(started.body.session.status,'OPEN');
  assert.equal(new Date((await h.exec("SELECT expires_at FROM attendance_sessions")).results[0].expires_at).getTime(),cutoff);
});

test('actual Class Detail buttons transition QR → Manual and continue an existing OPEN session', async () => {
  const page=await read('components/workspace/brightpath-workspace.tsx');
  const start=page.indexOf('  function lessonActions(');
  const source=page.slice(start,page.indexOf('  return (',start));
  const calls=[];
  const actions=component(source,{...primitives(source),lessonAccess:()=>({canOperate:true}),busy:'',start:(row,mode='QR')=>calls.push(mode),setCancelLessonTarget(){},close(){},openLive:session=>calls.push(session.id),linkedReplacement:()=>undefined},'lessonActions');
  for (const now of [end-1000,end,end+60_000,cutoff-1,cutoff]) {
    const lesson={...row,lesson_action_state:'NOT_RECORDED'};
    const tree=actions(lesson,state(lesson,now));
    assert.match(text(tree),now<cutoff?/Start QR/:/Manual Attendance/);
    elements(tree).find(node=>node.type==='Button').props.onClick();
    assert.equal(calls.pop(),now<cutoff?'QR':'MANUAL');
  }
  const session={id:'existing',status:'OPEN',qr_expires_at:new Date(end).toISOString()};
  const lesson={...row,session,session_id:session.id};
  const tree=actions(lesson,state(lesson,cutoff),session);
  assert.match(text(tree),/Continue Attendance/);
  tree.props.onClick();assert.equal(calls.pop(),'existing');
});
