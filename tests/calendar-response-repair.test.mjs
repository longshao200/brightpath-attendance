import {classRosterStudents} from "../lib/class-roster-order.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFile } from 'node:fs/promises';
import { compile } from './support/route-runtime.mjs';
import { fixture, action, route, between } from './support/attendance-integrity-runtime.mjs';
import { timetablePdfBands } from '../lib/timetable-pdf-pages.mjs';

const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
const timetable = await readFile(new URL('../components/teacher-timetable.tsx', import.meta.url), 'utf8');

test('actual Class status SQL prioritizes Google connection over pending/failed lesson links', t => {
  const h = fixture(t);
  h.sqlite.exec("CREATE TABLE teacher_calendar_connections(teacher_id TEXT,provider TEXT); UPDATE classes SET calendar_sync_enabled=1; UPDATE lesson_instances SET lesson_date='2099-10-08',calendar_sync_enabled=1; INSERT INTO lesson_calendar_links(id,lesson_instance_id,sync_status) VALUES('qa-link','qa-occurrence','PENDING')");
  const expressions = [...route.matchAll(/CASE WHEN c.calendar_sync_enabled=0 THEN 'CALENDAR_OFF'[\s\S]*?END AS calendar_status/g)].map(m => m[0]);
  assert.equal(expressions.length, 2);
  for (const expression of expressions) {
    const status = () => h.sqlite.prepare(`SELECT ${expression} FROM classes c WHERE c.id='qa-class'`).get().calendar_status;
    assert.equal(status(), 'NOT_CONNECTED');
    h.sqlite.exec("INSERT INTO teacher_calendar_connections VALUES('alice','OTHER')");
    assert.equal(status(), 'NOT_CONNECTED');
    h.sqlite.exec("INSERT INTO teacher_calendar_connections VALUES('alice','GOOGLE')");
    assert.equal(status(), 'SYNCING');
    h.sqlite.exec("UPDATE lesson_calendar_links SET sync_status='FAILED'");
    assert.equal(status(), 'SYNC_FAILED');
    h.sqlite.exec("UPDATE classes SET calendar_sync_enabled=0");
    assert.equal(status(), 'CALENDAR_OFF');
    h.sqlite.exec("DELETE FROM teacher_calendar_connections; UPDATE classes SET calendar_sync_enabled=1; UPDATE lesson_calendar_links SET sync_status='PENDING'");
  }
});

for (const mode of ['QR','MANUAL']) test(`actual start_session ${mode} retains exact session, roster and Calendar failure feedback`, async t => {
  const h = fixture(t);
  h.sqlite.exec("DELETE FROM attendance_records; DELETE FROM attendance_sessions");
  let calendarCalls = 0;
  const loadAuthorizedOccurrenceRoster = compile(between(route, 'function loadAuthorizedOccurrenceRoster(', 'const sessionRosterSql'), {}, 'return loadAuthorizedOccurrenceRoster;');
  class QaDate extends Date { constructor(...args){super(...(args.length?args:[Date.parse("2026-10-08T12:30:00Z")]));} static now(){return Date.parse("2026-10-08T12:30:00Z");} }
  const deps = { ...h.deps, Date:QaDate, loadAuthorizedOccurrenceRoster,
    request: new Request('https://qa.invalid/api/app'),
    randomToken: () => 'qa-new-token', sha256: async () => 'qa-new-hash',
    malaysiaLessonTiming: () => ({ active: mode === 'QR', ended: mode === 'MANUAL' }),
    malaysiaLessonWindow: () => ({ end: new Date('2099-10-08T13:00:00Z') }),
    canManageUnclaimedTeamOccurrence: async () => false,
    syncLessonToGoogle: async id => { assert.equal(id, 'qa-occurrence'); calendarCalls++; return { status: 'FAILED' }; },
    calendarSyncFeedback: sync => ({ calendarSync: sync.status, calendarWarning: 'QA Calendar failed' }),
  };
  const run = compile(`async function run(user,body){${action('start_session','edit_session')}}`, deps, 'return run;');
  const body = { classId: 'qa-class', occurrenceId: 'qa-occurrence', lessonDate: '2026-10-08', attendanceMode: mode };
  const started = performance.now();
  const response = await run(h.teacher('bob'), body);
  const elapsed = performance.now() - started;
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.calendarSync, 'FAILED'); assert.equal(result.calendarWarning, 'QA Calendar failed');
  assert.equal(result.session.lesson_instance_id, 'qa-occurrence'); assert.equal(result.roster.length, 3);
  assert.equal(result.session.qr_available, mode === 'QR' ? 1 : 0);
  const retried = await (await run(h.teacher('bob'), body)).json();
  assert.equal(retried.existing, true); assert.equal(calendarCalls, 1);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM attendance_sessions').get().n, 1);
  console.info('repair_fixture_timing', { operation: 'start_session', mode, elapsed_ms: Number(elapsed.toFixed(2)), backend: 'in-memory SQLite; mock Calendar' });
});

