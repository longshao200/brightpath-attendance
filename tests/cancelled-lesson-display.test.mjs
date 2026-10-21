import test from 'node:test';
import {qrWindow} from './support/qr-window-runtime.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { component, hooks, elements, primitives, text } from './support/component-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import * as geometry from '../lib/timetable-geometry.mjs';
import { attendanceSessionForOccurrence } from '../lib/attendance-occurrence.mjs';
import { applyLessonCancellation } from '../lib/lesson-cancellation-state.mjs';
import { zoomAttendanceState } from '../lib/zoom-schedule-projection.mjs';
import { v2Fixture } from './support/zoom-restore-v2-runtime.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const model = compile(strip(read('lib/timetable.ts')), geometry, 'return {buildTimetableDataset,addTimetableDays,formatClock,isActionRequiredLesson,timetableClassColorIndex,timetableWeekStart,timeToMinutes,positionTimetableOverlaps,TIMETABLE_DAYS,visibleTimetableRange};');
const time = compile(strip(read('lib/lesson-time.ts')), {}, 'return {addIsoDays,malaysiaLessonTiming};');
const apiSource = read('app/api/app/route.ts');
const projection = compile(apiSource.slice(apiSource.indexOf('function buildEffectiveOccurrences'), apiSource.indexOf('export async function GET')), { addDays: time.addIsoDays, malaysiaLessonTiming: time.malaysiaLessonTiming, attendanceSessionForOccurrence }, 'return {buildEffectiveOccurrences,buildAttendanceLessons};');
const boardSource = strip(read('components/teacher-weekly-board.tsx'));
const timetableSource = strip(read('components/teacher-timetable.tsx'));
const control = ({ children }) => createElement(Fragment, null, children);
const controls = source => Object.fromEntries(Object.keys(primitives(source)).map(name => [name, control]));
function boardHarness(classes, rows, teacherId = 'bob') {
  const state = hooks();
  const Board = component(boardSource, { ...primitives(boardSource), ...state, ...model, qrWindow, Date: class extends Date { constructor(...args){super(...(args.length?args:['2026-10-15T00:00:00Z']));} static now(){return Date.parse('2026-10-15T00:00:00Z');} } }, 'TeacherWeeklyBoard');
  let props = { teacherId, classes, teachers: [], upcoming: rows, attendanceLessons: [], weekStart: '2026-10-12', setWeekStart() {}, openClass() {}, async openLesson() { throw new Error('Cancelled lesson must not start Attendance'); } };
  return { render(next = {}) { props = { ...props, ...next }; state.reset(); return Board(props); } };
}
function timetable(classes, rows, teacherId = 'bob') {
  const state = { ...hooks(), useLayoutEffect() {} };
  const Timetable = component(timetableSource, { ...primitives(timetableSource), ...state, ...model, ...geometry }, 'TeacherTimetable');
  return Timetable({ role: 'TEACHER', effectiveTeacherId: teacherId, classes, teachers: [], upcoming: rows, attendanceLessons: [], weekStart: '2026-10-12', setTeacherId() {}, setWeekStart() {} });
}
function markup(tree, source) {
  // Replace only UI primitives in the returned tree; real lesson card/content functions render normally.
  const names = controls(source);
  const convert = node => Array.isArray(node) ? node.map(convert) : node?.props ? createElement(typeof node.type === 'string' && names[node.type] ? names[node.type] : node.type, { ...node.props, key: node.key }, convert(node.props.children)) : node;
  return renderToStaticMarkup(convert(tree));
}
const classes = [{ id: 'class', name: 'Original class', teacher_id: 'alice', teaching_team_ids: ['alice', 'bob'], subject: 'Math', platform_type: 'ZOOM' }];
const target = { id: 'exact', occurrence_id: 'exact', occurrence_key: 'instance:exact', class_id: 'class', class_slot_id: 'slot', teacher_id: 'bob', teacher_name: 'Teacher B', lesson_date: '2026-10-18', start_time: '10:00', end_time: '11:00', type: 'REGULAR', status: 'ACTIVE', occurrence_status: 'ACTIVE', attendance_state: 'UPCOMING', platform_url: 'https://zoom.us/j/123' };
const siblings = [{ ...target, id: 'sibling', occurrence_id: 'sibling', occurrence_key: 'instance:sibling', class_slot_id: 'slot-b', teacher_id: 'alice', teacher_name: 'Teacher A', start_time: '12:00', end_time: '13:00' }, { ...target, id: 'future', occurrence_id: 'future', occurrence_key: 'instance:future', lesson_date: '2026-10-25' }];

