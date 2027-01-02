import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { isZoomMeetingReference, slotReferencesMeeting, zoomReferenceMeetingId, zoomSeriesReference, zoomSeriesReferenceSql } from '../lib/zoom-slot-reference.mjs';

const MEETING = '81100001111';

test('two slots of one meeting read back the same Meeting ID', () => {
  const shared = zoomSeriesReference(MEETING, 'B');
  assert.equal(shared, 'zoom-series:81100001111:slot:B');
  assert.equal(zoomReferenceMeetingId(MEETING), MEETING);
  assert.equal(zoomReferenceMeetingId(shared), MEETING);
  assert.ok(isZoomMeetingReference(MEETING) && isZoomMeetingReference(shared));
});

test('text that names no confirmed meeting is never read as one', () => {
  for (const text of ['slot:B', `zoom-share:${MEETING}:slot:B`, '', null]) {
    assert.equal(isZoomMeetingReference(text), false, String(text));
    assert.equal(slotReferencesMeeting(text, MEETING, 'B'), false, String(text));
  }
});

test('the code check and the database check give the same answer', () => {
  const sql = new DatabaseSync(':memory:');
  const matches = sql.prepare(`SELECT (pm.ref=pm.meeting OR ${zoomSeriesReferenceSql('pm.ref', 'pm.meeting', 'pm.slot')}) AS ok
    FROM (SELECT ? AS ref, ? AS meeting, ? AS slot) pm`);
  const cases = [
    [MEETING, true], [zoomSeriesReference(MEETING, 'B'), true],
    [zoomSeriesReference(MEETING, 'A'), false], [zoomSeriesReference('82200002222', 'B'), false],
    [zoomSeriesReference(`${MEETING}9`, 'B'), false], ['82200002222', false],
    [`zoom-share:${MEETING}:slot:B`, false], ['slot:B', false], [null, false],
  ];
  for (const [ref, expected] of cases) {
    assert.equal(slotReferencesMeeting(ref, MEETING, 'B'), expected, `code: ${ref}`);
    assert.equal(Boolean(matches.get(ref, MEETING, 'B').ok), expected, `database: ${ref}`);
  }
  sql.close();
});

// A second copy of this rule is how one weekday lost its Join while the other kept it.
test('no other server or page file writes its own zoom-series rule', () => {
  const root = new URL('../', import.meta.url);
  const own = [];
  for (const folder of ['app', 'components', 'lib', 'worker']) {
    for (const name of readdirSync(new URL(folder, root), { recursive: true })) {
      if (!/\.(?:ts|tsx|mjs|js)$/.test(name) || name === 'zoom-slot-reference.mjs' || name.endsWith('.d.mts')) continue;
      if (readFileSync(new URL(`${folder}/${name}`, root), 'utf8').includes('zoom-series:')) own.push(`${folder}/${name}`);
    }
  }
  assert.deepEqual(own, []);
});
