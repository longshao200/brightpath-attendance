import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from './support/route-runtime.mjs';
import { strip } from './support/cross-account-runtime.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';

const between = (source, start, end) => strip(source.slice(source.indexOf(start), source.indexOf(end)));
const route = readFileSync('app/api/zoom-schedule/route.ts', 'utf8');
const component = readFileSync('components/zoom-schedule.tsx', 'utf8');

/** Counts database connections (one per single statement or batch) and how many are open at once. */
function connections(h) {
  const seen = { total: 0, peak: 0 };
  let depth = 0, live = 0;
  const prepare = h.db.prepare.bind(h.db), batch = h.db.batch.bind(h.db);
  const connect = async run => {
    seen.total++; seen.peak = Math.max(seen.peak, ++live);
    try { await new Promise(resolve => setImmediate(resolve)); return await run(); } finally { live--; }
  };
  h.db.prepare = sql => {
    const statement = prepare(sql);
    for (const method of ['first', 'all', 'run']) {
      const run = statement[method].bind(statement);
      statement[method] = (...args) => depth ? run(...args) : connect(() => run(...args));
    }
    return statement;
  };
  h.db.batch = statements => connect(async () => { depth++; try { return await batch(statements); } finally { depth--; } });
  return { seen, reset() { seen.total = seen.peak = 0; } };
}

test('Extra approval answers before Zoom, the meeting follows, and Replacement Cancel stays within its connection budget', async t => {
  const h = await zoomRepairFixture(t), database = connections(h);
  const replacement = crypto.randomUUID(), extra = crypto.randomUUID(), lessonDate = h.deps.addDays(h.date, 1);
  const shared = { action: 'submit', classId: 'qa-fixed', teacherId: 'qa-ngck', classSlotId: 'qa-fixed-slot', calendarSyncEnabled: false };
  assert.equal((await h.call('ngck', 'zoom-schedule', { ...shared, bookingId: replacement, type: 'REPLACEMENT', lessonDate, startTime: '14:00', endTime: '15:00', originalLessonId: 'qa-zoom-source', originalProviderAccountKey: 'ZOOM_ACCOUNT_1', originalMeetingId: '5151', providerAccountKey: 'ZOOM_ACCOUNT_1' })).status, 201);
  const moved = await h.call('qa-admin', 'zoom-schedule', { action: 'approve', bookingId: replacement, providerAccountKey: 'ZOOM_ACCOUNT_1' });
  assert.equal(moved.status, 200, JSON.stringify(moved));
  await h.drain();
  database.reset();
  const cancelled = await h.call('ngck', 'app', { action: 'cancel_lesson', classId: 'qa-fixed', occurrenceId: moved.body.lessonId, lessonDate });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
  assert.ok(database.seen.total <= 47, `connections: ${database.seen.total}`);
  // A Worker request may hold six connections at once.
  assert.ok(database.seen.peak <= 6, `open at once: ${database.seen.peak}`);
  await h.drain();

  assert.equal((await h.call('ngck', 'zoom-schedule', { ...shared, bookingId: extra, type: 'EXTRA', lessonDate: h.deps.addDays(h.date, -1), startTime: '16:00', endTime: '17:00' })).status, 201);
  await h.drain();
  h.calls.length = 0; database.reset();
  const approved = await h.call('qa-admin', 'zoom-schedule', { action: 'approve', bookingId: extra });
  assert.equal(approved.status, 200, JSON.stringify(approved));
  assert.deepEqual(h.calls, [], 'the response did not wait for Zoom');
  assert.equal(approved.body.attachingMeeting, true);
  assert.equal(approved.body.awaitingOccurrence, true);
  assert.ok(approved.body.lessonId, 'the lesson is saved before the response');
  assert.ok(database.seen.total <= 12, `connections: ${database.seen.total}`);
  await h.drain();
  assert.ok(database.seen.peak <= 6, `open at once: ${database.seen.peak}`);
  const saved = await h.call('qa-admin', 'zoom-schedule', { action: 'booking_status', bookingId: extra });
  assert.equal(saved.body.awaitingOccurrence, false);
  assert.equal(saved.body.providerMeetingId, '5151');
  assert.equal(saved.body.lessonId, approved.body.lessonId);
  assert.equal(h.calls.filter(call => call.method === 'PATCH').length, 1);
});

