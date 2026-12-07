import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { providerConfirmationFor, zoomAwaitingProvider, zoomBookingStatusText, zoomMeetingUnavailableText, zoomProviderWaitLabel } from '../lib/zoom-booking-display.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';

// An approved Zoom Extra is a booking, not a lesson, until Zoom has verified the exact occurrence.
const classId = 'qa-fixed';
const sourceId = 'qa-zoom-source';
const ACCOUNT = 'ZOOM_ACCOUNT_3';
const seriesLock = `zoom-v3-lock:${ACCOUNT}:5151`;
const writes = h => h.calls.filter(call => ['PATCH', 'POST', 'DELETE'].includes(call.method));
const read = async (h, sql, values = []) => (await h.exec(sql, values)).results[0];

async function setup(t) {
  const h = await zoomRepairFixture(t, false, true);
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key=? WHERE slot_id='qa-fixed-slot'", [ACCOUNT]);
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key=? WHERE class_slot_id='qa-fixed-slot'", [ACCOUNT]);
  h.meetings.set(`${ACCOUNT}:5151`, h.meetings.get('ZOOM_ACCOUNT_1:5151'));
  h.meetings.delete('ZOOM_ACCOUNT_1:5151');
  const meeting = h.meetings.get(`${ACCOUNT}:5151`);
  const historical = h.deps.addDays(h.today, -7);
  await h.exec('UPDATE lesson_instances SET lesson_date=? WHERE id=?', [historical, sourceId]);
  meeting.occurrences[0].start_time = `${historical}T09:00:00+08:00`;
  const lessonDate = h.deps.addDays(h.date, 1);
  const body = {
    action: 'submit', bookingId: crypto.randomUUID(), classId, classSlotId: 'qa-fixed-slot',
    type: 'EXTRA', teacherId: 'qa-ngck', lessonDate, startTime: '15:00', endTime: '16:30', notes: 'Extra lesson', calendarSyncEnabled: false,
  };
  const submit = overrides => h.call('ngck', 'zoom-schedule', { ...body, ...overrides });
  const approve = (id = body.bookingId) => h.call('qa-admin', 'zoom-schedule', { action: 'approve', bookingId: id });
  const process = () => h.extra.processApprovedZoomExtras(h.db, async () => {});
  const booking = id => read(h, 'SELECT * FROM zoom_booking_requests WHERE id=?', [id ?? body.bookingId]);
  const receipt = async id => {
    const row = await read(h, 'SELECT metadata FROM audit_logs WHERE id=?', [`zoom-extra-move:${id ?? body.bookingId}`]);
    return row ? JSON.parse(row.metadata) : null;
  };
  const lock = async () => JSON.parse((await read(h, 'SELECT metadata FROM audit_logs WHERE id=?', [seriesLock])).metadata);
  const boardItem = async () => { const r = await h.call('qa-admin', 'zoom-schedule'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.items.find(item => item.booking_id === body.bookingId || item.occurrence_id === body.bookingId); };
  const boardRows = async () => (await h.call('qa-admin', 'zoom-schedule')).body.items.filter(item => item.type === 'EXTRA' || item.booking_type === 'EXTRA');
  const classDetailExtras = async () => ((await h.call('qa-admin', 'app')).body.upcoming ?? []).filter(row => row.type === 'EXTRA');
  return { h, meeting, body, lessonDate, submit, approve, process, booking, receipt, lock, boardItem, boardRows, classDetailExtras };
}

async function closedSource(h) {
  await h.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?", [sourceId]);
  await h.exec(`INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)
    VALUES('original-session',?,'qa-junwei',?,'CLOSED','original-hash','original-code','2026-01-01T00:00:00Z','Original lesson note')`, [classId, sourceId]);
  await h.exec(`INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status)
    VALUES('original-attendance','original-session','qa-student-1',?,'QA Student 1','PRESENT')`, [classId]);
}

test('status wording: an unconfirmed booking is never described as a ready Zoom lesson', () => {
  assert.equal(providerConfirmationFor(undefined), 'PENDING');
  assert.equal(providerConfirmationFor('PREPARED'), 'PENDING');
  assert.equal(providerConfirmationFor('MUTATING'), 'PROVIDER_UNCONFIRMED');
  assert.equal(providerConfirmationFor('VERIFIED'), 'PUBLISHING');
  const pending = { status: 'BOOKED', awaiting_provider: true, provider_confirmation: 'PENDING' };
  const unconfirmed = { ...pending, provider_confirmation: 'PROVIDER_UNCONFIRMED' };
  assert.equal(zoomProviderWaitLabel(pending), 'Awaiting Zoom confirmation');
  assert.equal(zoomProviderWaitLabel(unconfirmed), 'Zoom confirmation unverified');
  assert.match(zoomBookingStatusText(pending), /awaiting zoom confirmation/);
  assert.match(zoomBookingStatusText(unconfirmed), /reconciliation required/);
  assert.match(zoomMeetingUnavailableText(pending), /not confirmed yet/);
  for (const text of [zoomBookingStatusText(pending), zoomBookingStatusText(unconfirmed), zoomProviderWaitLabel(pending)]) assert.doesNotMatch(text, /^BOOKED$|scheduled$/i);
  // Published lessons, Regular lessons and Replacement bookings keep their existing wording.
  for (const row of [{ status: 'ACTIVE', type: 'EXTRA' }, { status: 'BOOKED', booking_type: 'REPLACEMENT' }, { status: 'ACTIVE', awaiting_provider: false }, null]) {
    assert.equal(zoomAwaitingProvider(row), false);
    assert.equal(zoomBookingStatusText(row), null);
    assert.equal(zoomMeetingUnavailableText(row), 'Meeting link unavailable.');
  }
});

test('Zoom Schedule renders the awaiting state from the shared helpers, not the raw BOOKED status', async () => {
  const source = await readFile(new URL('../components/zoom-schedule.tsx', import.meta.url), 'utf8');
  assert.match(source, /zoomAwaitingProvider\(row\)\) return "border-dashed/);
  assert.match(source, /zoomAwaitingProvider\(row\) \? zoomProviderWaitLabel\(row\) : lessonType\(row\)/);
  assert.match(source, /zoomBookingStatusText\(selected\) \?\? String\(selected\.status\)/);
  assert.match(source, /zoomBookingStatusText\(selected\) \?\? selected\.booking_status/);
  assert.match(source, /zoomMeetingUnavailableText\(selected\)/);
});

test('approved Extra is a booking, not a lesson: no Class Detail row, awaiting state on the board, then published once verified', async t => {
  const { h, body, lessonDate, submit, approve, process, booking, receipt, lock, boardItem, classDetailExtras } = await setup(t);
  assert.equal((await submit()).status, 201);
  // No completed Regular source yet.
  const approved = await approve();
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, 'BOOKED');
  assert.equal(approved.body.awaitingOccurrence, true);
  assert.equal(approved.body.lessonId, null);
  const waiting = await boardItem();
  assert.equal(waiting.status, 'BOOKED');
  assert.equal(waiting.awaiting_provider, true);
  assert.equal(waiting.provider_confirmation, 'PENDING');
  assert.equal(waiting.provider_status, 'DISABLED');
  assert.equal(waiting.provider_meeting_id, null);
  assert.deepEqual(await classDetailExtras(), []);
  assert.deepEqual(h.calls, []);

  await closedSource(h);
  await process();
  const saved = await booking();
  assert.equal(saved.provider_status, 'BOOKED');
  assert.ok(saved.approved_lesson_id);
  assert.equal((await receipt()).phase, 'PUBLISHED');
  assert.deepEqual(await lock(), { owner: null });

  // Published: the board row is the lesson itself, with no awaiting marker.
  const published = (await h.call('qa-admin', 'zoom-schedule')).body.items.find(item => item.occurrence_id === saved.approved_lesson_id);
  assert.ok(published);
  assert.equal(published.type, 'EXTRA');
  assert.equal(published.status, 'ACTIVE');
  assert.ok(!published.awaiting_provider);
  assert.equal(published.provider_account_key, ACCOUNT);
  assert.equal(published.teacher_id, 'qa-ngck');
  assert.equal(String(published.lesson_date), lessonDate);
  assert.deepEqual([String(published.start_time).slice(0, 5), String(published.end_time).slice(0, 5)], ['15:00', '16:30']);
  assert.ok(!(await h.call('qa-admin', 'zoom-schedule')).body.items.some(item => item.id === `booking:${body.bookingId}`));
  // Class Detail now lists the same Extra with the Zoom platform, teacher, date and time.
  const [extra] = await classDetailExtras();
  assert.equal(extra.id, saved.approved_lesson_id);
  assert.equal(extra.platform_type, 'ZOOM');
  assert.equal(extra.teacher_id, 'qa-ngck');
  assert.equal(String(extra.lesson_date), lessonDate);
  assert.deepEqual([String(extra.start_time).slice(0, 5), String(extra.end_time).slice(0, 5)], ['15:00', '16:30']);
  assert.equal(extra.provider_account_key, ACCOUNT);
});

