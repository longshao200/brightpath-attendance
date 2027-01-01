import { homePageSource } from './support/app-source.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as geometry from '../lib/timetable-geometry.mjs';

const require = createRequire(import.meta.url);
function compile(path, dependencies = {}) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', output)(name => dependencies[name] ?? require(name), exports);
  return exports;
}
const model = compile('../lib/timetable.ts', { './timetable-geometry.mjs': geometry });
const colors = compile('../lib/teacher-label-colors.ts');
// Only Radix toolbar primitives are stubbed; the dataset, colours and calendar render are real.
const control = ({ children }) => createElement(Fragment, null, children);
const { CentreCalendar } = compile('../components/centre-calendar.tsx', {
  '@/lib/timetable': model,
  '@/lib/teacher-label-colors': colors,
  '@/components/export-file-button': { ExportFileButton: () => null },
  '@/components/ui/popover': { Popover: control, PopoverContent: control, PopoverTrigger: control },
  '@/components/ui/select': { Select: control, SelectContent: control, SelectItem: control, SelectTrigger: control, SelectValue: control },
});

const classes = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, name: `Class ${id.toUpperCase()}`, subject: 'Maths', teacher_id: `t-${id}`, teacher_name: `Teacher ${id.toUpperCase()}`, platform_type: 'ZOOM' }));
const teachers = classes.map((row) => ({ id: row.teacher_id, english_name: row.teacher_name, status: 'ACTIVE' }));
const row = (id, overrides = {}) => ({
  occurrence_key: `occ-${id}`, class_id: id, teacher_id: `t-${id}`, lesson_date: '2026-12-23',
  start_time: '16:00', end_time: '17:30', type: 'REGULAR', occurrence_status: 'ACTIVE', ...overrides,
});
function render(upcoming, attendanceLessons = [], extra = {}) {
  return renderToStaticMarkup(createElement(CentreCalendar, {
    teachers, classes, upcoming, attendanceLessons, weekStart: '2026-12-21', setWeekStart() {},
    teacherColor: () => colors.teacherLabelColorFromHex('#3B82F6'), ...extra,
  }));
}
const cards = (html) => [...html.matchAll(/<button\b[^>]*data-centre-lesson="([^"]+)"[^>]*>/g)];

test('six lessons at the same time are all listed in one hour row and none is absolutely positioned', () => {
  const html = render(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => row(id)));
  const found = cards(html);
  assert.equal(found.length, 6);
  assert.ok(found.every(([tag]) => !/\babsolute\b/.test(tag)), 'week cards stack in normal flow');
  const fourPm = html.slice(html.indexOf('data-centre-hour="960"'), html.indexOf('data-centre-hour="1020"'));
  assert.equal(cards(fourPm).length, 6);
});

test('cancelled and replaced occurrences stay hidden; attendance rows replace upcoming rows', () => {
  const html = render([row('a'), row('b', { occurrence_status: 'CANCELLED' }), row('c', { occurrence_status: 'REPLACED' }), row('d')], [row('d', { attendance_state: 'NOT_RECORDED' })]);
  assert.deepEqual(cards(html).map((match) => match[1]), ['occ-a', 'occ-d']);
  assert.match(html, />Not marked<\/span>/);
});

test('attendance states render as short status pills', () => {
  const html = render([], [row('a', { attendance_state: 'OPEN' }), row('b', { attendance_state: 'CLOSED' }), row('c', { attendance_state: 'AVAILABLE' })]);
  for (const label of ['Live', 'Done', 'Ready']) assert.match(html, new RegExp(`>${label}</span>`));
});

test('a legacy substitute never replaces the responsible teacher on the card', () => {
  const html = render([row('a', { substitute_teacher_id: 'sub', substitute_teacher_name: 'Actual Substitute' })]);
  assert.match(html, />Teacher A<\/span>/);
  assert.doesNotMatch(html, /Actual Substitute/);
});

test('Teaching Team lessons show the team and get their own teacher filter row', () => {
  const { lesson } = colors.buildTeacherDisplay({ teachers, classTeachers: [{ class_id: 'a', teacher_id: 't-a' }], weeklySlots: [{ id: 's', class_id: 'a', assignment_mode: 'TEAM' }] }, () => colors.teacherLabelColorFromHex('#3B82F6'));
  const html = render([row('a', { class_slot_id: 's' }), row('b')], [], { lessonTeachers: lesson });
  assert.match(html, /title="Class A [^"]* · Teaching Team"/);
  const filters = [...html.matchAll(/<button\b[^>]*role="checkbox"[\s\S]*?<\/button>/g)].map(([tag]) => tag);
  assert.match(filters.at(-1), />Teaching Team<\/span><span[^>]*>1<\/span>/);
  assert.match(filters.find((tag) => tag.includes('Teacher A')), />0<\/span>/);
  assert.doesNotMatch(render([row('b')], [], { lessonTeachers: lesson }), /Teaching Team/);
});

test('the calendar scrolls inside a bounded box with a sticky day header and a PNG capture source', () => {
  const html = render([row('a')]);
  assert.match(html, /data-centre-scroll[^>]*class="[^"]*h-\[min\(720px,calc\(100vh-14rem\)\)\][^"]*overflow-auto/);
  assert.match(html, /data-timetable-time-header[^>]*class="sticky top-0/);
  assert.match(html, /data-timetable-capture-source="true"/);
});

test('hour bands run 8 AM to 10 PM and widen for earlier or later lessons', () => {
  assert.deepEqual([model.centreCalendarHours([]).at(0), model.centreCalendarHours([]).at(-1)], [480, 1260]);
  const wide = model.centreCalendarHours([{ startTime: '06:30', endTime: '07:30' }, { startTime: '22:00', endTime: '23:15' }]);
  assert.deepEqual([wide.at(0), wide.at(-1)], [360, 1380]);
});

test('Main Admin opens the Centre calendar; teachers keep the existing timetable', () => {
  const page = homePageSource();
  assert.match(page, /view === "timetable" && user\.role === "MAIN_ADMIN" && <CentreCalendar /);
  assert.match(page, /view === "timetable" && user\.role !== "MAIN_ADMIN" && <TeacherTimetable /);
});
