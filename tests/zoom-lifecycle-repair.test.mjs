import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fixture, action } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import * as lifecycle from '../lib/zoom-class-lifecycle.mjs';
import * as permissions from '../lib/zoom-schedule-permissions.mjs';
import * as scheduling from '../lib/zoom-scheduling.mjs';
import * as replacement from '../lib/zoom-replacement-booking.mjs';
import { withZoomAccountLabel } from '../lib/zoom-account-occupancy.mjs';
import { ZOOM_PROVIDER_ACCOUNTS } from '../lib/zoom-provider-accounts.mjs';
import { attendanceSessionForOccurrence } from '../lib/attendance-occurrence.mjs';
import { zoomAttendanceState } from '../lib/zoom-schedule-projection.mjs';

const bookingSource = await readFile(new URL('../app/api/zoom-schedule/route.ts', import.meta.url), 'utf8');
const syncSource = await readFile(new URL('../lib/zoom-class-sync.ts', import.meta.url), 'utf8');
class ZoomApiError extends Error { constructor(status) { super('QA provider error'); this.status = status; } }
const occurrence = (id = 'qa-target', start_time = '2099-10-08T12:00:00Z') => ({ occurrence_id: id, start_time });
const absent = new ZoomApiError(404);

function qa(t) {
  const h = fixture(t);
  h.sqlite.exec(`
    DELETE FROM attendance_records; DELETE FROM attendance_sessions;
    ALTER TABLE teachers ADD COLUMN zoom_scheduling_enabled INTEGER DEFAULT 1;
    ALTER TABLE audit_logs ADD COLUMN created_at TEXT DEFAULT '';
    DROP TABLE zoom_booking_requests; DROP TABLE zoom_class_mappings;
    CREATE TABLE zoom_booking_requests(id TEXT PRIMARY KEY,class_id TEXT,teacher_id TEXT,lesson_type TEXT,lesson_date TEXT,start_time TEXT,end_time TEXT,
      original_occurrence_date TEXT,notes TEXT,status TEXT,provider_status TEXT,provider_account_key TEXT,provider_meeting_id TEXT,approved_lesson_id TEXT,
      reviewed_by_account_id TEXT,reviewed_at TEXT,updated_at TEXT);
    CREATE TABLE zoom_class_mappings(class_id TEXT,class_slot_id TEXT,provider_account_key TEXT,zoom_meeting_id TEXT,zoom_host_id TEXT,disposition TEXT,reconciliation_state TEXT,updated_at TEXT);
    UPDATE class_weekly_slots SET platform_type='ZOOM';
    UPDATE lesson_instances SET lesson_date='2099-10-08';
    INSERT INTO teachers VALUES ('slot-teacher','QA Slot Teacher','ACTIVE',1);
    INSERT INTO accounts VALUES ('slot-teacher','TEACHER');
    INSERT INTO class_slot_teachers(slot_id,teacher_id) VALUES ('qa-slot','slot-teacher');
    INSERT INTO class_slot_provider_mappings(id,slot_id,provider,status,provider_account_key) VALUES
      ('qa-pm','qa-slot','ZOOM','ACTIVE','ZOOM_ACCOUNT_2'),('qa-pm-sibling','qa-sibling-slot','ZOOM','ACTIVE','ZOOM_ACCOUNT_1');
    INSERT INTO zoom_class_mappings VALUES
      ('qa-class','qa-slot','ZOOM_ACCOUNT_2','202','qa-host','LINKED','MATCHED',NULL),
      ('qa-class','qa-sibling-slot','ZOOM_ACCOUNT_1','101','qa-host','LINKED','MATCHED',NULL);
  `);
  h.providerCalls = [];
  h.auth = h.teacher('bob');
  const deps = { ...h.deps, ...permissions, ...scheduling, ...replacement, withZoomAccountLabel, ZOOM_PROVIDER_ACCOUNTS,
    attendanceSessionForOccurrence, zoomAttendanceState, env: {}, requireUser: async () => h.auth, ZoomApiError,
    createOrVerifyZoomBookingMeeting: async booking => {
      h.providerCalls.push({ account: booking.provider_account_key, bookingId: booking.id });
      await h.db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id='qa-meeting',provider_status='BOOKED' WHERE id=?").bind(booking.id).run();
    },
  };
  h.booking = compile(bookingSource.replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), deps,
    'return {POST,eligibleOriginalLesson,approvalOriginalLesson,replacementSourceRows,bookingTeacherAuthorized};');
  h.submit = body => h.booking.POST(new Request('https://qa.invalid/api/zoom-schedule', { method: 'POST', body: JSON.stringify({
    action: 'submit', classId: 'qa-class', type: 'EXTRA', lessonDate: '2099-10-09', startTime: '14:00', endTime: '15:00', providerAccountKey: 'ZOOM_ACCOUNT_2', ...body,
  }) }));
  h.sync = overrides => compile(syncSource.replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), {
    ...h.deps, ...lifecycle, ZoomApiError, getZoomAccessToken: async account => { h.providerCalls.push({ token: account }); return 'qa-token'; },
    getZoomMeeting: async () => ({ status: 200, data: { occurrences: [occurrence()] } }), ...overrides,
  }, 'return {restoreZoomClassOccurrence,removeZoomClassOccurrence,removeZoomClassMeeting};');
  h.run = (name, next, overrides) => compile(`async function run(user,body) { ${action(name, next)} }`, { ...h.deps,
    canManageUnclaimedTeamOccurrence: async () => false, lessonCancellationConflict: async () => null, malaysiaNow: () => ({ date: '2099-10-01' }),
    malaysiaLessonTiming: () => ({ ended: false }), lifecycleCalendarFeedback: async () => ({ calendarSync: "SKIPPED", calendarNotConnected: false }), deferLifecycleCalendarSync: () => {},
    deleteOwnedFutureGoogleEvent: async () => ({ status: 'SKIPPED' }), calendarCleanupFeedback: () => ({}),
    ...overrides,
  }, 'return run;');
  return h;
}

