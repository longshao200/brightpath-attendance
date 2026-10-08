import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from './support/route-runtime.mjs';
const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
const source = page.slice(page.indexOf('  async function openReportLesson('), page.indexOf('  async function openSubstituteAttendance('));
function harness(timing = { active: true, ended: false }, result = { session: { id: 'session', status: 'OPEN' } }) {
  const calls = [], opened = [], errors = [];
  const open = compile(source, {
    data: { history: [{ id: 'closed', lesson_note: 'Historical note' }] },
    setHistorySession: row => opened.push(row), setActiveSession: row => opened.push(row),
    post: async payload => { calls.push(payload); if (result instanceof Error) throw result; return result; },
    showNotice: message => errors.push(message), load: async () => {}, malaysiaLessonTiming: () => timing,
  }, 'return openReportLesson;');
  return { open, calls, opened, errors };
}
const lesson = { class_id: 'class', occurrence_id: 'exact', occurrence_key: 'instance:exact', lesson_date: '2026-10-08', start_time: '20:00', end_time: '21:00', attendance_state: 'AVAILABLE' };
test('Substitute duty AVAILABLE opens QR for its exact attendance occurrence', async () => {
  const h = harness(); await h.open(lesson);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].attendanceMode, 'QR');
  assert.equal(h.calls[0].occurrenceId, 'exact');
  assert.equal(h.opened[0].id, 'session');
});
test('Substitute future duty explains timing instead of silently returning', async () => {
  const h = harness({ active: false, ended: false }); await h.open({ ...lesson, attendance_state: 'UPCOMING' });
  assert.equal(h.calls.length, 0); assert.match(h.errors[0] ?? '', /time|started|starts/i);
});
test('Substitute missing response and server failures are visible', async () => {
  for (const result of [{}, new Error('Lesson not found or access denied.')]) {
    const h = harness(undefined, result); await h.open(lesson); assert.equal(h.opened.length, 0); assert.equal(h.errors.length, 1);
  }
});
test('Substitute manual fallback and OPEN/CLOSED preserve historical sessions and notes', async () => {
  const h = harness({ active: false, ended: true }); await h.open({ ...lesson, attendance_state: 'NOT_RECORDED' });
  assert.equal(h.calls[0].attendanceMode, 'MANUAL');
  await h.open({ ...lesson, attendance_state: 'OPEN', session: { id: 'live', lesson_note: 'Live note' } });
  await h.open({ ...lesson, attendance_state: 'CLOSED', session_id: 'closed' });
  assert.equal(h.calls.length, 1); assert.equal(h.opened[1].lesson_note, 'Live note'); assert.equal(h.opened[2].lesson_note, 'Historical note');
});

test('duty card routes by durable occurrence, never a sibling sharing class/date', async () => {
  const source = page.slice(page.indexOf('  async function openSubstituteAttendance('), page.indexOf('  async function openDashboardAttendance('));
  const exact = { ...lesson, occurrence_id: 'exact' }, sibling = { ...lesson, occurrence_id: 'sibling' };
  const seen = [], errors = [];
  const open = compile(source, { data: { attendanceLessons: [sibling, exact], sessions: [], history: [] }, openReportLesson: async row => { seen.push(row); return true; }, showNotice: message => errors.push(message), malaysiaLessonTiming: () => ({ active: true, ended: false }) }, 'return openSubstituteAttendance;');
  assert.equal(await open({ ...lesson, occurrence_id: 'exact' }), true); assert.equal(seen[0], exact);
  assert.equal(await open({ class_id: 'class' }), false); assert.equal(seen.length, 1); assert.equal(errors.length, 1);
});
test('duty outside selected week uses its exact OPEN/CLOSED session or explains future timing', async () => {
  const source = page.slice(page.indexOf('  async function openSubstituteAttendance('), page.indexOf('  async function openDashboardAttendance('));
  for (const state of ['OPEN', 'CLOSED', 'UPCOMING', 'CANCELLED', 'REPLACED']) {
    const seen = [];
    const session = { id: 'session', lesson_instance_id: 'exact', lesson_note: 'Original note' };
    const open = compile(source, { data: { attendanceLessons: [], sessions: state === 'OPEN' ? [session] : [], history: state === 'CLOSED' ? [session] : [] }, openReportLesson: async row => { seen.push(row); return true; }, showNotice: () => {}, malaysiaLessonTiming: () => ({ active: false, ended: false }) }, 'return openSubstituteAttendance;');
    await open({ ...lesson, status: ['CANCELLED', 'REPLACED'].includes(state) ? state : 'ACTIVE' });
    assert.equal(seen[0].occurrence_id, 'exact'); assert.equal(seen[0].attendance_state, state);
    if (state === 'OPEN') assert.equal(seen[0].session.lesson_note, 'Original note');
    if (state === 'CLOSED') assert.equal(seen[0].session_id, 'session');
  }
});
test('Substitute dialog shows pending state, preserves failure context and closes only after success', async () => {
  const source = page.slice(page.indexOf('  async function attend(){'), page.indexOf('  async function downloadRoster(){'));
  for (const result of [true, false, new Error('Occurrence access denied')]) {
    let release; const pending = new Promise(resolve => { release = resolve; });
    const busy = [], errors = []; let closed = 0;
    const attend = compile(source, { busy: false, setBusy: value => busy.push(value), openAttendance: async () => { await pending; if (result instanceof Error) throw result; return result; }, close: () => closed++, notify: message => errors.push(message) }, 'return attend;');
    const request = attend(); assert.deepEqual(busy, [true]); assert.equal(closed, 0);
    release(); await request; assert.deepEqual(busy, [true, false]); assert.equal(closed, result === true ? 1 : 0);
    if (result instanceof Error) assert.equal(errors[0], result.message);
  }
  const dialog = page.slice(page.indexOf('function SubstituteDutyDialog('), page.indexOf('function ReportsPanel('));
  assert.match(dialog, /disabled=\{busy\} onClick=\{\(\)=>void attend\(\)\}/);
  assert.match(dialog, /busy\?"Opening…":"Attendance \/ Lesson Note"/);
});
test('cancelled, replaced and missing exact identities always report a visible error without starting', async () => {
  for (const patch of [{ attendance_state: 'CANCELLED' }, { attendance_state: 'REPLACED' }, { occurrence_id: '' }]) {
    const h = harness(); assert.equal(await h.open({ ...lesson, ...patch }), false); assert.equal(h.calls.length, 0); assert.equal(h.errors.length, 1);
  }
});
