import test from 'node:test';
import {qrWindow} from './support/qr-window-runtime.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from './support/route-runtime.mjs';
import { component, hooks, primitives, elements } from './support/component-runtime.mjs';
import { applyLessonCancellation } from '../lib/lesson-cancellation-state.mjs';
import { resolveClassLifecycle, applyClassLifecycle } from '../lib/class-lifecycle-client.mjs';
import { completeSavedClassZoomSync, classSaveNotice, reconcileSavedClassRefresh } from '../lib/class-save-feedback.mjs';
import { createUpdateClient, createUpdateRefresh } from '../lib/teacher-update-client.mjs';
import * as geometry from '../lib/timetable-geometry.mjs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = read('components/workspace/brightpath-workspace.tsx');
const postSource = page.slice(page.indexOf('  async function post(payload:'), page.indexOf('  async function openReportLesson('));
const start = page.indexOf('  const load = useCallback(async (version');
const loadSource = page.slice(start, page.indexOf('  useEffect(', start));
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const model = compile(strip(read('lib/timetable.ts')), geometry, 'return {buildTimetableDataset,addTimetableDays,formatClock,isActionRequiredLesson,timetableClassColorIndex,timetableWeekStart,timeToMinutes,positionTimetableOverlaps,TIMETABLE_DAYS,visibleTimetableRange};');
const views = ['TeacherWeeklyBoard', 'TeacherTimetable'].map((name, i) => {
  const source = strip(read(`components/${i ? 'teacher-timetable' : 'teacher-weekly-board'}.tsx`));
  const state = { ...hooks(), useLayoutEffect() {} };
  return { name, state, render: component(source, { ...primitives(source), ...state, ...model, ...geometry, qrWindow }, name) };
});
const clone = value => structuredClone(value);
const flush = () => new Promise(r => setImmediate(r));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const regular = (id, extra = {}) => ({ id, occurrence_id: id, occurrence_key: `instance:${id}`, class_id: 'class', class_slot_id: 'slot-a', class_name: 'Original Class', subject: 'Math', teacher_id: 'bob', teacher_name: 'Teacher B', platform_type: 'OTHER', platform_other_name: 'Physical / In-person', lesson_date: '2026-10-15', start_time: '10:00', end_time: '11:00', type: 'REGULAR', status: 'ACTIVE', occurrence_status: 'ACTIVE', attendance_state: 'UPCOMING', ...extra });
function fixture(platform, multi, teacher) {
  const rows = [regular('exact', { platform_type: platform, substitute_teacher_id: 'legacy-substitute', substitute_teacher_name: 'Legacy Substitute' }), regular('future', { platform_type: platform, lesson_date: '2026-10-22' })];
  if (multi) rows.push(regular('sibling', { class_slot_id: 'slot-b', teacher_id: 'alice', teacher_name: 'Teacher A', start_time: '12:00', end_time: '13:00', platform_type: platform }));
  return { user: { id: teacher, teacherId: teacher, role: 'TEACHER', zoomSchedulingEnabled: true }, classes: [{ id: 'class', name: 'Original Class', teacher_id: 'alice', teaching_team_ids: ['alice', 'bob'], status: 'ACTIVE' }], removedClasses: [], teachers: [], students: [], classStudents: [], classTeachers: [], weeklySlots: [{ id: 'slot-a', class_id: 'class' }, ...(multi ? [{ id: 'slot-b', class_id: 'class' }] : [])], slotTeachers: [], slotProviderMappings: [], legacyZoomMappings: [], upcoming: clone(rows), attendanceLessons: clone(rows), substituteDuties: [], sessions: [], history: [{ id: 'closed', lesson_note: 'Keep history' }], historyRecords: [{ session_id: 'closed', student_id: 'student', status: 'PRESENT' }], summary: { classes: 1, students: 0 } };
}
function home(initial, storageFails = false) {
  let current = clone(initial), authority = clone(initial), getQueue = [], pendingWrite = null, selected = current.classes[0];
  const calls = [], signals = [], notices = [];
  const deps = { user: initial.user, applyLessonCancellation, resolveClassLifecycle, applyClassLifecycle, completeSavedClassZoomSync, classSaveNotice, reconcileSavedClassRefresh,
    dataVersion: { current: 0 }, loadSequence: { current: 0 }, loadRequests: { current: new Map() }, studentAuthorityVersion: { current: 0 }, hasAuthenticated: { current: true }, dashboardWeekStart: '2026-10-12', useCallback: fn => fn,
    localStorage: { setItem(...args) { if (storageFails) throw new Error('Storage unavailable'); signals.push(args); } }, APP_MUTATION_SIGNAL: 'qa', calendarLifecycleNotice: () => null, showNotice: (...args) => notices.push(args),
    setData: update => { current = typeof update === 'function' ? update(current) : update; }, setSelectedClass: update => { selected = update(selected); }, setClassCleanupWarning() {}, setSelectedStudent() {}, setSelectedTeacher() {}, setUser() {}, setSignInError() {}, setSharedSessionsUnavailable(){},setBootstrapUnavailable() {}, setLoading() {}, setZoomContext() {}, setView() {}, ApiError: class extends Error {},
    api: async (path, init) => { calls.push({ path, init }); if (init?.method === 'POST') { assert.ok(pendingWrite); return pendingWrite(); } return getQueue.length ? getQueue.shift().promise : clone(authority); },
  };
  const load = compile(loadSource, deps, 'return load;');
  const post = compile(postSource, { ...deps, load }, 'return post;');
  return { post, load, calls, signals, notices, deps, state: () => current, setAuthority(value) { authority = clone(value); }, queueGets(...reads) { getQueue.push(...reads); }, write(fn) { pendingWrite = fn; } };
}
function visible(current, teacher) {
  return model.buildTimetableDataset([...new Map([...current.upcoming, ...current.attendanceLessons].map(row => [row.occurrence_key, row])).values()], current.classes, teacher, '2026-10-12', '2026-10-18');
}
function assertViews(current, expected, teacher) {
  const wanted = visible(expected, teacher); assert.deepEqual(visible(current, teacher), wanted);
  for (const view of views) {
    view.state.reset();
    const tree = view.render({ teacherId: teacher, effectiveTeacherId: teacher, role: 'TEACHER', teachers: [], classes: current.classes, upcoming: current.upcoming, attendanceLessons: current.attendanceLessons, weekStart: '2026-10-12', setWeekStart() {}, setTeacherId() {}, openClass() {}, openLesson() {} });
    const nodes = elements(tree).filter(node => view.name === 'TeacherWeeklyBoard' ? typeof node.type === 'function' && node.type.name === 'LessonCard' : node.props['data-timetable-lesson'] !== undefined);
    const lessons = nodes.map(node => node.props.lesson ?? node.props.children.props.lesson);
    const copies = view.name === 'TeacherWeeklyBoard' ? 2 : 1;
    assert.equal(lessons.length, wanted.length * copies);
    for (const lesson of wanted) { const matches = lessons.filter(row => row.key === lesson.key); assert.equal(matches.length, copies); matches.forEach(row => { for (const [key, value] of Object.entries(lesson)) assert.deepEqual(row[key], value); }); }
  }
  assert.deepEqual(current.weeklySlots, expected.weeklySlots); assert.deepEqual(current.classTeachers, expected.classTeachers);
  assert.deepEqual(current.history, expected.history); assert.deepEqual(current.historyRecords, expected.historyRecords);
}
const patchRows = (data, id, patch) => { for (const key of ['upcoming', 'attendanceLessons']) data[key] = data[key].map(row => row.id === id ? { ...row, ...patch } : row); };
function sequence(initial) {
  const steps = []; let current = clone(initial);
  const push = (payload, response, change) => { const before = clone(current); change(current); steps.push({ payload, response, before, after: clone(current) }); };
  const extraClass = { id: 'new-class', name: 'New Class', status: 'ACTIVE', teaching_team_ids: ['alice', 'bob'] };
  const created = regular('created', { class_id: 'new-class', class_slot_id: 'new-slot', teacher_id: 'alice', teacher_name: 'Teacher A', platform_type: initial.upcoming[0].platform_type });
  push({ action: 'add_class' }, { ok: true, class: extraClass, occurrences: [created], attendanceLessons: [created] }, d => { d.classes.push(extraClass); d.upcoming.push(clone(created)); d.attendanceLessons.push(clone(created)); d.summary.classes++; });
  const edited = { ...current.classes[0], name: 'Edited Class' };
  push({ action: 'edit_class', classId: 'class' }, { ok: true, classSaved: true, class: edited, classId: 'class', zoomSync: 'SKIPPED' }, d => { d.classes[0] = edited; d.weeklySlots[0] = { ...d.weeklySlots[0], start_time: '09:00', end_time: '10:00' }; patchRows(d, 'exact', { start_time: '09:00', end_time: '10:00' }); });
  const replacement = regular('replacement', { type: 'REPLACEMENT', class_slot_id: 'slot-a', teacher_id: 'alice', teacher_name: 'Teacher A', lesson_date: '2026-10-16', replaces_lesson_id: 'exact', platform_type: initial.upcoming[0].platform_type });
  push({ action: 'schedule_lesson', classId: 'class', type: 'REPLACEMENT' }, { ok: true }, d => { patchRows(d, 'exact', { status: 'REPLACED', occurrence_status: 'REPLACED', attendance_state: 'REPLACED' }); d.upcoming.push(clone(replacement)); d.attendanceLessons.push(clone(replacement)); });
  const original = current.upcoming.find(row => row.id === 'exact');
  push({ action: 'cancel_lesson', classId: 'class', occurrenceId: 'replacement' }, { ok: true, cancelledOccurrence: replacement, reactivatedOccurrence: { ...original, status: 'ACTIVE' } }, d => { patchRows(d, 'replacement', { status: 'CANCELLED', occurrence_status: 'CANCELLED', attendance_state: 'CANCELLED' }); patchRows(d, 'exact', { status: 'ACTIVE', occurrence_status: 'ACTIVE', attendance_state: 'UPCOMING' }); });
  const extra = regular('extra', { type: 'EXTRA', lesson_date: '2026-10-17', platform_type: initial.upcoming[0].platform_type });
  push({ action: 'schedule_lesson', classId: 'class', type: 'EXTRA' }, { ok: true }, d => { d.upcoming.push(clone(extra)); d.attendanceLessons.push(clone(extra)); });
  push({ action: 'cancel_lesson', classId: 'class', occurrenceId: 'extra' }, { ok: true, cancelledOccurrence: extra }, d => patchRows(d, 'extra', { status: 'CANCELLED', occurrence_status: 'CANCELLED', attendance_state: 'CANCELLED' }));
  for (const action of ['cancel_lesson', 'restore_lesson', 'cancel_lesson', 'restore_lesson']) {
    const occurrence = current.upcoming.find(row => row.id === 'exact'); const cancel = action === 'cancel_lesson';
    push({ action, classId: 'class', occurrenceId: 'exact' }, { ok: true, ...(cancel ? { cancelledOccurrence: occurrence } : { restored: true, reactivatedOccurrence: { ...occurrence, status: 'ACTIVE' } }) }, d => patchRows(d, 'exact', { status: cancel ? 'CANCELLED' : 'ACTIVE', occurrence_status: cancel ? 'CANCELLED' : 'ACTIVE', attendance_state: cancel ? 'CANCELLED' : 'UPCOMING' }));
  }
  const saved = { rows: current.upcoming.filter(row => row.class_id === 'class'), class: current.classes[0] };
  push({ action: 'remove_class', classId: 'class' }, { ok: true, removed: true, classId: 'class' }, d => { d.removedClasses.push({ ...saved.class, status: 'ARCHIVED' }); d.classes = d.classes.filter(row => row.id !== 'class'); d.upcoming = d.upcoming.filter(row => row.class_id !== 'class'); d.attendanceLessons = d.attendanceLessons.filter(row => row.class_id !== 'class'); d.summary.classes--; });
  push({ action: 'restore_class', classId: 'class' }, { ok: true, restored: true, classId: 'class' }, d => { d.classes.push(saved.class); d.removedClasses = []; d.upcoming.push(...clone(saved.rows)); d.attendanceLessons.push(...clone(saved.rows)); d.summary.classes++; });
  return steps;
}
for (const platform of ['ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS', 'OTHER']) for (const multi of [false, true]) for (const teacher of ['alice', 'bob']) for (const storageFails of [false, true]) test(`${platform}/${multi ? 'multi' : 'single'}/${teacher}/storage ${storageFails ? 'denied' : 'normal'}: repeated committed Class/Lesson actions refresh both views and reject stale snapshots`, async () => {
  const initial = fixture(platform, multi, teacher), h = home(initial, storageFails);
  for (const step of sequence(initial)) {
    const old = deferred(), during = deferred(), mutation = deferred(); h.queueGets(old, during);
    const beforeRead = h.load(); h.write(() => mutation.promise);
    const updating = h.post(step.payload); const duringRead = h.load();
    h.setAuthority(step.after); mutation.resolve(step.response); await updating; await flush();
    assertViews(h.state(), step.after, teacher);
    old.resolve(step.before); during.resolve(step.before); await Promise.all([beforeRead, duringRead]); assertViews(h.state(), step.after, teacher);
  }
});

