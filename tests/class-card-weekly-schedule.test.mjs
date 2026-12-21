import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classWeeklySchedule } from '../lib/class-weekly-schedule.mjs';
import { linkedPlatformLabel } from '../lib/zoom-platform-label.mjs';
import { component, primitives, text, elements } from './support/component-runtime.mjs';
import { buildTeacherLabelColorIndex, teacherLabelColor, classTeacherStyle } from '../lib/teacher-label-colors.ts';

// 2027-01-03 is a Sunday, 2027-01-05 a Tuesday, 2027-01-07 a Thursday.
const slots = [
  { id: 's-tue', class_id: 'c1', status: 'ACTIVE', weekday: 2, start_date: '2027-01-05', start_time: '21:00', end_time: '22:00', platform_type: 'GOOGLE_MEET' },
  { id: 's-sun', class_id: 'c1', status: 'ACTIVE', weekday: 0, start_date: '2027-01-03', start_time: '21:00:00', end_time: '22:00:00', platform_type: 'GOOGLE_MEET' },
  { id: 's-old', class_id: 'c1', status: 'INACTIVE', weekday: 4, start_date: '2027-01-07', start_time: '09:00', end_time: '10:00', platform_type: 'GOOGLE_MEET' },
  { id: 's-other', class_id: 'c2', status: 'ACTIVE', weekday: 4, start_date: '2027-01-07', start_time: '21:00', end_time: '22:00', platform_type: 'GOOGLE_MEET' },
];

test('weekly schedule lists every ACTIVE slot of the exact Class, one per line, Sunday-first', () => {
  assert.deepEqual(classWeeklySchedule({ id: 'c1' }, slots), [
    { id: 's-sun', day: 'Sunday', time: '21:00–22:00' },
    { id: 's-tue', day: 'Tuesday', time: '21:00–22:00' },
  ]);
  assert.deepEqual(classWeeklySchedule({ id: 'c2' }, slots), [{ id: 's-other', day: 'Thursday', time: '21:00–22:00' }]);
});

test('Start Date is authoritative for the day; stored weekday is only a fallback', () => {
  assert.equal(classWeeklySchedule({ id: 'c' }, [{ id: 'x', class_id: 'c', status: 'ACTIVE', weekday: 6, start_date: '2027-01-05', start_time: '08:00', end_time: '09:00' }])[0].day, 'Tuesday');
  assert.equal(classWeeklySchedule({ id: 'c' }, [{ id: 'x', class_id: 'c', status: 'ACTIVE', weekday: 5, start_time: '08:00', end_time: '09:00' }])[0].day, 'Friday');
});

test('same-day slots sort by start time; legacy Class without slots keeps its time', () => {
  const sameDay = ['10:00', '08:00'].map((start, i) => ({ id: `d${i}`, class_id: 'c', status: 'ACTIVE', start_date: '2027-01-05', start_time: start, end_time: '11:00' }));
  assert.deepEqual(classWeeklySchedule({ id: 'c' }, sameDay).map((row) => row.time), ['08:00–11:00', '10:00–11:00']);
  assert.deepEqual(classWeeklySchedule({ id: 'legacy', start_time: '19:00', end_time: '20:30' }, []), [{ id: 'legacy-legacy', day: '', time: '19:00–20:30' }]);
  assert.deepEqual(classWeeklySchedule({ id: 'none' }, []), []);
});

const page = readFileSync('app/page.tsx', 'utf8'), begin = page.indexOf('data.classes.map((c) => {');
const source = 'function ClassCard(c: Record<string,unknown>) ' + page.slice(begin + 'data.classes.map((c) => '.length, page.indexOf('\n                  })}', begin) + 20);
const data = { weeklySlots: slots, slotProviderMappings: [], legacyZoomMappings: [] };

for (const role of ['MAIN_ADMIN', 'TEACHER']) test(`actual Class card shows Weekly Schedule lines for ${role} and keeps Teacher/Students/Platform`, () => {
  const opened = [];
  const colors = buildTeacherLabelColorIndex([{ id: 't-cheok', label_color: '#F9FFDB' }]);
  const render = component(source, { ...primitives(source), teacherDisplay: {team: () => []}, classTeacherStyle, classWeeklySchedule, linkedPlatformLabel, data, user: { role }, openClassDetail: (c) => opened.push(c.id), teacherColorFor: (id) => teacherLabelColor(colors, id) }, 'ClassCard');
  const tree = render({ id: 'c1', name: 'History 1', subject: '历史', status: 'ACTIVE', teacher_id: 't-cheok', teacher_name: 'CHEOK SIM LIU', student_count: 0, platform_type: 'GOOGLE_MEET', start_time: '21:00', end_time: '22:00' });
  const all = text(tree);
  assert.match(all, /Weekly Schedule/);
  assert.doesNotMatch(all, /\bTime\b/);
  const lines = elements(tree).filter((node) => node.type === 'li').map(text);
  assert.deepEqual(lines, ['Sunday21:00–22:00', 'Tuesday21:00–22:00']);
  for (const label of ['Teacher', 'CHEOK SIM LIU', 'Students', 'Platform', 'Google Meet']) assert.ok(all.includes(label), label);
  const teacherLabel = elements(tree).find((node) => node.type === 'TeacherColorLabel');
  assert.equal(text(teacherLabel), 'CHEOK SIM LIU');
  assert.equal(teacherLabel.props.color.background, '#F9FFDB');
  assert.equal(tree.props.style["--class-tint"], "#F9FFDB");
  assert.equal(render({ id: "c1", teacher_id: null }).props.style["--class-tint"], "#F1F5F9");
  elements(tree).find((node) => node.type === 'Button' && text(node).includes('Open Class Detail')).props.onClick();
  assert.deepEqual(opened, ['c1']);
});
