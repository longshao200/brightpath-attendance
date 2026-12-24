import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFile, readdir } from 'node:fs/promises';
import { compile } from './support/route-runtime.mjs';
import { fixture, route, between } from './support/attendance-integrity-runtime.mjs';
import { deterministicRegularLessonId, futureRegularDates } from '../lib/regular-lesson-dates.mjs';
import { weekdayFromCalendarDate } from '../lib/calendar-date.mjs';
import { ZOOM_PROVIDER_ACCOUNTS } from '../lib/zoom-provider-accounts.mjs';
import { completeSavedClassZoomSync, classSaveNotice } from '../lib/class-save-feedback.mjs';
import { slotOccursInReportMonth } from '../lib/report-month.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const materializerSource = await read('lib/regular-lesson-materialization.ts');

// ---------------------------------------------------------------------------
// Date rules
// ---------------------------------------------------------------------------
test('End Date is inclusive and stops Regular dates for that slot only', () => {
  const tuesday = { start_date: '2026-12-01', weekly_day: 2, end_date: '2026-12-15' };
  assert.deepEqual(futureRegularDates(tuesday, '2026-12-01', 8), ['2026-12-01', '2026-12-08', '2026-12-15']);
  assert.deepEqual(futureRegularDates({ ...tuesday, end_date: '2026-12-14' }, '2026-12-01', 8), ['2026-12-01', '2026-12-08']);
  // Excluded dates never extend a series past its End Date.
  assert.deepEqual(futureRegularDates(tuesday, '2026-12-01', 8, new Set(['2026-12-08'])), ['2026-12-01', '2026-12-15']);
});

test('End Date before the first possible lesson yields no dates and terminates', () => {
  assert.deepEqual(futureRegularDates({ start_date: '2026-12-02', weekly_day: 2, end_date: '2026-12-07' }, '2026-12-01', 8), []);
  assert.deepEqual(futureRegularDates({ start_date: '2026-12-01', weekly_day: 2, end_date: '2026-11-30' }, '2026-12-01', 30), []);
  assert.deepEqual(futureRegularDates({ start_date: '2026-01-01', weekly_day: 2, end_date: '2026-06-30' }, '2026-12-01', 30), []);
});

test('NULL or empty End Date keeps the previous open-ended behaviour', () => {
  const open = { start_date: '2026-12-01', weekly_day: 2 };
  const expected = futureRegularDates(open, '2026-12-01', 8);
  assert.equal(expected.length, 8);
  assert.deepEqual(futureRegularDates({ ...open, end_date: null }, '2026-12-01', 8), expected);
  assert.deepEqual(futureRegularDates({ ...open, end_date: '' }, '2026-12-01', 8), expected);
  // PostgreSQL date values may arrive as full ISO timestamps; only the date part counts.
  assert.deepEqual(futureRegularDates({ ...open, end_date: '2026-12-08T00:00:00.000Z' }, '2026-12-01', 8), ['2026-12-01', '2026-12-08']);
});

test('Reports month coverage excludes a slot that ended before the month', () => {
  const slot = { start_date: '2026-10-01', weekday: 2, end_date: '2026-11-24' };
  assert.equal(slotOccursInReportMonth(slot, '2026-11-01', '2026-11-30'), true);
  assert.equal(slotOccursInReportMonth(slot, '2026-12-01', '2026-12-31'), false);
  assert.equal(slotOccursInReportMonth({ ...slot, end_date: '2026-12-01' }, '2026-12-01', '2026-12-31'), true);
  assert.equal(slotOccursInReportMonth({ ...slot, end_date: null }, '2026-12-01', '2026-12-31'), true);
});

// ---------------------------------------------------------------------------
// Materialization against the real SQLite migrations (including 0030)
// ---------------------------------------------------------------------------
const migrationRoot = new URL('../drizzle/', import.meta.url);
const sqliteMigrations = await Promise.all((await readdir(migrationRoot)).filter(name => name.endsWith('.sql')).sort().map(name => readFile(new URL(name, migrationRoot), 'utf8')));