test('Restore verifies the exact V2 account/meeting, accepts an existing occurrence, never rewrites the series', async t => {
  const h = qa(t), calls = [];
  const sync = h.sync({ getZoomMeeting: async (account, token, id) => { calls.push({ account, id }); return { status: 200, data: { occurrences: [occurrence(), occurrence('qa-sibling', '2099-10-08T10:00:00Z')] } }; } });
  h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED',reason='QA cancelled' WHERE id='qa-occurrence'");
  const run = h.run('restore_lesson', 'start_session', sync);
  const result = await run(h.admin, { classId: 'qa-class', occurrenceId: 'qa-occurrence' });
  assert.equal(result.status, 200);
  assert.deepEqual(calls, [{ account: 'ZOOM_ACCOUNT_2', id: 202 }]);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'ACTIVE');
  assert.equal(h.sqlite.prepare("SELECT reason FROM lesson_instances WHERE id='qa-occurrence'").get().reason, null);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-sibling'").get().status, 'ACTIVE');
});

for (const failure of ['missing', '403', 'timeout', '404', 'mapping']) test(`Restore ${failure} preserves cancelled state and accurate retry feedback`, async t => {
  const h = qa(t);
  h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");
  if (failure === 'mapping') h.sqlite.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1' WHERE slot_id='qa-slot'");
  const sync = h.sync({ getZoomMeeting: async () => {
    if (failure === 'missing') return { status: 200, data: { occurrences: [occurrence('qa-sibling', '2099-10-08T10:00:00Z')] } };
    if (failure === 'timeout') throw new Error('QA timeout');
    throw new ZoomApiError(Number(failure));
  } });
  const result = await h.run('restore_lesson', 'start_session', sync)(h.admin, { classId: 'qa-class', occurrenceId: 'qa-occurrence' });
  assert.equal(result.status, 502);
  const body = await result.json();
  assert.match(body.error, /cancelled|not changed/);
  if (failure === '403') assert.match(body.error, /HTTP 403/);
  if (failure === 'missing') assert.match(body.error, /exact Zoom occurrence is absent/);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'CANCELLED');
  if (failure === 'mapping') assert.deepEqual(h.providerCalls, []);
});

