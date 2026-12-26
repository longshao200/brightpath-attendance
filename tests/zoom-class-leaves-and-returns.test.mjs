import test from 'node:test';
import assert from 'node:assert/strict';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { constructZoomClassPrefill } from '../lib/zoom-import-prefill.mjs';

const account = 'ZOOM_ACCOUNT_3';
const row = (h, days, startTime, endTime, platformType = 'ZOOM') => ({ id: crypto.randomUUID(), startDate: h.deps.addDays(h.date, days), startTime, endTime,
  assignmentMode: 'TEAM', teacherIds: [], platformType, ...(platformType === 'ZOOM' ? { providerAccountKey: account } : {}), status: 'ACTIVE' });
const away = slots => slots.map(slot => ({ ...slot, providerAccountKey: undefined, platformType: 'GOOGLE_MEET' }));
const save = async (h, body, classId, weeklySlots) => {
  const saved = await h.call('ngck', 'app', { ...body, action: 'edit_class', classId, weeklySlots });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  return h.call('ngck', 'app', { action: 'sync_saved_class_zoom', classId, changedZoomSlotIds: saved.body.changedZoomSlotIds });
};
const mappings = async (h, classId) => (await h.exec('SELECT zoom_meeting_id FROM zoom_class_mappings WHERE class_id=?', [classId])).results.map(item => String(item.zoom_meeting_id));
const pointers = async (h, classId) => (await h.exec("SELECT pm.external_resource_id FROM class_slot_provider_mappings pm JOIN class_weekly_slots ws ON ws.id=pm.slot_id WHERE ws.class_id=? AND ws.status='ACTIVE' AND pm.provider='ZOOM'", [classId])).results.map(item => String(item.external_resource_id));
const posts = h => h.calls.filter(call => call.method === 'POST').length;
const deletes = h => h.calls.filter(call => call.method === 'DELETE').length;

async function ordinary(t, postgres) {
  const h = await zoomRepairFixture(t, postgres);
  const weeklySlots = [row(h, 0, '18:00', '19:00'), row(h, 2, '18:00', '19:00')];
  const body = { action: 'add_class', mutationId: crypto.randomUUID(), name: 'Leaves Zoom', subject: 'Math', startDate: h.date, teacherIds: ['qa-ngck'], calendarSyncEnabled: false, weeklySlots };
  const saved = await h.call('ngck', 'app', body); assert.equal(saved.status, 201, JSON.stringify(saved.body));
  return { h, body, classId: saved.body.id, weeklySlots };
}
async function imported(t, postgres) {
  const h = await zoomRepairFixture(t, postgres);
  h.meetings.set(`${account}:9191`, { id: 9191, host_id: 'qa-host', topic: 'Imported', type: 8, timezone: 'Asia/Kuala_Lumpur', start_time: `${h.date}T18:00:00+08:00`, duration: 60, join_url: 'https://zoom.us/j/9191',
    recurrence: { type: 2, repeat_interval: 1, weekly_days: String(new Date(`${h.date}T00:00:00Z`).getUTCDay() + 1), end_times: 50 }, occurrences: [] });
  await h.zoom.updateZoomMeeting(account, await h.zoom.getZoomAccessToken(account), 9191, { startTime: `${h.date}T18:00:00`, recurrence: { type: 2, repeatInterval: 1, weeklyDays: h.meetings.get(`${account}:9191`).recurrence.weekly_days, endTimes: 50 } });
  const draft = constructZoomClassPrefill({ providerAccountKey: account, meetingId: '9191', hostId: 'qa-host', topic: 'Imported', weeklySchedules: [{ startDate: h.date, startTime: '18:00', endTime: '19:00' }] }, () => crypto.randomUUID());
  draft.teacherIds = ['qa-ngck']; draft.weeklySlots.forEach(slot => { slot.teacherIds = ['qa-ngck']; });
  const body = { action: 'add_class', ...draft, subject: 'Math', startDate: h.date, calendarSyncEnabled: false };
  const saved = await h.call('qa-admin', 'app', body); assert.equal(saved.status, 201, JSON.stringify(saved.body));
  return { h, body, classId: saved.body.id, weeklySlots: draft.weeklySlots };
}

for (const [label, create] of [['two weekly rows', ordinary], ['imported', imported]]) for (const postgres of [false, true])
  test(`${postgres ? 'PostgreSQL' : 'SQLite'} ${label}: a Class that left Zoom and returns gets one new meeting, then keeps it`, async t => {
    const { h, body, classId, weeklySlots } = await create(t, postgres);
    const [first] = await mappings(h, classId); assert.ok(first);
    const gone = await save(h, body, classId, away(weeklySlots));
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal(h.meetings.has(`${account}:${first}`), false); assert.deepEqual(await mappings(h, classId), []);
    const before = posts(h), others = [...h.meetings.keys()].sort();
    // Back to Zoom on another weekday, as on staging 2026-12-26.
    const back = weeklySlots.map(slot => ({ ...slot, startDate: h.deps.addDays(slot.startDate, 1) }));
    const returned = await save(h, body, classId, back);
    assert.equal(returned.status, 200, JSON.stringify(returned.body)); assert.equal(returned.body.zoomSync, 'MATCHED');
    const linked = await mappings(h, classId); assert.equal(linked.length, 1); assert.notEqual(linked[0], first);
    assert.equal(posts(h), before + 1);
    assert.deepEqual([...h.meetings.keys()].sort(), [...others, `${account}:${linked[0]}`].sort());
    for (const pointer of await pointers(h, classId)) assert.ok(pointer.includes(linked[0]), pointer);
    assert.equal((await h.call('ngck', 'app', { action: 'retry_zoom_class_setup', classId })).status, 200);
    assert.equal(posts(h), before + 1); assert.deepEqual(await mappings(h, classId), linked);
  });

test('when Zoom refuses the delete, returning to Zoom keeps the original meeting', async t => {
  const { h, body, classId, weeklySlots } = await ordinary(t, false);
  const [first] = await mappings(h, classId), before = posts(h);
  h.fail(call => call.account === account && call.method === 'DELETE');
  await save(h, body, classId, away(weeklySlots));
  assert.deepEqual(await mappings(h, classId), [first]);
  assert.ok((await pointers(h, classId)).every(pointer => pointer.includes(first)));
  h.fail(null);
  const returned = await save(h, body, classId, weeklySlots);
  assert.equal(returned.body.zoomSync, 'MATCHED', JSON.stringify(returned.body));
  assert.deepEqual(await mappings(h, classId), [first]); assert.equal(posts(h), before); assert.equal(h.meetings.has(`${account}:${first}`), true);
});

test('removing one of two Zoom rows keeps the meeting and its ID', async t => {
  const { h, body, classId, weeklySlots } = await ordinary(t, false);
  const [first] = await mappings(h, classId), before = [posts(h), deletes(h)];
  const mixed = [away(weeklySlots)[0], weeklySlots[1]];
  assert.equal((await save(h, body, classId, mixed)).body.zoomSync, 'MATCHED');
  assert.equal((await save(h, body, classId, weeklySlots)).body.zoomSync, 'MATCHED');
  assert.deepEqual(await mappings(h, classId), [first]); assert.equal(posts(h), before[0]); assert.equal(h.meetings.has(`${account}:${first}`), true);
});