for (const teacherId of ['alice', 'bob']) test(`${teacherId}: cancelled exact occurrence stays in Dashboard and Timetable at its original position`, () => {
  const rows = applyLessonCancellation({ upcoming: [target, ...siblings], attendanceLessons: [] }, { cancelledOccurrence: target }).upcoming;
  assert.deepEqual(rows.slice(1), siblings);
  const lessons = model.buildTimetableDataset(rows, classes, teacherId, '2026-10-12', '2026-10-18');
  assert.equal(lessons.length, 2);
  const lesson = lessons.find(row => row.key === target.occurrence_key);
  assert.deepEqual([lesson.date, lesson.startTime, lesson.endTime, lesson.teacherName, lesson.status, lesson.type], ['2026-10-18', '10:00', '11:00', 'Teacher B', 'CANCELLED', 'REGULAR']);
  assert.equal(model.isActionRequiredLesson(lesson, 'NOW', 'FAILED'), false);
  const board = markup(boardHarness(classes, rows, teacherId).render(), boardSource);
  assert.match(board, /data-primary-status="CANCELLED"/);
  assert.match(board, /Teacher B/);
  const html = markup(timetable(classes, rows, teacherId), timetableSource);
  const cards = [...html.matchAll(/<article\b[^>]*data-timetable-lesson[^>]*>[\s\S]*?<\/article>/g)].map(match => match[0]);
  assert.equal(cards.length, 2);
  assert.match(cards[0], />CANCELLED<\/span>/);
  assert.match(cards[0], /Original class/);
  assert.match(cards[0], /Teacher B/);
  const before = markup(timetable(classes, [target, ...siblings], teacherId), timetableSource);
  assert.equal(cards[0].match(/style="([^"]+)"/)[1], before.match(/data-timetable-lesson[^>]*style="([^"]+)"/)[1]);
  assert.equal(model.buildTimetableDataset(rows, classes, 'outsider', '2026-10-12', '2026-10-18').length, 0);
});

for (const [platformType, platformName] of [['ZOOM', 'Zoom'], ['GOOGLE_MEET', 'Google Meet'], ['MICROSOFT_TEAMS', 'Microsoft Teams'], ['OTHER', 'Physical / In-person'], ['OTHER', 'Existing custom platform']]) {
  for (const type of ['REGULAR', 'EXTRA', 'REPLACEMENT']) test(`${platformName} ${type}: status alone controls cancellation visibility and active filters`, () => {
    const occurrence = { ...target, type, platform_type: platformType, platform_other_name: platformName };
    const rows = applyLessonCancellation({ upcoming: [occurrence, ...siblings] }, { cancelledOccurrence: occurrence }).upcoming;
    const [lesson] = model.buildTimetableDataset(rows, classes, 'bob', '2026-10-12', '2026-10-18');
    assert.equal(lesson.key, occurrence.occurrence_key);
    assert.equal(lesson.status, 'CANCELLED');
    assert.equal(lesson.type, type);
    assert.equal(lesson.platformType, platformType);
    assert.equal(lesson.platform, platformName);
    assert.deepEqual(rows.slice(1), siblings);
    const board = boardHarness(classes, rows);
    let tree = board.render();
    const cards = elements(tree).filter(node => typeof node.type === 'function' && node.type.name === 'LessonCard');
    assert.equal(cards.length, 4, 'desktop and mobile each retain cancelled and sibling cards');
    const more = elements(tree).find(node => node.type === 'button' && text(node) === 'More filters');
    more.props.onClick(); tree = board.render();
    elements(tree).find(node => node.type === 'button' && text(node) === 'Upcoming').props.onClick();
    const filtered = elements(board.render()).filter(node => typeof node.type === 'function' && node.type.name === 'LessonCard');
    assert.ok(filtered.every(node => node.props.lesson.key !== target.occurrence_key));
    const html = markup(timetable(classes, rows), timetableSource);
    assert.match(html, />CANCELLED<\/span>/);
    assert.match(html, /Teacher B/);
    const restored = applyLessonCancellation({ upcoming: rows }, { reactivatedOccurrence: occurrence }).upcoming;
    const active = model.buildTimetableDataset(restored, classes, 'bob', '2026-10-12', '2026-10-18').find(row => row.key === occurrence.occurrence_key);
    assert.equal(active.status, 'ACTIVE');
    assert.equal(active.platformType, platformType);
    assert.doesNotMatch(markup(timetable(classes, restored), timetableSource), />CANCELLED<\/span>/);
  });
}

