import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as geometry from '../lib/timetable-geometry.mjs';
import {
  TEACHER_LABEL_COLORS, TEACHER_LABEL_FALLBACK, buildTeacherLabelColorIndex, teacherLabelColor,
  teacherLabelColorFromHex, teacherLabelHexForUsername, withTeacherLabelColor,
} from '../lib/teacher-label-colors.ts';

const require = createRequire(import.meta.url);
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
function module(path, deps = {}) {
  const js = ts.transpileModule(read(path), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {}; new Function('require', 'exports', js)(name => deps[name] ?? require(name), exports); return exports;
}

const APPROVED = {
  ngck: '#FFF2CC', douglasbjf: '#DDF2F0', foov: '#00FFFF', jackiepyh: '#DDF2F0', jordantzh: '#F9CB9C',
  khorre: '#F9FFDB', leeps: '#C9DAF8', lewjc: '#E4DFEC', lingjs: '#FFFF00', tanyq: '#00FF00',
  Tarran: '#B3E4FF', tsaiyt: '#FFE599', yapfy: '#A8D08D', trialclass: '#E7E6E6',
};

test('central config holds exactly the client-approved username to HEX mapping', () => {
  assert.equal(Object.keys(TEACHER_LABEL_COLORS).length, 14);
  for (const [username, hex] of Object.entries(APPROVED)) {
    assert.equal(teacherLabelHexForUsername(username), hex, username);
    assert.equal(teacherLabelHexForUsername(` ${username.toUpperCase()} `), hex, 'username lookup ignores case and padding');
  }
  assert.ok(Object.isFrozen(TEACHER_LABEL_COLORS));
});

test('colors resolve by teacher_id through the account username, never by display name', () => {
  const teachers = [
    { id: 't-1', english_name: 'Alex Tan', chinese_name: '陈', username: 'tanyq' },
    { id: 't-2', english_name: 'Alex Tan', chinese_name: '陈', username: 'leeps' },
    { id: 't-3', english_name: 'ngck', chinese_name: 'ngck', username: 'someone-else' },
    { id: 't-4', english_name: 'Tarran', username: 'TARRAN' },
  ];
  const index = buildTeacherLabelColorIndex(teachers);
  assert.equal(teacherLabelColor(index, 't-1').background, '#00FF00');
  assert.equal(teacherLabelColor(index, 't-2').background, '#C9DAF8', 'same-name Teachers stay distinct');
  assert.equal(teacherLabelColor(index, 't-3').known, false, 'a display name equal to an approved username is ignored');
  assert.equal(teacherLabelColor(index, 't-4').background, '#B3E4FF');
  assert.equal(teacherLabelColor(index, 'Alex Tan').known, false, 'a name is not a teacher_id');
});

test('unknown, pending and unassigned Teachers use the neutral fallback', () => {
  const index = buildTeacherLabelColorIndex([{ id: 'pending', english_name: 'New', username: null }, { id: 'other', username: 'not-approved' }, { english_name: 'No id', username: 'ngck' }]);
  for (const id of ['pending', 'other', 'missing', null, undefined, '', 'null', 'undefined']) {
    const color = teacherLabelColor(index, id);
    assert.equal(color.known, false, String(id));
    assert.equal(color.background, TEACHER_LABEL_FALLBACK.background);
  }
  assert.equal(index.size, 0, 'rows without a stable teacher_id are not indexed');
  assert.deepEqual(teacherLabelColorFromHex('red'), { ...TEACHER_LABEL_FALLBACK });
});

test('server-resolved label_color is honoured so Teacher sessions do not need usernames', () => {
  const projected = withTeacherLabelColor({ id: 't-9', english_name: 'Yap' }, 'yapfy');
  assert.deepEqual(projected, { id: 't-9', english_name: 'Yap', label_color: '#A8D08D' });
  assert.equal(withTeacherLabelColor({ id: 'x' }, null).label_color, null);
  const index = buildTeacherLabelColorIndex([projected, { id: 'bad', label_color: 'javascript:alert(1)', username: 'foov' }]);
  assert.equal(teacherLabelColor(index, 't-9').background, '#A8D08D');
  assert.equal(teacherLabelColor(index, 'bad').background, '#00FFFF', 'invalid label_color falls back to the username mapping');
});

test('every approved color keeps readable dark text and a visible border', () => {
  for (const hex of new Set(Object.values(APPROVED))) {
    const color = teacherLabelColorFromHex(hex);
    assert.equal(color.background, hex);
    assert.equal(color.text, '#0F172A', hex);
    assert.notEqual(color.border, hex);
    assert.notEqual(color.accent, hex);
  }
});

test('TeacherColorLabel renders the resolved color as inline style', () => {
  const { TeacherColorLabel } = module('components/teacher-color-label.tsx');
  const known = renderToStaticMarkup(createElement(TeacherColorLabel, { color: teacherLabelColorFromHex('#FFE599') }, 'Tsai'));
  assert.match(known, /data-teacher-color="#FFE599"/);
  assert.match(known, /background-color:#FFE599/);
  assert.match(known, />Tsai</);
  const fallback = renderToStaticMarkup(createElement(TeacherColorLabel, { color: TEACHER_LABEL_FALLBACK }, 'Unassigned'));
  assert.match(fallback, /data-teacher-color="fallback"/);
});

const model = module('lib/timetable.ts', { './timetable-geometry.mjs': geometry });
const control = ({ children }) => createElement(Fragment, null, children);
const { TeacherTimetable } = module('components/teacher-timetable.tsx', {
  '@/lib/timetable': model, '@/lib/timetable-geometry.mjs': geometry, '@/components/export-file-button': { ExportFileButton: control },
  '@/components/ui/button': { Button: control }, '@/components/ui/popover': { Popover: control, PopoverContent: control, PopoverTrigger: control },
  '@/components/ui/select': { Select: control, SelectContent: control, SelectItem: control, SelectTrigger: control, SelectValue: control },
});
const teachers = [{ id: 'lingjs-id', english_name: 'Ling', username: 'lingjs' }, { id: 'leeps-id', english_name: 'Lee', username: 'leeps' }];
const classes = [
  { id: 'math', name: 'Math', subject: 'Math', teacher_id: 'lingjs-id', teacher_name: 'Ling', platform_type: 'ZOOM' },
  { id: 'sci', name: 'Science', subject: 'Science', teacher_id: 'lingjs-id', teacher_name: 'Ling', platform_type: 'ZOOM' },
];
const lesson = (key, values) => ({ occurrence_key: key, class_id: 'math', teacher_id: 'lingjs-id', teacher_name: 'Ling', lesson_date: '2026-12-07', start_time: '10:00', end_time: '11:00', type: 'REGULAR', occurrence_status: 'ACTIVE', attendance_state: 'UPCOMING', ...values });
function renderTimetable(rows, withColors = true) {
  const index = buildTeacherLabelColorIndex(teachers);
  return renderToStaticMarkup(createElement(TeacherTimetable, {
    role: 'MAIN_ADMIN', effectiveTeacherId: null, setTeacherId() {}, teachers, classes, upcoming: rows, attendanceLessons: [],
    weekStart: '2026-12-07', setWeekStart() {}, teacherColor: withColors ? id => teacherLabelColor(index, id) : undefined,
  }));
}
const cards = html => [...html.matchAll(/<article data-timetable-lesson[^>]*>/g)].map(match => match[0]);

test('Centre Timetable colors lessons by assigned Teacher, not by class ID', () => {
  const html = renderTimetable([
    lesson('a', {}),
    lesson('b', { class_id: 'sci', start_time: '12:00', end_time: '13:00' }),
    lesson('c', { teacher_id: 'leeps-id', teacher_name: 'Lee', start_time: '14:00', end_time: '15:00' }),
    lesson('d', { teacher_id: null, teacher_name: 'Teaching Team', start_time: '16:00', end_time: '17:00' }),
  ]);
  const [math, science, sameClassOtherTeacher, team] = cards(html);
  assert.match(math, /data-teacher-color="#FFFF00"/);
  assert.match(science, /data-teacher-color="#FFFF00"/, 'different classes of the same Teacher share a color');
  assert.match(sameClassOtherTeacher, /data-teacher-color="#C9DAF8"/, 'same class with a different Teacher changes color');
  assert.match(team, /data-teacher-color="fallback"/);
  for (const card of [math, science, sameClassOtherTeacher]) assert.doesNotMatch(card, /bg-(sky|teal|violet|amber|indigo|emerald)-50/);
  assert.match(math, /background-color:#FFFF00/);
});

test('Timetable status and Attendance tones stay independent of Teacher colors', () => {
  const html = renderTimetable([
    lesson('cancel', { occurrence_status: 'CANCELLED', status: 'CANCELLED' }),
    lesson('open', { attendance_state: 'OPEN', start_time: '12:00', end_time: '13:00' }),
    lesson('closed', { attendance_state: 'CLOSED', start_time: '14:00', end_time: '15:00' }),
    lesson('extra', { type: 'EXTRA', start_time: '16:00', end_time: '17:00' }),
  ]);
  const [cancelled, open, closed, extra] = cards(html);
  assert.match(cancelled, /bg-slate-100 text-slate-500/); assert.doesNotMatch(cancelled, /data-teacher-color|background-color/);
  assert.match(open, /bg-emerald-50/); assert.doesNotMatch(open, /background-color/);
  assert.match(closed, /bg-slate-50 text-slate-600/); assert.doesNotMatch(closed, /background-color/);
  assert.match(extra, /data-teacher-color="#FFFF00"/);
  assert.match(html, /bg-teal-100 text-teal-800[^"]*">EXTRA</, 'lesson type badge keeps its own color');
});

test('Timetable without a resolver renders the neutral fallback, not the class palette', () => {
  const [card] = cards(renderTimetable([lesson('a', {})], false));
  assert.match(card, /data-teacher-color="fallback"/);
  assert.match(card, /border-slate-300 bg-slate-50 text-slate-900/);
});

test('Zoom Schedule: accent bar and Teacher label use Teacher color; status tones and account tabs do not', () => {
  const ui = read('components/zoom-schedule.tsx');
  const tone = ui.slice(ui.indexOf('const eventTone'), ui.indexOf('const eventLabel'));
  for (const status of ['bg-slate-100', 'bg-[#fff9e9]', 'bg-violet-50', 'bg-teal-50', 'bg-[#eef8ff]']) assert.ok(tone.includes(status), status);
  assert.doesNotMatch(tone, /teacher|before:/i, 'status tone no longer owns the accent bar and never reads Teacher data');
  assert.match(ui, /const rowTeacherColor = teacherColor\(row\.teacher_id\)/);
  assert.match(ui, /data-zoom-teacher-accent[^>]*style=\{\{ backgroundColor: rowTeacherColor\.background/);
  assert.match(ui, /<TeacherColorLabel color=\{rowTeacherColor\}[^>]*>\{String\(row\.teacher_name \?\? "Unassigned"\)\}/);
  const tabs = ui.slice(ui.indexOf('providerAccounts.map'), ui.indexOf('providerAccounts.map') + 600);
  assert.doesNotMatch(tabs, /teacherColor|rowTeacherColor/);
});

test('Teachers Management, Classes, Timetable and Zoom pages share one teacher_id resolver', () => {
  const page = read('app/page.tsx');
  assert.match(page, /const teacherLabelIndex = buildTeacherLabelColorIndex\(data\.teachers\);/);
  const teachersView = page.slice(page.indexOf('{view === "teachers" && ('), page.indexOf('{view === "classes" && ('));
  assert.match(teachersView, /<TeacherColorLabel color=\{teacherColorFor\(t\.id\)\}>\{String\(t\.english_name\)\}<\/TeacherColorLabel>/);
  assert.match(teachersView, /<StatusPill value=\{t\.status\} \/>/, 'ACTIVE/PENDING badges unchanged');
  for (const header of ['Teacher', 'Email', 'Phone', 'Classes', 'Status', 'Last Access (MYT)']) assert.ok(teachersView.includes(`<TableHead>${header}</TableHead>`), header);
  const classesView = page.slice(page.indexOf('{view === "classes" && ('), page.indexOf('{view === "attendance" && ('));
  assert.match(classesView, /<TeacherColorLabel color=\{teacherColorFor\(c\.teacher_id\)\}>\{String\(c\.teacher_name \?\? "Unassigned"\)\}<\/TeacherColorLabel>/);
  assert.match(classesView, /<StatusPill value=\{removed\?"ARCHIVED":"ACTIVE"\} \/>/);
  assert.match(page, /<TeacherTimetable role=\{user\.role\}[^\n]*teacherColor=\{teacherColorFor\} \/>\}/);
  assert.match(page, /<ZoomSchedule currentUser=\{user\} initialContext=\{zoomContext\}[^\n]*teacherColor=\{teacherColorFor\} \/>\}/);
  assert.doesNotMatch(page, /teacherColorFor\([^)]*(english_name|chinese_name|teacher_name)/);
});

test('app API sends label_color to Teacher sessions without exposing other Teachers\' usernames', () => {
  const route = read('app/api/app/route.ts');
  assert.match(route, /\(SELECT a\.username FROM accounts a WHERE a\.teacher_id=teachers\.id LIMIT 1\) AS label_username/);
  assert.match(route, /teachers: \(teachers\.results as Record<string, unknown>\[\]\)\.map\(\(\{ label_username, \.\.\.row \}\) => withTeacherLabelColor\(row, label_username \?\? row\.username\)\)/);
  const teacherQuery = route.slice(route.indexOf(': db.prepare(`SELECT id,english_name,chinese_name,email,phone,status'), route.indexOf("FROM teachers WHERE status='ACTIVE' ORDER BY english_name`).all()"));
  assert.doesNotMatch(teacherQuery, /a\.username,|\busername AS username/);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'}: real /api/app projection gives both roles the same teacher_id color`, async t => {
  const { crossAccountFixture, strip } = await import('./support/cross-account-runtime.mjs');
  const { compile } = await import('./support/route-runtime.mjs');
  const h = await crossAccountFixture(t, postgres);
  const api = compile(strip(read('app/api/app/route.ts')), { ...h.deps, removeZoomClassMeeting: async () => ({ status: 'SKIPPED' }), removeFutureZoomClassBookings: async () => ({ status: 'SKIPPED' }) }, 'return {GET};');
  const load = async actor => { const response = await api.GET(h.request(actor, `/api/app?weekStart=${h.today}`)); assert.equal(response.status, 200); return (await response.json()).teachers; };
  const admin = await load('qa-admin');
  const teacher = await load('junwei');
  const byId = rows => Object.fromEntries(rows.map(row => [row.id, row]));
  assert.equal(byId(admin)['qa-ngck'].username, 'ngck', 'Main Admin projection unchanged');
  for (const rows of [admin, teacher]) {
    const rowsById = byId(rows);
    assert.equal(rowsById['qa-ngck'].label_color, '#FFF2CC');
    assert.equal(rowsById['qa-junwei'].label_color, null, 'username without an approved color stays neutral');
    assert.equal(teacherLabelColor(buildTeacherLabelColorIndex(rows), 'qa-ngck').background, '#FFF2CC');
  }
  for (const row of teacher) { assert.equal('username' in row, false, 'Teacher session never receives usernames'); assert.equal('label_username' in row, false); }
});