test('single Cancel succeeds and timeout-after-delete reconciles only the target; siblings survive', async () => {
  for (const timeout of [false, true]) {
    let rows = [occurrence(), occurrence('qa-sibling', '2099-10-08T10:00:00Z')];
    const ids = [];
    const result = await lifecycle.removeExactZoomOccurrence({ lessonDate: '2099-10-08', startTime: '20:00',
      getMeeting: async () => ({ occurrences: rows }), isAbsent: lifecycle.isZoomResourceAbsent,
      deleteOccurrence: async id => { ids.push(id); rows = rows.filter(row => row.occurrence_id !== id); if (timeout) throw new Error('QA timeout'); },
    });
    assert.equal(result, timeout ? 'ALREADY_ABSENT' : 'REMOVED');
    assert.deepEqual(ids, ['qa-target']);
    assert.deepEqual(rows.map(row => row.occurrence_id), ['qa-sibling']);
    assert.equal(await lifecycle.removeExactZoomOccurrence({ lessonDate: '2099-10-08', startTime: '20:00', getMeeting: async () => ({ occurrences: rows }), isAbsent: lifecycle.isZoomResourceAbsent, deleteOccurrence: async () => assert.fail('already gone') }), 'ALREADY_ABSENT');
  }
});

test('Cancel failure and ambiguous 404 cannot cancel a target still present; initial 404 needs reread', async () => {
  for (const error of [absent, new ZoomApiError(403), new Error('QA timeout')]) {
    const operation = lifecycle.removeExactZoomOccurrence({ lessonDate: '2099-10-08', startTime: '20:00', getMeeting: async () => ({ occurrences: [occurrence()] }), deleteOccurrence: async () => { throw error; }, isAbsent: lifecycle.isZoomResourceAbsent });
    if (error.status === 404) assert.equal(await operation, 'FAILED');
    else await assert.rejects(operation, value => value === error);
  }
  let reads = 0;
  assert.equal(await lifecycle.removeExactZoomOccurrence({ lessonDate: '2099-10-08', startTime: '20:00', getMeeting: async () => { reads++; throw absent; }, deleteOccurrence: async () => assert.fail(), isAbsent: lifecycle.isZoomResourceAbsent }), 'ALREADY_ABSENT');
  assert.equal(reads, 2);
});

test('Archive partial success persists Account 1 receipt, blocks Class archive and retries Account 2 alone', async t => {
  const h = qa(t); let fail = true; const deleted = [];
  const sync = h.sync({ getZoomMeeting: async (account,token,id) => ({ status: 200, data: { id,host_id:'qa-host',type: 8, occurrences: [occurrence()] } }), removeFutureZoomOccurrences: async ({ deleteOccurrence }) => deleteOccurrence('qa-target'), deleteZoomMeetingOccurrence: async (account, token, id) => {
    deleted.push({ account, id }); if (account === 'ZOOM_ACCOUNT_2' && fail) throw new ZoomApiError(403); return { status: 204 };
  } });
  const run = h.run('remove_class', 'restore_class', { ...sync, deleteOwnedGoogleEventMapping: async () => ({}), runBoundedCalendarCleanup: async () => ({ status: 'NOT_REQUIRED' }) });
  const first = await run(h.admin, { classId: 'qa-class' });
  assert.equal(first.status, 502); assert.match((await first.json()).error, /Zoom Account 2.*retry Archive/);
  assert.equal(h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status, 'ACTIVE');
  fail = false;
  const retry = await run(h.admin, { classId: 'qa-class' });
  assert.equal(retry.status, 200);
  assert.equal(h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status, 'ARCHIVED');
  assert.equal(deleted.filter(call => call.account === 'ZOOM_ACCOUNT_1').length, 1);
  assert.equal(deleted.filter(call => call.account === 'ZOOM_ACCOUNT_2').length, 2);
});