test('failed/unconfirmed mutations retain current cards and never announce or reload success', async () => {
  for (const action of ['add_class', 'edit_class', 'schedule_lesson', 'cancel_lesson', 'restore_lesson', 'remove_class', 'restore_class']) {
    const initial = fixture('OTHER', true, 'bob'), h = home(initial, true);
    h.write(() => { throw Object.assign(new Error('Unconfirmed or rejected'), { status: 409 }); });
    await assert.rejects(h.post({ action, classId: 'class' }));
    assert.deepEqual(h.state(), initial); assert.equal(h.calls.filter(call => !call.init).length, 0); assert.equal(h.signals.length, 0); assert.deepEqual(h.notices, []);
  }
});

test('unconfirmed Class lifecycle receipt is not projected as a committed Archive or Restore', async () => {
  for (const action of ['remove_class', 'restore_class']) {
    const initial = fixture('OTHER', true, 'bob'), h = home(initial, true);
    h.write(async () => ({ ok: false, unconfirmed: true }));
    await assert.rejects(h.post({ action, classId: 'unconfirmed-class' }), error => error.unconfirmed === true);
    assert.deepEqual(h.state(), initial); assert.equal(h.calls.filter(call => !call.init).length, 0); assert.equal(h.signals.length, 0); assert.deepEqual(h.notices, []);
  }
});

