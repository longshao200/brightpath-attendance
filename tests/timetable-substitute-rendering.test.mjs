import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as geometry from '../lib/timetable-geometry.mjs';

const require = createRequire(import.meta.url);
function compile(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', output)(name => dependencies[name] ?? require(name), exports);
  return exports;
}
const model = compile('../lib/timetable.ts', { './timetable-geometry.mjs': geometry });
// Only toolbar primitives are stubbed; occurrence projection and the full timetable render are real.
const control = ({ children }) => createElement(Fragment, null, children);
const { TeacherTimetable } = compile('../components/teacher-timetable.tsx', {
  '@/lib/timetable': model,
  '@/lib/timetable-geometry.mjs': geometry,
  '@/components/ui/button': { Button: control },
  '@/components/ui/popover': { Popover: control, PopoverContent: control, PopoverTrigger: control },
  '@/components/ui/select': { Select: control, SelectContent: control, SelectItem: control, SelectTrigger: control, SelectValue: control },
});
const classes = [{ id: 'math', name: 'Regular Mathematics', subject: 'Mathematics', teacher_name: 'Original Teacher', platform_type: 'ZOOM' }];
const occurrence = Object.freeze({
  occurrence_key: 'REGULAR:math:slot-sunday:2026-10-11', class_id: 'math', class_slot_id: 'slot-sunday',
  teacher_id: 'original', teacher_name: 'Original Teacher', substitute_teacher_id: 'substitute', substitute_teacher_name: 'Actual Substitute',
  lesson_date: '2026-10-11', start_time: '10:00', end_time: '11:00', type: 'REGULAR', occurrence_status: 'ACTIVE',
});
function render(role, teacherId, rows = [occurrence]) {
  const html = renderToStaticMarkup(createElement(TeacherTimetable, {
    role, effectiveTeacherId: teacherId, setTeacherId() {}, teachers: [], classes, upcoming: rows,
    attendanceLessons: [], weekStart: '2026-10-05', setWeekStart() {},
  }));
  return [...html.matchAll(/<button\b[^>]*data-timetable-lesson[^>]*>[\s\S]*?<\/button>/g)].map(match => match[0]);
}
function assertRegularAssignment(card, badge, teacherLabel) {
  assert.match(card, new RegExp(`bg-purple-100[^>]*>${badge}</span>`));
  assert.match(card, new RegExp(`title="${teacherLabel}"[^>]*>${teacherLabel}</span>`));
  assert.match(card, />REGULAR<\/span>/);
  assert.match(card, />ZOOM<\/span>/);
}

test('assigned Substitute timetable shows purple SUBSTITUTE and the actual assigned teacher on a Regular occurrence', () => {
  const cards = render('TEACHER', 'substitute');
  assert.equal(cards.length, 1);
  assertRegularAssignment(cards[0], 'SUBSTITUTE', 'Actual Substitute');
  assert.doesNotMatch(cards[0], /Original Teacher|>COVERED</);
  const [lesson] = model.buildTimetableDataset([occurrence], classes, 'substitute', '2026-10-05', '2026-10-11');
  assert.equal(lesson.key, occurrence.occurrence_key);
  assert.equal(lesson.type, 'REGULAR');
  assert.equal(lesson.teacherId, 'original');
  assert.equal(lesson.substituteTeacherId, 'substitute');
});

test('original Teacher timetable shows COVERED and identifies who is covering', () => {
  const cards = render('TEACHER', 'original');
  assert.equal(cards.length, 1);
  assertRegularAssignment(cards[0], 'COVERED', 'Covered by Actual Substitute');
  assert.doesNotMatch(cards[0], />SUBSTITUTE</);
});

test('Main Admin All Teachers timetable shows the Substitute assignment exactly once alongside ordinary lessons', () => {
  const ordinary = { ...occurrence, occurrence_key: 'REGULAR:math:slot-sunday:2026-10-18', lesson_date: '2026-10-10', substitute_teacher_id: null, substitute_teacher_name: null };
  const cards = render('MAIN_ADMIN', null, [occurrence, ordinary]);
  assert.equal(cards.length, 2);
  assertRegularAssignment(cards.find(card => card.includes('>SUBSTITUTE</')), 'SUBSTITUTE', 'Actual Substitute');
  assert.equal(cards.filter(card => card.includes('>SUBSTITUTE</')).length, 1);
  assert.match(cards.find(card => !card.includes('>SUBSTITUTE</')), />Original Teacher<\/span>/);
  assert.equal(render('TEACHER', 'unrelated').length, 0);
});

test('ordinary Regular lessons keep their teacher, type and platform without any assignment badge', () => {
  const ordinary = { ...occurrence, substitute_teacher_id: null, substitute_teacher_name: null };
  for (const [role, teacher] of [['TEACHER', 'original'], ['MAIN_ADMIN', null]]) {
    const cards = render(role, teacher, [ordinary]);
    assert.equal(cards.length, 1);
    assert.match(cards[0], />Original Teacher<\/span>/);
    assert.match(cards[0], />REGULAR<\/span>/);
    assert.match(cards[0], />ZOOM<\/span>/);
    assert.doesNotMatch(cards[0], /SUBSTITUTE|COVERED|bg-purple-100|Covered by/);
  }
  assert.equal(render('TEACHER', 'substitute', [ordinary]).length, 0);
});

test('missing Substitute name never mislabels the original teacher as the assigned Substitute', () => {
  const unnamed = { ...occurrence, substitute_teacher_name: null };
  assertRegularAssignment(render('TEACHER', 'substitute', [unnamed])[0], 'SUBSTITUTE', 'Substitute teacher');
  assertRegularAssignment(render('TEACHER', 'original', [unnamed])[0], 'COVERED', 'Covered by Substitute teacher');
  assert.doesNotMatch(render('MAIN_ADMIN', null, [unnamed])[0], /Original Teacher/);
});
