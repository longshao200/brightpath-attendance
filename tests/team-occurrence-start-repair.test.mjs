import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile, database, required, teacher } from './support/route-runtime.mjs';
import { deterministicRegularLessonId } from '../lib/regular-lesson-dates.mjs';

const route = await readFile(new URL('../app/api/app/route.ts', import.meta.url), 'utf8');
const sourceBetween = (a, b) => route.slice(route.indexOf(a), route.indexOf(b));
const caseBody = (action, next) => sourceBetween(`case "${action}": {`, `case "${next}":`).slice(`case "${action}": {`.length).trim().slice(0, -1);
function harness(timing = { active: true, ended: false }) {
  const { sqlite, db } = database();
  sqlite.exec(`
    ALTER TABLE classes ADD COLUMN subject TEXT;
    ALTER TABLE lesson_instances ADD COLUMN substitute_reason TEXT;
    ALTER TABLE lesson_instances ADD COLUMN replaces_lesson_id TEXT;
    ALTER TABLE attendance_sessions ADD COLUMN class_id TEXT;
    ALTER TABLE attendance_sessions ADD COLUMN teacher_id TEXT;
    ALTER TABLE attendance_sessions ADD COLUMN lesson_note TEXT;
    ALTER TABLE attendance_sessions ADD COLUMN qr_token_hash TEXT;
    ALTER TABLE attendance_sessions ADD COLUMN qr_access_code TEXT;
    ALTER TABLE attendance_sessions ADD COLUMN expires_at TEXT;
    ALTER TABLE attendance_sessions ADD COLUMN closed_at TEXT;
    CREATE UNIQUE INDEX exact_session ON attendance_sessions(lesson_instance_id);
    CREATE TABLE students(id TEXT, english_full_name TEXT, preferred_name TEXT, level TEXT, status TEXT);
    CREATE TABLE enrolments(class_id TEXT, student_id TEXT, status TEXT, enrolled_at TEXT, ended_at TEXT);
    CREATE TABLE attendance_records(id TEXT,attendance_session_id TEXT,student_id TEXT,class_id TEXT,status TEXT,method TEXT,check_in_time TEXT);
    CREATE TABLE lesson_calendar_links(id TEXT, lesson_instance_id TEXT, teacher_id TEXT, google_calendar_id TEXT,google_event_id TEXT,provider TEXT);
    INSERT INTO students VALUES ('student','Learner',NULL,'3','ACTIVE');
    INSERT INTO enrolments VALUES ('class','student','ACTIVE',NULL,NULL);
    INSERT INTO class_weekly_slots VALUES ('sibling-slot','class',4,'2026-10-01','18:00','19:00','TEAM','ACTIVE',NULL);
    INSERT INTO lesson_instances(id,class_id,class_slot_id,type,lesson_date,start_time,end_time) VALUES
      ('exact','class','slot','REGULAR','2026-10-08','20:00','21:00'),
      ('sibling','class','sibling-slot','REGULAR','2026-10-08','18:00','19:00'),
      ('next-week','class','slot','REGULAR','2026-10-15','20:00','21:00');
  `);
  const deps = {
    getDb: () => db, db, required, text: value => String(value ?? ''), Response,
    malaysiaLessonTiming: () => timing, malaysiaLessonWindow: () => ({ end: new Date('2026-10-08T13:00:00Z') }),
    malaysiaNow: () => ({ date: '2026-10-08' }), deterministicRegularLessonId,
    syncLessonToGoogle: async () => ({ status: 'SKIPPED' }), calendarSyncFeedback: () => ({}),
    deleteOwnedGoogleEventMapping: async () => ({ status: 'SKIPPED' }), calendarCleanupFeedback: () => ({}),
    sha256: async value => value, randomToken: () => 'token', request: new Request('https://example.test/api/app'),
    id: (() => { let count = 0; return () => `new-${++count}`; })(),
  };
  Object.assign(deps, compile(
    sourceBetween('async function ensureClassAccess(', 'async function ensureClassLifecycleAccess(')
      + sourceBetween('async function loadActiveClassRoster(', 'const sessionRosterSql'),
    deps, 'return { ensureClassAccess, ensureLessonAttendanceAccess, canManageUnclaimedTeamOccurrence, loadActiveClassRoster, loadAuthorizedOccurrenceRoster };'));
  const start = compile(`async function run(user, body) { ${caseBody('start_session', 'edit_session')} }`, deps, 'return run;');
  const assign = compile(`async function run(user, body) { ${caseBody('assign_substitute', 'remove_substitute')} }`, deps, 'return run;');
  const cancel = compile(`async function run(user, body) { ${caseBody('cancel_lesson', 'restore_lesson')} }`, {
    ...deps, performance, console: { info() {} }, deleteOwnedFutureGoogleEvent: async () => ({ status: 'SKIPPED' }),
    removeZoomClassOccurrence: async () => ({ status: 'SKIPPED' }),
    lessonCancellationConflict: async occurrenceId => await db.prepare("SELECT id,status FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED')").bind(occurrenceId).first() ? { error: 'Attendance is locked.' } : null,
  }, 'return run;');
  const note = compile(`async function run(user, body) { ${caseBody('save_lesson_note', 'edit_closed_attendance')} }`, deps, 'return run;');
  const payload = { classId: 'class', lessonDate: '2026-10-08', occurrenceId: 'exact', attendanceMode: timing.ended ? 'MANUAL' : 'QR' };
  return { sqlite, db, deps, start: (who = teacher('alice'), body = {}) => start(who, { ...payload, ...body }),
    assign: (who = teacher('alice'), body = {}) => assign(who, { ...payload, substituteTeacherId: 'bob', ...body }),
    cancel: (who = teacher('alice'), body = {}) => cancel(who, { ...payload, ...body }), note };
}
const otherLessons = h => h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id!='exact' ORDER BY id").all();