function materializationHarness(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const sql of sqliteMigrations) sqlite.exec(sql);
  const db = {
    prepare(sql) {
      let bindings = [];
      const execute = () => {
        const statement = sqlite.prepare(sql);
        if (statement.columns().length) return { results: statement.all(...bindings), meta: { changes: 0 } };
        return { results: [], meta: { changes: Number(statement.run(...bindings).changes) } };
      };
      return { bind(...values) { bindings = values.map(value => value === undefined ? null : value); return this; },
        async first() { return execute().results[0] ?? null; }, async all() { return execute(); }, async run() { return execute(); } };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  sqlite.exec(`INSERT INTO teachers(id,english_name,email,status) VALUES ('alice','Alice','alice@example.test','ACTIVE'),('bob','Bob','bob@example.test','ACTIVE');
    INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time) VALUES ('class','End Date QA','Math','alice',2,'2026-12-01','10:00','11:00');
    INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,end_date,start_time,end_time,assignment_mode,platform_type,status,created_at)
      VALUES ('tuesday','class',2,'2026-12-01','2026-12-15','10:00','11:00','FIXED','OTHER','ACTIVE','2026-01-01 00:00:00'),
             ('thursday','class',4,'2026-12-03',NULL,'12:00','13:00','FIXED','OTHER','ACTIVE','2026-01-01 00:00:01');
    INSERT INTO class_slot_teachers(slot_id,teacher_id) VALUES ('tuesday','alice'),('thursday','bob');`);
  const deps = { zoomLifecycleV3Enabled: () => false, deterministicRegularLessonId, futureRegularDates, syncLessonToGoogle: async () => ({ status: 'SKIPPED' }) };
  const { materializeFutureRegularLessons } = compile(strip(materializerSource), deps, 'return {materializeFutureRegularLessons};');
  const lessons = slot => sqlite.prepare("SELECT id,lesson_date,status,reason FROM lesson_instances WHERE class_slot_id=? AND type='REGULAR' ORDER BY lesson_date").all(slot).map(row => ({ ...row }));
  return { sqlite, db, materialize: () => materializeFutureRegularLessons(db, 'class', '2026-12-01', 8), lessons };
}

test('multiple Weekly Slots with different End Dates materialize independently with stable IDs', async t => {
  const h = materializationHarness(t);
  await h.materialize();
  assert.deepEqual(h.lessons('tuesday').map(row => [row.id, row.lesson_date, row.status]), [
    ['regular:class:tuesday:2026-12-01', '2026-12-01', 'ACTIVE'],
    ['regular:class:tuesday:2026-12-08', '2026-12-08', 'ACTIVE'],
    ['regular:class:tuesday:2026-12-15', '2026-12-15', 'ACTIVE'],
  ]);
  const thursday = h.lessons('thursday');
  assert.equal(thursday.length, 8);
  assert.ok(thursday.every(row => row.status === 'ACTIVE' && row.id === deterministicRegularLessonId('class', row.lesson_date, 'thursday')));
  // Repeated materialization is idempotent.
  await h.materialize();
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM lesson_instances").get().n, 11);
});

test('shortening End Date retires only later lessons, keeps QR history and finalized Attendance, and extension restores without duplicates', async t => {
  const h = materializationHarness(t);
  await h.materialize();
  const siblingBefore = h.lessons('thursday');
  // QR issued for a future lesson that will fall after the new End Date.
  h.sqlite.exec(`INSERT INTO lesson_qr_credentials(lesson_instance_id,token_hash,access_code,revision) VALUES ('regular:class:tuesday:2026-12-15','qr-hash','QR-1',0);
    INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,opened_at,expires_at)
      VALUES ('closed-session','regular:class:tuesday:2026-12-08','class','alice','session-hash','S-1','CLOSED','2026-12-08T02:00:00Z','2026-12-08T03:00:00Z');`);
  h.sqlite.exec("UPDATE class_weekly_slots SET end_date='2026-12-01' WHERE id='tuesday'");
  const result = await h.materialize();
  assert.deepEqual(h.lessons('tuesday').map(row => [row.lesson_date, row.status, row.reason]), [
    ['2026-12-01', 'ACTIVE', null],
    ['2026-12-08', 'ACTIVE', null], // OPEN/CLOSED Attendance protection is unchanged.
    ['2026-12-15', 'CANCELLED', 'Class schedule changed'], // Issued QR no longer keeps a lesson after End Date.
  ]);
  assert.deepEqual(result.removedIds, ['regular:class:tuesday:2026-12-15']);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='CLASS_SCHEDULE_RETIREMENT' AND entity_id='regular:class:tuesday:2026-12-15'").get().n, 1);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM lesson_qr_credentials WHERE lesson_instance_id='regular:class:tuesday:2026-12-15'").get().n, 1);
  assert.deepEqual(h.lessons('thursday'), siblingBefore);

  // Extend: retired lessons resume through existing materialization; nothing is duplicated.
  h.sqlite.exec("UPDATE class_weekly_slots SET end_date=NULL WHERE id='tuesday'");
  await h.materialize();
  const extended = h.lessons('tuesday');
  // Eight open dates plus the finalized 2026-12-08 lesson, which (as before) does not count toward the window.
  assert.equal(extended.length, 9);
  assert.ok(extended.every(row => row.status === 'ACTIVE'));
  assert.equal(new Set(extended.map(row => row.lesson_date)).size, extended.length);
  assert.equal(extended.find(row => row.lesson_date === '2026-12-15').id, 'regular:class:tuesday:2026-12-15');
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM lesson_qr_credentials").get().n, 1);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM attendance_sessions").get().n, 1);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM lesson_instances WHERE class_slot_id='tuesday'").get().n, 9);
});

