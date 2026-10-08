import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile, database, required, teacher } from './support/route-runtime.mjs';
import { deterministicRegularLessonId } from '../lib/regular-lesson-dates.mjs';
const route = await readFile(new URL('../app/api/app/route.ts', import.meta.url), 'utf8');
function action(name, next) {
  const marker = `case "${name}": {`;
  return route.slice(route.indexOf(marker) + marker.length, route.indexOf(`case "${next}":`)).trim().slice(0, -1);
}
function harness(timing = { active: true, ended: false }) {
  const { sqlite, db } = database();
  sqlite.exec(`ALTER TABLE classes ADD COLUMN subject TEXT;
    ALTER TABLE lesson_instances ADD COLUMN substitute_reason TEXT;
    DROP TABLE attendance_sessions;
    CREATE TABLE attendance_sessions(id TEXT PRIMARY KEY,lesson_instance_id TEXT UNIQUE,class_id TEXT,teacher_id TEXT,status TEXT,lesson_note TEXT,qr_token_hash TEXT,qr_access_code TEXT,expires_at TEXT,closed_at TEXT);
    CREATE TABLE students(id TEXT PRIMARY KEY,english_full_name TEXT,status TEXT,preferred_name TEXT,level TEXT);
    CREATE TABLE enrolments(class_id TEXT,student_id TEXT,status TEXT,enrolled_at TEXT,ended_at TEXT);
    CREATE TABLE attendance_records(id TEXT,attendance_session_id TEXT,student_id TEXT,status TEXT,method TEXT,check_in_time TEXT);
    CREATE TABLE lesson_calendar_links(id TEXT,lesson_instance_id TEXT,teacher_id TEXT,google_calendar_id TEXT,google_event_id TEXT,provider TEXT);
    INSERT INTO students VALUES('student','Student','ACTIVE',NULL,NULL);
    INSERT INTO enrolments VALUES('class','student','ACTIVE',NULL,NULL);
    INSERT INTO lesson_instances(id,class_id,class_slot_id,type,lesson_date,start_time,end_time) VALUES('exact','class','slot','REGULAR','2026-10-08','20:00','21:00'),('sibling','class','other','REGULAR','2026-10-08','20:00','21:00');
  `);
  let count = 0;
  const deps = { getDb: () => db, db, required, Response, text: value => typeof value === 'string' ? value.trim() : '',
    malaysiaLessonTiming: () => timing, malaysiaLessonWindow: () => ({ end: new Date('2026-10-08T13:00:00Z') }),
    id: () => `session-${++count}`, randomToken: () => `qr-${count}`, sha256: async value => value,
    syncLessonToGoogle: async () => ({ status: 'SKIPPED' }), calendarSyncFeedback: () => ({}), calendarCleanupFeedback: () => ({}), deleteOwnedGoogleEventMapping: async () => ({ status: 'SKIPPED' }), deterministicRegularLessonId,
    request: new Request('https://example.test/api/app'),
  };
  const helpers = route.slice(route.indexOf('async function ensureClassAccess('), route.indexOf('async function ensureClassLifecycleAccess('));
  Object.assign(deps, compile(helpers, deps, 'return {ensureClassAccess, ensureLessonAttendanceAccess, claimTeamOccurrenceForAttendance};'));
  const roster = route.slice(route.indexOf('async function loadActiveClassRoster('), route.indexOf('const sessionRosterSql'));
  Object.assign(deps, compile(roster, deps, 'return {loadActiveClassRoster, loadAuthorizedOccurrenceRoster};'));
  const start = compile(`async function start(user, body) { ${action('start_session', 'edit_session')} }`, deps, 'return start;');
  const assign = compile(`async function assign(user, body) { ${action('assign_substitute', 'remove_substitute')} }`, deps, 'return assign;');
  const call = async (fn, who, body) => { try { return await fn(who, body); } catch (error) { if (error instanceof Response) return error; throw error; } };
  return { sqlite, db, deps,
    start: (who, body = {}) => call(start, who, { classId: 'class', occurrenceId: 'exact', lessonDate: '2026-10-08', attendanceMode: 'QR', ...body }),
    assign: (who, body = {}) => call(assign, who, { classId: 'class', occurrenceId: 'exact', substituteTeacherId: 'bob', ...body }),
  };
}
test('start_session atomically claims only the selected TEAM occurrence under two-member contention', async () => {
  const h = harness(); const results = await Promise.all([h.start(teacher('alice')), h.start(teacher('bob'))]);
  assert.deepEqual(results.map(row => row.status).sort(), [201, 409]);
  const lesson = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='exact'").get();
  const session = h.sqlite.prepare('SELECT * FROM attendance_sessions').get();
  assert.equal(session.lesson_instance_id, 'exact'); assert.equal(session.teacher_id, lesson.teacher_id);
  assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='sibling'").get().teacher_id, null);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM class_teachers").get().n, 2);
  assert.equal(h.sqlite.prepare("SELECT assignment_mode FROM class_weekly_slots WHERE id='slot'").get().assignment_mode, 'TEAM');
  h.sqlite.close();
});
test('same-teacher parallel starts reuse one exact QR session', async () => {
  const h = harness(); const responses = await Promise.all([h.start(teacher('alice')), h.start(teacher('alice'))]);
  assert.deepEqual(responses.map(row => row.status).sort(), [200, 201]);
  const sessions = await Promise.all(responses.map(row => row.json()));
  assert.equal(sessions[0].session.id, sessions[1].session.id); assert.equal(sessions[0].session.qr_access_code, sessions[1].session.qr_access_code);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM attendance_sessions').get().n, 1); h.sqlite.close();
});
test('start retains active membership, slot, lifecycle, identity and attendance-window restrictions', async () => {
  const mutations = ["UPDATE class_weekly_slots SET assignment_mode='FIXED'", "UPDATE class_weekly_slots SET status='DISABLED'", "UPDATE classes SET status='ARCHIVED'", "UPDATE teachers SET status='REMOVED' WHERE id='alice'", "DELETE FROM class_teachers WHERE teacher_id='alice'", "UPDATE lesson_instances SET status='CANCELLED' WHERE id='exact'", "UPDATE lesson_instances SET status='REPLACED' WHERE id='exact'", "UPDATE lesson_instances SET status='COMPLETED' WHERE id='exact'"];
  for (const sql of mutations) { const h = harness(); h.sqlite.exec(sql); assert.ok((await h.start(teacher('alice'))).status >= 400, sql); assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM attendance_sessions').get().n, 0); h.sqlite.close(); }
  for (const status of ['OPEN', 'CLOSED']) {
    const h = harness(); h.sqlite.prepare("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status,lesson_note) VALUES('history','exact','class','bob',?,'Keep note')").run(status);
    assert.ok((await h.start(teacher('alice'))).status >= 400); assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id, null);
    assert.equal(h.sqlite.prepare("SELECT lesson_note FROM attendance_sessions").get().lesson_note, 'Keep note'); h.sqlite.close();
  }
  for (const timing of [{ active: false, ended: false }, { active: false, ended: true }]) {
    const h = harness(timing); assert.ok((await h.start(teacher('alice'))).status >= 400);
    assert.ok((await h.start(teacher('alice'), { attendanceMode: 'MANUAL' })).status >= 400);
    assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id, null); h.sqlite.close();
  }
  const h = harness(); assert.equal((await h.start(teacher('outsider'))).status, 409); assert.equal((await h.start(teacher('alice'), { classId: 'wrong-class' })).status, 400); h.sqlite.close();
});
test('Substitute starts exact QR/manual attendance with occurrence roster after Class relationship removal', async () => {
  for (const ended of [false, true]) {
    const h = harness({ active: !ended, ended });
    h.sqlite.exec("UPDATE lesson_instances SET teacher_id='alice',substitute_teacher_id='bob' WHERE id='exact'; DELETE FROM class_teachers WHERE teacher_id='bob'");
    const result = await (await h.start(teacher('bob'), { attendanceMode: ended ? 'MANUAL' : 'QR' })).json();
    assert.equal(result.session.teacher_id, 'bob'); assert.equal(result.session.roster[0].id, 'student');
    assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id, 'alice');
    assert.equal((await h.deps.loadActiveClassRoster(h.db, teacher('bob'), 'class')).results.length, 0);
    assert.equal((await h.start(teacher('bob'), { occurrenceId: 'sibling', attendanceMode: ended ? 'MANUAL' : 'QR' })).status, 409);
    h.sqlite.close();
  }
});
test('unclaimed TEAM occurrence accepts direct Substitute without claiming or touching siblings', async () => {
  const h = harness(); assert.equal((await h.assign(teacher('alice'))).status, 200);
  const row = h.sqlite.prepare("SELECT teacher_id,substitute_teacher_id FROM lesson_instances WHERE id='exact'").get();
  assert.equal(row.teacher_id, null); assert.equal(row.substitute_teacher_id, 'bob');
  assert.equal(h.sqlite.prepare("SELECT substitute_teacher_id FROM lesson_instances WHERE id='sibling'").get().substitute_teacher_id, null);
  assert.equal((await h.start(teacher('alice'))).status, 403);
  assert.equal((await h.start(teacher('bob'))).status, 201); h.sqlite.close();
});
test('synthetic TEAM Substitute assignment materializes only the selected slot and date', async () => {
  const h = harness(); h.sqlite.exec("DELETE FROM lesson_instances WHERE id='exact'");
  assert.equal((await h.assign(teacher('alice'), { occurrenceId: '', classSlotId: 'slot', lessonDate: '2026-10-08', startTime: '20:00', endTime: '21:00' })).status, 200);
  const rows = h.sqlite.prepare('SELECT * FROM lesson_instances').all();
  assert.equal(rows.length, 2); const row = rows.find(row => row.class_slot_id === 'slot');
  assert.equal(row.id, deterministicRegularLessonId('class', '2026-10-08', 'slot')); assert.equal(row.teacher_id, null); assert.equal(row.substitute_teacher_id, 'bob'); h.sqlite.close();
});
test('direct unclaimed Substitute assignment retains TEAM membership and attendance/lifecycle guards', async () => {
  for (const sql of ["UPDATE class_weekly_slots SET assignment_mode='FIXED'", "UPDATE class_weekly_slots SET status='DISABLED'", "DELETE FROM class_teachers WHERE teacher_id='alice'", "UPDATE lesson_instances SET status='CANCELLED' WHERE id='exact'", "INSERT INTO attendance_sessions(id,lesson_instance_id,status) VALUES('session','exact','OPEN')", "INSERT INTO attendance_sessions(id,lesson_instance_id,status) VALUES('session','exact','CLOSED')"]) {
    const h = harness(); h.sqlite.exec(sql); assert.ok((await h.assign(teacher('alice'))).status >= 400, sql);
    assert.equal(h.sqlite.prepare("SELECT substitute_teacher_id FROM lesson_instances WHERE id='exact'").get().substitute_teacher_id, null); h.sqlite.close();
  }
  const h = harness({ active: false, ended: true }); assert.equal((await h.assign(teacher('alice'))).status, 409); h.sqlite.close();
});

