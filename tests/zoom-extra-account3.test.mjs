import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeZoomWallClock, validateZoomBookingInput } from '../lib/zoom-scheduling.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';

// Zoom Account 3 Extra requests: Schedule Lesson payload, provider lifecycle and receipt recovery.
const classId = 'qa-fixed';
const sourceId = 'qa-zoom-source';
const ACCOUNT = 'ZOOM_ACCOUNT_3';
const seriesLock = `zoom-v3-lock:${ACCOUNT}:5151`;
const writes = h => h.calls.filter(call => ['PATCH', 'POST', 'DELETE'].includes(call.method));
const read = async (h, sql, values = []) => (await h.exec(sql, values)).results[0];

async function setup(t) {
  const h = await zoomRepairFixture(t, false, true);
  // Re-point the fixed Weekly Slot (and its Zoom series) from Account 1 to Account 3.
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key=? WHERE slot_id='qa-fixed-slot'", [ACCOUNT]);
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key=? WHERE class_slot_id='qa-fixed-slot'", [ACCOUNT]);
  h.meetings.set(`${ACCOUNT}:5151`, h.meetings.get('ZOOM_ACCOUNT_1:5151'));
  h.meetings.delete('ZOOM_ACCOUNT_1:5151');
  const meeting = h.meetings.get(`${ACCOUNT}:5151`);
  const historical = h.deps.addDays(h.today, -7);
  await h.exec('UPDATE lesson_instances SET lesson_date=? WHERE id=?', [historical, sourceId]);
  meeting.occurrences[0].start_time = `${historical}T09:00:00+08:00`;
  meeting.occurrences.push({ occurrence_id: 'sibling', start_time: `${h.date}T09:00:00+08:00`, duration: 60, status: 'available' });
  const body = {
    action: 'submit', bookingId: crypto.randomUUID(), classId, classSlotId: 'qa-fixed-slot',
    type: 'EXTRA', teacherId: 'qa-ngck', lessonDate: h.deps.addDays(h.date, 1),
    startTime: '15:00', endTime: '16:30', notes: 'Extra lesson', calendarSyncEnabled: false,
  };
  const submit = overrides => h.call('ngck', 'zoom-schedule', { ...body, ...overrides });
  // The approval answers before Zoom; the saved status after the background work is what the admin sees next.
  const approve = async (id = body.bookingId) => {
    const response = await h.call('qa-admin', 'zoom-schedule', { action: 'approve', bookingId: id });
    if (!response.body.attachingMeeting) return response;
    await h.drain();
    const saved = await h.call('qa-admin', 'zoom-schedule', { action: 'booking_status', bookingId: id });
    return { ...response, body: { ...response.body, ...saved.body } };
  };
  const process = () => h.extra.processApprovedZoomExtras(h.db, async () => {});
  const booking = id => read(h, 'SELECT * FROM zoom_booking_requests WHERE id=?', [id ?? body.bookingId]);
  const receipt = async id => JSON.parse((await read(h, 'SELECT metadata FROM audit_logs WHERE id=?', [`zoom-extra-move:${id ?? body.bookingId}`])).metadata);
  const lock = async () => JSON.parse((await read(h, 'SELECT metadata FROM audit_logs WHERE id=?', [seriesLock])).metadata);
  return { h, meeting, body, submit, approve, process, booking, receipt, lock };
}

async function closedSource(h) {
  await h.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?", [sourceId]);
  await h.exec(`INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)
    VALUES('original-session',?,'qa-junwei',?,'CLOSED','original-hash','original-code','2026-01-01T00:00:00Z','Original lesson note')`, [classId, sourceId]);
}

test('Schedule Lesson time values: HH:MM and whole-minute HH:MM:SS are accepted, everything else is rejected', () => {
  const input = (startTime, endTime) => ({ type: 'EXTRA', lessonDate: '2026-12-09', startTime, endTime });
  assert.doesNotThrow(() => validateZoomBookingInput(input('16:00', '17:30')));
  // PostgreSQL `time` values reach the form as HH:MM:SS.
  assert.equal(normalizeZoomWallClock('16:00:00'), '16:00');
  assert.equal(normalizeZoomWallClock('16:00:00.000'), '16:00');
  assert.throws(() => validateZoomBookingInput(input('16:00:00', '17:30:00')), /Select valid Start and End Times/);
  assert.doesNotThrow(() => validateZoomBookingInput(input(normalizeZoomWallClock('16:00:00'), normalizeZoomWallClock('17:30:00'))));
  for (const bad of ['', '16', '16:00:30', '24:00', '9:00', '16:60', 'abc', undefined]) {
    assert.throws(() => validateZoomBookingInput(input(normalizeZoomWallClock(bad), '17:30')), /Select valid Start and End Times/, String(bad));
  }
  assert.throws(() => validateZoomBookingInput(input('17:30', '16:00')), /End Time must be later/);
});