test('the QR validation eligibility rejects a lesson cancelled by End Date retirement', async () => {
  const source = await read('lib/lesson-qr.ts');
  const eligible = new Function(`${between(source, 'export function qrLessonEligible', '\n}\n').replace('export ', '').replace(/\(row: Record<string, unknown>\)/, '(row)')}\n}\nreturn qrLessonEligible;`)();
  const row = { qr_identity_id: 'lesson', status: 'ACTIVE', class_status: 'ACTIVE', session_status: null };
  assert.equal(eligible(row), true);
  assert.equal(eligible({ ...row, status: 'CANCELLED' }), false);
  const qrRoute = await read('app/api/qr/route.ts');
  assert.match(qrRoute, /!qrLessonEligible\(row\)/);
});

// ---------------------------------------------------------------------------
// Class save through the real POST handler
// ---------------------------------------------------------------------------
const zoomSlot = { id: 'qa-slot', weekday: 4, startDate: '2026-10-01', startTime: '20:00', endTime: '21:00', assignmentMode: 'TEAM', teacherIds: [], platformType: 'ZOOM', providerAccountKey: 'ZOOM_ACCOUNT_1' };
const siblingSlot = { id: 'qa-sibling-slot', weekday: 4, startDate: '2026-10-01', startTime: '18:00', endTime: '19:00', assignmentMode: 'TEAM', teacherIds: [], platformType: 'OTHER', platformOtherName: 'QA Room' };
const editBody = (slots, extra = {}) => ({ action: 'edit_class', classId: 'qa-class', name: 'QA Class', subject: 'QA Subject', startDate: '2026-10-01', teacherIds: ['alice', 'bob'], weeklySlots: slots, ...extra });

function saveHarness(t) {
  const h = fixture(t);
  h.sqlite.exec(`CREATE TABLE teacher_calendar_connections(teacher_id TEXT,provider TEXT,calendar_sync_default_enabled INTEGER);
    UPDATE class_weekly_slots SET platform_type='ZOOM',platform_other_name=NULL WHERE id='qa-slot';
    INSERT INTO class_slot_provider_mappings VALUES ('mapping','qa-slot','ZOOM','ZOOM_ACCOUNT_1','12345','ACTIVE',NULL,NULL);`);
  let actor = { id: 'admin', role: 'MAIN_ADMIN', actorRole: 'MAIN_ADMIN', teacherId: null };
  const zoomWrites = []; const inspections = [];
  const providerWrite = name => async (...args) => { zoomWrites.push([name, ...args]); return { status: 'MATCHED', meetingId: '12345' }; };
  const deps = { ...h.deps, requireUser: async () => actor, env: {}, weekdayFromCalendarDate, ZOOM_PROVIDER_ACCOUNTS,
    waitUntil: () => undefined, deterministicRegularLessonId, futureRegularDates,
    deleteFutureRegularGoogleEvent: async () => ({ status: 'SKIPPED' }), syncLessonToGoogle: async () => ({ status: 'SKIPPED' }),
    reconcileZoomClassSlots: providerWrite('reconcileZoomClassSlots'), safeReconcileZoomClassMeeting: providerWrite('safeReconcileZoomClassMeeting'),
    syncZoomClassMeetingNames: providerWrite('syncZoomClassMeetingNames'), removeZoomClassOccurrence: providerWrite('removeZoomClassOccurrence'),
    restoreZoomClassOccurrence: providerWrite('restoreZoomClassOccurrence'),
    inspectZoomSlotSeriesExpiry: async classId => { inspections.push(classId); return [{ classSlotId: 'qa-slot', providerAccountKey: 'ZOOM_ACCOUNT_1', meetingId: '987654321', status: 'RELIABLE', expiryDate: '2026-12-31', source: 'END_DATE_TIME', reason: null }]; },
  };
  Object.assign(deps, compile(strip(materializerSource), deps, 'return {materializeFutureRegularLessons,syncRegularLessons};'));
  const post = compile(strip(route), deps, 'return POST;');
  const request = async payload => { const response = await post(new Request('https://example.test/api/app', { method: 'POST', body: JSON.stringify(payload) })); return { status: response.status, body: await response.json() }; };
  // The client completes Zoom only through this boundary; count every provider sync request.
  const syncRequests = [];
  const complete = saved => completeSavedClassZoomSync(saved, async payload => { syncRequests.push(payload); return (await request(payload)).body; });
  return { ...h, request, complete, zoomWrites, inspections, syncRequests, setActor: user => { actor = user; } };
}