test('already-open Dashboard detail follows cancel and restore payloads without remount/reload', () => {
  const board = boardHarness(classes, [target]);
  const first = board.render();
  const card = elements(first).find(node => typeof node.type === 'function' && node.type.name === 'LessonCard');
  card.props.open(card.props.lesson);
  assert.match(text(board.render()), /UPCOMING/);
  const cancelled = applyLessonCancellation({ upcoming: [target] }, { cancelledOccurrence: target }).upcoming;
  const detail = board.render({ upcoming: cancelled });
  const status = elements(detail).find(node => node.type === 'dd' && node.props.children === 'CANCELLED');
  assert.ok(status);
  assert.ok(!elements(detail).some(node => node.props.href || /Attendance|Open Platform/.test(text(node)) && node.type === 'Button'));
  const restored = applyLessonCancellation({ upcoming: cancelled }, { reactivatedOccurrence: { ...target, zoom_join_url: 'https://zoom.us/j/456' } }).upcoming;
  const active = board.render({ upcoming: restored });
  assert.ok(elements(active).some(node => node.type === 'dd' && node.props.children === 'UPCOMING'));
  assert.ok(elements(active).some(node => node.props.href === target.platform_url));
  assert.equal(restored[0].occurrence_id, 'exact');
});

for (const source of ['created', 'imported']) test(`${source}: real cancellation/restore receipts feed existing API and Zoom projections without losing identity/history`, async t => {
  const h = await v2Fixture(t, { source });
  const before = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id!='synthetic-regular' ORDER BY id").all();
  const notes = h.sqlite.prepare('SELECT * FROM attendance_records ORDER BY id').all();
  const classRows = h.sqlite.prepare("SELECT *, 'Original class' AS name FROM classes").all();
  const slotRows = h.sqlite.prepare('SELECT * FROM class_weekly_slots').all();
  const project = () => {
    const instances = h.sqlite.prepare("SELECT li.*,t.english_name AS teacher_name FROM lesson_instances li LEFT JOIN teachers t ON t.id=li.teacher_id").all();
    const effective = projection.buildEffectiveOccurrences(classRows, instances, slotRows, '2026-10-15', '2026-10-12', '2026-10-18');
    const attendance = projection.buildAttendanceLessons(effective, '2026-10-15', Date.parse('2026-10-15T00:00:00Z'), [], [], '2026-10-12', '2026-10-18');
    return { effective, attendance };
  };
  const cancelled = await h.cancel(); assert.equal(cancelled.status, 200);
  let { effective, attendance } = project();
  const row = effective.find(row => row.id === 'synthetic-regular');
  assert.equal(row.occurrence_status, 'CANCELLED');
  assert.equal(attendance.find(row => row.id === row.occurrence_id && row.id === 'synthetic-regular').attendance_state, 'CANCELLED');
  assert.equal(effective.filter(candidate => candidate.class_slot_id === row.class_slot_id && candidate.lesson_date === row.lesson_date && candidate.type === 'REGULAR').length, 1);
  assert.equal(zoomAttendanceState(row, []), 'CANCELLED');
  for (const teacherId of ['alice', 'bob']) assert.equal(model.buildTimetableDataset(effective, [{ ...classRows[0], teaching_team_ids: ['alice', 'bob'] }], teacherId, '2026-10-12', '2026-10-18').find(row => row.key === 'instance:synthetic-regular').status, 'CANCELLED');
  const restored = await h.restore('synthetic-regular', h.bob); assert.equal(restored.status, 200, JSON.stringify(restored.body));
  ({ effective, attendance } = project());
  assert.equal(effective.find(row => row.id === 'synthetic-regular').status, 'ACTIVE');
  assert.equal(attendance.find(row => row.id === 'synthetic-regular').attendance_state, 'UPCOMING');
  const client = applyLessonCancellation({ upcoming: [row], attendanceLessons: [row] }, restored.body);
  assert.equal(client.upcoming[0].status, 'ACTIVE');
  assert.equal(client.attendanceLessons[0].attendance_state, 'UPCOMING');
  // Execute the existing Zoom client's authoritative projection, including its own visibility filter.
  const zoomSource = read('components/zoom-schedule.tsx');
  const applyZoom = compile(zoomSource.slice(zoomSource.indexOf('function applyScheduleResult'), zoomSource.indexOf('function ApprovalAccountSelector')), {}, 'return applyScheduleResult;');
  const zoomActive = { ...row, status: 'ACTIVE' };
  assert.equal(applyZoom({ items: [zoomActive] }, cancelled.body, zoomActive).items.length, 0);
  const zoomRestored = applyZoom({ items: [] }, restored.body, zoomActive).items;
  assert.equal(zoomRestored.length, 1); assert.equal(zoomRestored[0].status, 'ACTIVE');
  assert.equal(zoomRestored[0].occurrence_id, 'synthetic-regular');
  assert.equal(zoomRestored[0].zoom_join_url, restored.body.reactivatedOccurrence.zoom_join_url);
  assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id!='synthetic-regular' ORDER BY id").all(), before);
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records ORDER BY id').all(), notes);
});