test('Archive missing meeting only succeeds after exact account/meeting reread confirms Zoom absence', async t => {
  const h = qa(t); let absentOnRead = false; const reads = [];
  const sync = h.sync({ getZoomMeeting: async (account, token, id) => {
    reads.push({ account, id }); if (absentOnRead) { const error = new ZoomApiError(400); error.zoomCode = 3001; throw error; } return { status: 200, data: {} };
  } });
  assert.equal((await sync.removeZoomClassMeeting('qa-class', 'archive')).status, 'FAILED');
  absentOnRead = true;
  assert.equal((await sync.removeZoomClassMeeting('qa-class', 'archive')).status, 'REMOVED');
  assert.deepEqual(new Set(reads.map(row => `${row.account}:${row.id}`)), new Set(['ZOOM_ACCOUNT_2:202','ZOOM_ACCOUNT_1:101']));
});

for (const teacherId of ['alice','bob','slot-teacher','outsider']) test(`booking authorization for QA ${teacherId}`, async t => {
  const h = qa(t); h.auth = h.teacher(teacherId);
  const response = await h.submit({ bookingId: crypto.randomUUID() });
  assert.equal(response.status, teacherId === 'outsider' ? 403 : 201, JSON.stringify(await response.clone().json()));
  assert.deepEqual(h.providerCalls, []); // Teacher request does not mutate provider meetings.
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM zoom_booking_requests').get().count, teacherId === 'outsider' ? 0 : 1);
});

test('retired/non-Zoom slot and another Class relationship cannot grant booking permission', async t => {
  const h = qa(t); h.auth = h.teacher('slot-teacher');
  h.sqlite.exec("UPDATE class_weekly_slots SET status='ARCHIVED' WHERE id='qa-slot'");
  assert.equal((await h.submit({})).status, 403);
  h.sqlite.exec("UPDATE class_weekly_slots SET status='ACTIVE',platform_type='OTHER' WHERE id='qa-slot'");
  assert.equal((await h.submit({})).status, 403);
});