test('actual Enrol and Manual Attendance preserve effective roster and QR record evidence', async t => {
  const h = fixture(t);
  h.sqlite.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='qa-pending'");
  const enrol = compile(`async function run(user,body){${action('enrol_student','remove_enrolment')}}`, h.deps, 'return run;');
  const start = performance.now();
  const result = await (await enrol(h.teacher('alice'), { classId: 'qa-class', studentId: 'qa-pending' })).json();
  const enrolMs = performance.now() - start;
  assert.equal(result.rosterCount, 3);
  const markStart = performance.now();
  const marked = await (await h.mark(h.teacher('bob'), { sessionId: 'qa-session', studentIds: ['qa-student','qa-pending'], status: 'PRESENT' })).json();
  const markMs = performance.now() - markStart;
  assert.equal(marked.finalized, true);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM attendance_records").get().n,3);
  assert.equal(h.sqlite.prepare("SELECT status FROM attendance_sessions").get().status,"CLOSED");
  const qr = h.sqlite.prepare("SELECT method,check_in_time FROM attendance_records WHERE student_id='qa-student'").get();
  assert.equal(qr.method, 'QR'); assert.equal(qr.check_in_time, '2026-10-08T12:01:00Z');
  console.info('repair_fixture_timing', { operation: 'enrol_student', elapsed_ms: Number(enrolMs.toFixed(2)), backend: 'in-memory SQLite' });
  console.info('repair_fixture_timing', { operation: 'set_attendance', elapsed_ms: Number(markMs.toFixed(2)), backend: 'in-memory SQLite' });
});

test('PDF pagination preserves every measured lane exactly once and keeps large cards intact', () => {
  const points = Array.from({ length: 85 }, (_, i) => 112 + i * 220);
  const bands = timetablePdfBands(points, 1800);
  assert.equal(bands[0].start, points[0]); assert.equal(bands.at(-1).end, points.at(-1));
  bands.forEach((band,i) => { assert.ok(points.includes(band.start)); assert.ok(points.includes(band.end)); assert.ok(band.end-band.start<=1800); if(i)assert.equal(band.start,bands[i-1].end); });
  assert.deepEqual(timetablePdfBands([0,2000,2100],1000),[{start:0,end:2000},{start:2000,end:2100}]);
});

test('UI keeps preference semantics, truthful connection, mutation locks and current roster preview', () => {
  assert.match(page, /connected \? "SYNCING" : "NOT_CONNECTED"/);
  assert.match(page, /useState\(Boolean\(calendarConnection\?\.calendarSyncDefaultEnabled\)\)/);
  assert.match(page, /Boolean\(classRow\.calendar_sync_enabled\)/);
  assert.match(page, /if \(mutationLock\.current\) return/);
  assert.match(page, /if \(!isOpen \|\| !ids\.length \|\| attendanceMutationLock\.current\) return/);
  assert.match(page, /row\.enrolment_status==="ACTIVE"&&row\.student_status==="ACTIVE"/);
  assert.match(page, /view === "attendance" && user\.role === "MAIN_ADMIN"/);
  assert.match(timetable, /aria-current=\{date === today \? "date" : undefined\}/);
  assert.match(timetable, /Asia\/Kuala_Lumpur/);
});

