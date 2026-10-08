import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { classDetailLessonAccess } from '../lib/class-detail-lessons.mjs';

const teacher = { role: 'TEACHER', teacherId: 'alice' };
const classRow = { id: 'class', status: 'ACTIVE', teacher_id: 'alice' };
const slot = { id: 'slot', class_id: 'class', status: 'ACTIVE', assignment_mode: 'TEAM' };
const members = [{ class_id: 'class', teacher_id: 'alice' }, { class_id: 'class', teacher_id: 'bob' }];
const teachers = [{ id: 'alice', status: 'ACTIVE' }, { id: 'bob', status: 'ACTIVE' }];
const lesson = { class_id: 'class', class_slot_id: 'slot', type: 'REGULAR', status: 'ACTIVE', attendance_state: 'UPCOMING', lesson_date: '2026-10-08', start_time: '20:00', end_time: '21:00', occurrence_key: 'key' };
const access = (row = lesson, who = teacher, klass = classRow, schedule = slot, team = members, people = teachers) => classDetailLessonAccess(row, who, klass, schedule, team, people);

test('My Lessons includes available unclaimed shared lessons and both original and substitute assignments', () => {
  assert.deepEqual(access(), { canClaim: true, canOperate: false, inMyLessons: true });
  for (const row of [{ ...lesson, teacher_id: 'alice' }, { ...lesson, teacher_id: 'bob', substitute_teacher_id: 'alice' }, { ...lesson, teacher_id: 'alice', substitute_teacher_id: 'bob' }]) {
    assert.deepEqual(access(row), { canClaim: false, canOperate: true, inMyLessons: true });
  }
  assert.deepEqual(access({ ...lesson, teacher_id: 'bob' }), { canClaim: false, canOperate: false, inMyLessons: false });
});

test('claim availability is scoped to active class, exact TEAM slot, active saved member and regular occurrence', () => {
  const denied = [
    access(lesson, { role: 'MAIN_ADMIN' }),
    access(lesson, { role: 'TEACHER', teacherId: '' }),
    access(lesson, { role: 'TEACHER', teacherId: 'outsider' }),
    access(lesson, teacher, { ...classRow, status: 'ARCHIVED' }),
    access(lesson, teacher, classRow, { ...slot, status: 'DISABLED' }),
    access(lesson, teacher, classRow, { ...slot, assignment_mode: 'FIXED' }),
    access(lesson, teacher, classRow, { ...slot, assignment_mode: 'LEGACY' }),
    access(lesson, teacher, classRow, { ...slot, class_id: 'other' }),
    access(lesson, teacher, classRow, null),
    access(lesson, teacher, classRow, slot, []),
    access(lesson, teacher, classRow, slot, members, [{ id: 'alice', status: 'REMOVED' }]),
    access({ ...lesson, type: 'EXTRA' }),
    access({ ...lesson, class_id: 'other' }),
    access({ ...lesson, class_slot_id: 'other' }),
    access({ ...lesson, substitute_teacher_id: 'bob' }),
  ];
  assert.ok(denied.every(result => result.canClaim === false));
});

test('attendance and lifecycle states never expose Take Lesson', () => {
  for (const state of ['OPEN', 'CLOSED', 'CANCELLED', 'REPLACED']) assert.equal(access({ ...lesson, attendance_state: state }).canClaim, false);
  for (const status of ['CANCELLED', 'REPLACED', 'COMPLETED']) assert.equal(access({ ...lesson, status }).canClaim, false);
  assert.equal(access({ ...lesson, attendance_state: 'AVAILABLE' }).canClaim, true);
  assert.equal(access({ ...lesson, attendance_state: 'NOT_RECORDED' }).canClaim, true);
  assert.equal(access({ ...lesson, attendance_state: 'NOT_RECORDED', session_id: 'open' }).canClaim, false);
  assert.equal(access({ ...lesson, occurrence_status: 'CANCELLED' }).canClaim, false);
});

test('admin retains all lessons and operations; class ownership alone does not grant occurrence operations', () => {
  assert.deepEqual(access({ ...lesson, teacher_id: 'bob' }, { role: 'MAIN_ADMIN' }), { canClaim: false, canOperate: true, inMyLessons: true });
  assert.equal(access({ ...lesson, teacher_id: 'bob' }).canOperate, false);
});

const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
function compile(source, dependencies, exported) {
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  return new Function('require', ...Object.keys(dependencies), `const exports = {};\n${output}\nreturn ${exported};`)(require, ...Object.values(dependencies));
}
function actions() {
  const source = page.slice(page.indexOf('  function lessonActions('), page.indexOf('  function substituteActions('));
  let started, cancelled;
  const icon = () => null;
  const render = compile(source, {
    lessonAccess: access, busy: '', Button: 'button', UsersRound: icon,
    ClipboardCheck: icon, QrCode: icon, CalendarX: icon, Eye: icon, Pencil: icon, RotateCcw: icon,
    data: { weeklySlots: [slot] }, start: (row, mode = 'QR') => { started = { row, mode }; }, setCancelLessonTarget: row => { cancelled = row; },
  }, 'lessonActions');
  return { render, started: () => started, cancelled: () => cancelled };
}