test('cancellation or reassignment between authorization and session insert cannot start stale attendance', async () => {
  for (const mutation of ["UPDATE lesson_instances SET status='CANCELLED' WHERE id='exact'", "UPDATE lesson_instances SET substitute_teacher_id='bob' WHERE id='exact'"]) {
    const h = harness(); const prepare = h.db.prepare.bind(h.db);
    h.db.prepare = sql => {
      const statement = prepare(sql);
      if (sql.startsWith('INSERT INTO attendance_sessions')) {
        const run = statement.run.bind(statement); statement.run = async () => { h.sqlite.exec(mutation); return run(); };
      }
      return statement;
    };
    assert.equal((await h.start(teacher('alice'))).status, 409);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM attendance_sessions').get().n, 0);
    assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='sibling'").get().teacher_id, null); h.sqlite.close();
  }
});
test('Substitute assignment losing a race to a claim cannot overwrite the new teacher', async () => {
  const h = harness(); const prepare = h.db.prepare.bind(h.db);
  h.db.prepare = sql => {
    const statement = prepare(sql);
    if (sql.startsWith('UPDATE lesson_instances SET substitute_teacher_id=')) {
      const run = statement.run.bind(statement); statement.run = async () => { h.sqlite.exec("UPDATE lesson_instances SET teacher_id='bob' WHERE id='exact'"); return run(); };
    }
    return statement;
  };
  assert.equal((await h.assign(teacher('alice'))).status, 409);
  const row = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='exact'").get();
  assert.equal(row.teacher_id, 'bob'); assert.equal(row.substitute_teacher_id, null); h.sqlite.close();
});