test('Account 3 Extra request accepts the Schedule Lesson HH:MM:SS payload and stores minute-precision times', async t => {
  const { h, submit, booking, body } = await setup(t);
  const response = await submit({ startTime: '15:00:00', endTime: '16:30:00' });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const saved = await booking();
  assert.equal(saved.provider_account_key, ACCOUNT);
  assert.equal(String(saved.start_time).slice(0, 5), '15:00');
  assert.equal(String(saved.end_time).slice(0, 5), '16:30');
  assert.equal(saved.lesson_type, 'EXTRA');
  assert.deepEqual(h.calls, []);
  // The same mutation retried with either spelling is the same request.
  assert.equal((await submit({ startTime: '15:00', endTime: '16:30' })).status, 200);
  assert.equal(Number((await read(h, 'SELECT COUNT(*) count FROM zoom_booking_requests WHERE id=?', [body.bookingId])).count), 1);
});

test('Account 3 Extra request rejects invalid date and time payloads without writing a booking or calling Zoom', async t => {
  const { h, submit, body } = await setup(t);
  for (const overrides of [{ startTime: '' }, { endTime: '' }, { startTime: '15:00:30' }, { startTime: '25:00' }, { startTime: '16:30', endTime: '15:00' }, { lessonDate: '' }, { lessonDate: '09/12/2026' }]) {
    const response = await submit(overrides);
    assert.equal(response.status, 400, JSON.stringify(overrides));
    assert.match(response.body.error, /Select valid|Select a valid Date|End Time must be later/);
  }
  assert.equal((await submit({ startTime: '' })).body.error, 'Select valid Start and End Times.');
  assert.equal(await read(h, 'SELECT id FROM zoom_booking_requests WHERE id=?', [body.bookingId]), undefined);
  assert.deepEqual(h.calls, []);
});

test('Account 3 Extra publishes from the verified occurrence once, and duplicate processing never writes again', async t => {
  const { h, meeting, body, submit, approve, process, booking, receipt, lock } = await setup(t);
  await closedSource(h);
  assert.equal((await submit({ startTime: '15:00:00', endTime: '16:30:00' })).status, 201);
  const approved = await approve();
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.providerMeetingId, '5151');
  assert.ok(approved.body.lessonId);
  assert.deepEqual(writes(h).map(call => [call.method, call.account, call.query]), [['PATCH', ACCOUNT, '?occurrence_id=ZOOM_ACCOUNT_1-occ']]);
  assert.ok(h.calls.every(call => call.account === ACCOUNT), 'no Account 1 or 2 call');
  assert.equal(Date.parse(meeting.occurrences[0].start_time), Date.parse(`${body.lessonDate}T15:00:00+08:00`));
  assert.equal(meeting.occurrences[0].duration, 90);

  const saved = await booking();
  assert.equal(saved.provider_status, 'BOOKED');
  assert.equal(saved.approved_lesson_id, approved.body.lessonId);
  assert.equal((await receipt()).phase, 'PUBLISHED');
  assert.deepEqual(await lock(), { owner: null });

  const before = h.calls.length;
  await Promise.all([process(), process(), approve()]);
  assert.equal(writes(h).length, 1);
  assert.equal(h.calls.length, before, 'a published Extra is not read from or written to Zoom again');
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA'")).count), 1);
  assert.deepEqual(writes(h).filter(call => call.method === 'POST'), []);
});

test('Account 3 provider timeout leaves a MUTATING receipt: no second write, no new meeting, lock retained', async t => {
  const { h, body, submit, approve, process, booking, receipt, lock } = await setup(t);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  h.fail(call => call.method === 'PATCH' && { status: 504, code: 0 });
  const approved = await approve();
  assert.equal(approved.status, 200);
  assert.equal(approved.body.awaitingOccurrence, true);
  assert.match((await approve()).body.providerWarning, /unverified/);
  const stuck = await booking();
  assert.equal(stuck.status, 'BOOKED');
  assert.equal(stuck.provider_status, 'DISABLED');
  assert.equal(stuck.provider_meeting_id, null);
  assert.ok(stuck.approved_lesson_id, 'the approved Extra is already a BrightPath lesson; only the Zoom meeting is unattached');
  assert.equal((await receipt()).phase, 'MUTATING');
  assert.deepEqual(await lock(), { owner: `zoom-extra-move:${body.bookingId}` });
  assert.equal(writes(h).length, 1);

  h.fail(null);
  await process();
  await process();
  assert.equal((await approve()).body.awaitingOccurrence, true);
  assert.deepEqual(writes(h).map(call => call.method), ['PATCH'], 'the uncertain PATCH is never repeated and no POST creates a meeting');
  assert.equal((await receipt()).phase, 'MUTATING');
  // Exactly the one lesson created at approval; the uncertain provider state never adds a second.
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA'")).count), 1);
});