for (const override of [undefined,false,true]) test(`Create Class respects account default and saved override ${override}`, async t => {
  const h = fixture(t);
  h.sqlite.exec("CREATE TABLE teacher_calendar_connections(teacher_id TEXT,provider TEXT,calendar_sync_default_enabled INTEGER); INSERT INTO teacher_calendar_connections VALUES('alice','GOOGLE',1)");
  const deferred = [];
  const deps = { ...h.deps,
    weeklySlotInputs: () => null, stringIds: () => [], validateTeachingTeam: async () => {}, deriveClassWeekday: () => 5,
    malaysiaNow: () => ({date:'2026-10-09'}), addDays: (date,n) => new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10),
    materializeFutureRegularLessons: async () => ({createdIds:[],lessonIds:[]}), deferClassCalendarSync: ids => deferred.push(ids),
    buildEffectiveOccurrences: () => [], buildAttendanceLessons: () => [],
  };
  const create = compile(`async function run(user,body){${action('add_class','edit_class')}}`, deps, 'return run;');
  const start=performance.now();
  const response=await create(h.teacher('alice'),{name:'QA Created',subject:'QA Math',startDate:'2026-10-09',startTime:'10:00',endTime:'11:00',platformType:'OTHER',platformOtherName:'QA Room',...(override===undefined?{}:{calendarSyncEnabled:override})});
  const elapsed=performance.now()-start;
  assert.equal(response.status,201);
  const result=await response.json();const expected=override===false?0:1;
  assert.equal(result.class.calendar_sync_enabled,expected);assert.equal(deferred.length,expected);
  assert.equal(h.sqlite.prepare('SELECT calendar_sync_enabled FROM classes WHERE id=?').get(result.id).calendar_sync_enabled,expected);
  console.info('repair_fixture_timing',{operation:'add_class',override:override??'account_default',elapsed_ms:Number(elapsed.toFixed(2)),backend:'SQLite class SQL; mocked materialization/projection; no provider'});
});

for (const status of ['SYNCING','SYNC_FAILED','CALENDAR_ON']) test(`rendered badge respects saved recipient status independently of legacy Class owner connection ${status}`, () => {
  const source = between(page,'function CalendarStatusBadge(', 'function EmptyState(');
  const js = ts.transpileModule(source, {compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const Badge = new Function('require','CalendarDays','exports',js+';return CalendarStatusBadge;')(() => jsxRuntime,() => null,{});
  const html=renderToStaticMarkup(React.createElement(Badge,{enabled:true,connected:false,status}));
  assert.match(html,/Auto Sync On/);assert.match(html,status==='SYNCING'?/Syncing/:status==='SYNC_FAILED'?/Sync Failed/:/Calendar Not Connected/);assert.doesNotMatch(html,/Calendar synced/);
  const off=renderToStaticMarkup(React.createElement(Badge,{enabled:false,connected:false,status}));
  assert.match(off,/Auto Sync Off/);assert.doesNotMatch(off,/Syncing/);
});

test('actual selected-Class roster expression excludes inactive enrolments and students independent of selected month', () => {
  const expression=page.match(/rows=\{(classRosterStudents\(data\.classStudents\.filter[\s\S]*?)\}\/\>/)?.[1];
  assert.ok(expression);
  const rows=compile('return '+expression,{classRosterStudents,data:{classStudents:[
    {class_id:'mine',english_full_name:'Current Student',enrolment_status:'ACTIVE',student_status:'ACTIVE',level:'F4'},
    {class_id:'mine',english_full_name:'Ended Enrolment',enrolment_status:'INACTIVE',student_status:'ACTIVE'},
    {class_id:'mine',english_full_name:'Archived Student',enrolment_status:'ACTIVE',student_status:'ARCHIVED'},
    {class_id:'other',english_full_name:'Other Class Student',enrolment_status:'ACTIVE',student_status:'ACTIVE'},
  ]},classRow:{id:'mine'}});
  assert.deepEqual(rows,[['Current Student']]);
});

test('actual Manual Attendance handler ignores concurrent repeat and releases lock on failure for retry', async () => {
  const source=between(page,'  async function mark(', '  async function finish(');
  const lock={current:false};let calls=0;let reject;
  const pending=new Promise((resolve,rejectPromise)=>{reject=rejectPromise});
  const busy=[],errors=[];
  const mark=compile(source,{isOpen:true,selected:['student'],attendanceMutationLock:lock,requestVersion:{current:0},appliedVersion:{current:0},session:{id:'session'},setBusy:v=>busy.push(v),setError:v=>errors.push(v),setRoster:()=>{},setSelected:()=>{},post:async()=>{calls++;if(calls===1)return pending;return {roster:[]}}},'return mark;');
  const first=mark('PRESENT');await mark('PRESENT');assert.equal(calls,1);assert.equal(lock.current,true);
  reject(new Error('QA rejected mutation'));await first;assert.equal(lock.current,false);assert.match(errors[0],/QA rejected mutation/);
  await mark('PRESENT');assert.equal(calls,2);assert.deepEqual(busy,[true,false,true,false]);
});