test('OPEN session query returns saved notes immediately without exposing siblings to a Substitute', async () => {
  const h = harness(); h.sqlite.exec(`ALTER TABLE attendance_sessions ADD COLUMN opened_at TEXT;
    UPDATE lesson_instances SET teacher_id='alice',substitute_teacher_id='bob' WHERE id='exact';
    DELETE FROM class_teachers WHERE teacher_id='bob';
    INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status,lesson_note) VALUES('session','exact','class','bob','OPEN','Saved duty note'),('sibling-session','sibling','class','alice','OPEN','Private sibling note');`);
  const source = route.slice(route.indexOf('    const sessionTeacherFilter ='), route.indexOf('    const accessBind ='));
  const filter = compile(source, { user: teacher('bob') }, 'return sessionTeacherFilter;');
  const begin = route.indexOf('`SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status,');
  const end = route.indexOf('`,', begin);
  const sql = route.slice(begin + 1, end).replace('${sessionTeacherFilter}', filter);
  const rows = (await h.db.prepare(sql).bind('bob', 'bob', 'bob', 'bob').all()).results;
  assert.equal(rows.length, 1); assert.equal(rows[0].lesson_instance_id, 'exact'); assert.equal(rows[0].lesson_note, 'Saved duty note'); h.sqlite.close();
});
