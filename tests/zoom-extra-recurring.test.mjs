import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { strip } from './support/cross-account-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';

const classId = 'qa-fixed';
const sourceId = 'qa-zoom-source';
const writes = h => h.calls.filter(call => ['PATCH', 'POST', 'DELETE'].includes(call.method));
const read = async (h, sql, values = []) => (await h.exec(sql, values)).results[0];

async function setup(t, postgres = false) {
  const h = await zoomRepairFixture(t, postgres, true);
  const meeting = h.meetings.get('ZOOM_ACCOUNT_1:5151');
  const historical = h.deps.addDays(h.today, -7);
  await h.exec('UPDATE lesson_instances SET lesson_date=? WHERE id=?', [historical, sourceId]);
  meeting.occurrences[0].start_time = `${historical}T09:00:00+08:00`;
  meeting.occurrences.push({ occurrence_id: 'sibling', start_time: `${h.date}T09:00:00+08:00`, duration: 60, status: 'available' });
  const body = {
    action: 'submit', bookingId: crypto.randomUUID(), classId, classSlotId: 'qa-fixed-slot',
    type: 'EXTRA', teacherId: 'qa-ngck', lessonDate: h.deps.addDays(h.date, 1),
    startTime: '15:00', endTime: '16:30', notes: 'Extra lesson', calendarSyncEnabled: true,
  };
  const submit = overrides => h.call('ngck', 'zoom-schedule', { ...body, ...overrides });
  const approve = (id = body.bookingId) => h.call('qa-admin', 'zoom-schedule', { action: 'approve', bookingId: id });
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

  const attendanceApi = compile(strip(await readFile(new URL('../app/api/app/route.ts', import.meta.url), 'utf8')),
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
    processApprovedZoomExtras: h.extra.processApprovedZoomExtras,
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
  assert.match(approved.body.providerWarning, /unverified/);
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
  assert.equal(writes(h).length, 1);
  assert.equal(Number((await read(h, "SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA'")).count), 1);
});

test('ambiguous Weekly Slot is refused, and cancelling a recurring Extra never deletes the parent', async t => {
  const { h, meeting, submit, approve, process, body } = await setup(t);
  assert.equal((await submit({ classSlotId: '' })).status, 409);
  assert.deepEqual(writes(h), []);
  await closedSource(h);
  assert.equal((await submit()).status, 201);
  meeting.occurrences.push({ ...meeting.occurrences[0], occurrence_id: 'ambiguous' });
  const waiting = await approve();
  assert.match(waiting.body.providerWarning, /missing or ambiguous/);
  assert.deepEqual(writes(h), []);
  meeting.occurrences.pop();
  let published;
  await process(async result => { published = result; });
  const cancelled = await h.call('qa-admin', 'app', {
    action: 'cancel_lesson', classId, occurrenceId: published.lessonId, lessonDate: body.lessonDate,
  });
  assert.equal(cancelled.body.code, 'ZOOM_EXTRA_CANCEL_UNSUPPORTED', JSON.stringify(cancelled));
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
