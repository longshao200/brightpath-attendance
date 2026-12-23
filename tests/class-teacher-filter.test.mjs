import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classTeacherFilterOptions, filterClassesByTeacher } from '../lib/class-teacher-filter.ts';
import { buildTeacherDisplay } from '../lib/teacher-label-colors.ts';

const data = {
  teachers: [
    { id: 't-yap', english_name: 'YAP FANG YU' },
    { id: 't-doug', english_name: 'DOUGLAS BU JUN FA' },
    { id: 't-trial', english_name: 'Trial Class试课', label_placeholder: true },
    { id: 't-off', english_name: 'OLD TEACHER' },
  ],
  classTeachers: [
    { class_id: 'c-history', teacher_id: 't-yap', display_order: 0 },
    { class_id: 'c-history', teacher_id: 't-doug', display_order: 1 },
    { class_id: 'c-chinese', teacher_id: 't-yap', display_order: 0 },
    { class_id: 'c-trial', teacher_id: 't-trial', display_order: 0 },
    { class_id: 'c-chinese', teacher_id: 't-off', teacher_status: 'DISABLED', display_order: 1 },
  ],
  weeklySlots: [],
};
const classes = [{ id: 'c-history', name: 'History' }, { id: 'c-chinese', name: 'Chinese' }, { id: 'c-trial', name: 'Trial' }];
const { members } = buildTeacherDisplay(data, () => ({}));

test('options list real Teachers A to Z with Class counts; placeholder and disabled Teachers are left out', () => {
  assert.deepEqual(classTeacherFilterOptions(classes, members), [
    { id: 't-doug', name: 'DOUGLAS BU JUN FA', color: {}, count: 1 },
    { id: 't-yap', name: 'YAP FANG YU', color: {}, count: 2 },
  ]);
});

test('a Class with several Teachers shows under each of them, not only the first', () => {
  assert.deepEqual(filterClassesByTeacher(classes, 't-doug', members).map((c) => c.id), ['c-history']);
  assert.deepEqual(filterClassesByTeacher(classes, 't-yap', members).map((c) => c.id), ['c-history', 'c-chinese']);
});

test('empty Teacher keeps every Class in its original order', () => {
  assert.deepEqual(filterClassesByTeacher(classes, '', members), classes);
});

test('Classes page shows the Teacher avatar row to Main Admin only and renders the filtered list', () => {
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /user\.role === "MAIN_ADMIN" \? classTeacherFilterOptions\(data\.classes, teacherDisplay\.members\) : \[\]/);
  assert.match(page, /user\.role === "MAIN_ADMIN" && classTeacherOptions\.length > 0 && <ClassTeacherAvatarFilter options=\{classTeacherOptions\} total=\{data\.classes\.length\} selected=\{activeClassTeacherFilter\} onSelect=\{setClassTeacherFilter\} \/>/);
  const row = readFileSync(new URL('../components/class-teacher-avatar-filter.tsx', import.meta.url), 'utf8');
  assert.match(row, /aria-pressed=\{on\} onClick=\{\(\) => onSelect\(on \? "all" : option\.id\)\}/, 'tapping the selected Teacher again shows every Class');
  assert.match(row, /<TeacherAvatar color=\{option\.color\}/, 'uses the shared avatar so pale colors keep readable text');
  assert.match(page, /\{shownClasses\.map\(\(c\) => \{/);
});