test('a MUTATING receipt keeps the Account 3 series locked: a second Extra with its own eligible source still waits, with no provider write', async t => {
  const { h, meeting, body, submit, approve, process, booking, lock } = await setup(t);
  const second = crypto.randomUUID();
  await closedSource(h);
  await h.exec(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)
    VALUES('older',?,'qa-fixed-slot','qa-junwei','REGULAR','COMPLETED',?,'09:00','10:00')`, [classId, h.deps.addDays(h.today, -14)]);
  await h.exec(`INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at)
    VALUES('older-session',?,'qa-junwei','older','CLOSED','older-hash','older-code','2026-01-01T00:00:00Z')`, [classId]);
  meeting.occurrences.push({ occurrence_id: 'older', start_time: `${h.deps.addDays(h.today, -14)}T09:00:00+08:00`, duration: 60, status: 'available' });
  assert.equal((await submit()).status, 201);
  h.fail(call => call.method === 'PATCH');
  await approve();
  h.fail(null);
  const owner = { owner: `zoom-extra-move:${body.bookingId}` };
  assert.deepEqual(await lock(), owner);
  assert.equal((await submit({ bookingId: second, lessonDate: h.deps.addDays(body.lessonDate, 7) })).status, 201);
  const waiting = await approve(second);
  assert.equal(waiting.body.awaitingOccurrence, true);
  assert.match((await approve(second)).body.providerWarning, /Another operation owns this recurring meeting/);
  await process();
  assert.equal(writes(h).length, 1);
  const other = await booking(second);
  assert.equal(other.provider_status, 'DISABLED');
  assert.ok(other.approved_lesson_id, 'approved Extra stays a lesson while it waits for its own Zoom source');
  assert.equal(await read(h, 'SELECT id FROM audit_logs WHERE id=?', [`zoom-extra-move:${second}`]), undefined);
  assert.deepEqual(await lock(), owner);
});

test('MUTATING receipt recovers by GET alone once the provider shows the exact occurrence, then releases the lock', async t => {
  const { h, meeting, body, submit, approve, process, booking, receipt, lock } = await setup(t);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  h.fail(call => call.method === 'PATCH' && { status: 504, code: 0 });
  assert.equal((await approve()).body.awaitingOccurrence, true);
  h.fail(null);
  assert.equal((await receipt()).phase, 'MUTATING');
  // The provider applies the delayed PATCH after the response was lost.
  Object.assign(meeting.occurrences[0], { start_time: `${body.lessonDate}T15:00:00+08:00`, duration: 90 });
  await process();
  assert.equal(writes(h).length, 1, 'recovery used GET only');
  assert.deepEqual(writes(h).map(call => call.method), ['PATCH']);
  const saved = await booking();
  assert.equal(saved.provider_status, 'BOOKED');
  assert.ok(saved.approved_lesson_id);
  assert.equal((await receipt()).phase, 'PUBLISHED');
  assert.deepEqual(await lock(), { owner: null });
  await process();
  assert.equal(writes(h).length, 1);
});

test('Account 3 lost PATCH response is reconciled by GET and published from the same receipt', async t => {
  const { h, submit, approve, booking } = await setup(t);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  h.losePatchResponse();
  const approved = await approve();
  assert.equal(approved.body.providerMeetingId, '5151');
  assert.equal(writes(h).length, 1);
  assert.equal((await booking()).provider_status, 'BOOKED');
});

test('Account 1 Extra behaviour is unchanged by the Account 3 mapping', async t => {
  const h = await zoomRepairFixture(t, false, true);
  const meeting = h.meetings.get('ZOOM_ACCOUNT_1:5151');
  const historical = h.deps.addDays(h.today, -7);
  await h.exec('UPDATE lesson_instances SET lesson_date=? WHERE id=?', [historical, sourceId]);
  meeting.occurrences[0].start_time = `${historical}T09:00:00+08:00`;
  await closedSource(h);
  const bookingId = crypto.randomUUID();
  const created = await h.call('ngck', 'zoom-schedule', { action: 'submit', bookingId, classId, classSlotId: 'qa-fixed-slot', type: 'EXTRA', teacherId: 'qa-ngck', lessonDate: h.deps.addDays(h.date, 1), startTime: '15:00', endTime: '16:30', notes: '', calendarSyncEnabled: false });
  assert.equal(created.status, 201);
  const approved = await h.call('qa-admin', 'zoom-schedule', { action: 'approve', bookingId });
  assert.equal(approved.body.attachingMeeting, true);
  await h.drain();
  assert.equal((await read(h, 'SELECT provider_meeting_id FROM zoom_booking_requests WHERE id=?', [bookingId])).provider_meeting_id, '5151');
  assert.deepEqual(writes(h).map(call => [call.method, call.account]), [['PATCH', 'ZOOM_ACCOUNT_1']]);
});