test('a leftover provider occurrence at the target time blocks the Extra before any PATCH, receipt, claim or lock', async t => {
  const { h, meeting, body, lessonDate, submit, approve, process, booking, receipt, lock, boardItem } = await setup(t);
  await closedSource(h);
  // The series still holds a Wednesday-style occurrence at the requested time (for example from a disabled Weekly Slot).
  meeting.occurrences.push({ occurrence_id: 'leftover', start_time: `${lessonDate}T15:00:00+08:00`, duration: 90, status: 'available' });
  const siblings = structuredClone(meeting.occurrences.slice(1));
  const source = structuredClone(meeting.occurrences[0]);
  assert.equal((await submit()).status, 201);
  const approved = await approve();
  assert.equal(approved.status, 200);
  assert.equal(approved.body.awaitingOccurrence, true);
  assert.match(approved.body.providerWarning, /already has an occurrence at the requested time/);
  assert.deepEqual(writes(h), [], 'no provider write when the target time is already occupied');
  assert.equal(await receipt(), null, 'no receipt, so no MUTATING state can form');
  assert.equal(await read(h, "SELECT id FROM audit_logs WHERE id LIKE 'zoom-extra-source:%' OR id LIKE 'zoom-extra-occurrence:%'"), undefined, 'the completed source is not claimed');
  assert.equal(await read(h, 'SELECT id FROM audit_logs WHERE id=?', [seriesLock]), undefined, 'the series lock is never taken');
  assert.equal((await booking()).provider_status, 'DISABLED');
  assert.equal((await booking()).approved_lesson_id, null);
  assert.equal(approved.body.published, false);
  assert.equal((await boardItem()).awaiting_provider, true);
  assert.deepEqual(meeting.occurrences.slice(1), siblings);
  assert.deepEqual(meeting.occurrences[0], source);

  await process();
  await process();
  assert.deepEqual(writes(h), []);

  // After the provider-side occurrence is reconciled by an operator, the same booking publishes with one PATCH.
  meeting.occurrences.pop();
  await process();
  assert.deepEqual(writes(h).map(call => [call.method, call.account]), [['PATCH', ACCOUNT]]);
  assert.equal((await receipt()).phase, 'PUBLISHED');
  assert.ok((await booking()).approved_lesson_id);
  assert.equal(Date.parse(meeting.occurrences[0].start_time), Date.parse(`${body.lessonDate}T15:00:00+08:00`));
});