test('V2 Replacement persists and approves exact source, slot and account, preserving same-day sibling', async t => {
  const h = qa(t), bookingId = crypto.randomUUID();
  const response = await h.submit({ bookingId, type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  const booking = h.sqlite.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').get(bookingId);
  const original = await h.booking.approvalOriginalLesson(booking);
  assert.equal(original.id, 'qa-occurrence'); assert.equal(original.class_slot_id, 'qa-slot'); assert.equal(original.original_provider_account_key, 'ZOOM_ACCOUNT_2');
  h.auth = h.admin;
  const approved = await h.booking.POST(new Request('https://qa.invalid', { method: 'POST', body: JSON.stringify({ action: 'approve', bookingId }) }));
  assert.equal(approved.status, 200, JSON.stringify(await approved.clone().json()));
  const replacement = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE type='REPLACEMENT'").get();
  assert.equal(replacement.replaces_lesson_id, 'qa-occurrence'); assert.equal(replacement.class_slot_id, 'qa-slot');
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-sibling'").get().status, 'ACTIVE');
});

test('changed provider mapping invalidates a pending exact Replacement before any provider creation', async t => {
  const h = qa(t), bookingId = crypto.randomUUID();
  assert.equal((await h.submit({ bookingId, type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 201);
  h.sqlite.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='999' WHERE class_slot_id='qa-slot'");
  h.auth = h.admin;
  const response = await h.booking.POST(new Request('https://qa.invalid', { method: 'POST', body: JSON.stringify({ action: 'approve', bookingId }) }));
  assert.equal(response.status, 409); assert.deepEqual(h.providerCalls, []);
});

test('legacy Replacement resolves only its exact legacy mapping; old V2 date-only booking is rejected', async t => {
  const h = qa(t);
  h.sqlite.exec("UPDATE class_weekly_slots SET status='ARCHIVED'; UPDATE classes SET platform_type='ZOOM'; UPDATE lesson_instances SET class_slot_id=NULL WHERE id='qa-occurrence'; INSERT INTO zoom_class_mappings VALUES ('qa-class',NULL,'ZOOM_ACCOUNT_1','303','qa-host','LINKED','MATCHED',NULL)");
  assert.equal((await h.booking.eligibleOriginalLesson('qa-class','qa-occurrence')).original_zoom_meeting_id, '303');
  assert.equal((await h.booking.approvalOriginalLesson({ id: 'qa-old', class_id: 'qa-class', original_occurrence_date: '2099-10-08' })).id, 'qa-occurrence');
  h.sqlite.exec("UPDATE lesson_instances SET class_slot_id='qa-slot' WHERE id='qa-occurrence'; UPDATE class_weekly_slots SET status='ACTIVE'");
  assert.equal(await h.booking.approvalOriginalLesson({ id: 'qa-old', class_id: 'qa-class', original_occurrence_date: '2099-10-08' }), null);
});

test('Remove Replacement clears original current reason, retains audit relationship and leaves sibling unchanged', async t => {
  const h = qa(t);
  h.sqlite.exec(`UPDATE lesson_instances SET status='REPLACED',reason='Rescheduled from booking qa-internal-uuid' WHERE id='qa-occurrence';
    INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason)
      VALUES ('qa-replacement','qa-class','qa-slot','bob','REPLACEMENT','ACTIVE','2099-10-09','14:00','15:00','2099-10-08','qa-occurrence','QA reschedule audit');`);
  h.sqlite.exec("INSERT INTO zoom_booking_requests(id,class_id,status,provider_account_key,provider_meeting_id,approved_lesson_id) VALUES ('qa-replacement-booking','qa-class','BOOKED','ZOOM_ACCOUNT_2','qa-one-off-meeting','qa-replacement')");
  const before = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get();
  const run = h.run('cancel_lesson','restore_lesson', { removeZoomClassOccurrence: async () => ({ status: 'SKIPPED' }) });
  const response = await run(h.admin, { classId: 'qa-class', occurrenceId: 'qa-replacement', lessonDate: '2099-10-09' });
  assert.equal(response.status, 200);
  const original = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-occurrence'").get();
  assert.equal(original.status, 'ACTIVE'); assert.equal(original.reason, null);
  const cancelled = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-replacement'").get();
  assert.equal(cancelled.status, 'CANCELLED'); assert.equal(cancelled.replaces_lesson_id, 'qa-occurrence'); assert.equal(cancelled.original_occurrence_date, '2099-10-08');
  assert.equal((await response.json()).reactivatedOccurrence.reason, null);
  assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(), before);
});

test('Restore timeout can be retried on the same occurrence and subsequent success is idempotent', async t => {
  const h = qa(t); let fail = true; let reads = 0;
  h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");
  const sync = h.sync({ getZoomMeeting: async () => { reads++; if (fail) throw new Error('QA timeout'); return { status: 200, data: { occurrences: [occurrence()] } }; } });
  const run = h.run('restore_lesson', 'start_session', sync), body = { classId: 'qa-class', occurrenceId: 'qa-occurrence' };
  assert.equal((await run(h.admin, body)).status, 502);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'CANCELLED');
  fail = false;
  assert.equal((await run(h.admin, body)).status, 200);
  assert.equal((await (await run(h.admin, body)).json()).unchanged, true);
  assert.equal(reads, 2);
});

test('Cancel provider failure preserves active state and retries the exact QA occurrence', async t => {
  const h = qa(t); let fail = true; let rows = [occurrence(), occurrence('qa-sibling', '2099-10-08T10:00:00Z')]; const deleted = [];
  const sync = h.sync({ getZoomMeeting: async () => ({ status: 200, data: { occurrences: rows } }),
    deleteZoomMeetingOccurrence: async (account, token, meetingId, occurrenceId) => {
      deleted.push({ account, meetingId, occurrenceId }); if (fail) throw new ZoomApiError(403);
      rows = rows.filter(row => row.occurrence_id !== occurrenceId); return { status: 204 };
    } });
  const run = h.run('cancel_lesson', 'restore_lesson', sync), body = { classId: 'qa-class', occurrenceId: 'qa-occurrence', lessonDate: '2099-10-08' };
  assert.equal((await run(h.admin, body)).status, 502);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'ACTIVE');
  fail = false;
  assert.equal((await run(h.admin, body)).status, 200);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'CANCELLED');
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-sibling'").get().status, 'ACTIVE');
  assert.deepEqual(deleted, Array(2).fill({ account: 'ZOOM_ACCOUNT_2', meetingId: 202, occurrenceId: 'qa-target' }));
});

test('Replacement rejects non-Regular, cancelled, finalized and foreign Class source IDs', async t => {
  const h = qa(t);
  for (const body of [{ originalLessonId: 'qa-nonexistent' }, { classId: 'qa-foreign', originalLessonId: 'qa-occurrence' }]) {
    assert.ok([403,409].includes((await h.submit({ type: 'REPLACEMENT', ...body })).status));
  }
  h.sqlite.exec("UPDATE lesson_instances SET type='EXTRA' WHERE id='qa-occurrence'");
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 409);
  h.sqlite.exec("UPDATE lesson_instances SET type='REGULAR',status='CANCELLED' WHERE id='qa-occurrence'");
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 409);
  h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='qa-occurrence'; INSERT INTO attendance_sessions(id,lesson_instance_id,status) VALUES ('qa-finalized','qa-occurrence','CLOSED')");
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 409);
  assert.deepEqual(h.providerCalls, []);
});

