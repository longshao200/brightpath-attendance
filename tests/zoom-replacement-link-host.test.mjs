import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';

// A Replacement of a non-Zoom lesson gets its own one-off Zoom meeting. Its host is read from the record written when
// that meeting was created, the only record that holds it for every such booking.
const SLOT = ['15:00', '16:00'];
async function booked(t, account, postgres = false) {
  const h = await zoomRepairFixture(t, postgres);
  const lessonDate = h.deps.addDays(h.date, 1);
  const result = await h.call('qa-admin', 'zoom-schedule', {action:'submit',bookingId:crypto.randomUUID(),classId:'qa-team',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate,startTime:SLOT[0],endTime:SLOT[1],providerAccountKey:account,originalLessonId:'qa-team-occ',calendarSyncEnabled:false});
  assert.equal(result.status, 201, JSON.stringify(result));
  assert.equal(result.body.status, 'BOOKED');
  const {id, lessonId, providerMeetingId} = result.body;
  const receipt = async prefix => JSON.parse((await h.exec('SELECT metadata FROM audit_logs WHERE id=?', [`${prefix}:${id}`])).results[0].metadata);
  const edit = async change => { const key = `zoom-replacement-provider:${id}`; await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?', [JSON.stringify(change(await receipt('zoom-replacement-provider'))), key]); };
  const logs = [];
  for (const level of ['warn', 'error']) t.mock.method(console, level, (...args) => logs.push(args));
  h.calls.length = 0;
  const link = (actor = 'qa-admin') => h.call(actor, 'zoom-schedule', {action:'meeting_link',classId:'qa-team',classSlotId:'qa-team-slot',occurrenceId:lessonId,bookingId:id,type:'REPLACEMENT',lessonDate});
  const writes = () => h.calls.filter(call => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(call.method) && call.path !== '/oauth/token');
  return {h, id, lessonId, lessonDate, account, meetingId: String(providerMeetingId), receipt, edit, logs, link, writes};
}

for (const postgres of [false, true]) for (const account of ['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4'])
  test(`${postgres ? 'PostgreSQL' : 'SQLite'} ${account}: the link of a non-Zoom lesson's Zoom Replacement opens`, async t => {
    const f = await booked(t, account, postgres);
    assert.equal((await f.receipt('zoom-replacement-provider')).hostId, 'qa-host');
    assert.equal('hostId' in await f.receipt('zoom-replacement-booking'), false, 'same record as the bookings already on staging');
    for (const actor of ['qa-admin', 'ngck']) {
      const link = await f.link(actor);
      assert.equal(link.status, 200, JSON.stringify(link));
      assert.deepEqual(link.body, {meetingUrl: `https://zoom.us/j/${f.meetingId}`, status: 'AVAILABLE'});
    }
    assert.deepEqual(f.writes(), [], 'opening a link only reads Zoom');
    assert.equal(f.logs.length, 0);
  });

test('the link is refused when Zoom shows another host', async t => {
  const f = await booked(t, 'ZOOM_ACCOUNT_3');
  f.h.meetings.get(`ZOOM_ACCOUNT_3:${f.meetingId}`).host_id = 'other-host';
  const link = await f.link();
  assert.deepEqual(link.body, {meetingUrl: null, status: 'UNAVAILABLE'});
  assert.deepEqual(f.logs, [['zoom_meeting_link_refused', {type:'REPLACEMENT',classId:'qa-team',occurrenceId:f.lessonId,providerAccountKey:'ZOOM_ACCOUNT_3',reason:'meeting_or_host_changed'}]]);
});

for (const [name, change] of [
  ['no host', row => ({...row, hostId: undefined})],
  ['another account', row => ({...row, providerAccountKey: 'ZOOM_ACCOUNT_4'})],
  ['another meeting', row => ({...row, meetingId: '999'})],
  ['an unfinished creation', row => ({...row, phase: 'CREATED'})],
]) test(`the link is refused when the creation record has ${name}, and the log says why without private details`, async t => {
  const f = await booked(t, 'ZOOM_ACCOUNT_3');
  await f.edit(change);
  const link = await f.link();
  assert.equal(link.status, 502, JSON.stringify(link));
  assert.equal(link.body.meetingUrl, undefined);
  assert.deepEqual(f.logs, [['zoom_meeting_link_failed', {type:'REPLACEMENT',classId:'qa-team',occurrenceId:f.lessonId,providerAccountKey:'ZOOM_ACCOUNT_3',reason:'saved_host_missing'}]]);
  assert.doesNotMatch(JSON.stringify(f.logs), /zoom\.us|qa-host|pwd|passcode/);
});

test('a Zoom failure is logged with its status', async t => {
  const f = await booked(t, 'ZOOM_ACCOUNT_3');
  f.h.fail(({method, path}) => method === 'GET' && path.startsWith('/v2/meetings/') ? Response.json({code: 300, message: 'QA down'}, {status: 503}) : null);
  const link = await f.link();
  assert.equal(link.status, 502, JSON.stringify(link));
  const entry = f.logs.find(([event]) => event === 'zoom_meeting_link_failed');
  assert.equal(entry[1].reason, 'zoom_api');
  assert.equal(entry[1].providerStatus, 503);
});

test('removing the Replacement still gives the original lesson back', async t => {
  const f = await booked(t, 'ZOOM_ACCOUNT_3');
  const removed = await f.h.call('qa-admin', 'app', {action:'cancel_lesson',classId:'qa-team',occurrenceId:f.lessonId,lessonDate:f.lessonDate});
  assert.equal(removed.status, 200, JSON.stringify(removed));
  const status = async id => (await f.h.exec('SELECT status FROM lesson_instances WHERE id=?', [id])).results[0].status;
  assert.equal(await status(f.lessonId), 'CANCELLED');
  assert.equal(await status('qa-team-occ'), 'ACTIVE');
});
