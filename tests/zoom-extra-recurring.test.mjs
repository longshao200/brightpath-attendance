import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { strip } from './support/cross-account-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';

const classId = 'qa-fixed';
const sourceId = 'qa-zoom-source';
const seriesLock = 'zoom-v3-lock:ZOOM_ACCOUNT_1:5151';
const writes = h => h.calls.filter(call => ['PATCH', 'POST', 'DELETE'].includes(call.method));
const read = async (h, sql, values = []) => (await h.exec(sql, values)).results[0];

async function setup(t, postgres = false) {
  const h = await zoomRepairFixture(t, postgres, true);
  const meeting = h.meetings.get('ZOOM_ACCOUNT_1:5151');
  const historical = h.deps.addDays(h.today, -7);
  await h.exec('UPDATE lesson_instances SET lesson_date=? WHERE id=?', [historical, sourceId]);
  // The weekly schedule is over: only the saved lessons of each test can be borrowed.
  await h.exec("UPDATE class_weekly_slots SET start_date=?,end_date=? WHERE id='qa-fixed-slot'", [h.deps.addDays(h.today, -28), h.deps.addDays(h.today, -1)]);
  meeting.occurrences[0].start_time = `${historical}T09:00:00+08:00`;
  meeting.occurrences.push({ occurrence_id: 'sibling', start_time: `${h.date}T09:00:00+08:00`, duration: 60, status: 'available' });
  const body = {
    action: 'submit', bookingId: crypto.randomUUID(), classId, classSlotId: 'qa-fixed-slot',
    type: 'EXTRA', teacherId: 'qa-ngck', lessonDate: h.deps.addDays(h.date, 1),
    startTime: '15:00', endTime: '16:30', notes: 'Extra lesson', calendarSyncEnabled: true,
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
  const process = published => h.extra.processApprovedZoomExtras(h.db, published ?? (async () => {}));
  return { h, meeting, body, submit, approve, process };
}

async function closedSource(h) {
  await h.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?", [sourceId]);
  await h.exec(`INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)
    VALUES('original-session',?,'qa-junwei',?,'CLOSED','original-hash','original-code','2026-01-01T00:00:00Z','Original lesson note')`, [classId, sourceId]);
  await h.exec(`INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status)
    VALUES('original-attendance','original-session','qa-student-1',?,'QA Student 1','PRESENT')`, [classId]);
  await h.exec(`INSERT INTO lesson_qr_credentials(lesson_instance_id,active_lesson_instance_id,token_hash,access_code,revision)
    VALUES(?,?,'original-hash','original-code',0)`, [sourceId, sourceId]);
}

for (const postgres of [false, true]) test(`approved Extra reuses the latest exact Regular occurrence and retains independent history (${postgres ? 'PostgreSQL' : 'SQLite'})`, async t => {
  const { h, meeting, body, submit, approve } = await setup(t, postgres);
  await closedSource(h);
  await h.exec(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)
    VALUES('older',?,'qa-fixed-slot','qa-junwei','REGULAR','COMPLETED',?,'09:00','10:00')`, [classId, h.deps.addDays(h.today, -14)]);
  await h.exec(`INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at)
    VALUES('older-session',?,'qa-junwei','older','CLOSED','older-hash','older-code','2026-01-01T00:00:00Z')`, [classId]);
  meeting.occurrences.push({ occurrence_id: 'older', start_time: `${h.deps.addDays(h.today, -14)}T09:00:00+08:00`, duration: 60, status: 'available' });
  const siblings = structuredClone(meeting.occurrences.slice(1));
  const history = await read(h, "SELECT * FROM attendance_sessions WHERE id='original-session'");
  const attendance = await read(h, "SELECT * FROM attendance_records WHERE id='original-attendance'");
  const source = await read(h, 'SELECT * FROM lesson_instances WHERE id=?', [sourceId]);
  assert.equal((await submit()).status, 201);
  assert.deepEqual(writes(h), []);
  const approved = await approve();
  assert.equal(approved.status, 200, JSON.stringify(approved));
  assert.equal(approved.body.providerMeetingId, '5151', JSON.stringify(approved));
  assert.equal(meeting.id, 5151);
  assert.deepEqual(meeting.occurrences.slice(1), siblings);
  assert.equal(Date.parse(meeting.occurrences[0].start_time), Date.parse(`${body.lessonDate}T15:00:00+08:00`));
  assert.equal(meeting.occurrences[0].duration, 90);
  assert.deepEqual(writes(h).map(call => [call.method, call.account, call.query]), [['PATCH', 'ZOOM_ACCOUNT_1', '?occurrence_id=ZOOM_ACCOUNT_1-occ']]);
  assert.ok(h.calls.filter(call => call.method === 'GET').every(call => call.query === '?show_previous_occurrences=true'));

  const extraId = approved.body.lessonId;
  const extra = await read(h, 'SELECT * FROM lesson_instances WHERE id=?', [extraId]);
  assert.notEqual(extraId, sourceId);
  assert.equal(extra.class_slot_id, 'qa-fixed-slot');
  assert.equal(extra.teacher_id, 'qa-ngck');
  assert.equal(extra.type, 'EXTRA');
  assert.equal(Number(extra.calendar_sync_enabled), 1);
  assert.equal(await read(h, 'SELECT * FROM attendance_sessions WHERE lesson_instance_id=?', [extraId]), undefined);
  const { getDb, malaysiaLessonWindow, randomToken, sha256 } = h.deps;
  const qrWindow = compile(strip(await readFile(new URL('../lib/lesson-qr-window.ts', import.meta.url), 'utf8')), { __qrLinked: true, malaysiaLessonWindow }, 'return qrWindow;');
  const insideExtra = row => qrWindow(row, Date.parse(`${body.lessonDate}T15:30:00+08:00`));
  const qr = compile(strip(await readFile(new URL('../lib/lesson-qr.ts', import.meta.url), 'utf8')),
    { __qrLinked: true, getDb, randomToken, sha256, qrWindow: insideExtra }, 'return {issueLessonQr};');
  const issued = await qr.issueLessonQr({ role: 'MAIN_ADMIN', teacherId: null }, extraId);
  assert.equal(issued.qr_identity_id, extraId);
  assert.notEqual(issued.access_code, 'original-code');
  assert.equal((await read(h, 'SELECT access_code FROM lesson_qr_credentials WHERE lesson_instance_id=?', [sourceId])).access_code, 'original-code');

  const attendanceApi = compile(strip(await appRouteSource()),
    { ...h.routeDeps, __qrLinked: true, ...qr, qrWindow: insideExtra }, 'return {POST};');
  const start = await attendanceApi.POST(h.request('qa-admin', '/api/app', {
    action: 'start_session', classId, occurrenceId: extraId, lessonDate: body.lessonDate, attendanceMode: 'QR',
  }));
  const session = await start.json();
  assert.equal(start.status, 201, JSON.stringify(session));
  assert.equal(session.session.lesson_instance_id, extraId);
  assert.notEqual(session.session.id, 'original-session');
  assert.equal(session.session.qr_access_code, issued.access_code);

  const meetingLink = { action: 'meeting_link', type: 'EXTRA', classId, bookingId: body.bookingId, occurrenceId: extraId, lessonDate: body.lessonDate };
  assert.deepEqual((await h.call('ngck', 'zoom-schedule', meetingLink)).body, { meetingUrl: meeting.join_url, status: 'AVAILABLE' });
  assert.equal((await h.call('qa-outsider', 'zoom-schedule', meetingLink)).status, 404);
  assert.deepEqual(await read(h, 'SELECT * FROM lesson_instances WHERE id=?', [sourceId]), source);
  assert.deepEqual(await read(h, "SELECT * FROM attendance_sessions WHERE id='original-session'"), history);
  assert.deepEqual(await read(h, "SELECT * FROM attendance_records WHERE id='original-attendance'"), attendance);
  assert.equal((await approve()).body.lessonId, extraId);
  assert.equal(writes(h).length, 1);
});

test('processor waits for COMPLETED and CLOSED, then publishes without another approval', async t => {
  const { h, submit, approve, body } = await setup(t);
  assert.equal((await submit()).status, 201);
  assert.equal((await approve()).body.awaitingOccurrence, true);
  const status = () => h.call('qa-admin', 'zoom-schedule', { action: 'booking_status', bookingId: body.bookingId });
  assert.equal((await status()).body.awaitingOccurrence, true);
  assert.deepEqual(h.calls, []);
  const workerSource = strip((await readFile(new URL('../worker/index.ts', import.meta.url), 'utf8')).replace('export default worker;', ''));
  const published = [];
  const worker = compile(workerSource, {
    ...h.deps,
    finalizeDueQrAttendance: async () => {},
    runZoomRecordingChecks: async () => [],
    processApprovedZoomExtras: h.extra.processApprovedZoomExtras,
    maintainZoomOccurrenceOverrides: async () => {},
    advanceSharedPeriods: async () => {},
    notifyApprovedZoomBooking: async (_db, _env, id) => published.push(id),
    captureUpdateRecipients: async () => null,
    publishCommittedUpdate: async () => {},
  }, 'return worker;');
  const tick = async () => {
    const pending = [];
    await worker.scheduled({}, { ENVIRONMENT: 'staging', DB: h.db, ZOOM_ACCOUNT_ID: 'mock-zoom' }, { waitUntil: work => pending.push(work) });
    await Promise.all(pending);
  };
  await tick();
  await h.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?", [sourceId]);
  await tick();
  assert.deepEqual(h.calls, []);
  await closedSource(h);
  await tick();
  assert.deepEqual(published, [body.bookingId]);
  assert.equal(writes(h).length, 1);
  assert.equal((await status()).body.providerMeetingId, '5151');
  await tick();
  assert.deepEqual(published, [body.bookingId]);
});

test('uncertain PATCH reconciles by GET, and a failed PATCH is never repeated', async t => {
  const { h, submit, approve, process } = await setup(t);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  h.fail(call => call.method === 'PATCH');
  const approved = await approve();
  assert.equal(approved.body.awaitingOccurrence, true);
  assert.match((await approve()).body.providerWarning, /unverified/);
  h.fail(null);
  await process();
  assert.equal(writes(h).length, 1);
  assert.equal((await approve()).body.awaitingOccurrence, true);
  assert.equal(writes(h).length, 1);
});

test('an applied PATCH with uncertain response is published from the same receipt', async t => {
  const { h, submit, approve } = await setup(t);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  h.losePatchResponse();
  assert.equal((await approve()).body.providerMeetingId, '5151');
  assert.equal(writes(h).length, 1);
});

test('concurrent approval and worker jobs cannot reuse one occurrence for two Extras', async t => {
  const { h, submit, approve, process, body } = await setup(t);
  const second = crypto.randomUUID();
  assert.equal((await submit()).status, 201);
  assert.equal((await submit({ bookingId: second, startTime: '17:00', endTime: '18:00' })).status, 201);
  assert.equal((await approve()).body.awaitingOccurrence, true);
  await closedSource(h);
  await Promise.all([approve(body.bookingId), approve(second), process(), process()]);
  await process();
  // Both approved Extras are BrightPath lessons at once, but only one source exists: exactly one provider
  // write, and the earlier Extra (15:00) gets it. The later one stays approved without a Zoom meeting.
  assert.equal(writes(h).length, 1);
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA'")).count), 2);
  const attached = (await h.exec("SELECT id,provider_meeting_id FROM zoom_booking_requests WHERE lesson_type='EXTRA' AND provider_meeting_id IS NOT NULL")).results;
  assert.deepEqual(attached.map(row => row.id), [body.bookingId]);
  assert.equal((await read(h, 'SELECT provider_meeting_id FROM zoom_booking_requests WHERE id=?', [second])).provider_meeting_id, null);
});

test('approval makes the Extra a lesson at once with no Zoom call, and the processor orders by date and time', async t => {
  const { h, submit, approve, body } = await setup(t);
  const later = crypto.randomUUID(), earlier = crypto.randomUUID();
  assert.equal((await submit({ bookingId: later, lessonDate: h.deps.addDays(h.date, 3), startTime: '10:00', endTime: '11:00' })).status, 201);
  assert.equal((await submit({ bookingId: earlier, lessonDate: h.deps.addDays(h.date, 2), startTime: '10:00', endTime: '11:00' })).status, 201);
  const first = await approve(later), second = await approve(earlier);
  assert.equal(first.status, 200, JSON.stringify(first));
  assert.equal(first.body.awaitingOccurrence, true);
  assert.equal(second.body.awaitingOccurrence, true);
  assert.deepEqual(h.calls, []);
  for (const id of [later, earlier]) {
    const booking = await read(h, 'SELECT * FROM zoom_booking_requests WHERE id=?', [id]);
    assert.equal(booking.status, 'BOOKED');
    assert.equal(booking.provider_status, 'DISABLED');
    assert.equal(booking.provider_meeting_id, null);
    const lesson = await read(h, 'SELECT * FROM lesson_instances WHERE id=?', [booking.approved_lesson_id]);
    assert.equal(lesson.type, 'EXTRA');
    assert.equal(lesson.status, 'ACTIVE');
    assert.equal(lesson.platform_type, 'ZOOM');
    assert.equal(lesson.class_slot_id, 'qa-fixed-slot');
    assert.equal(lesson.teacher_id, 'qa-ngck');
  }
  // Re-approving is idempotent and never creates a second lesson.
  assert.equal((await approve(later)).status, 200);
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA'")).count), 2);
  // Only the earlier Extra receives the single completed source.
  await closedSource(h);
  await h.extra.processApprovedZoomExtras(h.db, async () => {});
  assert.equal(writes(h).length, 1);
  assert.ok((await read(h, 'SELECT provider_meeting_id FROM zoom_booking_requests WHERE id=?', [earlier])).provider_meeting_id);
  assert.equal((await read(h, 'SELECT provider_meeting_id FROM zoom_booking_requests WHERE id=?', [later])).provider_meeting_id, null);
  // The lesson created at approval is the one that gets the meeting; no duplicate row appears.
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA'")).count), 2);
  void body;
});

test('an approved Extra without a Zoom meeting can be cancelled in BrightPath, and is never processed afterwards', async t => {
  const { h, submit, approve, body, process } = await setup(t);
  assert.equal((await submit()).status, 201);
  const approved = await approve();
  assert.equal(approved.status, 200, JSON.stringify(approved));
  const extraId = approved.body.lessonId;
  assert.ok(extraId);
  const calendar = { cleanups: [] };
  const route = compile(strip(await appRouteSource()), {
    ...h.routeDeps,
    deleteOwnedFutureGoogleEvent: async lessonId => { calendar.cleanups.push(lessonId); return { status: 'SUCCESS' }; },
    syncLessonToGoogle: async () => ({ status: 'SUCCESS' }),
  }, 'return {POST};');
  const act = async (actor, action) => {
    const response = await route.POST(h.request(actor, '/api/app', { action, classId, occurrenceId: extraId, lessonDate: body.lessonDate }));
    return { status: response.status, body: await response.json() };
  };
  const lock = () => read(h, 'SELECT metadata FROM audit_logs WHERE id=?', [seriesLock]);

  assert.equal((await act('qa-outsider', 'cancel_lesson')).status >= 400, true);
  const cancelled = await act('qa-admin', 'cancel_lesson');
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
  assert.equal(cancelled.body.cancellationStatus, 'CANCELLED');
  assert.equal((await read(h, 'SELECT status FROM lesson_instances WHERE id=?', [extraId])).status, 'CANCELLED');
  const booking = await read(h, 'SELECT status,provider_status,provider_meeting_id FROM zoom_booking_requests WHERE id=?', [body.bookingId]);
  assert.deepEqual([booking.status, booking.provider_status, booking.provider_meeting_id], ['CANCELLED', 'CANCELLED', null]);
  assert.deepEqual(h.calls, [], 'no Zoom call is made');
  assert.equal(JSON.parse((await lock())?.metadata ?? '{"owner":null}').owner, null, 'the series lock is released');
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM audit_logs WHERE action='LESSON_CANCELLED' AND entity_id=?", [extraId])).count), 1);

  const again = await act('qa-admin', 'cancel_lesson');
  assert.equal(again.status, 409, 'a cancelled, unassigned Extra is terminal and is not re-cancelled twice');
  assert.equal((await act('qa-admin', 'restore_lesson')).status, 409);

  // A source appearing later cannot publish the cancelled request.
  await closedSource(h);
  await process();
  assert.deepEqual(writes(h), []);
  assert.equal((await read(h, 'SELECT status FROM lesson_instances WHERE id=?', [extraId])).status, 'CANCELLED');
});

test('Zoom-not-ready Extra offers Manual Attendance instead of Start QR in Class Detail', async () => {
  const page = await homePageSource();
  assert.match(page, /zoomNotReady = row\.type === "EXTRA" && Boolean\(row\.zoom_extra_recurring\) && String\(row\.zoom_provider_status \?\? ""\) !== "BOOKED"/);
  assert.match(page, /zoomNotReady \? <Button[^>]*onClick=\{\(\)=>start\(row,"MANUAL"\)\}>/);
});

test('ambiguous Weekly Slot is refused and the parent meeting is never deleted', async t => {
  const { h, meeting, submit, approve, process } = await setup(t);
  assert.equal((await submit({ classSlotId: '' })).status, 409);
  assert.deepEqual(writes(h), []);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  meeting.occurrences.push({ ...meeting.occurrences[0], occurrence_id: 'ambiguous' });
  assert.equal((await approve()).body.awaitingOccurrence, true);
  const waiting = await approve();
  assert.match(waiting.body.providerWarning, /missing or ambiguous/);
  assert.deepEqual(writes(h), []);
  meeting.occurrences.pop();
  await process();
  assert.ok(h.meetings.has('ZOOM_ACCOUNT_1:5151'));
  assert.deepEqual(writes(h).map(call => call.method), ['PATCH']);
});

test('non-Zoom Extra keeps the existing independent scheduling path', async t => {
  const { h, body } = await setup(t);
  const result = await h.call('qa-admin', 'app', {
    action: 'schedule_lesson', type: 'EXTRA', classId: 'qa-team', lessonDate: body.lessonDate,
    startTime: '15:00', endTime: '16:30', teacherId: 'qa-ngck',
  });
  assert.equal(result.status, 201, JSON.stringify(result));
  assert.equal((await read(h, "SELECT type FROM lesson_instances WHERE class_id='qa-team' AND type='EXTRA'")).type, 'EXTRA');
  assert.deepEqual(writes(h), []);
});

// ---- Soft Cancel / Restore of an approved recurring Zoom Extra (issue 376) ----

async function publishedExtra(t, postgres = false) {
  const ctx = await setup(t, postgres);
  const { h, submit, approve, body } = ctx;
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  const approved = await approve();
  assert.equal(approved.status, 200, JSON.stringify(approved));
  const extraId = approved.body.lessonId;
  assert.ok(extraId);
  const appSource = strip(await appRouteSource());
  const calendar = { cleanups: [], syncs: [], cleanup: { status: 'SUCCESS' } };
  const clock = { ended: false };
  const route = compile(appSource, {
    ...h.routeDeps,
    malaysiaLessonTiming: (...args) => ({ ...h.routeDeps.malaysiaLessonTiming(...args), ...(clock.ended ? { ended: true, active: false, before: false } : {}) }),
    deleteOwnedFutureGoogleEvent: async (lessonId, from) => { calendar.cleanups.push([lessonId, from]); return calendar.cleanup; },
    syncLessonToGoogle: async (lessonId, options) => { calendar.syncs.push([lessonId, options.operation]); return { status: 'SUCCESS' }; },
  }, 'return {POST};');
  const act = async (actor, action, extra = {}) => {
    const response = await route.POST(h.request(actor, '/api/app', { action, classId, occurrenceId: extraId, lessonDate: body.lessonDate, ...extra }));
    return { status: response.status, body: await response.json() };
  };
  const snapshot = async () => ({
    meeting: structuredClone(ctx.meeting),
    booking: await read(h, 'SELECT * FROM zoom_booking_requests WHERE id=?', [body.bookingId]),
    receipt: await read(h, 'SELECT * FROM audit_logs WHERE id=?', [`zoom-extra-move:${body.bookingId}`]),
    source: await read(h, 'SELECT * FROM lesson_instances WHERE id=?', [sourceId]),
    history: await read(h, "SELECT * FROM attendance_sessions WHERE id='original-session'"),
    records: await read(h, "SELECT * FROM attendance_records WHERE id='original-attendance'"),
  });
  const lesson = () => read(h, 'SELECT * FROM lesson_instances WHERE id=?', [extraId]);
  return { ...ctx, extraId, act, calendar, clock, snapshot, lesson, route };
}

for (const postgres of [false, true]) test(`recurring Extra Cancel and Restore touch only BrightPath, with zero Zoom writes (${postgres ? 'PostgreSQL' : 'SQLite'})`, async t => {
  const x = await publishedExtra(t, postgres);
  const { h, act, extraId, snapshot, lesson, calendar } = x;
  const before = await snapshot();
  const original = await lesson();
  const providerWrites = writes(h).length;
  assert.equal(providerWrites, 1);

  const cancelled = await act('qa-admin', 'cancel_lesson');
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
  assert.equal(cancelled.body.cancellationStatus, 'CANCELLED');
  assert.equal(cancelled.body.cancelledOccurrence.zoom_soft_cancelled, true);
  const afterCancel = await lesson();
  assert.equal(afterCancel.status, 'CANCELLED');
  for (const key of ['id', 'class_id', 'class_slot_id', 'teacher_id', 'type', 'lesson_date', 'start_time', 'end_time', 'platform_type', 'calendar_sync_enabled']) assert.equal(String(afterCancel[key]), String(original[key]), key);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await read(h, 'SELECT status FROM zoom_booking_requests WHERE id=?', [x.body.bookingId]).then(row => row.status), 'BOOKED');
  assert.equal(writes(h).length, providerWrites);
  assert.deepEqual(calendar.cleanups.map(([id]) => id), [extraId]);

  const again = await act('qa-admin', 'cancel_lesson');
  assert.equal(again.status, 200);
  assert.equal(again.body.unchanged, true);
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM audit_logs WHERE action='LESSON_CANCELLED' AND entity_id=?", [extraId])).count), 1);

  const callsBeforeRestore = h.calls.length;
  const restored = await act('qa-admin', 'restore_lesson');
  assert.equal(restored.status, 200, JSON.stringify(restored));
  assert.equal(restored.body.reactivatedOccurrence.occurrence_id, extraId);
  assert.equal(restored.body.reactivatedOccurrence.zoom_soft_cancelled, false);
  const afterRestore = await lesson();
  assert.equal(afterRestore.status, 'ACTIVE');
  assert.equal(afterRestore.id, extraId);
  assert.equal(afterRestore.reason, original.reason);
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA'")).count), 1);
  assert.deepEqual(await snapshot(), before);
  assert.equal(writes(h).length, providerWrites);
  assert.ok(h.calls.slice(callsBeforeRestore).every(call => call.method === 'GET'));
  assert.deepEqual(calendar.syncs, [[extraId, 'restore_lesson']]);

  const repeat = await act('qa-admin', 'restore_lesson');
  assert.equal(repeat.status, 200);
  assert.equal(repeat.body.unchanged, true);
  assert.equal(writes(h).length, providerWrites);
});

for (const postgres of [false, true]) test(`concurrent Extra Cancel and Restore transition exactly once (${postgres ? 'PostgreSQL' : 'SQLite'})`, async t => {
  const { h, act, extraId, lesson } = await publishedExtra(t, postgres);
  // The Zoom series lock may turn a loser away with a retryable 409; it must never write twice or leave the lock held.
  const settled = results => {
    for (const result of results) assert.ok(result.status === 200 || (result.status === 409 && /^ZOOM_EXTRA_(CANCEL|RESTORE)_BLOCKED$/.test(result.body.code)), JSON.stringify(result));
    assert.ok(results.some(result => result.status === 200), JSON.stringify(results));
  };
  settled(await Promise.all([act('qa-admin', 'cancel_lesson'), act('qa-admin', 'cancel_lesson'), act('qa-admin', 'cancel_lesson')]));
  assert.equal((await lesson()).status, 'CANCELLED');
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM audit_logs WHERE action='LESSON_CANCELLED' AND entity_id=?", [extraId])).count), 1);
  settled(await Promise.all([act('qa-admin', 'restore_lesson'), act('qa-admin', 'restore_lesson'), act('qa-admin', 'restore_lesson')]));
  assert.equal((await lesson()).status, 'ACTIVE');
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM audit_logs WHERE action='LESSON_RESTORED' AND entity_id=?", [extraId])).count), 1);
  assert.equal(writes(h).length, 1);
  assert.equal((await read(h, 'SELECT metadata FROM audit_logs WHERE id=?', [seriesLock])).metadata, JSON.stringify({ owner: null }));
});

test('Restore fails closed on provider, mapping, booking and receipt drift and leaves the Extra CANCELLED', async t => {
  const x = await publishedExtra(t);
  const { h, meeting, act, lesson, body, extraId } = x;
  assert.equal((await act('qa-admin', 'cancel_lesson')).status, 200);
  const expectBlocked = async (label, status = 409) => {
    const result = await act('qa-admin', 'restore_lesson');
    assert.equal(result.status, status, `${label}: ${JSON.stringify(result)}`);
    assert.match(result.body.code, /^ZOOM_EXTRA_RESTORE_/, label);
    assert.equal((await lesson()).status, 'CANCELLED', label);
    assert.equal(writes(h).length, 1, label);
  };

  const moved = meeting.occurrences[0].start_time;
  meeting.occurrences[0].start_time = `${x.h.deps.addDays(x.h.date, 3)}T15:00:00+08:00`;
  await expectBlocked('schedule drift');
  meeting.occurrences[0].start_time = moved;

  const occurrence = meeting.occurrences.shift();
  await expectBlocked('occurrence deleted at provider');
  meeting.occurrences.unshift(occurrence);

  const hostId = meeting.host_id;
  meeting.host_id = 'another-host';
  await expectBlocked('host drift');
  meeting.host_id = hostId;

  const key = 'ZOOM_ACCOUNT_1:5151';
  h.meetings.delete(key);
  await expectBlocked('meeting missing', 502);
  h.meetings.set(key, meeting);

  await h.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='9999' WHERE class_id=?", [classId]);
  await expectBlocked('mapping drift');
  await h.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='5151' WHERE class_id=?", [classId]);

  await h.exec("UPDATE zoom_booking_requests SET provider_account_key='ZOOM_ACCOUNT_2' WHERE id=?", [body.bookingId]);
  await expectBlocked('account drift');
  await h.exec("UPDATE zoom_booking_requests SET provider_account_key='ZOOM_ACCOUNT_1' WHERE id=?", [body.bookingId]);

  await h.exec("UPDATE audit_logs SET metadata=? WHERE id=?", ['{}', `zoom-extra-move:${body.bookingId}`]);
  await expectBlocked('receipt missing');
  const restoredMeta = JSON.stringify({ phase: 'PUBLISHED' });
  assert.ok(restoredMeta);

  // every drift above is recoverable: nothing was rewritten and no lesson row changed identity
  assert.equal((await lesson()).id, extraId);
});

test('Restore succeeds again once provider drift is repaired, and a past occurrence is never restored', async t => {
  const { h, meeting, act, lesson, extraId, clock } = await publishedExtra(t);
  assert.equal((await act('qa-admin', 'cancel_lesson')).status, 200);
  const moved = meeting.occurrences[0].start_time;
  meeting.occurrences[0].start_time = `${h.deps.addDays(h.date, 5)}T15:00:00+08:00`;
  assert.equal((await act('qa-admin', 'restore_lesson')).status, 409);
  meeting.occurrences[0].start_time = moved;
  assert.equal((await act('qa-admin', 'restore_lesson')).status, 200);
  assert.equal((await lesson()).id, extraId);
  assert.equal((await act('qa-admin', 'cancel_lesson')).status, 200);
  clock.ended = true;
  const ended = await act('qa-admin', 'restore_lesson');
  assert.equal(ended.status, 409);
  assert.equal(ended.body.code, 'LESSON_ALREADY_ENDED');
  assert.equal((await lesson()).status, 'CANCELLED');
});

test('Extra Cancel and Restore enforce permissions, ended lessons and Attendance protection', async t => {
  const { h, act, lesson, extraId, clock } = await publishedExtra(t);
  const denied = await act('qa-outsider', 'cancel_lesson');
  assert.ok([401, 403, 404].includes(denied.status), JSON.stringify(denied));
  assert.equal((await lesson()).status, 'ACTIVE');

  for (const status of ['OPEN', 'CLOSED']) {
    await h.exec(`INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at)
      VALUES('extra-session',?,'qa-ngck',?,?,'extra-hash','extra-code','2099-01-01T00:00:00Z')`, [classId, extraId, status]);
    const blocked = await act('qa-admin', 'cancel_lesson');
    assert.equal(blocked.status, 409, `${status}: ${JSON.stringify(blocked)}`);
    assert.equal((await lesson()).status, 'ACTIVE');
    await h.exec('UPDATE lesson_instances SET status=? WHERE id=?', ['CANCELLED', extraId]);
    const noRestore = await act('qa-admin', 'restore_lesson');
    assert.equal(noRestore.status, 409, `${status}: ${JSON.stringify(noRestore)}`);
    assert.equal((await lesson()).status, 'CANCELLED');
    await h.exec('UPDATE lesson_instances SET status=? WHERE id=?', ['ACTIVE', extraId]);
    await h.exec("DELETE FROM attendance_sessions WHERE id='extra-session'");
  }

  clock.ended = true;
  const ended = await act('qa-admin', 'cancel_lesson');
  assert.equal(ended.body.code, 'LESSON_ALREADY_ENDED');
  assert.equal((await lesson()).status, 'ACTIVE');
  assert.equal(writes(h).length, 1);
});

test('Cancel is refused when the Extra identity cannot be proven, and legacy one-off Extras are not routed here', async t => {
  const { h, act, lesson, body } = await publishedExtra(t);
  await h.exec("UPDATE zoom_booking_requests SET provider_meeting_id='9999' WHERE id=?", [body.bookingId]);
  const blocked = await act('qa-admin', 'cancel_lesson');
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'ZOOM_EXTRA_CANCEL_BLOCKED');
  assert.equal((await lesson()).status, 'ACTIVE');
  assert.equal(writes(h).length, 1);
  await h.exec("UPDATE zoom_booking_requests SET provider_meeting_id='5151',provider_meeting_kind='ONE_OFF' WHERE id=?", [body.bookingId]);
  const legacy = await act('qa-admin', 'restore_lesson');
  assert.equal(legacy.body.code, 'MANUAL_ZOOM_BOOKING_REQUIRED');
});

test('Extra Cancel and Restore never change the QR credential, and a cancelled Extra cannot check in', async t => {
  const x = await publishedExtra(t);
  const { h, act, lesson, extraId, body, calendar } = x;
  const { getDb, malaysiaLessonWindow, randomToken, sha256 } = h.deps;
  const qrWindow = compile(strip(await readFile(new URL('../lib/lesson-qr-window.ts', import.meta.url), 'utf8')), { __qrLinked: true, malaysiaLessonWindow }, 'return qrWindow;');
  const inside = row => qrWindow(row, Date.parse(`${body.lessonDate}T15:30:00+08:00`));
  const qr = compile(strip(await readFile(new URL('../lib/lesson-qr.ts', import.meta.url), 'utf8')), { __qrLinked: true, getDb, randomToken, sha256, qrWindow: inside }, 'return {issueLessonQr,findQrLesson};');
  const issued = await qr.issueLessonQr({ role: 'MAIN_ADMIN', teacherId: null }, extraId);
  const credential = () => read(h, 'SELECT * FROM lesson_qr_credentials WHERE lesson_instance_id=?', [extraId]);
  const lessonQr = async () => (({ qr_revision, qr_token_hash }) => ({ qr_revision, qr_token_hash }))(await lesson());
  const before = { credential: await credential(), lessonQr: await lessonQr() };
  assert.ok(before.credential);

  assert.equal((await act('qa-admin', 'cancel_lesson')).status, 200);
  assert.deepEqual({ credential: await credential(), lessonQr: await lessonQr() }, before);
  assert.equal(await qr.findQrLesson(extraId), null);
  assert.equal(await read(h, 'SELECT COUNT(*) count FROM attendance_sessions WHERE lesson_instance_id=?', [extraId]).then(row => Number(row.count)), 0);

  assert.equal((await act('qa-admin', 'restore_lesson')).status, 200);
  assert.deepEqual({ credential: await credential(), lessonQr: await lessonQr() }, before);
  const reissued = await qr.issueLessonQr({ role: 'MAIN_ADMIN', teacherId: null }, extraId);
  assert.equal(reissued.access_code, issued.access_code);
  assert.deepEqual(await credential(), before.credential);
  assert.equal(await read(h, 'SELECT COUNT(*) count FROM attendance_sessions WHERE lesson_instance_id=?', [extraId]).then(row => Number(row.count)), 0);
  assert.deepEqual(calendar.syncs.map(([, op]) => op), ['restore_lesson']);
});

test('Extra Calendar cleanup is scoped to the exact lesson, retryable, and respects the saved preference', async t => {
  const x = await publishedExtra(t);
  const { h, act, extraId, calendar, lesson } = x;
  calendar.cleanup = { status: 'FAILED', errorCode: 'GOOGLE_SCOPE_REQUIRED' };
  const failed = await act('qa-admin', 'cancel_lesson');
  assert.equal(failed.status, 200);
  assert.equal(failed.body.calendarCleanupStatus, 'FAILED');
  assert.equal(failed.body.calendarReconnectRequired, true);
  assert.match(failed.body.calendarCleanupWarning, /could not be removed/);
  assert.equal((await lesson()).status, 'CANCELLED');
  const retry = await act('qa-admin', 'cancel_lesson');
  assert.equal(retry.status, 502);
  assert.equal(retry.body.calendarCleanupStatus, 'FAILED');
  calendar.cleanup = { status: 'SUCCESS' };
  const ok = await act('qa-admin', 'cancel_lesson');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.calendarCleanupStatus, 'SUCCESS');
  assert.ok(calendar.cleanups.every(([id]) => id === extraId));

  // saved preference off: Restore re-syncs nothing
  await h.exec('UPDATE lesson_instances SET calendar_sync_enabled=0 WHERE id=?', [extraId]);
  const restored = await act('qa-admin', 'restore_lesson');
  assert.equal(restored.body.calendarSync, 'SKIPPED');
  assert.deepEqual(calendar.syncs, []);
  assert.equal(writes(h).length, 1);
});

test('Regular and Replacement lessons are not routed through the Extra handlers', async t => {
  const { h, act } = await publishedExtra(t);
  const regular = await act('qa-admin', 'restore_lesson', { occurrenceId: sourceId });
  assert.notEqual(regular.body.code, 'ZOOM_EXTRA_RESTORE_BLOCKED');
  assert.ok(!/ZOOM_EXTRA/.test(JSON.stringify(regular.body)));
  assert.equal(writes(h).length, 1);
});

const lockOwner = async h => JSON.parse((await read(h, 'SELECT metadata FROM audit_logs WHERE id=?', [seriesLock])).metadata).owner;

test('Extra Cancel and Restore share the Zoom series lock with other lifecycle operations and always release it', async t => {
  const { h, act, lesson, extraId } = await publishedExtra(t);
  assert.equal(await lockOwner(h), null);
  await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?', [JSON.stringify({ owner: 'another-lifecycle-operation' }), seriesLock]);
  const busyCancel = await act('qa-admin', 'cancel_lesson');
  assert.equal(busyCancel.status, 409, JSON.stringify(busyCancel));
  assert.equal(busyCancel.body.code, 'ZOOM_EXTRA_CANCEL_BLOCKED');
  assert.equal((await lesson()).status, 'ACTIVE');
  assert.equal(await lockOwner(h), 'another-lifecycle-operation', 'a lock this operation did not take is never released');

  await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?', [JSON.stringify({ owner: null }), seriesLock]);
  assert.equal((await act('qa-admin', 'cancel_lesson')).status, 200);
  assert.equal(await lockOwner(h), null);

  await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?', [JSON.stringify({ owner: 'another-lifecycle-operation' }), seriesLock]);
  const busyRestore = await act('qa-admin', 'restore_lesson');
  assert.equal(busyRestore.status, 409, JSON.stringify(busyRestore));
  assert.equal(busyRestore.body.code, 'ZOOM_EXTRA_RESTORE_BLOCKED');
  assert.equal((await lesson()).status, 'CANCELLED');
  await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?', [JSON.stringify({ owner: null }), seriesLock]);
  assert.equal((await act('qa-admin', 'restore_lesson')).status, 200);
  assert.equal(await lockOwner(h), null);
  assert.equal((await lesson()).id, extraId);
  assert.equal(writes(h).length, 1);
});

test('Extra Cancel verifies the exact provider occurrence read-only and fails closed, releasing the lock', async t => {
  const x = await publishedExtra(t);
  const { h, meeting, act, lesson } = x;
  const refused = async (label, status, code) => {
    const result = await act('qa-admin', 'cancel_lesson');
    assert.equal(result.status, status, `${label}: ${JSON.stringify(result)}`);
    assert.equal(result.body.code, code, label);
    assert.equal((await lesson()).status, 'ACTIVE', label);
    assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM audit_logs WHERE action='LESSON_CANCELLED'")).count), 0, label);
    assert.equal(writes(h).length, 1, label);
    assert.equal(await lockOwner(h), null, label);
  };
  const before = h.calls.length;
  const moved = meeting.occurrences[0].start_time;
  meeting.occurrences[0].start_time = `${h.deps.addDays(h.date, 3)}T15:00:00+08:00`;
  await refused('schedule drift', 409, 'ZOOM_EXTRA_CANCEL_BLOCKED');
  meeting.occurrences[0].start_time = moved;
  const occurrence = meeting.occurrences.shift();
  await refused('occurrence deleted at provider', 409, 'ZOOM_EXTRA_CANCEL_BLOCKED');
  meeting.occurrences.unshift(occurrence);
  const hostId = meeting.host_id;
  meeting.host_id = 'another-host';
  await refused('host drift', 409, 'ZOOM_EXTRA_CANCEL_BLOCKED');
  meeting.host_id = hostId;
  h.meetings.delete('ZOOM_ACCOUNT_1:5151');
  await refused('meeting unreachable', 502, 'ZOOM_EXTRA_CANCEL_UNVERIFIED');
  h.meetings.set('ZOOM_ACCOUNT_1:5151', meeting);
  assert.ok(h.calls.slice(before).length > 0 && h.calls.slice(before).every(call => call.method === 'GET'));
  assert.equal((await act('qa-admin', 'cancel_lesson')).status, 200);
});

test('Restore is refused while the released time is booked on the same Zoom account', async t => {
  const { h, act, lesson, body } = await publishedExtra(t);
  assert.equal((await act('qa-admin', 'cancel_lesson')).status, 200);
  await h.exec(`INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,provider_status,provider_account_key,lesson_date,start_time,end_time)
    VALUES('busy-booking',?,'qa-ngck','EXTRA','BOOKED','BOOKED','ZOOM_ACCOUNT_1',?,'15:30','16:00')`, [classId, body.lessonDate]);
  const blocked = await act('qa-admin', 'restore_lesson');
  assert.equal(blocked.status, 409, JSON.stringify(blocked));
  assert.equal(blocked.body.code, 'ZOOM_EXTRA_RESTORE_BLOCKED');
  assert.match(blocked.body.error, /already booked|now booked/i);
  assert.equal((await lesson()).status, 'CANCELLED');
  assert.equal(await lockOwner(h), null);
  await h.exec("DELETE FROM zoom_booking_requests WHERE id='busy-booking'");
  assert.equal((await act('qa-admin', 'restore_lesson')).status, 200);
  assert.equal(writes(h).length, 1);
});

for (const action of ['cancel_lesson', 'restore_lesson']) test(`Extra ${action} rechecks Teacher permission and frozen state at commit, so a change after verification writes nothing`, async t => {
  const cancel = action === 'cancel_lesson';
  const drifts = {
    'Teacher assignment revoked': () => h.exec("DELETE FROM class_teachers WHERE class_id='qa-fixed' AND teacher_id='qa-ngck'"),
    'booking identity changed': () => h.exec("UPDATE zoom_booking_requests SET provider_meeting_id='9999' WHERE id=?", [body.bookingId]),
    'Attendance started': () => h.exec(`INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at)
      VALUES('late-session',?,'qa-ngck',?,'OPEN','late-hash','late-code','2099-01-01T00:00:00Z')`, [classId, extraId]),
  };
  const { h, act, lesson, body, extraId } = await publishedExtra(t);
  if (!cancel) assert.equal((await act('qa-admin', 'cancel_lesson')).status, 200);
  const expected = cancel ? 'ACTIVE' : 'CANCELLED';
  const audit = cancel ? 'LESSON_CANCELLED' : 'LESSON_RESTORED';
  const baseline = Number((await read(h, 'SELECT COUNT(*) count FROM audit_logs WHERE action=?', [audit])).count);
  for (const [label, drift] of Object.entries(drifts)) {
    const revert = {
      'Teacher assignment revoked': () => h.exec("INSERT INTO class_teachers(class_id,teacher_id) VALUES('qa-fixed','qa-ngck')"),
      'booking identity changed': () => h.exec("UPDATE zoom_booking_requests SET provider_meeting_id='5151' WHERE id=?", [body.bookingId]),
      'Attendance started': () => h.exec("DELETE FROM attendance_sessions WHERE id='late-session'"),
    }[label];
    let armed = true;
    h.hook(async call => { if (armed && call.method === 'GET' && call.path === '/v2/meetings/5151') { armed = false; await drift(); } });
    const result = await act(label === 'Teacher assignment revoked' ? 'ngck' : 'qa-admin', action);
    h.hook(null);
    assert.equal(result.status, 409, `${label}: ${JSON.stringify(result)}`);
    assert.equal((await lesson()).status, expected, label);
    assert.equal(Number((await read(h, 'SELECT COUNT(*) count FROM audit_logs WHERE action=?', [audit])).count), baseline, label);
    assert.equal(await lockOwner(h), null, label);
    assert.equal(writes(h).length, 1, label);
    await revert();
  }
  assert.equal((await act('qa-admin', action)).status, 200);
});

for (const postgres of [false, true]) test(`an Extra borrows the next Regular and handles Cancel and Restore (${postgres ? 'PostgreSQL' : 'SQLite'})`, async t => {
  const {h, meeting, submit, approve, body, process} = await setup(t, postgres);
  const future = h.deps.addDays(h.date, 7);
  await h.exec('UPDATE lesson_instances SET lesson_date=? WHERE id=?', [future, sourceId]);
  meeting.occurrences[0].start_time = `${future}T09:00:00+08:00`;
  const source = await read(h, 'SELECT * FROM lesson_instances WHERE id=?', [sourceId]);
  assert.equal((await submit()).status, 201);
  const approved = await approve();
  assert.equal(approved.body.providerMeetingId, '5151', JSON.stringify(approved));
  assert.equal(writes(h).length, 1);
  const board = await h.call('qa-admin', 'zoom-schedule');
  // A routine loan is handled automatically and is not listed on the Main Admin screen.
  assert.deepEqual(board.body.extraLoans, []);
  assert.equal((await h.call('ngck', 'zoom-schedule')).body.extraLoans, undefined);
  const extraId = approved.body.lessonId;
  assert.ok(extraId);
  const appSource = strip(await appRouteSource());
  const route = compile(appSource, {
    ...h.routeDeps,
    deleteOwnedFutureGoogleEvent: async () => ({ status: 'SUCCESS' }),
    syncLessonToGoogle: async () => ({ status: 'SUCCESS' }),
  }, 'return {POST};');
  const act = async action => {
    const response = await route.POST(h.request('qa-admin', '/api/app', { action, classId, occurrenceId: extraId, lessonDate: body.lessonDate }));
    return { status: response.status, body: await response.json() };
  };

  const cancelled = await act('cancel_lesson');
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
  await h.drain(); // Cancel queues the return without waiting for the next scheduled tick.
  const receipt = JSON.parse((await read(h, 'SELECT metadata FROM audit_logs WHERE id=?', ['zoom-extra-move:' + body.bookingId])).metadata);
  assert.equal(receipt.loan.status, 'RETURNED_EARLY');
  assert.deepEqual(writes(h).map(w => w.method), ['PATCH', 'PATCH']);
  await process(); // The normal scheduled retry is now a no-op.
  assert.equal(writes(h).length, 2);
  assert.equal(Date.parse(meeting.occurrences[0].start_time), Date.parse(`${future}T09:00:00+08:00`));
  assert.deepEqual(await read(h, 'SELECT * FROM lesson_instances WHERE id=?', [sourceId]), source);

  const restored = await act('restore_lesson');
  assert.equal(restored.status, 200, JSON.stringify(restored));
  await process();
  const fresh = JSON.parse((await read(h, 'SELECT metadata FROM audit_logs WHERE id=?', ['zoom-extra-move:' + body.bookingId])).metadata);
  assert.equal(fresh.loan.status, 'ON_LOAN');
  assert.equal(fresh.lessonId, extraId);
  assert.equal(writes(h).length, 3);
});
