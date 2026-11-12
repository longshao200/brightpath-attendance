import test from 'node:test';
import {qrWindow} from './support/qr-window-runtime.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { compile } from './support/route-runtime.mjs';
import { applyLessonCancellation } from '../lib/lesson-cancellation-state.mjs';
import { v2Fixture } from './support/zoom-restore-v2-runtime.mjs';
import { FakeZoomError } from './support/zoom-restore-runtime.mjs';
import * as geometry from '../lib/timetable-geometry.mjs';
const require = createRequire(import.meta.url);
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
function module(path, deps) {
  const js = ts.transpileModule(read(path), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {}; new Function('require', 'exports', js)(name => deps[name] ?? require(name), exports); return exports;
}
const model = module('lib/timetable.ts', { './timetable-geometry.mjs': geometry });
const control = ({ children }) => createElement(Fragment, null, children);
const { TeacherTimetable } = module('components/teacher-timetable.tsx', { '@/lib/timetable': model, '@/lib/timetable-geometry.mjs': geometry, '@/components/export-file-button': { ExportFileButton: control }, '@/components/ui/button': { Button: control }, '@/components/ui/popover': { Popover: control, PopoverContent: control, PopoverTrigger: control }, '@/components/ui/select': { Select: control, SelectContent: control, SelectItem: control, SelectTrigger: control, SelectValue: control } });
const { TeacherWeeklyBoard } = module('components/teacher-weekly-board.tsx', { '@/lib/lesson-qr-window': {qrWindow}, '@/lib/timetable': model, '@/components/ui/button': { Button: control }, '@/components/ui/dialog': { Dialog: control, DialogContent: control, DialogDescription: control, DialogHeader: control, DialogTitle: control } });
const base = { class_id: 'class', class_slot_id: 'slot-a', teacher_id: 'alice', teacher_name: 'Teacher A', lesson_date: '2026-10-15', start_time: '10:00', end_time: '11:00', platform_type: 'OTHER', platform_other_name: 'In person', type: 'REGULAR', status: 'ACTIVE', occurrence_status: 'ACTIVE', attendance_state: 'UPCOMING' };
const row = (id, values) => ({ ...base, id, occurrence_id: id, occurrence_key: `instance:${id}`, ...values });
function initial(platform, multi) {
  const original = row('original', { platform_type: platform, status: 'REPLACED', occurrence_status: 'REPLACED', attendance_state: 'REPLACED' });
  const replacement = row('replacement', { platform_type: platform, type: 'REPLACEMENT', replaces_lesson_id: 'original', original_occurrence_date: original.lesson_date, teacher_id: 'bob', teacher_name: 'Teacher B', lesson_date: '2026-10-17', start_time: '14:00', end_time: '15:00' });
  const sibling = row('sibling', { platform_type: platform, class_slot_id: 'slot-b', lesson_date: replacement.lesson_date, start_time: replacement.start_time, end_time: replacement.end_time });
  const rows = [original, replacement, ...(multi ? [sibling] : [])];
  return { user: { id: 'qa', role: 'TEACHER', zoomSchedulingEnabled: true }, classes: [{ id: 'class', name: 'Original Class', teaching_team_ids: ['alice', 'bob'] }], removedClasses: [], teachers: [], students: [], upcoming: structuredClone(rows), attendanceLessons: structuredClone(rows), history: [], historyRecords: [], sessions: [], substituteDuties: [] };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const page = read('components/workspace/brightpath-workspace.tsx');
const postSource = page.slice(page.indexOf('  async function post(payload:'), page.indexOf('  async function openReportLesson('));
const loadStart = page.indexOf('  const load = useCallback(async (version');
const loadSource = page.slice(loadStart, page.indexOf('  useEffect(', loadStart));
function home(data, api) {
  let current = structuredClone(data);
  const deps = { api, user: data.user, applyLessonCancellation, dataVersion: { current: 0 }, loadSequence: { current: 0 }, loadRequests: { current: new Map() }, studentAuthorityVersion: { current: 0 }, hasAuthenticated: { current: true }, useCallback: fn => fn, dashboardWeekStart: '2026-10-12', APP_MUTATION_SIGNAL: 'qa', localStorage: { setItem() { throw new Error('Storage denied'); } }, calendarLifecycleNotice: () => null, showNotice() {}, ApiError: class extends Error {}, setData: value => { current = typeof value === 'function' ? value(current) : value; }, setUser() {}, setSignInError() {}, setSelectedClass() {}, setSelectedStudent() {}, setSelectedTeacher() {}, setSharedSessionsUnavailable(){},setBootstrapUnavailable() {}, setLoading() {}, setZoomContext() {}, setView() {} };
  const load = compile(loadSource, deps, 'return load;');
  const post = compile(postSource, { ...deps, load }, 'return post;'); return { load, post, state: () => current };
}
function cards(current, teacher, cancelled = true, restored = false) {
  const common = { classes: current.classes, teachers: [], upcoming: current.upcoming, attendanceLessons: current.attendanceLessons, weekStart: '2026-10-12', setWeekStart() {}, openClass() {}, openLesson() {} };
  const html = renderToStaticMarkup(createElement(TeacherTimetable, { ...common, role: 'TEACHER', effectiveTeacherId: teacher, setTeacherId() {} }));
  const all = [...html.matchAll(/<article\b[^>]*data-timetable-lesson[^>]*>[\s\S]*?<\/article>/g)].map(match => match[0]);
  const target = all.filter(card => /Teacher B/.test(card)); assert.equal(target.length, 1);
  assert.match(target[0], />REPLACEMENT<\/span>/);
  if (cancelled) assert.match(target[0], />CANCELLED<\/span>/);
  assert.match(target[0], /Original Class/); assert.match(target[0], /2:00–3:00 PM/);
  const board = renderToStaticMarkup(createElement(TeacherWeeklyBoard, { ...common, teacherId: teacher }));
  if (cancelled) assert.equal([...board.matchAll(/data-primary-status="CANCELLED"/g)].length, 2, 'one Replacement per desktop/mobile layout');
  assert.match(board, />REPLACEMENT<\/span>/);
  const dataset = model.buildTimetableDataset(current.attendanceLessons, current.classes, teacher, '2026-10-12', '2026-10-18');
  assert.equal(dataset.filter(row => row.key === 'instance:replacement').length, 1);
  const original = dataset.find(row => row.key === 'instance:original');
  assert.equal(Boolean(original), restored); if (original) assert.equal(original.status, 'ACTIVE');
  return target[0].match(/style="([^"]+)"/)[1];
}
for (const platform of ['ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS', 'OTHER']) for (const multi of [false, true]) for (const teacher of ['alice', 'bob']) for (const recovery of ['RESTORED', 'BLOCKED', 'FAILED', 'UNCONFIRMED']) test(`${platform}/${multi ? 'multi' : 'single'}/${teacher}/${recovery}: cancelled Replacement remains distinct at its original time`, async () => {
  const data = initial(platform, multi), replacement = data.upcoming.find(row => row.id === 'replacement'), original = data.upcoming.find(row => row.id === 'original');
  const beforeGeometry = cards(data, teacher, false, false);
  const result = { ok: true, cancellationStatus: 'CANCELLED', cancelledOccurrence: { ...replacement, status: 'CANCELLED' }, originalRestoreStatus: recovery, reactivatedOccurrence: recovery === 'RESTORED' ? { ...original, status: 'ACTIVE' } : null, ...(recovery === 'RESTORED' ? {} : { partialSuccess: true, originalRestoreWarning: 'Original recovery not confirmed.' }) };
  const old = deferred(), during = deferred(), write = deferred(), fresh = deferred(); let reads = 0;
  const h = home(data, async (path, init) => init?.method === 'POST' ? write.promise : ++reads === 1 ? old.promise : reads === 2 ? during.promise : fresh.promise);
  const stale = h.load(); const cancel = h.post({ action: 'cancel_lesson', classId: 'class', occurrenceId: 'replacement', lessonDate: replacement.lesson_date }); const whileCancelling = h.load();
  write.resolve(result); await cancel;
  const expected = applyLessonCancellation(data, result);
  for (let retry = 0; retry < 3; retry++) {
    const shown = applyLessonCancellation(h.state(), result);
    assert.equal(cards(shown, teacher, true, recovery === 'RESTORED'), beforeGeometry);
    for (const key of ['upcoming', 'attendanceLessons']) {
      assert.equal(shown[key].length, data[key].length);
      const target = shown[key].find(row => row.id === 'replacement');
      for (const field of ['id', 'occurrence_id', 'occurrence_key', 'class_id', 'class_slot_id', 'teacher_id', 'lesson_date', 'start_time', 'end_time', 'type', 'platform_type', 'replaces_lesson_id']) assert.equal(target[field], replacement[field]);
      assert.equal(target.status, 'CANCELLED');
      const source = shown[key].find(row => row.id === 'original'); assert.equal(source.status, recovery === 'RESTORED' ? 'ACTIVE' : 'REPLACED');
      if (multi) assert.deepEqual(shown[key].find(row => row.id === 'sibling'), data[key].find(row => row.id === 'sibling'));
    }
  }
  old.resolve(data); during.resolve(data); await Promise.all([stale, whileCancelling]); cards(h.state(), teacher, true, recovery === 'RESTORED');
  fresh.resolve(expected); await new Promise(r => setImmediate(r)); cards(h.state(), teacher, true, recovery === 'RESTORED');
  assert.equal(model.buildTimetableDataset(h.state().attendanceLessons, data.classes, 'outsider', '2026-10-12', '2026-10-18').length, 0);
});
for (const source of ['created', 'imported']) for (const recovery of ['success', 'blocked', 'unconfirmed']) test(`actual ${source} multi-slot cancellation response/${recovery}: exact Replacement and original stay separate`, async t => {
  const h = await v2Fixture(t, { source }); h.replacement();
  if (recovery === 'blocked') h.fail = call => call.method === 'CREATE' ? new FakeZoomError(403, 200) : null;
  if (recovery === 'unconfirmed') h.loseCreate = true;
  const rows = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id IN ('synthetic-regular','synthetic-replacement','qa-sibling')").all().map(row => ({ ...row, occurrence_id: row.id, occurrence_key: `instance:${row.id}`, occurrence_status: row.status }));
  const result = await h.cancel('synthetic-replacement', h.bob); assert.equal(result.status, 200); assert.equal(result.body.cancelledOccurrence.id, 'synthetic-replacement');
  const shown = applyLessonCancellation({ upcoming: rows, attendanceLessons: rows }, result.body);
  for (const key of ['upcoming', 'attendanceLessons']) {
    const replacement = shown[key].find(row => row.id === 'synthetic-replacement'), original = shown[key].find(row => row.id === 'synthetic-regular');
    assert.equal(replacement.status, 'CANCELLED'); assert.equal(replacement.type, 'REPLACEMENT'); assert.equal(replacement.replaces_lesson_id, original.id);
    assert.equal(original.status, recovery === 'success' ? 'ACTIVE' : 'REPLACED');
    assert.equal(shown[key].length, rows.length); assert.equal(replacement.lesson_date, '2026-10-19'); assert.equal(original.lesson_date, '2026-10-18');
  }
  if (recovery !== 'success') assert.equal(result.body.reactivatedOccurrence, null);
});