function later(process, now = () => {}) {
  const emails = [];
  const run = compile(between(route, 'const EXTRA_EMAIL_WAIT_MS', 'async function finishExtraBooking('), {
    processExtraZoomBooking: process, waitUntil() {}, syncLessonToGoogle: async () => ({}),
    deferApprovalEmail: (_db, id, joinUrl) => emails.push([id, joinUrl]),
    setTimeout: fn => { now(fn); return 1; }, clearTimeout() {}, console: { info() {}, warn() {} },
  }, 'return attachExtraMeetingLater;');
  return { run, emails };
}
const attached = { lessonId: 'lesson', bookingId: 'booking', joinUrl: 'https://zoom.us/j/5151' };

test('the approval email carries the link when Zoom is quick, and is sent without it when Zoom fails or is slow', async () => {
  const quick = later(async () => attached);
  await quick.run({}, 'booking');
  assert.deepEqual(quick.emails, [['booking', attached.joinUrl]]);

  const failed = later(async () => { throw new Error('Zoom refused'); });
  await failed.run({}, 'booking');
  assert.deepEqual(failed.emails, [['booking', undefined]]);

  let finish;
  const slow = later(() => new Promise(resolve => { finish = resolve; }), fire => queueMicrotask(fire));
  const running = slow.run({}, 'booking');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(slow.emails, [['booking', undefined]], 'the Teacher is told without waiting for Zoom');
  finish(attached);
  await running;
  // The second call is the existing "meeting ready" notice.
  assert.deepEqual(slow.emails, [['booking', undefined], ['booking', attached.joinUrl]]);
});

async function follow(answers) {
  const actions = [], reports = [];
  const run = compile(between(component, 'async function followExtraMeeting(', 'const SCHEDULE_LOAD_LIMIT_MS'), {
    request: async (_url, init) => { actions.push(JSON.parse(init.body).action); const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer; },
  }, 'return followExtraMeeting;');
  await run('booking', (...report) => reports.push(report), async () => {});
  return { actions, reports };
}

test('the admin page reports the meeting, or asks once what blocks it, and stays quiet when the request is gone', async () => {
  const waiting = { ok: true, awaitingOccurrence: true };
  assert.deepEqual(await follow([waiting, { ok: true, awaitingOccurrence: false }]),
    { actions: ['booking_status', 'booking_status'], reports: [['The Zoom meeting for the Extra is ready.', true]] });
  assert.deepEqual(await follow([waiting, waiting, { ...waiting, providerWarning: 'No future Regular can be lent.' }]),
    { actions: ['booking_status', 'booking_status', 'approve'], reports: [['No future Regular can be lent.', false]] });
  assert.deepEqual(await follow([{ ok: false, status: 'UNCONFIRMED' }]), { actions: ['booking_status'], reports: [] });
  assert.deepEqual(await follow([new Error('offline')]), { actions: ['booking_status'], reports: [] });
});

test('the staging Worker runs beside its Singapore database', () => {
  const staging = JSON.parse(readFileSync('wrangler.staging.jsonc', 'utf8'));
  assert.deepEqual(staging.placement, { region: 'aws:ap-southeast-1' });
});

for (const postgres of [false, true]) test(`the every-minute processor meeting the background run moves the lesson once and leaves no lock (${postgres ? 'Postgres' : 'SQLite'})`, async t => {
  const h = await zoomRepairFixture(t, postgres), bookingId = crypto.randomUUID();
  assert.equal((await h.call('ngck', 'zoom-schedule', { action: 'submit', bookingId, classId: 'qa-fixed', teacherId: 'qa-ngck', type: 'EXTRA', lessonDate: h.deps.addDays(h.date, -1), startTime: '16:00', endTime: '17:00', classSlotId: 'qa-fixed-slot', calendarSyncEnabled: false })).status, 201);
  await h.drain();
  assert.equal((await h.call('qa-admin', 'zoom-schedule', { action: 'approve', bookingId })).status, 200);
  await Promise.all([h.extra.processApprovedZoomExtras(h.db, async () => {}), h.extra.processApprovedZoomExtras(h.db, async () => {})]);
  await h.drain();
  const row = async (sql, values) => (await h.exec(sql, values)).results[0];
  assert.equal((await row('SELECT provider_status FROM zoom_booking_requests WHERE id=?', [bookingId])).provider_status, 'BOOKED');
  assert.deepEqual(JSON.parse((await row("SELECT metadata FROM audit_logs WHERE id='zoom-v3-lock:ZOOM_ACCOUNT_1:5151'", [])).metadata), { owner: null });
  assert.equal(h.calls.filter(call => call.method === 'PATCH').length, 1);
});