test('Class Detail shows direct Cancel, QR and Manual actions without Take Lesson and passes exact identity', () => {
  const h = actions();
  const upcoming = h.render(lesson, 'UPCOMING');
  assert.match(renderToStaticMarkup(upcoming), /Cancel Lesson/);
  assert.doesNotMatch(renderToStaticMarkup(upcoming), /Take Lesson/);
  upcoming.props.children[1].props.onClick(); assert.equal(h.cancelled(), lesson);
  const available = { ...lesson, attendance_state: 'AVAILABLE' };
  const qr = h.render(available, 'AVAILABLE'); qr.props.children[0].props.onClick();
  assert.deepEqual(h.started(), { row: available, mode: 'QR' });
  const ended = { ...lesson, attendance_state: 'NOT_RECORDED' };
  h.render(ended, 'NOT_RECORDED').props.onClick(); assert.deepEqual(h.started(), { row: ended, mode: 'MANUAL' });
  assert.match(renderToStaticMarkup(h.render({ ...lesson, teacher_id: 'bob' }, 'UPCOMING')), /Assigned teacher only/);
});

test('direct substitute selection permits eligible unclaimed TEAM but retains lifecycle locks', () => {
  const source = page.slice(page.indexOf('  function substituteActions('), page.indexOf('  return (', page.indexOf('  function substituteActions(')));
  const icon = () => null;
  let selected;
  const render = compile(source, { data: { user: teacher, weeklySlots: [slot], classTeachers: members, teachers }, classRow,
    lessonAccess: access, removed: false, malaysiaLessonTiming: () => ({ ended: false }), busy: '',
    Button: 'button', UsersRound: icon, setSubstituteTarget: row => { selected = row; }, removeSubstitute: () => {},
  }, 'substituteActions');
  const result = render(lesson, 'UPCOMING'); assert.match(renderToStaticMarkup(result), /Assign substitute/);
  result.props.children[0].props.onClick(); assert.equal(selected,lesson);
  assert.match(renderToStaticMarkup(render({ ...lesson, substitute_teacher_id: 'bob' }, 'UPCOMING')), /Change substitute/);
  for (const state of ['OPEN','CLOSED','CANCELLED','REPLACED']) assert.equal(render(lesson,state),null);
  assert.equal(render({ ...lesson, class_slot_id: 'wrong' },'UPCOMING'),null);
});

test('Class Detail start sends exact occurrence, opens Attendance and displays claim conflicts', async () => {
  const source = page.slice(page.indexOf('  async function start(row:'), page.indexOf('  async function restoreLesson('));
  const requests=[], opened=[], errors=[], busy=[];
  const deps = { classRow, classAttendanceLock: {current:false}, setBusy: value => busy.push(value), setError: value => errors.push(value), close: () => {}, history: [], viewHistory: () => {}, openLive: session => opened.push(session),
    post: async payload => { requests.push(payload); return { session: { id:'session', status:'OPEN' } }; } };
  const start = compile(source,deps,'start');
  await start({ ...lesson, occurrence_id:'exact' });
  assert.equal(requests[0].action,'start_session'); assert.equal(requests[0].occurrenceId,'exact'); assert.equal(opened.length,1); assert.deepEqual(busy,['key','']);
  const failure=compile(source,{ ...deps, post:async()=>{throw new Error('Another member has taken this lesson.');} },'start');await failure({ ...lesson, occurrence_id:'exact' });assert.equal(errors.at(-1),'Another member has taken this lesson.');
});

test('Class Detail retains My Lessons/All Lessons toggle with no intermediate claim button', () => {
  const detail = page.slice(page.indexOf('function ClassDetail('), page.indexOf('function SubstituteDutyDialog('));
  assert.match(detail, /visibleLessons = lessons\.filter\(\(row\) => showAllLessons \|\| lessonAccess\(row\)\.inMyLessons\)/);
  assert.match(detail, /aria-pressed=\{showAllLessons\}/);
  assert.match(detail, /showAllLessons \? "My Lessons" : "All Lessons"/);
  assert.match(detail, /visibleLessons\.length \? visibleLessons\.map/);
  assert.doesNotMatch(page, /Take Lesson|claimShared\(|takeSharedLesson\(/);
});

test('dashboard My Lessons and weekly count share the Class Detail policy, including substitutes and unclaimed team lessons', () => {
  const source = page.slice(page.indexOf('  function dashboardLessonAccess('), page.indexOf('  const dashboardLessons ='));
  const lookup = compile(source, { classDetailLessonAccess, user: teacher, data: { classes: [classRow], weeklySlots: [slot], classTeachers: members, teachers } }, 'dashboardLessonAccess');
  const rows = [lesson, { ...lesson, teacher_id: 'alice' }, { ...lesson, teacher_id: 'bob', substitute_teacher_id: 'alice' }, { ...lesson, teacher_id: 'bob' }];
  assert.deepEqual(rows.filter(row => lookup(row).inMyLessons), rows.slice(0, 3));
  assert.equal(lookup({ ...lesson, class_id: 'inaccessible' }).canClaim, false);
  const dashboard = page.slice(page.indexOf('  const dashboardLessons ='), page.indexOf('  const dashboardSummary ='));
  assert.match(dashboard, /\.filter\(\(row\) => dashboardLessonAccess\(row\)\.inMyLessons\)/);
  assert.match(dashboard, /currentWeekLessonCount[\s\S]*dashboardLessonAccess\(row\)\.inMyLessons/);
});