for(const [actor,peer] of [['bob','alice'],['alice','bob']])test(`${actor} writes, ${peer} and Admin observe through isolated update clients and discard stale peer reads`, async () => {
  const initial = fixture('ZOOM', true, actor), peerInitial = fixture('ZOOM', true, peer);
  const adminInitial={...fixture('ZOOM',true,'admin'),user:{id:'admin',role:'MAIN_ADMIN'}};
  const a = home(initial, true), b = home(peerInitial, true), admin=home(adminInitial), sockets = [];
  class Socket { constructor() { sockets.push(this); this.readyState = 1; } close() {} message(value) { this.onmessage?.({ data: JSON.stringify(value) }); } }
  const clients = [a, b, admin].map(() => createUpdateClient({ url: () => 'ws://fixture/updates', Socket, visible: () => true, setTimer: () => null, clearTimer() {}, uuid: () => crypto.randomUUID() }));
  const refreshes = [a, b, admin].map(h => createUpdateRefresh(() => h.load(), { invalidate: () => { h.deps.dataVersion.current++; }, delayMs: 0 }));
  const unsubs = clients.map((client, index) => client.subscribe(event => { if (event.type === 'invalidate') refreshes[index].request(event); }));
  sockets.forEach(socket => socket.message({ type: 'ready', epoch: 'qa', revision: 0 })); await new Promise(r => setTimeout(r, 10));
  let revision = 0;
  for (const step of sequence(initial)) {
    const oldPeer = deferred(), beforePeer = clone(b.state()); b.queueGets(oldPeer); const stalePeerRead = b.load();
    const mutation = clients[0].mutation('/api/app', { method: 'POST', body: JSON.stringify(step.payload) });
    a.write(async () => step.response); a.setAuthority(step.after); b.setAuthority({ ...step.after, user: peerInitial.user });
    admin.setAuthority({...step.after,user:adminInitial.user});
    await a.post(step.payload); mutation?.done();
    revision++;
    sockets.forEach(socket => socket.message({ type: 'changed', epoch: 'qa', revision, mutationId: mutation?.id, scopes: ['app', 'attendance', 'zoom'] }));
    await new Promise(r => setTimeout(r, 10)); await flush();
    assertViews(a.state(), step.after, actor); assertViews(b.state(), step.after, peer);
    for(const key of ['upcoming','attendanceLessons','weeklySlots','history','historyRecords'])assert.deepEqual(admin.state()[key],step.after[key]);
    assert.equal(admin.state().user.role,'MAIN_ADMIN');
    oldPeer.resolve(beforePeer); await stalePeerRead; assertViews(b.state(), step.after, peer);
  }
  unsubs.forEach(fn => fn()); refreshes.forEach(refresh => refresh.dispose()); clients.forEach(client => client.dispose());
});
