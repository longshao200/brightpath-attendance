// Teaching Team option for one-off Extra / Replacement lessons (owner decision 2026-12-23).
// The whole saved Teaching Team is responsible: no single scheduled Teacher is stored, the
// lesson shows "Teaching Team", and Calendar goes to every active team member.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { lessonCalendarState } from '../lib/lesson-calendar-state.mjs';
import { fixture, route } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { malaysiaLessonTiming, malaysiaLessonWindow } from '../lib/lesson-time.ts';
import { attendanceSessionForOccurrence } from '../lib/attendance-occurrence.mjs';
import { lessonCalendarSyncRequested } from '../lib/lesson-calendar-preference.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-10-08T12:30:00Z');

function harness(t) {
  const h = fixture(t);
  h.sqlite.exec('ALTER TABLE zoom_booking_requests ADD COLUMN updated_at TEXT; CREATE TABLE teacher_calendar_connections(teacher_id TEXT,calendar_id TEXT,provider TEXT,calendar_sync_default_enabled INTEGER)');
  class QaDate extends Date { constructor(...args) { super(...(args.length ? args : [NOW])); } static now() { return NOW; } }
  let actor = h.teacher('bob');
  const synced = [];
  const deps = { Date: QaDate, lessonCalendarState, ...h.deps, requireUser: async () => actor, randomToken: () => crypto.randomUUID(), sha256: async value => `hash:${value}`,
    malaysiaLessonTiming: (date, start, end) => malaysiaLessonTiming(date, start, end, NOW), malaysiaLessonWindow,
    attendanceSessionForOccurrence, lessonCalendarSyncRequested, syncLessonToGoogle: async id => { synced.push(id); return { status: 'SKIPPED' }; },
    removeZoomClassOccurrence: async () => ({ status: 'SKIPPED' }), deleteOwnedFutureGoogleEvent: async () => ({ status: 'SKIPPED' }), waitUntil: () => {}, env: {} };
  const source = route.replace(/^import .*;\n/gm, '').replace(/^export /gm, '').replace(/function malaysiaNow\(\) \{[\s\S]*?\n\}/, 'function malaysiaNow(){return {date:"2026-10-08",time:"20:30"};}');
  const post = compile(source, deps, 'return POST;');
  return { ...h, synced, actor: user => { actor = user; },
    call: async body => { const response = await post(new Request('https://fake.test/api/app', { method: 'POST', body: JSON.stringify(body) })); return { status: response.status, body: await response.json() }; } };
}

const extra = { action: 'schedule_lesson', classId: 'qa-class', type: 'EXTRA', lessonDate: '2026-10-10', startTime: '10:00', endTime: '11:00', allowSimilar: true };

test('Teaching Team Extra stores no single Teacher and records the team choice in the audit', async t => {
  const h = harness(t);
  const result = await h.call({ ...extra, teamAssignment: true, calendarSyncEnabled: true });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const lesson = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE type='EXTRA'").get();
  assert.equal(lesson.teacher_id, null);
  assert.equal(lesson.team_assignment, 1);
  const audit = JSON.parse(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE action='LESSON_SCHEDULED'").get().metadata);
  assert.equal(audit.teamAssignment, true);
  assert.equal(audit.scheduledTeacherId, null);
  assert.equal(audit.operatorTeacherId, 'bob');
  assert.deepEqual(h.synced, [lesson.id]);
});

test('a fixed Teacher choice still works and stays a fixed Teacher', async t => {
  const h = harness(t);
  assert.equal((await h.call({ ...extra, teacherId: 'alice' })).status, 201);
  const lesson = h.sqlite.prepare("SELECT teacher_id,team_assignment FROM lesson_instances WHERE type='EXTRA'").get();
  assert.deepEqual({ ...lesson }, { teacher_id: 'alice', team_assignment: 0 });
  // Neither a Teacher nor Teaching Team: still refused (no silent default).
  assert.equal((await h.call({ ...extra, startTime: '12:00', endTime: '13:00' })).status, 400);
});

test('Teaching Team is refused when the Class has no active saved team member', async t => {
  const h = harness(t);
  h.sqlite.exec("UPDATE teachers SET status='DISABLED' WHERE id IN ('alice','bob')");
  const result = await h.call({ ...extra, teamAssignment: true });
  assert.equal(result.status, 400);
  assert.equal(result.body.code, 'LESSON_TEACHER_NOT_IN_TEAM');
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM lesson_instances WHERE type='EXTRA'").get().n, 0);
});

test('non-Zoom Teaching Team Replacement references its exact Regular and stores no single Teacher', async t => {
  const h = harness(t);
  h.sqlite.exec('DELETE FROM attendance_records;DELETE FROM attendance_sessions;ALTER TABLE zoom_booking_requests ADD COLUMN approved_lesson_id TEXT');
  const result = await h.call({ action: 'schedule_lesson', classId: 'qa-class', type: 'REPLACEMENT', teamAssignment: true, originalOccurrenceId: 'qa-occurrence',
    originalOccurrenceDate: '2026-10-08', lessonDate: '2026-10-10', startTime: '10:00', endTime: '11:00', allowSimilar: true });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const replacement = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE type='REPLACEMENT'").get();
  assert.equal(replacement.replaces_lesson_id, 'qa-occurrence');
  assert.equal(replacement.teacher_id, null);
  assert.equal(replacement.team_assignment, 1);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'REPLACED');
  // The sibling Regular is untouched.
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-sibling'").get().status, 'ACTIVE');
});