// Method 1: every Zoom row follows its End Date on Zoom, so a Zoom row's End
// Date is a Zoom change of that slot (same meeting). A non-Zoom row's End Date
// never reaches the provider.
test('a Zoom row End Date-only save persists the date, keeps the Weekly Slot ID and syncs only that slot', async t => {
  const h = saveHarness(t);
  const meetingBefore = h.sqlite.prepare("SELECT external_resource_id FROM class_slot_provider_mappings WHERE id='mapping'").get().external_resource_id;
  const saved = await h.request(editBody([{ ...zoomSlot, endDate: '2026-12-31' }, siblingSlot]));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.classSaved, true);
  assert.deepEqual(saved.body.changedZoomSlotIds, ['qa-slot']);
  assert.equal(saved.body.zoomUnchanged, undefined);
  await h.complete(saved.body);
  assert.equal(h.syncRequests.length, 1);
  assert.deepEqual(h.zoomWrites.map(([name, , , changed]) => [name, changed]), [['reconcileZoomClassSlots', ['qa-slot']]]);
  const rows = h.sqlite.prepare("SELECT id,end_date FROM class_weekly_slots ORDER BY id").all().map(row => ({ ...row }));
  assert.deepEqual(rows, [{ id: 'qa-sibling-slot', end_date: null }, { id: 'qa-slot', end_date: '2026-12-31' }]);
  assert.equal(h.sqlite.prepare("SELECT external_resource_id FROM class_slot_provider_mappings WHERE id='mapping'").get().external_resource_id, meetingBefore, 'same meeting');
  // Historical Attendance and its lesson are untouched.
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'ACTIVE');
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM attendance_records").get().n, 2);
});

test('a non-Zoom row End Date-only save makes zero Zoom write requests', async t => {
  const h = saveHarness(t);
  const saved = await h.request(editBody([zoomSlot, { ...siblingSlot, endDate: '2026-12-31' }]));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.changedZoomSlotIds, []);
  assert.equal(saved.body.zoomSync, 'SKIPPED');
  assert.equal(saved.body.zoomUnchanged, true);
  const completed = await h.complete(saved.body);
  assert.equal(h.syncRequests.length, 0, 'sync_saved_class_zoom must not be requested');
  assert.deepEqual(h.zoomWrites, []);
  assert.match(classSaveNotice(completed), /Zoom meeting unchanged/);
  assert.equal(h.sqlite.prepare("SELECT status FROM class_slot_provider_mappings WHERE id='mapping'").get().status, 'ACTIVE');
});

test('an actual Zoom schedule change still synchronizes through the existing flow', async t => {
  const h = saveHarness(t);
  const saved = await h.request(editBody([{ ...zoomSlot, endDate: '2026-12-31', startTime: '19:30' }, siblingSlot]));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.changedZoomSlotIds, ['qa-slot']);
  assert.equal(saved.body.zoomSync, 'PENDING');
  assert.equal(saved.body.zoomUnchanged, undefined);
  const completed = await h.complete(saved.body);
  assert.equal(h.syncRequests.length, 1);
  assert.equal(h.syncRequests[0].action, 'sync_saved_class_zoom');
  assert.deepEqual(h.zoomWrites.map(([name, , , changed]) => [name, changed]), [['reconcileZoomClassSlots', ['qa-slot']]]);
  assert.equal(completed.zoomSync, 'MATCHED');
});