test('booking retry cannot switch original occurrence or account identity', async t => {
  const h = qa(t), bookingId = crypto.randomUUID();
  const body = { bookingId, type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' };
  assert.equal((await h.submit(body)).status, 201);
  assert.equal((await h.submit(body)).status, 200);
  assert.equal((await h.submit({ ...body, originalLessonId: 'qa-sibling' })).status, 409);
  assert.equal((await h.submit({ ...body, providerAccountKey: 'ZOOM_ACCOUNT_1' })).status, 409);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM zoom_booking_requests').get().count, 1);
});

test('Cancel receipt preserves provider occurrence identity through timeout and rejects a lookalike Restore', async t => {
  const h = qa(t); let rows = [occurrence()];
  const sync = h.sync({ getZoomMeeting: async () => ({ status: 200, data: { occurrences: rows } }), deleteZoomMeetingOccurrence: async () => { rows = []; throw new Error('QA timeout after delete'); } });
  assert.equal((await sync.removeZoomClassOccurrence('qa-class','2099-10-08','20:00','qa-slot')).status, 'SKIPPED');
  const receipt = JSON.parse(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_OCCURRENCE_CANCEL_TARGET'").get().metadata);
  assert.deepEqual(receipt, { providerAccountKey: 'ZOOM_ACCOUNT_2', zoomMeetingId: '202', occurrenceId: 'qa-target' });
  rows = [occurrence('qa-lookalike')];
  const mismatch = await sync.restoreZoomClassOccurrence('qa-class','2099-10-08','20:00','qa-slot');
  assert.equal(mismatch.status, 'FAILED'); assert.match(mismatch.error, /different Zoom occurrence/);
  rows = [occurrence()];
  assert.equal((await sync.restoreZoomClassOccurrence('qa-class','2099-10-08','20:00','qa-slot')).status, 'MATCHED');
  h.sqlite.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='999' WHERE class_slot_id='qa-slot'");
  assert.match((await sync.restoreZoomClassOccurrence('qa-class','2099-10-08','20:00','qa-slot')).error, /identity changed/);
});

test('active slot Teacher can request an exact Replacement; unrelated Teacher cannot', async t => {
  const h = qa(t);
  h.auth = h.teacher('outsider');
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 403);
  h.auth = h.teacher('slot-teacher');
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 201);
  assert.equal(h.sqlite.prepare('SELECT teacher_id FROM zoom_booking_requests').get().teacher_id, 'slot-teacher');
  assert.deepEqual(h.providerCalls, []);
});