test('a MUTATING receipt keeps the lock and shows PROVIDER_UNCONFIRMED; GET-only reconciliation then publishes and clears the marker', async t => {
  const { h, meeting, body, lessonDate, submit, approve, process, booking, receipt, lock, boardItem, classDetailExtras } = await setup(t);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  h.fail(call => call.method === 'PATCH' && { status: 504, code: 0 });
  assert.equal((await approve()).body.awaitingOccurrence, true);
  h.fail(null);
  assert.equal((await receipt()).phase, 'MUTATING');
  assert.deepEqual(await lock(), { owner: `zoom-extra-move:${body.bookingId}` });
  const stuck = await boardItem();
  assert.equal(stuck.awaiting_provider, true);
  assert.equal(stuck.provider_confirmation, 'PROVIDER_UNCONFIRMED');
  assert.equal(zoomBookingStatusText(stuck), 'Approved · Zoom confirmation unverified, reconciliation required');
  assert.deepEqual(await classDetailExtras(), []);

  // Reprocessing never releases the lock or repeats the PATCH while the provider state is unproven.
  await process();
  await process();
  assert.equal(writes(h).length, 1);
  assert.deepEqual(await lock(), { owner: `zoom-extra-move:${body.bookingId}` });
  assert.equal((await boardItem()).provider_confirmation, 'PROVIDER_UNCONFIRMED');

  // The provider later shows the exact occurrence: GET alone reconciles and publishes.
  Object.assign(meeting.occurrences[0], { start_time: `${lessonDate}T15:00:00+08:00`, duration: 90 });
  await process();
  assert.equal(writes(h).length, 1);
  const saved = await booking();
  assert.ok(saved.approved_lesson_id);
  assert.equal((await receipt()).phase, 'PUBLISHED');
  assert.deepEqual(await lock(), { owner: null });
  assert.ok(!(await boardItem()).awaiting_provider);
  assert.equal((await classDetailExtras()).length, 1);
});

