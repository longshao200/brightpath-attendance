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
  for (const state of ['OPEN', 'CLOSED', 'CANCELLED', 'REPLACED', 'NOT_RECORDED']) assert.equal(access({ ...lesson, attendance_state: state }).canClaim, false);
  for (const status of ['CANCELLED', 'REPLACED', 'COMPLETED']) assert.equal(access({ ...lesson, status }).canClaim, false);
  assert.equal(access({ ...lesson, attendance_state: 'AVAILABLE' }).canClaim, true);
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
function actions(ended = false) {
  const source = page.slice(page.indexOf('  function lessonActions('), page.indexOf('  function substituteActions('));
  let started;
  const icon = () => null;
  const render = compile(source, {
    lessonAccess: access, malaysiaLessonTiming: () => ({ ended }), busy: '',
    Button: 'button', UsersRound: icon,
    ClipboardCheck: icon, QrCode: icon, CalendarX: icon, Eye: icon, Pencil: icon, RotateCcw: icon,
    data: { weeklySlots: [slot] }, start: row => { started = row; }, setCancelLessonTarget: () => {},
  }, 'lessonActions');
  return { render, started: () => started };
}

test('Class Detail shows direct cancellation and QR actions for the exact unclaimed occurrence', () => {
  const h = actions();
  const upcoming = h.render(lesson, 'UPCOMING');
  assert.match(renderToStaticMarkup(upcoming), /Cancel Lesson/);
  assert.doesNotMatch(renderToStaticMarkup(upcoming), /Take Lesson/);
  const available = h.render({ ...lesson, attendance_state: 'AVAILABLE' }, 'AVAILABLE');
  assert.match(renderToStaticMarkup(available), /Start QR/);
  available.props.children[0].props.onClick();
  assert.equal(h.started().occurrence_key, lesson.occurrence_key);
  assert.match(renderToStaticMarkup(h.render({ ...lesson, teacher_id: 'bob' }, 'UPCOMING')), /Assigned teacher only/);
  assert.doesNotMatch(renderToStaticMarkup(actions(true).render(lesson, 'AVAILABLE')), /Start QR/);
});

test('Class Detail resolves a synthetic slot before starting Attendance and never claims on the client', async () => {
  const detail = page.slice(page.indexOf('function ClassDetail('), page.indexOf('function SubstituteDutyDialog('));
  const source = detail.slice(detail.indexOf('  async function start('), detail.indexOf('  async function restoreLesson('));
  const payloads = [], busy = [], errors = [], opened = [];
  const start = compile(source, { setBusy: value => busy.push(value), setError: value => errors.push(value), classRow,
    post: async payload => { payloads.push(payload); return payload.action === 'ensure_regular_occurrence' ? { occurrence: { id: 'resolved' } } : { session: { id: 'session' } }; },
    close: () => {}, openLive: row => opened.push(row), history: [], viewHistory: () => {},
  }, 'start');
  await start(lesson);
  assert.deepEqual(payloads.map(row => row.action), ['ensure_regular_occurrence', 'start_session']);
  assert.equal(payloads[0].classSlotId, 'slot');
  assert.equal(payloads[1].occurrenceId, 'resolved');
  assert.equal(opened[0].id, 'session'); assert.deepEqual(busy, ['key', '']);
  assert.doesNotMatch(detail, /claim_shared_occurrence|Take Lesson/);
});

test('Class Detail wires Teacher view toggle and restricts unclaimed substitute selection to eligible team members', () => {
  const detail = page.slice(page.indexOf('function ClassDetail('), page.indexOf('function SubstituteDutyDialog('));
  assert.match(detail, /visibleLessons = lessons\.filter\(\(row\) => showAllLessons \|\| lessonAccess\(row\)\.inMyLessons\)/);
  assert.match(detail, /aria-pressed=\{showAllLessons\}/);
  assert.match(detail, /showAllLessons \? "My Lessons" : "All Lessons"/);
  assert.match(detail, /visibleLessons\.length \? visibleLessons\.map/);
  assert.match(detail, /slot\?\.assignment_mode === "TEAM" && !row\.teacher_id && !row\.substitute_teacher_id && !lessonAccess\(row\)\.canClaim/);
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

test('authorized unclaimed team lessons directly expose Assign substitute, with terminal/ended limits', () => {
  const detail = page.slice(page.indexOf('  function substituteActions('), page.indexOf('  return (', page.indexOf('  function substituteActions(')));
  const icon = () => null;
  const render = compile(detail, { data: { weeklySlots: [slot], classTeachers: members, teachers, user: teacher }, lessonAccess: access,
    malaysiaLessonTiming: () => ({ ended: false }), removed: false, classRow, Button: 'button', UsersRound: icon, busy: '', setSubstituteTarget: () => {}, removeSubstitute: () => {},
  }, 'substituteActions');
  assert.match(renderToStaticMarkup(render(lesson, 'UPCOMING')), /Assign substitute/);
  assert.match(renderToStaticMarkup(render({ ...lesson, substitute_teacher_id: 'bob' }, 'UPCOMING')), /Change substitute/);
  assert.match(renderToStaticMarkup(render({ ...lesson, substitute_teacher_id: 'bob' }, 'UPCOMING')), /Remove Substitute/);
  for (const state of ['OPEN', 'CLOSED', 'CANCELLED', 'REPLACED']) assert.equal(render(lesson, state), null);
  assert.equal(render({ ...lesson, attendance_state: 'NOT_RECORDED' }, 'NOT_RECORDED'), null);
});
