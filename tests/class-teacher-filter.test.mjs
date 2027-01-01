import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classTeacherFilterOptions, filterClassesByTeacher } from '../lib/class-teacher-filter.ts';
import { buildTeacherDisplay } from '../lib/teacher-label-colors.ts';

const data = {
  teachers: [
    { id: 't-yap', english_name: 'YAP FANG YU' },
    { id: 't-doug', english_name: 'DOUGLAS BU JUN FA' },
    { id: 't-pua', english_name: 'PUA YONG HENG' },
    { id: 't-trial', english_name: 'Trial Class试课', label_placeholder: true },
    { id: 't-off', english_name: 'OLD TEACHER' },
  ],
  classTeachers: [
    { class_id: 'c-history', teacher_id: 't-yap', display_order: 0 },
    { class_id: 'c-history', teacher_id: 't-doug', display_order: 1 },
    { class_id: 'c-chinese', teacher_id: 't-yap', display_order: 0 },
    { class_id: 'c-chinese', teacher_id: 't-off', teacher_status: 'DISABLED', display_order: 1 },
    { class_id: 'c-trial', teacher_id: 't-trial', display_order: 0 },
    { class_id: 'c-trial', teacher_id: 't-doug', display_order: 1 },
    { class_id: 'c-meeting', teacher_id: 't-trial', display_order: 0 },
    { class_id: 'c-meeting', teacher_id: 't-yap', display_order: 1 },
    { class_id: 'c-meeting', teacher_id: 't-doug', display_order: 2 },
    { class_id: 'c-meeting', teacher_id: 't-pua', display_order: 3 },
  ],
  weeklySlots: [],
};
const classes = [{ id: 'c-history', name: 'History' }, { id: 'c-chinese', name: 'Chinese' }, { id: 'c-trial', name: 'Trial' }, { id: 'c-meeting', name: 'Meeting' }];
const { members } = buildTeacherDisplay(data, () => ({}));

test('a Class led by Trial Class counts only under Trial Class; other Classes count under each real Teacher', () => {
  assert.deepEqual(classTeacherFilterOptions(classes, members), [
    { id: 't-doug', name: 'DOUGLAS BU JUN FA', color: {}, count: 1 },
    { id: 't-trial', name: 'Trial Class试课', color: {}, count: 2 },
    { id: 't-yap', name: 'YAP FANG YU', color: {}, count: 2 },
  ]);
});

test('a joint Class shows under each of its Teachers; a Trial-led Class only under Trial Class', () => {
  assert.deepEqual(filterClassesByTeacher(classes, 't-doug', members).map((c) => c.id), ['c-history']);
  assert.deepEqual(filterClassesByTeacher(classes, 't-yap', members).map((c) => c.id), ['c-history', 'c-chinese']);
  assert.deepEqual(filterClassesByTeacher(classes, 't-trial', members).map((c) => c.id), ['c-trial', 'c-meeting']);
  assert.deepEqual(filterClassesByTeacher(classes, 't-pua', members), []);
});

test('on a Teacher page the Teacher comes first, then the others A to Z', () => {
  const pua = classTeacherFilterOptions([{ id: 'c-meeting' }], members, 't-pua');
  assert.deepEqual(pua.map((o) => o.id), ['t-trial'], 'a meeting with everyone on it does not list every Teacher');
  assert.deepEqual(classTeacherFilterOptions(classes, members, 't-yap').map((o) => o.id), ['t-yap', 't-doug', 't-trial']);
});

test('empty Teacher keeps every Class in its original order', () => {
  assert.deepEqual(filterClassesByTeacher(classes, '', members), classes);
});

test('Classes page shows the Teacher avatar row to Main Admin and Teacher whenever a Class has a Teacher', () => {
  const page = homePageSource();
  assert.match(page, /const classTeacherOptions = classTeacherFilterOptions\(data\.classes, teacherDisplay\.members, user\.role === "TEACHER" \? user\.teacherId : null\);/);
  assert.match(page, /\{classTeacherOptions\.length > 0 && <ClassTeacherAvatarFilter options=\{classTeacherOptions\} total=\{data\.classes\.length\} selected=\{activeClassTeacherFilter\} onSelect=\{setClassTeacherFilter\} \/>/);
  const row = readFileSync(new URL('../components/class-teacher-avatar-filter.tsx', import.meta.url), 'utf8');
  assert.match(row, /aria-pressed=\{on\} onClick=\{\(\) => onSelect\(on \? "all" : option\.id\)\}/, 'tapping the selected Teacher again shows every Class');
  assert.match(row, /<TeacherAvatar color=\{option\.color\}/, 'uses the shared avatar so pale colors keep readable text');
  assert.match(page, /\{shownClasses\.map\(\(c\) => \{/);
});