test('ambiguous provider evidence reports how many occurrences were found and still never writes again', async t => {
  const { h, meeting, body, lessonDate, submit, approve, process, receipt, lock } = await setup(t);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  h.fail(call => call.method === 'PATCH' && { status: 504, code: 0 });
  await approve();
  h.fail(null);
  // Two occurrences now start at the target time (the moved one and a leftover).
  Object.assign(meeting.occurrences[0], { start_time: `${lessonDate}T15:00:00+08:00`, duration: 90 });
  meeting.occurrences.push({ occurrence_id: 'leftover', start_time: `${lessonDate}T15:00:00+08:00`, duration: 90, status: 'available' });
  const result = await approve();
  assert.match(result.body.providerWarning, /unverified \(2 occurrences at the target time\)/);
  await process();
  assert.equal(writes(h).length, 1);
  assert.equal((await receipt()).phase, 'MUTATING');
  assert.deepEqual(await lock(), { owner: `zoom-extra-move:${body.bookingId}` });
});

test('duplicate approval and processing publish one lesson with one PATCH; Attendance, the Google Meet Extra and other accounts are untouched', async t => {
  const { h, body, lessonDate, submit, approve, process, booking } = await setup(t);
  await closedSource(h);
  // A separate, active Google Meet Extra at the same date and time.
  await h.exec(`INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,platform_type)
    VALUES('meet-extra',?,'qa-ngck','EXTRA','ACTIVE',?,'15:00','16:30','GOOGLE_MEET')`, [classId, lessonDate]);
  const snapshot = async () => ({
    meet: await read(h, "SELECT * FROM lesson_instances WHERE id='meet-extra'"),
    source: await read(h, 'SELECT * FROM lesson_instances WHERE id=?', [sourceId]),
    session: await read(h, "SELECT * FROM attendance_sessions WHERE id='original-session'"),
    record: await read(h, "SELECT * FROM attendance_records WHERE id='original-attendance'"),
    links: Number((await read(h, 'SELECT COUNT(*) count FROM lesson_calendar_links')).count),
  });
  const before = await snapshot();
  assert.equal((await submit()).status, 201);
  const results = await Promise.all([approve(), approve(), process(), process()]);
  assert.equal(results[0].status, 200);
  await process();
  assert.equal(writes(h).length, 1);
  assert.deepEqual(writes(h).map(call => call.account), [ACCOUNT]);
  assert.ok(h.calls.every(call => call.account === ACCOUNT), 'no Account 1, 2 or 4 call');
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA' AND platform_type='ZOOM'")).count), 1);
  const saved = await booking();
  assert.notEqual(saved.approved_lesson_id, 'meet-extra');
  assert.deepEqual(await snapshot(), before);
  assert.equal((await read(h, "SELECT status FROM lesson_instances WHERE id='meet-extra'")).status, 'ACTIVE');
});

test('an occupied target never consumes the only completed source: the next Extra with a free target publishes', async t => {
  const { h, meeting, body, lessonDate, submit, approve, process, booking, receipt } = await setup(t);
  const free = crypto.randomUUID();
  await closedSource(h);
  const laterDate = h.deps.addDays(lessonDate, 7);
  meeting.occurrences.push({ occurrence_id: 'leftover', start_time: `${lessonDate}T15:00:00+08:00`, duration: 90, status: 'available' });
  assert.equal((await submit()).status, 201);
  assert.equal((await submit({ bookingId: free, lessonDate: laterDate })).status, 201);
  await approve();
  await approve(free);
  await process();
  assert.deepEqual(writes(h).map(call => call.method), ['PATCH']);
  assert.equal(await receipt(), null);
  assert.equal((await booking()).approved_lesson_id, null);
  assert.ok((await booking(free)).approved_lesson_id);
  assert.equal((await receipt(free)).phase, 'PUBLISHED');
  assert.equal(Date.parse(meeting.occurrences.find(row => row.occurrence_id !== 'leftover' && Date.parse(row.start_time) === Date.parse(`${laterDate}T15:00:00+08:00`)).start_time), Date.parse(`${laterDate}T15:00:00+08:00`));
  assert.equal(Date.parse(meeting.occurrences.find(row => row.occurrence_id === 'leftover').start_time), Date.parse(`${lessonDate}T15:00:00+08:00`), 'the leftover occurrence is untouched');
});

