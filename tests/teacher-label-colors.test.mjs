import { appRouteSource, homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as geometry from '../lib/timetable-geometry.mjs';
import {
  TEACHER_LABEL_FALLBACK, buildTeacherDisplay, classTeacherStyle, classToneStyle, buildTeacherLabelColorIndex, teacherLabelColor, teacherLabelColorFromHex,
} from '../lib/teacher-label-colors.ts';
import { TEACHER_LABEL_COLORS, teacherLabelHexForUsername, withTeacherLabelColor } from '../lib/teacher-label-colors.server.ts';

const require = createRequire(import.meta.url);
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
function module(path, deps = {}) {
  const js = ts.transpileModule(read(path), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {}; new Function('require', 'exports', js)(name => deps[name] ?? require(name), exports); return exports;
}

const APPROVED = TEACHER_LABEL_COLORS;
const EXPECTED_APPROVED = {
  tsaiyt: '#FFD6DF', ngck: '#FFF59D', tanyq: '#90CAF9', tarran: '#FF69B4',
  lewjc: '#E1BEE7', yapfy: '#51624A', jackiepyh: '#B04F6F', yeawyj: '#C4B5FD',
  khorre: '#2E1065', douglasbjf: '#FF8A4C', foov: '#EF5350', leeps: '#8C6B4F',
  lingjs: '#26C6DA', jordantzh: '#03ADF0', trialclass: '#40E0D0',
};
const accountFor = hex => Object.keys(APPROVED).find(key => APPROVED[key] === hex);

test('server-only config normalizes every default account key', () => {
  assert.equal(Object.keys(TEACHER_LABEL_COLORS).length, 15);
  assert.deepEqual(TEACHER_LABEL_COLORS, EXPECTED_APPROVED, 'all 15 account colours must match the approved Colour Sample table exactly');
  for (const [username, hex] of Object.entries(APPROVED)) {
    assert.equal(teacherLabelHexForUsername(username), hex, username);
    assert.equal(teacherLabelHexForUsername(` ${username.toUpperCase()} `), hex, 'username lookup ignores case and padding');
  }
  assert.ok(Object.isFrozen(TEACHER_LABEL_COLORS));
  assert.equal(teacherLabelHexForUsername('not-approved'), null);
  assert.equal(teacherLabelHexForUsername(null), null);
  assert.deepEqual(withTeacherLabelColor({ id: 't-9', english_name: 'Yap' }, accountFor('#51624A')), { id: 't-9', english_name: 'Yap', label_color: '#51624A', label_placeholder: false });
  assert.equal(withTeacherLabelColor({ id: 't-trial' }, ' TrialClass ').label_placeholder, true, 'only the shared Trial Class account is a placeholder');
  assert.deepEqual(Object.keys(withTeacherLabelColor({ id: 't-trial' }, 'trialclass')).sort(), ['id', 'label_color', 'label_placeholder'], 'username never added to the row');
  assert.equal(withTeacherLabelColor({ id: 'x' }, null).label_color, null);
});

// Rows as the server projects them: label_color resolved from the account username.
const projected = (id, username, extra = {}) => withTeacherLabelColor({ id, ...extra }, username);

test('client resolves colors by teacher_id and server label_color, never by display name or username', () => {
  const teachers = [
    projected('t-1', accountFor('#90CAF9'), { english_name: 'Alex Tan', chinese_name: '陈' }),
    projected('t-2', accountFor('#C4B5FD'), { english_name: 'Alex Tan', chinese_name: '陈' }),
    projected('t-3', 'someone-else', { english_name: accountFor('#FFD6DF'), chinese_name: accountFor('#FFD6DF') }),
    projected('t-4', accountFor('#FF69B4'), { english_name: 'Teacher C' }),
    { id: 't-5', english_name: 'Raw', username: accountFor('#26C6DA') },
  ];
  const index = buildTeacherLabelColorIndex(teachers);
  assert.equal(teacherLabelColor(index, 't-1').background, '#90CAF9');
  assert.equal(teacherLabelColor(index, 't-2').background, '#C4B5FD', 'same-name Teachers stay distinct');
  assert.equal(teacherLabelColor(index, 't-3').known, false, 'a display name equal to an approved username is ignored');
  assert.equal(teacherLabelColor(index, 't-4').background, '#FF69B4');
  assert.equal(teacherLabelColor(index, 't-5').known, false, 'the client never maps a raw username');
  assert.equal(teacherLabelColor(index, 'Alex Tan').known, false, 'a name is not a teacher_id');
});

test('unknown, pending and unassigned Teachers use the neutral fallback', () => {
  const index = buildTeacherLabelColorIndex([projected('pending', null, { english_name: 'New' }), projected('other', 'not-approved'), { english_name: 'No id', label_color: '#FFD6DF' }, { id: 'bad', label_color: 'javascript:alert(1)' }]);
  for (const id of ['pending', 'other', 'bad', 'missing', null, undefined, '', 'null', 'undefined']) {
    const color = teacherLabelColor(index, id);
    assert.equal(color.known, false, String(id));
    assert.equal(color.background, TEACHER_LABEL_FALLBACK.background);
  }
  assert.equal(index.size, 0, 'rows without a stable teacher_id or a valid label_color are not indexed');
  assert.deepEqual(teacherLabelColorFromHex('red'), { ...TEACHER_LABEL_FALLBACK });
});

const usernamePattern = new RegExp(`(?<![A-Za-z0-9_])(${Object.keys(APPROVED).join('|')})(?![A-Za-z0-9_])`, 'i');

test('client-reachable sources hold no Teacher usernames and never import the server-only map', () => {
  assert.doesNotMatch(read('lib/teacher-label-colors.ts'), usernamePattern);
  const walk = dir => readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(`${dir}/${entry.name}`) : /\.(ts|tsx|mjs|js)$/.test(entry.name) ? [`${dir}/${entry.name}`] : []);
  const importers = ['app', 'components', 'lib', 'hooks'].flatMap(walk).filter(file => /(from|import\()\s*["'][^"']*teacher-label-colors\.server/.test(read(file)) && file !== 'lib/teacher-label-colors.server.ts');
  assert.deepEqual(importers, ['lib/app-api/bootstrap.ts'], 'only server API code imports the username map');
});

test('emitted production client assets contain none of the mapped usernames', () => {
  const root = new URL('../dist/client/', import.meta.url);
  assert.ok(statSync(root, { throwIfNoEntry: false })?.isDirectory(), 'run npm run build first: dist/client is the authoritative browser bundle');
  const files = [];
  const walk = url => { for (const entry of readdirSync(url, { withFileTypes: true })) { const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), url); if (entry.isDirectory()) walk(child); else if (/\.(js|mjs|css|html|json|map)$/.test(entry.name)) files.push(child); } };
  walk(root);
  const scripts = files.filter(file => /\.m?js$/.test(file.pathname));
  assert.ok(scripts.length > 0, 'client bundle has JavaScript');
  assert.ok(scripts.some(file => readFileSync(file, 'utf8').includes('data-teacher-color')), 'the color label UI is in the inspected bundle');
  const leaks = files.flatMap(file => { const match = readFileSync(file, 'utf8').match(usernamePattern); return match ? [`${file.pathname.split('/dist/client/')[1]}: ${match[0]}`] : []; });
  assert.deepEqual(leaks, []);
});

test('every approved color keeps readable text and a visible border', () => {
  const prior = process.env.BRIGHTPATH_TEACHER_COLORS;
  try {
    process.env.BRIGHTPATH_TEACHER_COLORS = '{"demo":"#9e9e9e","invalid":"url()"}';
    assert.deepEqual(withTeacherLabelColor({id:'a'}, ' Demo '), {id:'a', label_color:'#9E9E9E', label_placeholder:false});
    assert.equal(teacherLabelHexForUsername('invalid'), null);
    process.env.BRIGHTPATH_TEACHER_COLORS = '{';
    assert.equal(teacherLabelHexForUsername('demo'), null);
  } finally {
    if (prior === undefined) delete process.env.BRIGHTPATH_TEACHER_COLORS;
    else process.env.BRIGHTPATH_TEACHER_COLORS = prior;
  }
  for (const hex of new Set([...Object.values(APPROVED), '#FF8A4C', '#51624A', '#9E9E9E', '#2E1065'])) {
    const color = teacherLabelColorFromHex(hex);
    assert.equal(color.background, hex);
    const light = value => {
      const [r,g,b] = value.slice(1).match(/../g).map(pair => parseInt(pair,16)/255).map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
      return .2126*r + .7152*g + .0722*b + .05;
    };
    const ratio = light(hex) / light(color.text);
    assert.ok(Math.max(ratio, 1/ratio) >= 4.5, hex);
    assert.notEqual(color.border, hex);
    assert.notEqual(color.accent, hex);
  }
});

test('TeacherColorLabel renders the resolved color as inline style', () => {
  const { TeacherColorLabel, TeacherChips } = module('components/teacher-color-label.tsx', { '@/lib/teacher-label-colors': { teacherLabelColorFromHex } });
  const teachers = [{id:'a',english_name:'A',label_color:'#FF8A4C'},{id:'b',english_name:'B',label_color:'#51624A'}];
  const colors = buildTeacherLabelColorIndex(teachers);
  const display = buildTeacherDisplay({teachers, weeklySlots:[{id:'s',class_id:'c',assignment_mode:'TEAM'},{id:'fixed',class_id:'c',assignment_mode:'FIXED'}],
    classTeachers:['a','b','a'].map(teacher_id => ({class_id:'c',teacher_id}))}, id => teacherLabelColor(colors,id));
  const row = {type:'REGULAR',class_id:'c',class_slot_id:'s'};
  const members = display.lesson(row);
  assert.deepEqual(members.map(m=>m.name), ['Teaching Team']);
  const html = renderToStaticMarkup(createElement(TeacherChips,{members,compact:true}));
  assert.match(html,/>Teaching Team</);
  assert.match(html,/background-color:#B89F7B/);
  assert.doesNotMatch(html,/background-color:#(51624A|FF8A4C)|>[AB]</);
  assert.equal(classTeacherStyle(members[0].color,members)['--class-stripe'],'none');
  for (const type of ['REGULAR','EXTRA','REPLACEMENT']) {
    const assigned = {...row,type,teacher_id:'a',class_slot_id:'fixed'};
    assert.equal(display.lesson(assigned)[0].color.background,'#FF8A4C');
    assert.deepEqual(display.lesson({...assigned,substitute_teacher_id:'b'}).map(m=>m.name),['B']);
    assert.equal(display.lesson(assigned)[0].name,'A');
  }
  assert.equal(display.lesson({...row,class_id:'other'})[0].color.known,false);
  assert.equal(display.lesson({...row,type:'EXTRA'})[0].color.known,false);
  const known = renderToStaticMarkup(createElement(TeacherColorLabel, { color: teacherLabelColorFromHex('#FFD6DF') }, 'Tsai'));
  assert.match(known, /data-teacher-color="#FFD6DF"/);
  assert.match(known, /background-color:#FFD6DF/);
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
const teachers = [projected('a-id', accountFor('#26C6DA'), { english_name: 'Ling' }), projected('b-id', accountFor('#8C6B4F'), { english_name: 'Lee' })];
const classes = [
  { id: 'math', name: 'Math', subject: 'Math', teacher_id: 'a-id', teacher_name: 'Ling', platform_type: 'ZOOM' },
  { id: 'sci', name: 'Science', subject: 'Science', teacher_id: 'a-id', teacher_name: 'Ling', platform_type: 'ZOOM' },
];
const lesson = (key, values) => ({ occurrence_key: key, class_id: 'math', teacher_id: 'a-id', teacher_name: 'Ling', lesson_date: '2026-12-07', start_time: '10:00', end_time: '11:00', type: 'REGULAR', occurrence_status: 'ACTIVE', attendance_state: 'UPCOMING', ...values });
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
    lesson('c', { teacher_id: 'b-id', teacher_name: 'Lee', start_time: '14:00', end_time: '15:00' }),
    lesson('d', { teacher_id: null, teacher_name: 'Teaching Team', start_time: '16:00', end_time: '17:00' }),
  ]);
  const [math, science, sameClassOtherTeacher, team] = cards(html);
  assert.match(math, /data-teacher-color="#26C6DA"/);
  assert.match(science, /data-teacher-color="#26C6DA"/, 'different classes of the same Teacher share a color');
  assert.match(sameClassOtherTeacher, /data-teacher-color="#8C6B4F"/, 'same class with a different Teacher changes color');
  assert.match(team, /data-teacher-color="fallback"/);
  for (const card of [math, science, sameClassOtherTeacher]) assert.doesNotMatch(card, /bg-(sky|teal|violet|amber|indigo|emerald)-50/);
  assert.match(math, /background-color:#26C6DA/);
});

test('Timetable status and Attendance tones stay independent of Teacher colors', () => {
  const html = renderTimetable([
    lesson('cancel', { occurrence_status: 'CANCELLED', status: 'CANCELLED' }),
    lesson('open', { attendance_state: 'OPEN', start_time: '12:00', end_time: '13:00' }),
    lesson('closed', { attendance_state: 'CLOSED', start_time: '14:00', end_time: '15:00' }),
    lesson('extra', { type: 'EXTRA', start_time: '16:00', end_time: '17:00' }),
  ]);
  const visible = cards(html);
  assert.equal(visible.length, 3);
  assert.doesNotMatch(html, /CANCELLED/);
  const [open, closed, extra] = visible;
  assert.match(open, /bg-emerald-50/); assert.doesNotMatch(open, /background-color/);
  assert.match(closed, /bg-slate-50 text-slate-600/); assert.doesNotMatch(closed, /background-color/);
  assert.match(extra, /data-teacher-color="#26C6DA"/);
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
  assert.match(ui, /const rowTeacherColor = members\[0\]\.color/);
  assert.match(ui, /data-zoom-teacher-accent[^>]*style=\{\{ backgroundColor: rowTeacherColor\.background/);
  assert.match(ui, /<TeacherChips members=\{members\} compact/);
  const tabs = ui.slice(ui.indexOf('providerAccounts.map'), ui.indexOf('providerAccounts.map') + 600);
  assert.doesNotMatch(tabs, /teacherColor|rowTeacherColor/);
});

test('Teachers Management, Classes, Timetable and Zoom pages share one teacher_id resolver', () => {
  const page = homePageSource();
  assert.match(page, /const teacherLabelIndex = buildTeacherLabelColorIndex\(data\.teachers\);/);
  const teachersView = page.slice(page.indexOf('{view === "teachers" && ('), page.indexOf('{view === "classes" && ('));
  assert.match(teachersView, /<TeacherColorLabel color=\{teacherColorFor\(t\.id\)\}>\{String\(t\.english_name\)\}<\/TeacherColorLabel>/);
  assert.match(teachersView, /<StatusPill value=\{t\.status\} \/>/, 'ACTIVE/PENDING badges unchanged');
  for (const header of ['Teacher', 'Email', 'Phone', 'Classes', 'Status', 'Last Access (MYT)']) assert.ok(teachersView.includes(`<TableHead>${header}</TableHead>`), header);
  const classesView = page.slice(page.indexOf('{view === "classes" && ('), page.indexOf('{view === "attendance" && ('));
  assert.match(classesView, /const team = teacherDisplay\.members\(c\.id\);/);
  assert.match(classesView, /const lead = team\[0\];/, 'use saved order including placeholders');
  assert.match(classesView, /const teacherColor = lead\?\.color \?\? teacherColorFor\(c\.teacher_id\);/);
  assert.match(classesView, /style=\{classToneStyle\(teacherColor\)\}/, 'Class card surface follows the first Teacher colour');
  assert.match(classesView, /<TeacherAvatar color=\{teacherColor\} name=\{teacherName\} \/>/);
  assert.doesNotMatch(classesView, /team\.map\(/, 'only one Teacher is shown on the card');
  assert.match(classesView, /\{removed && <StatusPill value="ARCHIVED" \/>\}/);
  assert.match(page, /teacherColor=\{teacherColorFor\(selectedClass\.teacher_id\)\}/);
  assert.match(page, /<TeacherTimetable role=\{user\.role\}[^\n]*teacherColor=\{teacherColorFor\} \/>\}/);
  assert.match(page, /<ZoomSchedule currentUser=\{user\} initialContext=\{zoomContext\}[^\n]*teacherColor=\{teacherColorFor\} \/>\}/);
  assert.doesNotMatch(page, /teacherColorFor\([^)]*(english_name|chinese_name|teacher_name)/);
});

test('app API sends label_color to Teacher sessions without exposing other Teachers\' usernames', () => {
  const route = appRouteSource();
  assert.match(route, /\(SELECT a\.username FROM accounts a WHERE a\.teacher_id=teachers\.id LIMIT 1\) AS label_username/);
  assert.match(route, /teachers: \(teachers\.results as Record<string, unknown>\[\]\)\.map\(\(\{ label_username, \.\.\.row \}\) => withTeacherLabelColor\(row, label_username \?\? row\.username\)\)/);
  assert.match(route, /SELECT ct\.class_id,ct\.teacher_id,t\.english_name AS teacher_name,t\.status AS teacher_status[\s\S]*ORDER BY ct\.class_id,ct\.created_at,ct\.teacher_id/);
  const teacherQuery = route.slice(route.indexOf(': db.prepare(`SELECT id,english_name,chinese_name,email,phone,status'), route.indexOf("FROM teachers WHERE status='ACTIVE' ORDER BY english_name`).all()"));
  assert.doesNotMatch(teacherQuery, /a\.username,|\busername AS username/);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'}: real /api/app projection gives both roles the same teacher_id color`, async t => {
  const { crossAccountFixture, strip } = await import('./support/cross-account-runtime.mjs');
  const { compile } = await import('./support/route-runtime.mjs');
  const h = await crossAccountFixture(t, postgres);
  const api = compile(strip(appRouteSource()), { ...h.deps, removeZoomClassMeeting: async () => ({ status: 'SKIPPED' }), removeFutureZoomClassBookings: async () => ({ status: 'SKIPPED' }) }, 'return {GET};');
  const load = async actor => { const response = await api.GET(h.request(actor, `/api/app?weekStart=${h.today}`)); assert.equal(response.status, 200); return (await response.json()).teachers; };
  const admin = await load('qa-admin');
  const teacher = await load('qa-outsider');
  const byId = rows => Object.fromEntries(rows.map(row => [row.id, row]));
  const mapped = admin.find(row => row.username === accountFor('#FFF59D'));
  assert.ok(mapped);
  assert.equal(byId(admin)[mapped.id].username, accountFor('#FFF59D'), 'Main Admin projection unchanged');
  for (const rows of [admin, teacher]) {
    const rowsById = byId(rows);
    assert.equal(rowsById[mapped.id].label_color, '#FFF59D');
    assert.equal(rowsById['qa-outsider'].label_color, null, 'username without an approved color stays neutral');
    assert.equal(teacherLabelColor(buildTeacherLabelColorIndex(rows), mapped.id).background, '#FFF59D');
  }
  for (const row of teacher) { assert.equal('username' in row, false, 'Teacher session never receives usernames'); assert.equal('label_username' in row, false); }
});


test('Classes cards and Class Detail use the two-tone surface; other screens keep the 22% surface', () => {
  const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  const tone = css.slice(css.indexOf('.class-tone-card {'));
  assert.match(tone, /\.class-tone-card \{\s*background-color: var\(--tone-body\);\s*border-color: var\(--tone-line\);/);
  assert.match(tone, /\.class-tone-head \{\s*background-color: var\(--tone-head\);/);
  assert.match(tone, /html\.soft :is\(\.class-tone-card, \.class-calm-card\) \{ background-color: color-mix\(in srgb, var\(--class-tint\) 14%, var\(--card\)\);/);
  assert.match(tone, /html\.soft \.class-tone-head \{ background-color: color-mix\(in srgb, var\(--class-tint\) 28%, var\(--card\)\);/);
  const page = homePageSource();
  assert.equal((page.match(/class-teacher-surface/g) ?? []).length, 0, 'Classes and Class Detail no longer use the shared 22% surface');
  assert.match(page, /<DialogHeader className="class-tone-head [^"]*" style=\{classToneStyle\(detailColor\)\}>/);
  assert.match(page, /style=\{classToneStyle\(primary\.color\)\} className=\{`\$\{state==="UPCOMING" \|\| state==="AVAILABLE" \? "class-tone-card" : ""\}/);
  assert.match(read('components/zoom-schedule.tsx'), /classTeacherStyle\(rowTeacherColor, members\)/, 'Zoom Schedule unchanged');
});

test('classToneStyle keeps only the hue, so every approved colour gets the same lightness', () => {
  for (const hex of Object.values(APPROVED)) {
    const style = classToneStyle(teacherLabelColorFromHex(hex));
    assert.match(style['--tone-head'], /^hsl\(\d+ (3\d|[4-6]\d|70)% 85%\)$/, hex);
    assert.match(style['--tone-body'], /^hsl\(\d+ (3\d|[4-5]\d|60)% 95%\)$/, hex);
    assert.equal(style['--class-tint'], hex, 'icon keeps the exact approved HEX');
  }
  assert.equal(classToneStyle(teacherLabelColorFromHex('#2E1065'))['--tone-head'], 'hsl(261 70% 85%)', 'very dark purple becomes a clean lavender, not grey');
  assert.equal(classToneStyle(teacherLabelColorFromHex('#51624A'))['--tone-body'], 'hsl(103 30% 95%)');
  const neutral = classToneStyle(TEACHER_LABEL_FALLBACK);
  assert.equal(neutral['--tone-head'], '#EEF2F6');
  assert.equal(neutral['--class-tint'], TEACHER_LABEL_FALLBACK.background);
});

test('buildTeacherDisplay lists every active Class Teacher in display order and resolves each weekly slot', () => {
  const colors = buildTeacherLabelColorIndex([{ id: 'a', label_color: '#51624A' }, { id: 'b', label_color: '#EF5350' }, { id: 'c', label_color: '#FF8A4C' }]);
  const display = buildTeacherDisplay({
    teachers: [{ id: 'a', english_name: 'A' }, { id: 'b', english_name: 'B' }, { id: 'c', english_name: 'C' }],
    classTeachers: [
      { class_id: 'k', teacher_id: 'a', display_order: 1 }, { class_id: 'k', teacher_id: 'b', display_order: 0 },
      { class_id: 'k', teacher_id: 'c', teacher_status: 'DISABLED' }, { class_id: 'other', teacher_id: 'c' }, { class_id: 'k', teacher_id: 'b', display_order: 2 },
    ],
    weeklySlots: [{ id: 's1', class_id: 'k', assignment_mode: 'FIXED' }, { id: 's2', class_id: 'k', assignment_mode: 'TEAM' }],
    slotTeachers: [{ slot_id: 's1', teacher_id: 'a' }, { slot_id: 's9', teacher_id: 'b' }],
  }, id => teacherLabelColor(colors, id));
  assert.deepEqual(display.members('k').map(m => [m.id, m.name, m.color.background]), [['b', 'B', '#EF5350'], ['a', 'A', '#51624A']], 'display order, no duplicates, no disabled Teacher');
  assert.deepEqual(display.slot('s1'), { team: false, teachers: [display.members('k')[1]] });
  assert.deepEqual(display.slot('s2').team, true);
  assert.deepEqual(display.slot('s2').teachers.map(m => m.id), ['b', 'a']);
  assert.deepEqual(display.slot('missing'), { team: false, teachers: [] });
});

test('Class cards and Zoom Schedule share one teacher surface formula: 22% on white in Light, 30% on the gray card in Dark Mode', () => {
  const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  const shared = css.slice(css.indexOf('.class-teacher-surface,'), css.indexOf('.class-teacher-icon'));
  assert.match(shared, /background-color:\s*color-mix\(in srgb, var\(--class-tint\) 22%, #ffffff\)/);
  assert.match(shared, /border-color:\s*var\(--class-accent\)/);
  assert.match(css, /html\.soft :is\(\.class-teacher-surface, \.zoom-teacher-surface\) \{\s*background-color: color-mix\(in srgb, var\(--class-tint\) 30%, var\(--card\)\);/);
  assert.doesNotMatch(css, /class-teacher-surface \{\s*background-color: color-mix\([^\n]*44%/);
  assert.doesNotMatch(css, /zoom-teacher-surface \{\s*background-color: color-mix\([^\n]*54%/);
});

test('saved team order drives Class cards; every team lesson is labelled Teaching Team even with a stale owner', () => {
  const teachers = [{id:'trial', label_placeholder:true, label_color:'#BBDEFB'}, {id:'nc',label_color:'#FFF59D'}];
  const colors = buildTeacherLabelColorIndex(teachers);
  for (const first of ['trial','nc']) {
    const other = first === 'nc' ? 'trial' : 'nc';
    const display = buildTeacherDisplay({teachers,
      weeklySlots:[{id:'s',class_id:'c',assignment_mode:'TEAM'}],
      classTeachers:[other,first].map((teacher_id,i)=>({class_id:'c',teacher_id,display_order:1-i}))
    }, id=>teacherLabelColor(colors,id));
    const row = {class_id:'c',class_slot_id:'s',type:'REGULAR',teacher_id:other};
    assert.equal(display.members('c')[0].id, first);
    assert.equal(display.members('c')[0].color.background, teachers.find(t=>t.id===first).label_color);
    assert.equal(display.lesson({...row,substitute_teacher_id:other})[0].id, other);
    for (const type of ['REGULAR','EXTRA','REPLACEMENT']) {
      const team = display.lesson({...row,type,team_assignment:type==='REGULAR'?0:1});
      assert.equal(team.length, 1);
      assert.equal(team[0].name, 'Teaching Team');
      assert.equal(team[0].id, '');
      assert.deepEqual(team[0].color, teacherLabelColorFromHex('#B89F7B'), 'the team has its own approved colour, never a member colour');
      if (type !== 'REGULAR') assert.equal(display.lesson({...row,type,team_assignment:0})[0].id, other);
    }
  }
});
