import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from './support/route-runtime.mjs';

const page = readFileSync(new URL('../components/workspace/brightpath-workspace.tsx', import.meta.url), 'utf8');
const classStart = page.slice(page.indexOf('  async function start(row:'), page.indexOf('  async function restoreLesson('));
const resolverStart = page.indexOf('  async function resolveDashboardAttendanceOccurrence(');
const dashboardStart = page.indexOf('  async function openDashboardAttendance(');
const resolver = page.slice(resolverStart, dashboardStart);
const dashboard = page.slice(dashboardStart, page.indexOf('  async function logout(', dashboardStart));
// The Main Admin Dashboard handler lives in the Main Admin module (Phase 4 portal separation).
const adminModule = readFileSync(new URL('../components/admin/main-admin-workspace.tsx', import.meta.url), 'utf8');
const adminStart = adminModule.indexOf('  async function startDashboardLesson(');
const admin = adminModule.slice(adminStart, adminModule.indexOf('  async function enterTeacherView(', adminStart));

function harness(entry, rows, { active = false, rejectResolution = false, missingResolution = false } = {}) {
  const calls = [], opened = [], errors = [], busy = [];
  const post = async (payload, refresh) => {
    calls.push({ payload, refresh });
    if (payload.action === 'ensure_regular_occurrence') {
      if (rejectResolution) throw new Error('The selected Weekly Slot occurrence is no longer valid.');
      if (missingResolution) return { occurrence: null };
      // Exact slot/date server contract: never use first Class/date/time match.
      const matches = rows.filter(row => row.class_id === payload.classId && row.class_slot_id === payload.classSlotId && row.lesson_date === payload.lessonDate && row.type === 'REGULAR');
      assert.equal(matches.length, 1);
      return { occurrence: { id: `persisted:${payload.classSlotId}:${payload.lessonDate}` } };
    }
    assert.equal(payload.action, 'start_session');
    if (!payload.occurrenceId) throw new Error('Select the exact Weekly Slot occurrence for Attendance.');
    return { session: { id: `session:${payload.occurrenceId}`, lesson_instance_id: payload.occurrenceId, status: 'OPEN' } };
  };
  const deps = {
    post, data: { attendanceLessons: rows, history: [] }, classRow: { id: 'class' },
    classAttendanceLock: { current: false }, dashboardAttendanceLock: { current: '' }, dashboardMutationLock: { current: false },
    setBusy: value => busy.push(value), setDashboardBusy: value => busy.push(value), setError: value => errors.push(value),
    showNotice: value => errors.push(value), close() {}, history: [], viewHistory() {},
    openLive: value => opened.push(value), setActiveSession: value => opened.push(value), setHistorySession() {},
    load: async () => {}, qrWindow: () => ({ active }), malaysiaLessonTiming: () => ({ active, ended: !active }),
  };
  const run = entry === 'class' ? compile(classStart, deps, 'return start;') : entry === 'teacher' ? compile(resolver + dashboard, deps, 'return openDashboardAttendance;') : compile(resolver + admin, deps, 'return startDashboardLesson;');
  return { calls, opened, errors, busy, deps, async open(row) {
    return entry === 'teacher' ? run({ key: row.occurrence_key, classId: row.class_id, date: row.lesson_date, startTime: row.start_time, endTime: row.end_time }) : run(row, active ? 'QR' : 'MANUAL');
  } };
}
const row = (slot, extra = {}) => ({ occurrence_key: `regular:class:${slot}:2026-10-15`, class_id: 'class', class_slot_id: slot, occurrence_id: null, lesson_date: '2026-10-15', start_time: '10:00', end_time: '11:00', type: 'REGULAR', attendance_state: 'NOT_RECORDED', ...extra });

for (const entry of ['teacher', 'admin']) for (const multi of [false, true]) for (const active of [false, true]) {
  test(`${entry} Dashboard / ${multi ? 'multi' : 'single'} slot / ${active ? 'Take' : 'Complete'} Attendance matches working Class Detail exact occurrence`, async () => {
    const target = row('selected', { attendance_state: active ? 'AVAILABLE' : 'NOT_RECORDED' });
    // Sibling deliberately has the same Class, date and time and appears first.
    const rows = multi ? [row('sibling'), target] : [target];
    const before = structuredClone(rows);
    const working = harness('class', rows, { active }); await working.open(target);
    const repaired = harness(entry, rows, { active }); await repaired.open(target);
    assert.deepEqual(repaired.calls.map(call => call.payload), working.calls.map(call => call.payload));
    assert.equal(repaired.calls[0].refresh, false);
    assert.equal(repaired.calls[0].payload.classSlotId, 'selected');
    assert.equal(repaired.calls[1].payload.occurrenceId, 'persisted:selected:2026-10-15');
    assert.deepEqual(repaired.opened, working.opened);
    assert.equal(repaired.opened.length, 1);
    assert.deepEqual(repaired.errors, []);
    assert.deepEqual(rows, before);
  });
}

for (const entry of ['teacher', 'admin']) {
  test(`${entry}: persisted identity bypasses resolution and repeated click is locked`, async () => {
    const target = row('selected', { occurrence_id: 'exact-persisted' });
    const h = harness(entry, [row('sibling'), target]);
    await Promise.all([h.open(target), h.open(target)]);
    assert.equal(h.calls.length, 1); assert.equal(h.calls[0].payload.occurrenceId, 'exact-persisted');
    assert.equal(h.opened.length, 1); assert.equal(h.busy.at(-1), '');
  });
  for (const failure of ['invalid slot', 'empty response', 'missing slot', 'non-Regular']) test(`${entry}: ${failure} cannot open another occurrence or fall back to a sibling`, async () => {
    const target = row('selected', failure === 'missing slot' ? { class_slot_id: null } : failure === 'non-Regular' ? { type: 'EXTRA' } : {});
    const h = harness(entry, [row('sibling'), target], { rejectResolution: failure === 'invalid slot', missingResolution: failure === 'empty response' });
    await h.open(target);
    assert.equal(h.opened.length, 0); assert.equal(h.errors.length, 1);
    assert.ok(h.calls.every(call => call.payload.classSlotId !== 'sibling'));
    if (failure !== 'missing slot') assert.ok(!h.calls.some(call => call.payload.action === 'start_session'));
    assert.equal(h.busy.at(-1), '');
    assert.equal(h.deps.dashboardAttendanceLock.current, ''); assert.equal(h.deps.dashboardMutationLock.current, false);
  });
}

test('Dashboard OPEN/CLOSED navigation continues the exact saved session without resolving or starting another', async () => {
  for (const state of ['OPEN', 'CLOSED']) {
    const target = row('selected', { attendance_state: state, session_id: 'saved', session: { id: 'saved' } });
    const h = harness('teacher', [row('sibling'), target]);
    h.deps.data.history.push({ id: 'saved' });
    await h.open(target); assert.equal(h.calls.length, 0);
  }
});