test('one completed source goes to the Extra that is due first, not to whichever booking was touched first', async t => {
  const { h, body, lessonDate, submit, approve, process, booking } = await setup(t);
  const later = crypto.randomUUID();
  assert.equal((await submit({ bookingId: later, lessonDate: h.deps.addDays(lessonDate, 7) })).status, 201);
  assert.equal((await submit()).status, 201);
  await approve(later);
  await approve();
  // The later booking is first in the rotating updated_at order.
  await h.exec("UPDATE zoom_booking_requests SET updated_at='2020-01-01 00:00:00' WHERE id=?", [later]);
  await h.exec("UPDATE zoom_booking_requests SET updated_at='2020-01-02 00:00:00' WHERE id=?", [body.bookingId]);
  await closedSource(h);
  await process();
  assert.equal(writes(h).length, 1);
  assert.ok((await booking()).approved_lesson_id, 'the earlier target is published');
  assert.equal((await booking(later)).approved_lesson_id, null);
});

test('an approved Extra whose time has passed without a source is labelled expired, not left looking booked', async t => {
  const { h, body, submit, approve, process, booking } = await setup(t);
  assert.equal((await submit()).status, 201);
  await approve();
  const past = h.deps.addDays(h.today, -1);
  await h.exec("UPDATE zoom_booking_requests SET lesson_date=?,start_time='10:00',end_time='10:30' WHERE id=?", [past, body.bookingId]);
  const pastWeek = await h.schedule.GET(h.request('qa-admin', `/api/zoom-schedule?weekStart=${past}`));
  assert.equal(pastWeek.status, 200);
  const item = (await pastWeek.json()).items.find(row => row.booking_id === body.bookingId);
  assert.equal(item.status, 'BOOKED');
  assert.equal(item.awaiting_provider, true);
  assert.equal(item.provider_confirmation, 'EXPIRED');
  assert.match(zoomBookingStatusText(item), /time has passed/);
  assert.equal(zoomProviderWaitLabel(item), 'Approved time has passed');
  await closedSource(h);
  await process();
  assert.deepEqual(writes(h), []);
  assert.equal((await booking()).approved_lesson_id, null);
  assert.equal(providerConfirmationFor('MUTATING', true), 'PROVIDER_UNCONFIRMED', 'a possibly applied PATCH is never reported as expired');
});

test('a Worker-published Extra notifies the app and zoom scopes so Class Detail refreshes without a reload', async t => {
  const { h, body, submit, approve, boardItem, classDetailExtras } = await setup(t);
  const { strip } = await import('./support/cross-account-runtime.mjs');
  const { compile } = await import('./support/route-runtime.mjs');
  const { updateScopes } = await import('../lib/teacher-update-scopes.mjs');
  assert.deepEqual(updateScopes('/api/zoom-schedule', 'approve'), ['app', 'zoom']);
  assert.equal((await submit()).status, 201);
  assert.equal((await approve()).body.awaitingOccurrence, true);
  assert.deepEqual(await classDetailExtras(), []);
  await closedSource(h);
  const workerSource = strip((await readFile(new URL('../worker/index.ts', import.meta.url), 'utf8')).replace('export default worker;', ''));
  const published = [], notified = [];
  const worker = compile(workerSource, {
    ...h.deps,
    finalizeDueQrAttendance: async () => {},
    processApprovedZoomExtras: h.extra.processApprovedZoomExtras,
    syncLessonToGoogle: async () => {},
    notifyApprovedZoomBooking: async (_db, _env, id) => published.push(id),
    captureUpdateRecipients: async (_db, path, request) => ({ path, request }),
    publishCommittedUpdate: async (_db, _env, capture, _request, result) => notified.push({ path: capture.path, action: capture.request.action, classId: capture.request.classId, ok: result.ok, lessonId: result.lessonId }),
  }, 'return worker;');
  const pending = [];
  await worker.scheduled({}, { ENVIRONMENT: 'staging', DB: h.db, ZOOM_ACCOUNT_3_ACCOUNT_ID: 'mock-zoom' }, { waitUntil: work => pending.push(work) });
  await Promise.all(pending);
  assert.deepEqual(published, [body.bookingId]);
  const saved = await h.exec('SELECT approved_lesson_id FROM zoom_booking_requests WHERE id=?', [body.bookingId]);
  assert.deepEqual(notified, [{ path: '/api/zoom-schedule', action: 'approve', classId, ok: true, lessonId: saved.results[0].approved_lesson_id }]);
  assert.equal((await classDetailExtras()).length, 1);
  assert.ok(!(await boardItem()).awaiting_provider);
});