test('QR and ended Manual start atomically claim only the exact shared occurrence and return its roster', async () => {
  for (const timing of [{ active: true, ended: false }, { active: false, ended: true }]) {
    const h = harness(timing), siblings = otherLessons(h);
    const response = await h.start(); assert.equal(response.status, 201);
    const result = await response.json(); assert.equal(result.session.teacher_id, 'alice'); assert.equal(result.session.lesson_instance_id, 'exact');
    assert.equal(result.roster.length, 1); assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id, 'alice');
    assert.deepEqual(otherLessons(h), siblings); assert.equal(h.sqlite.prepare("SELECT teacher_id FROM classes").get().teacher_id, 'alice');
    assert.equal((await h.start()).status, 200); assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_sessions').get().count, 1);
    h.sqlite.close();
  }
});
test('competing TEAM Attendance starts have one winner and cannot replace its teacher or create a sibling session', async () => {
  const h = harness(); const responses = await Promise.all([h.start(teacher('alice')), h.start(teacher('bob'))]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201,409]);
  const session = h.sqlite.prepare('SELECT * FROM attendance_sessions').get();
  assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id, session.teacher_id);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_sessions').get().count, 1); h.sqlite.close();
});
test('wrong identity, future/wrong mode, inactive team/slot/class, fixed slots and terminal occurrences never claim', async () => {
  for (const mutation of [
    h => h.sqlite.exec("UPDATE class_weekly_slots SET assignment_mode='FIXED' WHERE id='slot'"),
    h => h.sqlite.exec("UPDATE class_weekly_slots SET status='DISABLED' WHERE id='slot'"),
    h => h.sqlite.exec("UPDATE classes SET status='ARCHIVED'"),
    h => h.sqlite.exec("UPDATE teachers SET status='REMOVED' WHERE id='alice'"),
    h => h.sqlite.exec("DELETE FROM class_teachers WHERE teacher_id='alice'"),
    ...['CANCELLED','REPLACED','COMPLETED'].map(status => h => h.sqlite.prepare("UPDATE lesson_instances SET status=? WHERE id='exact'").run(status)),
  ]) {
    const h = harness(); mutation(h);
    try { const response = await h.start(); assert.ok(response.status >= 400); } catch (error) { assert.ok(error instanceof Response && error.status === 403); }
    assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id, null);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_sessions').get().count, 0); h.sqlite.close();
  }
  for (const body of [{ classId: 'other' }, { lessonDate: '2026-10-15' }, { attendanceMode: 'MANUAL' }]) {
    const h = harness(); assert.ok((await h.start(teacher('alice'),body)).status >= 400); assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id,null);h.sqlite.close();
  }
  const future = harness({ active: false, ended: false }); assert.equal((await future.start()).status,400); assert.equal(future.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id,null);future.sqlite.close();
});
test('OPEN/CLOSED unclaimed attendance is never adopted or changed', async () => {
  for (const status of ['OPEN','CLOSED']) {
    const h = harness(); h.sqlite.prepare("INSERT INTO attendance_sessions(id,lesson_instance_id,status,teacher_id,lesson_note) VALUES('historical','exact',?,'bob','Original note')").run(status);
    const snapshot = h.sqlite.prepare('SELECT * FROM attendance_sessions').all(); assert.equal((await h.start()).status,409);
    assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_sessions').all(), snapshot); h.sqlite.close();
  }
});
test('unclaimed TEAM supports direct substitution without fabricating a teacher; only exact duty becomes operable', async () => {
  const h = harness(), siblings = otherLessons(h); assert.equal((await h.assign()).status,200);
  assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id,null);
  assert.equal(h.sqlite.prepare("SELECT substitute_teacher_id FROM lesson_instances WHERE id='exact'").get().substitute_teacher_id,'bob');
  assert.deepEqual(otherLessons(h), siblings);
  await assert.rejects(h.start(teacher('alice')), error => error instanceof Response && error.status === 403);
  const response = await h.start(teacher('bob')); assert.equal(response.status,201); assert.equal((await response.json()).session.teacher_id,'bob');h.sqlite.close();
});
test('direct TEAM substitution rejects ended/locked/fixed/ineligible slots and concurrent assignment changes', async () => {
  for (const mutation of [
    h => h.sqlite.exec("UPDATE class_weekly_slots SET assignment_mode='FIXED' WHERE id='slot'"),
    h => h.sqlite.exec("UPDATE class_weekly_slots SET status='DISABLED' WHERE id='slot'"),
    h => h.sqlite.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,status) VALUES('s','exact','OPEN')"),
    h => h.sqlite.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,status) VALUES('s','exact','CLOSED')"),
  ]) { const h=harness();mutation(h);assert.ok((await h.assign()).status>=400);assert.equal(h.sqlite.prepare("SELECT substitute_teacher_id FROM lesson_instances WHERE id='exact'").get().substitute_teacher_id,null);h.sqlite.close(); }
  const ended=harness({active:false,ended:true});assert.equal((await ended.assign()).status,409);ended.sqlite.close();
  const outsider=harness();assert.equal((await outsider.assign(teacher('alice'),{substituteTeacherId:'outsider'})).status,400);outsider.sqlite.close();
  const race=harness();const responses=await Promise.all([race.assign(teacher('alice'),{substituteTeacherId:'alice'}),race.assign(teacher('bob'))]);assert.deepEqual(responses.map(response=>response.status).sort(),[200,409]);race.sqlite.close();
});
test('direct cancellation permits only eligible unclaimed TEAM and touches no sibling or teacher history', async () => {
  const h=harness(),siblings=otherLessons(h);assert.equal((await h.cancel()).status,200);assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='exact'").get().status,'CANCELLED');assert.deepEqual(otherLessons(h),siblings);h.sqlite.close();
  for(const sql of ["UPDATE class_weekly_slots SET assignment_mode='FIXED' WHERE id='slot'", "UPDATE class_weekly_slots SET status='DISABLED' WHERE id='slot'", "UPDATE teachers SET status='REMOVED' WHERE id='alice'"]) {const denied=harness();denied.sqlite.exec(sql);await assert.rejects(denied.cancel(),error=>error instanceof Response&&error.status===403);denied.sqlite.close();}
});
test('Substitute removed from current team retains exact Attendance roster and note access without global roster rights', async () => {
  const h=harness();h.sqlite.exec("UPDATE lesson_instances SET teacher_id='alice',substitute_teacher_id='bob' WHERE id='exact'; DELETE FROM class_teachers WHERE teacher_id='bob'");
  assert.equal((await h.deps.loadActiveClassRoster(h.db,teacher('bob'),'class')).results.length,0);
  const response=await h.start(teacher('bob'));assert.equal(response.status,201);const result=await response.json();assert.equal(result.roster.length,1);
  await assert.rejects(h.start(teacher('bob'),{occurrenceId:'sibling'}),error=>error instanceof Response&&error.status===403);
  assert.equal((await h.note(teacher('bob'),{sessionId:result.session.id,lessonNote:'Exact substitute note'})).status,200);
  assert.equal(h.sqlite.prepare('SELECT lesson_note FROM attendance_sessions').get().lesson_note,'Exact substitute note');
  assert.equal((await h.note(teacher('outsider'),{sessionId:result.session.id,lessonNote:'Overwrite'})).status,404);
  assert.equal((await h.deps.loadActiveClassRoster(h.db,teacher('bob'),'class')).results.length,0);h.sqlite.close();
});