test('a renamed Class with an End Date change still runs the existing Zoom name synchronization', async t => {
  const h = saveHarness(t);
  const saved = await h.request(editBody([{ ...zoomSlot, endDate: '2026-12-31' }, siblingSlot], { name: 'QA Class Renamed' }));
  assert.equal(saved.body.zoomSync, 'PENDING');
  assert.equal(saved.body.zoomUnchanged, undefined);
});

test('End Date validation: ISO date, not before Start Date, optional, and duplicate slot validation unchanged', async t => {
  const h = saveHarness(t);
  for (const [endDate, message] of [['2026-13-01', /End Date must be a valid date/], ['31/12/2026', /End Date must be a valid date/], ['2026-09-30', /End Date cannot be earlier than its Start Date/]]) {
    const response = await h.request(editBody([{ ...zoomSlot, endDate }, siblingSlot]));
    assert.equal(response.status, 400); assert.match(response.body.error, message);
  }
  assert.equal(h.sqlite.prepare("SELECT end_date FROM class_weekly_slots WHERE id='qa-slot'").get().end_date, null);
  const sameDay = await h.request(editBody([{ ...zoomSlot, endDate: '2026-10-01' }, siblingSlot]));
  assert.equal(sameDay.status, 200, JSON.stringify(sameDay.body));
  const cleared = await h.request(editBody([{ ...zoomSlot, endDate: '' }, siblingSlot]));
  assert.equal(cleared.status, 200);
  assert.equal(h.sqlite.prepare("SELECT end_date FROM class_weekly_slots WHERE id='qa-slot'").get().end_date, null);
  // Identical weekday/time/platform remains a duplicate even with non-overlapping date ranges.
  const duplicate = await h.request(editBody([
    { ...siblingSlot, endDate: '2026-10-31' },
    { ...siblingSlot, id: 'qa-later-slot', startDate: '2026-11-05', endDate: '' },
  ]));
  assert.equal(duplicate.status, 400);
  assert.match(duplicate.body.error, /Duplicate identical Weekly Slots are not allowed/);
  assert.deepEqual(h.zoomWrites, []);
});

test('Zoom expiry inspection is Main Admin only and read-only', async t => {
  const h = saveHarness(t);
  h.setActor({ id: 'alice', role: 'TEACHER', actorRole: 'TEACHER', teacherId: 'alice' });
  const denied = await h.request({ action: 'inspect_zoom_slot_expiry', classId: 'qa-class' });
  assert.equal(denied.status, 403);
  assert.deepEqual(h.inspections, []);
  h.setActor({ id: 'admin', role: 'MAIN_ADMIN', actorRole: 'MAIN_ADMIN', teacherId: null });
  const before = h.sqlite.prepare("SELECT * FROM class_slot_provider_mappings").all();
  const allowed = await h.request({ action: 'inspect_zoom_slot_expiry', classId: 'qa-class' });
  assert.equal(allowed.status, 200);
  assert.deepEqual(h.inspections, ['qa-class']);
  assert.deepEqual(allowed.body.slots, [{ classSlotId: 'qa-slot', providerAccountKey: 'ZOOM_ACCOUNT_1', meetingIdSuffix: '4321', status: 'RELIABLE', expiryDate: '2026-12-31', source: 'END_DATE_TIME', reason: null, futureLessonsAfterExpiry: 0 }]);
  assert.deepEqual(h.sqlite.prepare("SELECT * FROM class_slot_provider_mappings").all(), before);
  assert.deepEqual(h.zoomWrites, []);
});

test('Regular occurrence creation and date checks reject dates after a slot End Date', async t => {
  const h = saveHarness(t);
  h.sqlite.exec("UPDATE class_weekly_slots SET end_date='2026-10-15' WHERE id='qa-sibling-slot'");
  const after = await h.request({ action: 'ensure_regular_occurrence', classId: 'qa-class', classSlotId: 'qa-sibling-slot', lessonDate: '2026-10-22' });
  assert.equal(after.status, 409);
  assert.equal(after.body.code, 'OCCURRENCE_IDENTITY_INVALID');
  const onEnd = await h.request({ action: 'ensure_regular_occurrence', classId: 'qa-class', classSlotId: 'qa-sibling-slot', lessonDate: '2026-10-15' });
  assert.equal(onEnd.status, 201, JSON.stringify(onEnd.body));
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM lesson_instances WHERE class_slot_id='qa-sibling-slot' AND lesson_date='2026-10-22'").get().n, 0);
});

