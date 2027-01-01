import assert from 'node:assert/strict';
import test from 'node:test';
import { homePageSource } from './support/app-source.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { firstAvailableMeeting, zoomSlotLines } from '../lib/zoom-slot-lines.mjs';

const topic = 'QA Class · Math';
const row = (id, weekday, meeting = '84594742318', account = 'ZOOM_ACCOUNT_4', extra = {}) => ({
  slot: { id, weekday },
  mapping: { provider_account_key: account, external_resource_id: meeting, status: 'ACTIVE', zoom_topic_snapshot: topic, ...extra },
});
const brief = rows => zoomSlotLines(rows, topic).map(line => [line.slotIds.join('+'), line.weekdays, line.meetingId, line.healthy]);

test('weekly rows on one Zoom meeting are one line with every weekday', () => {
  assert.deepEqual(brief([row('a', 4), row('b', 5), row('c', 6)]), [['a+b+c', [4, 5, 6], '84594742318', true]]);
});

test('both saved forms of a Meeting ID join, and a repeated weekday is listed once', () => {
  assert.deepEqual(brief([row('a', 4, 'zoom-series:84594742318:slot:a'), row('b', 4), row('c', 5)]), [['a+b+c', [4, 5], '84594742318', true]]);
});

test('another Meeting ID or another Zoom account keeps its own line', () => {
  assert.deepEqual(brief([row('a', 4), row('b', 5, '999'), row('c', 6, '84594742318', 'ZOOM_ACCOUNT_1')]).map(line => line[0]), ['a', 'b', 'c']);
});

test('failed, renamed and pending rows are never hidden inside a healthy line', () => {
  const rows = [row('a', 4), row('b', 5, '84594742318', 'ZOOM_ACCOUNT_4', { status: 'FAILED' }), row('c', 6, '84594742318', 'ZOOM_ACCOUNT_4', { zoom_topic_snapshot: 'Old name' }), { slot: { id: 'd', weekday: 1 }, mapping: undefined }];
  assert.deepEqual(brief(rows), [['a', [4], '84594742318', true], ['b', [5], '', false], ['c', [6], '', false], ['d', [1], '', false]]);
});

test('Class Detail draws its Zoom lines from the grouped rows', async () => {
  const page = await homePageSource();
  assert.match(page, /\{zoomSlotLines\(slotProviderInfo, /);
  assert.match(page, /classSlotIds=\{line\.slotIds\} meetingId=\{line\.meetingId\}/);
});

test('a row without a link hands over to the next row, and a working first row is asked alone', async () => {
  const asked = [];
  const read = links => async slotId => { asked.push(slotId); return { meetingUrl: links[slotId] ?? null }; };
  assert.deepEqual(await firstAvailableMeeting(['thu', 'fri'], read({ fri: 'https://zoom.us/j/1' })), { meetingUrl: 'https://zoom.us/j/1' });
  assert.deepEqual(asked.splice(0), ['thu', 'fri']);
  await firstAvailableMeeting(['thu', 'fri'], read({ thu: 'https://zoom.us/j/1', fri: 'https://zoom.us/j/1' }));
  assert.deepEqual(asked.splice(0), ['thu']);
  assert.equal(await firstAvailableMeeting(['thu', 'fri'], read({})), null);
  asked.splice(0);
  await firstAvailableMeeting([], read({}));
  assert.deepEqual(asked, [undefined], 'a Class without Weekly Slots still asks once');
});

test('a refused or failed request is not repeated for the other rows', async () => {
  let calls = 0;
  await assert.rejects(firstAvailableMeeting(['thu', 'fri'], async () => { calls++; throw new Error('Zoom is busy'); }), /Zoom is busy/);
  assert.equal(calls, 1);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'}: a shared line still gives the URL and passcode when its first row has lost its own mapping`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  await h.exec("DELETE FROM class_slot_provider_mappings WHERE slot_id='qa-fixed-slot'");
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1',external_resource_id='zoom-series:5151:slot:qa-zoom-sibling-slot' WHERE slot_id='qa-zoom-sibling-slot'");
  await h.exec("DELETE FROM zoom_class_mappings WHERE provider_account_key='ZOOM_ACCOUNT_2'");
  Object.assign(h.meetings.get('ZOOM_ACCOUNT_1:5151'), { join_url: 'https://zoom.us/j/5151?pwd=shared', password: '482913' });
  const data = (await h.call('ngck', 'app')).body;
  const slots = ['qa-fixed-slot', 'qa-zoom-sibling-slot'].map(id => data.weeklySlots.find(slot => slot.id === id));
  const lines = zoomSlotLines(slots.map(slot => ({ slot, mapping: data.slotProviderMappings.find(mapping => mapping.slot_id === slot.id) })), 'QA Zoom · Math');
  assert.deepEqual(lines.map(line => [line.slotIds, line.meetingId]), [[['qa-fixed-slot', 'qa-zoom-sibling-slot'], '5151']]);
  const read = async classSlotId => (await h.call('ngck', 'zoom-schedule', { action: 'meeting_link', type: 'CLASS', classId: 'qa-fixed', classSlotId, includePasscode: true })).body;
  assert.equal((await read('qa-fixed-slot')).meetingUrl, null, 'the first row alone has no link');
  const found = await firstAvailableMeeting(lines[0].slotIds, read);
  assert.equal(found.meetingUrl, 'https://zoom.us/j/5151?pwd=shared');
  assert.equal(found.passcode, '482913');
});