test('synthetic unclaimed TEAM substitution materializes only its exact slot and date', async () => {
  const h=harness();h.sqlite.exec("DELETE FROM lesson_instances WHERE id='exact'");const snapshot=otherLessons(h);
  const response=await h.assign(teacher('alice'),{occurrenceId:'',classSlotId:'slot',startTime:'20:00',endTime:'21:00',substituteTeacherId:'alice'});assert.equal(response.status,200);
  const created=h.sqlite.prepare('SELECT * FROM lesson_instances WHERE id=?').get(deterministicRegularLessonId('class','2026-10-08','slot'));
  assert.equal(created.teacher_id,null);assert.equal(created.substitute_teacher_id,'alice');
  assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id IN ('sibling','next-week') ORDER BY id").all(),snapshot);h.sqlite.close();
});
test('Main Admin can directly assign an unclaimed TEAM lesson but cannot attribute Attendance to the unrelated Class owner',async()=>{
  const h=harness();assert.equal((await h.start({role:'MAIN_ADMIN'})).status,409);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_sessions').get().count,0);
  assert.equal((await h.assign({role:'MAIN_ADMIN'})).status,200);h.sqlite.close();
});

test('assignment changing between Attendance authorization and insert cannot record the stale responsible teacher',async()=>{
  const h=harness();const original=h.db.prepare;
  h.db.prepare=sql=>{
    const statement=original(sql);
    if(sql.startsWith('INSERT INTO attendance_sessions')) {
      const run=statement.run;
      statement.run=async()=>{h.sqlite.exec("UPDATE lesson_instances SET substitute_teacher_id='bob' WHERE id='exact'");return run.call(statement);};
    }
    return statement;
  };
  const response=await h.start();assert.equal(response.status,409);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_sessions').get().count,0);h.sqlite.close();
});