// ---------------------------------------------------------------------------
// Archive / Restore
// ---------------------------------------------------------------------------
test('Archive/Restore snapshots preserve each Weekly Slot End Date and old snapshots stay open-ended', async t => {
  const h = fixture(t);
  h.sqlite.exec("UPDATE class_weekly_slots SET end_date='2026-12-31' WHERE id='qa-slot'");
  const snapshot = await h.recovery.createClassRecoverySnapshot('qa-class', h.admin);
  const saved = JSON.parse(h.sqlite.prepare('SELECT snapshot_json FROM recovery_snapshots').get().snapshot_json);
  assert.equal(saved.weeklySlots.find(slot => slot.id === 'qa-slot').end_date, '2026-12-31');
  // Simulate a pre-feature snapshot for the sibling (no end_date key at all).
  delete saved.weeklySlots.find(slot => slot.id === 'qa-sibling-slot').end_date;
  h.sqlite.prepare('UPDATE recovery_snapshots SET snapshot_json=?').run(JSON.stringify(saved));
  h.sqlite.exec('DELETE FROM attendance_records; DELETE FROM attendance_sessions; DELETE FROM lesson_instances; DELETE FROM enrolments; DELETE FROM classes');
  h.sqlite.prepare("UPDATE recovery_snapshots SET snapshot_version=2,restore_status='AVAILABLE'").run();
  const result = await h.recovery.restoreSnapshot(snapshot.snapshotId, 'admin');
  assert.equal(result.status, 200);
  assert.deepEqual(h.sqlite.prepare('SELECT id,end_date FROM class_weekly_slots ORDER BY id').all().map(row => ({ ...row })), [
    { id: 'qa-sibling-slot', end_date: null }, { id: 'qa-slot', end_date: '2026-12-31' },
  ]);
});

test('Class Zoom Restore performs no provider work for an ended slot and counts it in the commit guard', async () => {
  const sync = await read('lib/zoom-class-sync.ts');
  const verify = between(sync, 'export async function verifyZoomClassRestore', 'export async function commitZoomClassRestore');
  assert.match(verify, /ws\.end_date/);
  assert.match(verify, /endedRules\.includes\(rule\)\) continue/);
  assert.match(verify, /prepared:\{classRow,items,endedRules/);
  const commit = between(sync, 'export async function commitZoomClassRestore', 'try{await db.batch(statements);}');
  assert.match(commit, /items\.filter\(item=>item\.rule\.class_slot_id\)\.length\+endedRules\.length/);
});

// ---------------------------------------------------------------------------
// Schema and migrations
// ---------------------------------------------------------------------------
test('one nullable end_date column is added in both dialects with no backfill', async () => {
  const [sqlite, postgres, schema, schemaPg, journal, journalPg] = await Promise.all([
    read('drizzle/0030_weekly_slot_end_date.sql'), read('drizzle-postgres/0035_weekly_slot_end_date.sql'), read('db/schema.ts'), read('db/schema.postgres.ts'),
    read('drizzle/meta/_journal.json'), read('drizzle-postgres/meta/_journal.json'),
  ]);
  assert.match(sqlite, /ALTER TABLE `class_weekly_slots` ADD COLUMN `end_date` text;/);
  assert.match(postgres, /ALTER TABLE "brightpath"\."class_weekly_slots" ADD COLUMN "end_date" date;/);
  for (const sql of [sqlite, postgres]) {
    assert.doesNotMatch(sql, /UPDATE|INSERT|NOT NULL|DEFAULT/i);
    assert.equal(sql.match(/ALTER TABLE/g).length, 1);
  }
  assert.match(schema, /endDate: text\("end_date"\),/);
  assert.match(schemaPg, /endDate: date\("end_date", \{ mode: "string" \}\),/);
  assert.ok(JSON.parse(journal).entries.some(({ tag }) => tag === '0030_weekly_slot_end_date'));
  assert.ok(JSON.parse(journalPg).entries.some(({ tag }) => tag === '0035_weekly_slot_end_date'));
  const adapter = await read('lib/postgres-d1-adapter.ts');
  assert.match(adapter, /dateOnlyColumns = new Set\(\["start_date", "end_date",/);
});