test('Calendar recipients: a Teaching Team Extra goes to every active team member, a fixed Extra to its Teacher', () => {
  const team = [{ class_id: 'c', teacher_id: 'alice', teacher_status: 'ACTIVE' }, { class_id: 'c', teacher_id: 'bob', teacher_status: 'ACTIVE' }, { class_id: 'c', teacher_id: 'gone', teacher_status: 'DISABLED' }];
  const connections = [{ teacher_id: 'alice', calendar_id: 'primary', calendar_sync_default_enabled: 1 }, { teacher_id: 'bob', calendar_id: 'primary', calendar_sync_default_enabled: 1 }];
  const lesson = { id: 'x', class_id: 'c', type: 'EXTRA', status: 'ACTIVE', calendar_sync_enabled: 1, lesson_date: '2026-12-30', start_time: '10:00', end_time: '11:00' };
  const teamState = lessonCalendarState({ ...lesson, teacher_id: null, team_assignment: 1 }, { calendar_sync_enabled: 1 }, undefined, team, connections, []);
  assert.deepEqual(teamState.calendar_recipients.map(row => row.teacherId), ['alice', 'bob']);
  const fixedState = lessonCalendarState({ ...lesson, teacher_id: 'bob', team_assignment: 0 }, { calendar_sync_enabled: 1 }, undefined, team, connections, []);
  assert.deepEqual(fixedState.calendar_recipients.map(row => row.teacherId), ['bob']);
  // A REGULAR never reads the one-off flag; its slot decides.
  const regular = lessonCalendarState({ ...lesson, type: 'REGULAR', teacher_id: 'alice', team_assignment: 1 }, { calendar_sync_enabled: 1 }, { assignment_mode: 'FIXED' }, team, connections, []);
  assert.deepEqual(regular.calendar_recipients.map(row => row.teacherId), ['alice']);
});