test('same-teacher concurrent starts reuse one exact session',async()=>{
  const h=harness();const responses=await Promise.all([h.start(),h.start()]);assert.deepEqual(responses.map(response=>response.status).sort(),[200,201]);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_sessions').get().count,1);h.sqlite.close();
});
test('Main Admin starting assigned occurrence preserves its exact Teacher and Substitute rather than Class owner',async()=>{
  const h=harness();h.sqlite.exec("UPDATE lesson_instances SET teacher_id='bob',substitute_teacher_id='outsider' WHERE id='exact'");
  const response=await h.start({role:'MAIN_ADMIN'});assert.equal(response.status,201);const result=await response.json();assert.equal(result.session.teacher_id,'outsider');
  assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='exact'").get().teacher_id,'bob');h.sqlite.close();
});

test('direct unclaimed TEAM cancellation cannot cancel a concurrently claimed occurrence',async()=>{
  const h=harness(),original=h.db.prepare,siblings=otherLessons(h);
  h.db.prepare=sql=>{const statement=original(sql);if(sql.startsWith("UPDATE lesson_instances SET status='CANCELLED'")){const run=statement.run;statement.run=async()=>{h.sqlite.exec("UPDATE lesson_instances SET teacher_id='bob' WHERE id='exact'");return run.call(statement);};}return statement;};
  assert.equal((await h.cancel()).status,409);const current=h.sqlite.prepare("SELECT status,teacher_id FROM lesson_instances WHERE id='exact'").get();assert.equal(current.status,'ACTIVE');assert.equal(current.teacher_id,'bob');assert.deepEqual(otherLessons(h),siblings);h.sqlite.close();
});
