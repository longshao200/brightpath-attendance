import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { zoomSlotLines } from '../lib/zoom-slot-lines.mjs';

const topic = 'QA Class · Math';
const row = (id, weekday, meeting = '84594742318', account = 'ZOOM_ACCOUNT_4', extra = {}) => ({
  slot: { id, weekday },
  mapping: { provider_account_key: account, external_resource_id: meeting, status: 'ACTIVE', zoom_topic_snapshot: topic, ...extra },
});
const brief = rows => zoomSlotLines(rows, topic).map(line => [line.slotId, line.weekdays, line.meetingId, line.healthy]);

test('weekly rows on one Zoom meeting are one line with every weekday', () => {
  assert.deepEqual(brief([row('a', 4), row('b', 5), row('c', 6)]), [['a', [4, 5, 6], '84594742318', true]]);
});

test('both saved forms of a Meeting ID join, and a repeated weekday is listed once', () => {
  assert.deepEqual(brief([row('a', 4, 'zoom-series:84594742318:slot:a'), row('b', 4), row('c', 5)]), [['a', [4, 5], '84594742318', true]]);
});

test('another Meeting ID or another Zoom account keeps its own line', () => {
  assert.deepEqual(brief([row('a', 4), row('b', 5, '999'), row('c', 6, '84594742318', 'ZOOM_ACCOUNT_1')]).map(line => line[0]), ['a', 'b', 'c']);
});

test('failed, renamed and pending rows are never hidden inside a healthy line', () => {
  const rows = [row('a', 4), row('b', 5, '84594742318', 'ZOOM_ACCOUNT_4', { status: 'FAILED' }), row('c', 6, '84594742318', 'ZOOM_ACCOUNT_4', { zoom_topic_snapshot: 'Old name' }), { slot: { id: 'd', weekday: 1 }, mapping: undefined }];
  assert.deepEqual(brief(rows), [['a', [4], '84594742318', true], ['b', [5], '', false], ['c', [6], '', false], ['d', [1], '', false]]);
});

test('Class Detail draws its Zoom lines from the grouped rows', async () => {
  const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /\{zoomSlotLines\(slotProviderInfo, /);
  assert.match(page, /classSlotId=\{line\.slotId\} meetingId=\{line\.meetingId\}/);
});