test('SQLite migration: team assignment requires no Teacher, on lessons and on Zoom requests; existing rows keep their Teacher', async () => {
  const files = (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort();
  const sqlite = new DatabaseSync(':memory:');
  const index = files.indexOf('0036_one_off_teaching_team.sql');
  assert.ok(index > 0);
  for (const file of files.slice(0, index)) sqlite.exec(await read(`drizzle/${file}`));
  sqlite.exec('PRAGMA foreign_keys=OFF');
  sqlite.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time) VALUES('old','c','t1','EXTRA','2026-01-01','10:00','11:00')");
  sqlite.exec(await read('drizzle/0036_one_off_teaching_team.sql'));
  for (const file of files.slice(index + 1)) sqlite.exec(await read(`drizzle/${file}`));
  assert.deepEqual({ ...sqlite.prepare("SELECT teacher_id,team_assignment FROM zoom_booking_requests WHERE id='old'").get() }, { teacher_id: 't1', team_assignment: 0 });
  const insertLesson = (id, teacher, team, type = 'EXTRA') => sqlite.prepare("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,team_assignment) VALUES(?,'c',?,?,'2026-01-01','10:00','11:00',?)").run(id, teacher, type, team);
  insertLesson('team', null, 1);
  insertLesson('fixed', 't1', 0);
  assert.throws(() => insertLesson('both', 't1', 1), /invalid lesson team assignment/);
  assert.throws(() => insertLesson('regular-team', null, 1, 'REGULAR'), /invalid lesson team assignment/);
  const insertBooking = (id, teacher, team) => sqlite.prepare("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,team_assignment) VALUES(?,'c',?,'EXTRA','2026-01-01','10:00','11:00',?)").run(id, teacher, team);
  insertBooking('team', null, 1);
  assert.throws(() => insertBooking('missing', null, 0));
  assert.throws(() => insertBooking('both', 't1', 1));
  // The rebuild keeps every index and Platform trigger.
  const names = sqlite.prepare("SELECT name FROM sqlite_master WHERE tbl_name='zoom_booking_requests' AND type IN ('index','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
  assert.deepEqual(names, ['zoom_booking_requests_live_replacement_source_unique', 'zoom_booking_requests_original_platform_insert_check', 'zoom_booking_requests_original_platform_update_check',
    'zoom_booking_requests_provider_identity_unique', 'zoom_booking_requests_schedule_idx', 'zoom_booking_requests_teacher_idx']);
});

test('PostgreSQL migration adds the flag without backfill and ties it to a missing Teacher', async () => {
  const sql = await read('drizzle-postgres/0042_one_off_teaching_team.sql');
  assert.match(sql, /ALTER TABLE brightpath\.lesson_instances ADD COLUMN team_assignment integer NOT NULL DEFAULT 0/);
  assert.match(sql, /ALTER TABLE brightpath\.zoom_booking_requests ALTER COLUMN teacher_id DROP NOT NULL/);
  assert.match(sql, /\(team_assignment = 0 AND teacher_id IS NOT NULL\) OR \(team_assignment = 1 AND teacher_id IS NULL\)/);
  assert.doesNotMatch(sql, /\bUPDATE\b/);
  const journal = JSON.parse(await read('drizzle-postgres/meta/_journal.json')).entries;
  const tags = journal.map(entry => entry.tag);
  assert.ok(tags.includes('0042_one_off_teaching_team'));
  assert.equal(tags.indexOf('0042_one_off_teaching_team'), tags.indexOf('0041_zoom_account_logins') + 1);
});

test('Zoom Slot Request: Teaching Team is stored as the team, authorized against the Class team, and carried into the approved lesson', async () => {
  const zoomRoute = await read('app/api/zoom-schedule/route.ts');
  assert.match(zoomRoute, /const teamAssignment = body\.teamAssignment === true \? 1 : 0;\s+const teacherId = teamAssignment \? null : clean\(body\.teacherId\);/);
  assert.match(zoomRoute, /WHERE ct\.class_id=\? AND \(ct\.teacher_id=\? OR \?=1\) AND t\.status='ACTIVE' LIMIT 1/);
  assert.match(zoomRoute, /CASE WHEN z\.team_assignment=1 THEN 'Teaching Team' ELSE t\.english_name END AS teacher_name/);
  for (const path of ['lib/zoom-extra-booking-lifecycle.ts', 'lib/zoom-replacement-booking-lifecycle.ts', 'lib/zoom-lifecycle-v3.ts']) {
    const source = await read(path);
    for (const insert of source.match(/INSERT INTO lesson_instances\([^)]*\)/g)) assert.match(insert, /team_assignment/, `${path}: ${insert}`);
  }
});

test('Schedule Lesson dialog and Zoom request form offer Teaching Team and default it for a Teaching Team Regular', async () => {
  const page = await read('app/page.tsx');
  const zoom = await read('components/zoom-schedule.tsx');
  assert.match(page, /<SelectItem value=\{TEAM_TEACHER_CHOICE\}>Teaching Team<\/SelectItem>/);
  assert.match(page, /const teacherId = teacherChoice \?\? \(originalIsTeam && eligibleTeachers\.length \? TEAM_TEACHER_CHOICE : ""\);/);
  assert.match(page, /\.\.\.\(teamSelected \? \{ teamAssignment: true \} : \{ teacherId \}\)/);
  assert.match(zoom, /<SelectItem value=\{TEAM_TEACHER_CHOICE\}>Teaching Team<\/SelectItem>/);
  assert.match(zoom, /selectedTeacherId===TEAM_TEACHER_CHOICE\?\{teamAssignment:true\}:\{teacherId:selectedTeacherId\}/);
  assert.match(zoom, /teacherId: current\.teacherId \|\| \(teamSource \? TEAM_TEACHER_CHOICE : ""\)/);
});
