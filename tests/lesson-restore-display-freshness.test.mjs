import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import {qrWindow} from './support/qr-window-runtime.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from './support/route-runtime.mjs';
import { applyLessonCancellation } from '../lib/lesson-cancellation-state.mjs';
import * as geometry from '../lib/timetable-geometry.mjs';
import { component, hooks, primitives, elements } from './support/component-runtime.mjs';
import { v2Fixture } from './support/zoom-restore-v2-runtime.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = homePageSource();
const postSource = page.slice(page.indexOf('  async function post(payload:'), page.indexOf('  async function openReportLesson('));
const loadStart = page.indexOf('  const load = useCallback(async (version');
const loadSource = page.slice(loadStart, page.indexOf('  useEffect(', loadStart));
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const model = compile(strip(read('lib/timetable.ts')), geometry, 'return {buildTimetableDataset,addTimetableDays,formatClock,isActionRequiredLesson,timetableClassColorIndex,timetableWeekStart,timeToMinutes,positionTimetableOverlaps,TIMETABLE_DAYS,visibleTimetableRange};');
const boardSource = strip(read('components/teacher-weekly-board.tsx'));
const timetableSource = strip(read('components/teacher-timetable.tsx'));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const flush = () => new Promise(r => setImmediate(r));
const target = { id: 'exact', occurrence_id: 'exact', occurrence_key: 'instance:exact', class_id: 'class', class_slot_id: 'selected', teacher_id: 'bob', teacher_name: 'Teacher B', lesson_date: '2026-10-18', start_time: '10:00', end_time: '11:00', platform_type: 'OTHER', platform_other_name: 'In person', type: 'REGULAR', status: 'ACTIVE', occurrence_status: 'ACTIVE', attendance_state: 'UPCOMING' };
const sibling = { ...target, id: 'sibling', occurrence_id: 'sibling', occurrence_key: 'instance:sibling', class_slot_id: 'sibling-slot', teacher_id: 'alice', teacher_name: 'Teacher A' };
const future = { ...target, id: 'future', occurrence_id: 'future', occurrence_key: 'instance:future', lesson_date: '2026-10-25' };
function data(rows) { return { user: { id: 'qa', role: 'TEACHER', zoomSchedulingEnabled: true }, classes: [{ id: 'class', name: 'Original class', teaching_team_ids: ['alice', 'bob'] }], removedClasses: [], teachers: [], students: [], upcoming: structuredClone(rows), attendanceLessons: structuredClone(rows), sessions: [], history: [], historyRecords: [] }; }
function home(initial, { storageFails = false, api }) {
  let current = structuredClone(initial); const notices = [];
  const deps = { api, applyLessonCancellation, user: initial.user, dataVersion: { current: 0 }, loadSequence: { current: 0 }, loadRequests: { current: new Map() }, studentAuthorityVersion: { current: 0 }, hasAuthenticated: { current: true }, dashboardWeekStart: '2026-10-12', useCallback: fn => fn,
    localStorage: { setItem() { if (storageFails) throw new Error('Storage unavailable'); } }, APP_MUTATION_SIGNAL: 'qa', calendarLifecycleNotice: () => null, showNotice: (...v) => notices.push(v),
    setData: update => { current = typeof update === 'function' ? update(current) : update; }, setUser() {}, setSelectedClass() {}, setSelectedStudent() {}, setSelectedTeacher() {}, setSignInError() {}, setSharedSessionsUnavailable(){},setBootstrapUnavailable() {}, setLoading() {}, setZoomContext() {}, setView() {}, ApiError: class extends Error {},
  };
  const load = compile(loadSource, deps, 'return load;');
  const post = compile(postSource, { ...deps, load }, 'return post;');
  return { post, load, state: () => current, notices, setStorageFails(value) { storageFails = value; } };
}
function viewRows(current, source, teacherId, exported) {
  const state = { ...hooks(), useLayoutEffect() {} };
  const View = component(source, { ...primitives(source), ...state, ...model, ...geometry, qrWindow }, exported);
  const tree = View({ teacherId, effectiveTeacherId: teacherId, role: 'TEACHER', teachers: [], classes: current.classes, upcoming: current.upcoming, attendanceLessons: current.attendanceLessons, weekStart: '2026-10-12', setWeekStart() {}, setTeacherId() {}, openClass() {}, openLesson() {} });
  return elements(tree).filter(node => exported === 'TeacherWeeklyBoard' ? typeof node.type === 'function' && node.type.name === 'LessonCard' : node.props['data-timetable-lesson'] !== undefined).map(node => node.props.lesson ?? node.props.children.props.lesson);
}
function assertViews(current, teacher, count, status) {
  const projected = model.buildTimetableDataset(current.attendanceLessons, current.classes, teacher, '2026-10-12', '2026-10-18');
  const hidden = status === 'CANCELLED';
  const visibleCount = hidden ? count - 1 : count;
  assert.equal(projected.length, visibleCount);
  assert.equal(projected.find(row => row.key === 'instance:exact')?.status, hidden ? undefined : status);
  for (const [source, exported, copies] of [[boardSource, 'TeacherWeeklyBoard', 2], [timetableSource, 'TeacherTimetable', 1]]) {
    const lessons = viewRows(current, source, teacher, exported);
    assert.equal(lessons.length, visibleCount * copies); assert.equal(lessons.filter(row => row.key === 'instance:exact').length, hidden ? 0 : copies);
    assert.ok(lessons.filter(row => row.key === 'instance:exact').every(row => row.status === status));
  }
}
for (const platform of ['ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS', 'OTHER']) for (const multi of [false, true]) for (const teacher of ['alice', 'bob']) for (const storageFails of [false, true]) {
  test(`${platform}/${multi ? 'multi' : 'single'} slot/${teacher}/storage ${storageFails ? 'denied' : 'available'}: Cancel→Restore reconciles immediately and rejects stale cancelled GET`, async () => {
    const exact = { ...target, platform_type: platform };
    const rows = multi ? [exact, sibling, future] : [exact, future]; const initial = data(rows);
    const old = deferred(), during = deferred(), fresh = deferred(), mutation = deferred(); let reads = 0;
    const cancelled = { ok: true, cancelledOccurrence: { ...exact, status: 'CANCELLED' } };
    // Real direct Restore response contains persisted fields, not display aliases.
    const { occurrence_key, occurrence_status, attendance_state, ...persisted } = exact;
    void occurrence_key; void occurrence_status; void attendance_state;
    const restored = { ok: true, restored: true, reactivatedOccurrence: { ...persisted, status: 'ACTIVE', reason: null }, calendarSync: 'SKIPPED' };
    const h = home(initial, { api: async (path, init) => {
      if (init?.method === 'POST') return JSON.parse(init.body).action === 'cancel_lesson' ? cancelled : mutation.promise;
      return ++reads === 1 ? old.promise : reads === 2 ? during.promise : fresh.promise;
    } });
    await h.post({ action: 'cancel_lesson', classId: 'class', occurrenceId: 'exact' }, false);
    assertViews(h.state(), teacher, multi ? 2 : 1, 'CANCELLED');
    h.setStorageFails(storageFails);
    const stale = h.load();
    const restore = h.post({ action: 'restore_lesson', classId: 'class', occurrenceId: 'exact' });
    const whileRestoring = h.load();
    mutation.resolve(restored); await restore;
    assertViews(h.state(), teacher, multi ? 2 : 1, 'ACTIVE');
    for (const key of ['upcoming', 'attendanceLessons']) {
      const row = h.state()[key].find(row => row.id === 'exact');
      for (const field of ['id', 'occurrence_id', 'occurrence_key', 'class_id', 'class_slot_id', 'teacher_id', 'platform_type', 'lesson_date', 'start_time', 'end_time']) assert.equal(row[field], exact[field]);
      assert.equal(row.attendance_state, 'UPCOMING'); assert.deepEqual(h.state()[key].filter(row => row.id !== 'exact'), initial[key].filter(row => row.id !== 'exact'));
    }
    const cancelledData = applyLessonCancellation(initial, cancelled);
    old.resolve(cancelledData); during.resolve(cancelledData); await Promise.all([stale, whileRestoring]);
    assertViews(h.state(), teacher, multi ? 2 : 1, 'ACTIVE');
    fresh.resolve(initial); await flush(); assertViews(h.state(), teacher, multi ? 2 : 1, 'ACTIVE');
    assert.equal(reads, 3); assert.deepEqual(h.notices.filter(([, kind]) => kind === 'error'), []);
  });
}
for (const source of ['created', 'imported']) test(`${source}: actual successful Regular Restore response replaces exact CANCELLED state`, async t => {
  const h = await v2Fixture(t, { source }); const row = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").get();
  const initial = data([{ ...row, occurrence_id: row.id, occurrence_key: `instance:${row.id}` }]);
  const cancelled = await h.cancel(); assert.equal(cancelled.status, 200);
  const current = applyLessonCancellation(initial, cancelled.body);
  const restored = await h.restore('synthetic-regular', h.bob); assert.equal(restored.status, 200); assert.equal(restored.body.reactivatedOccurrence.status, 'ACTIVE');
  const result = applyLessonCancellation(current, restored.body);
  for (const key of ['upcoming', 'attendanceLessons']) { assert.equal(result[key].length, 1); assert.equal(result[key][0].occurrence_status, 'ACTIVE'); assert.equal(result[key][0].occurrence_id, row.id); }
});
