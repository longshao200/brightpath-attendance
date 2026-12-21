import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { constructZoomClassPrefill } from '../lib/zoom-import-prefill.mjs';
import * as importModel from '../lib/zoom-import.mjs';
import { mapWithConcurrency } from '../lib/bounded-concurrency.mjs';

const emails = { 1: 'onlinezoomtuition@gmail.com', 2: 'onlinezoomtuition02@gmail.com',
  3: 'onlinezoomtuition03@gmail.com', 4: 'onlinezoomtuition02@gmail.com' };
const account = slot => `ZOOM_ACCOUNT_${slot}`;
const host = slot => ({ id: `host-${slot}`, email: emails[slot], type: slot === 2 ? 1 : 2, status: 'active' });
const providerWrites = h => h.calls.filter(call => call.method !== 'GET');
const snapshot = async h => Promise.all(['classes', 'class_weekly_slots', 'class_slot_provider_mappings',
  'zoom_class_mappings', 'attendance_records', 'attendance_sessions', 'lesson_calendar_links'].map(table => h.exec(`SELECT * FROM ${table} ORDER BY 1`)));

function configure(h) {
  const shared = [host(1), host(3), host(4)];
  for (const slot of [1, 2, 3, 4]) {
    h.usersByAccount.set(account(slot), slot === 2 ? [host(2)] : shared);
    for (const user of slot === 2 ? [host(2)] : shared) {
      const id = 9100 + Number(user.id.slice(-1));
      h.meetings.set(`${account(slot)}:${id}`, { id, host_id: user.id, topic: `Host ${user.id} · Math`,
        type: 2, timezone: 'Asia/Kuala_Lumpur', start_time: `${h.date}T18:00:00+08:00`, duration: 60 });
    }
  }
}

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} Import routes shared-tenant hosts and preserves the three selectable provider identities through save`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  configure(h);
  const original = await h.identity();
  const preview = await h.call('qa-admin', 'zoom-import');
  assert.equal(preview.status, 200);
  assert.equal(preview.body.partial, false);
  assert.equal(preview.body.meetings.length, 3);
  assert.deepEqual(h.calls.filter(c => /\/users\/[^/]+\/meetings$/.test(c.path)).map(c => [c.account, c.path]).sort(),
    [1, 4, 3].map(slot => [account(slot), `/v2/users/host-${slot}/meetings`]).sort());
  for (const slot of [1, 4, 3]) {
    const row = preview.body.meetings.find(row => row.providerAccountKey === account(slot));
    assert.equal(row.hostId, host(slot).id);
    assert.equal(row.meetingId, String(9100 + slot));
    const draft = constructZoomClassPrefill(row);
    draft.name = `Host host-${slot}`;
    draft.weeklySlots.forEach(s => { s.teacherIds = ['qa-ngck']; });
    const saved = await h.call('qa-admin', 'app', { action: 'add_class', ...draft,
      teacherIds: ['qa-ngck'], subject: 'Math', startDate: h.date, calendarSyncEnabled: false });
    assert.equal(saved.status, 201, JSON.stringify(saved));
    const mapping = (await h.exec('SELECT provider_account_key,zoom_meeting_id,zoom_host_id FROM zoom_class_mappings WHERE class_id=?', [saved.body.id])).results;
    assert.deepEqual(mapping.map(r => ({ ...r })), [{ provider_account_key: account(slot), zoom_meeting_id: row.meetingId, zoom_host_id: row.hostId }]);
    const slots = (await h.exec("SELECT pm.provider_account_key,pm.external_resource_id FROM class_slot_provider_mappings pm JOIN class_weekly_slots ws ON ws.id=pm.slot_id WHERE ws.class_id=? AND pm.provider='ZOOM'", [saved.body.id])).results;
    assert.deepEqual(slots.map(r => ({ ...r })), [{ provider_account_key: account(slot), external_resource_id: row.meetingId }]);
  }
  const after = await h.identity();
  for (const row of original.results) assert.ok(after.results.some(current => JSON.stringify(current) === JSON.stringify(row)));
  assert.deepEqual(providerWrites(h), []);
});

async function paginationPreview(pages) {
  const source = (await readFile(new URL('../app/api/zoom-import/route.ts', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const calls = [];
  const route = compile(source, { ...importModel, mapWithConcurrency, env: {},
    requireUser: async () => ({ id: 'admin', role: 'MAIN_ADMIN', actorRole: 'MAIN_ADMIN' }),
    getDb: () => ({ prepare: () => ({ bind() { return this; }, all: async () => ({ results: [] }) }) }),
    getZoomAccessToken: async key => `token:${key}`,
    resolveZoomMeetingHost: async key => ({ host: { id: `host:${key}` } }),
    listZoomMeetings: async (key, token, hostId, cursor) => {
      assert.equal(token, `token:${key}`);
      assert.equal(hostId, `host:${key}`);
      calls.push([key, cursor]);
      return { data: await pages(key, cursor) };
    },
    getZoomMeeting: async () => { assert.fail('one-time meeting pages need no detail hydration'); },
    ZoomApiError: class extends Error {},
  }, 'return {GET};');
  const response = await route.GET(new Request('https://example.test/api/zoom-import'));
  assert.equal(response.status, 200);
  return { body: await response.json(), calls };
}

const pagedMeeting = (key, id) => ({ id, host_id: `host:${key}`, topic: `Meeting ${id}`,
  type: 2, timezone: 'Asia/Kuala_Lumpur', start_time: '2027-01-07T18:00:00+08:00', duration: 60 });

test('Import Preview collects every meeting page for each resolved provider host', async () => {
  const { body, calls } = await paginationPreview((key, cursor) => {
    if (!cursor) return { meetings: [pagedMeeting(key, 101)], nextPageToken: 'second' };
    if (cursor === 'second') return { meetings: [pagedMeeting(key, 102)], nextPageToken: 'last' };
    assert.equal(cursor, 'last');
    return { meetings: [pagedMeeting(key, 103), { ...pagedMeeting(key, 104), host_id: 'wrong-host' }], nextPageToken: '' };
  });
  assert.equal(body.partial, false);
  for (const slot of [1, 4, 3]) {
    const key = account(slot);
    assert.deepEqual(calls.filter(([provider]) => provider === key).map(([, cursor]) => cursor), [undefined, 'second', 'last']);
    assert.deepEqual(body.meetings.filter(row => row.providerAccountKey === key).map(row => [row.meetingId, row.hostId]),
      ['101', '102', '103'].map(id => [id, `host:${key}`]));
  }
});

test('Import Preview stops at the final meeting page even when that page is empty', async () => {
  const { body, calls } = await paginationPreview((key, cursor) => {
    if (!cursor) return { meetings: [pagedMeeting(key, 101)], nextPageToken: 'final' };
    assert.equal(cursor, 'final');
    return { meetings: [] };
  });
  assert.equal(body.partial, false);
  assert.equal(body.meetings.length, 3);
  for (const slot of [1, 4, 3]) assert.deepEqual(calls.filter(([key]) => key === account(slot)).map(([, cursor]) => cursor), [undefined, 'final']);
});

test('Import Preview rejects repeated meeting pagination tokens without returning incomplete account candidates', async () => {
  for (const cycle of [false, true]) {
    const { body, calls } = await paginationPreview((key, cursor) => {
      if (key !== account(3)) return { meetings: [pagedMeeting(key, 101)] };
      if (!cursor) return { meetings: [pagedMeeting(key, 101)], nextPageToken: 'repeat' };
      return { meetings: [pagedMeeting(key, 102)], nextPageToken: cycle && cursor === 'repeat' ? 'cycle' : 'repeat' };
    });
    assert.equal(body.partial, true);
    assert.equal(body.accounts.find(row => row.providerAccountKey === account(3)).status, 'ERROR');
    assert.ok(body.meetings.every(row => row.providerAccountKey !== account(3)));
    assert.equal(body.meetings.length, 2);
    assert.deepEqual(calls.filter(([key]) => key === account(3)).map(([, cursor]) => cursor),
      cycle ? [undefined, 'repeat', 'cycle'] : [undefined, 'repeat']);
  }
});

test('Import Preview reports a later meeting page API failure and discards that account\'s first page', async () => {
  const { body, calls } = await paginationPreview((key, cursor) => {
    if (key !== account(3)) return { meetings: [pagedMeeting(key, 101)] };
    if (!cursor) return { meetings: [pagedMeeting(key, 101)], nextPageToken: 'failed-page' };
    assert.equal(cursor, 'failed-page');
    throw new Error('simulated later-page API failure');
  });
  assert.equal(body.partial, true);
  assert.equal(body.accounts.find(row => row.providerAccountKey === account(3)).status, 'ERROR');
  assert.ok(body.meetings.every(row => row.providerAccountKey !== account(3)));
  assert.equal(body.meetings.length, 2);
  assert.deepEqual(calls.filter(([key]) => key === account(3)).map(([, cursor]) => cursor), [undefined, 'failed-page']);
});

test('Import fails closed for missing, ambiguous, inactive and ineligible hosts on every provider without user fallback', async t => {
  const h = await zoomRepairFixture(t);
  configure(h);
  const before = await snapshot(h);
  for (const slot of [1, 4, 3]) {
    const key = account(slot), intended = host(slot);
    const validUsers = h.usersByAccount.get(key);
    for (const users of [[], [intended, { ...intended, id: 'duplicate' }],
      [{ ...intended, status: 'inactive' }], [{ ...intended, type: slot === 2 ? 0 : 1 }]]) {
      h.usersByAccount.set(key, [{ id: 'unrelated', email: 'other@example.test', type: 2 }, ...users]);
      h.calls.length = 0;
      const preview = await h.call('qa-admin', 'zoom-import');
      assert.equal(preview.body.accounts.find(row => row.providerAccountKey === key).status, 'ERROR');
      assert.ok(preview.body.meetings.every(row => row.providerAccountKey !== key));
      assert.ok(h.calls.filter(c => c.account === key).every(c => c.path === '/v2/users'));
      await assert.rejects(h.sync.prepareZoomClassImport({ providerAccountKey: key, meetingId: String(9100 + slot), hostId: intended.id }, []), /Zoom host configuration/);
    }
    h.usersByAccount.set(key, validUsers);
  }
  assert.deepEqual(await snapshot(h), before);
  assert.deepEqual(providerWrites(h), []);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} import save rejects forged or stale host identity before any database writes`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  configure(h);
  const before = await snapshot(h);
  for (const slot of [1, 2, 3, 4]) {
    const key = account(slot), id = 9100 + slot;
    for (const [claimed, actual] of [[host(slot).id, 'wrong-host'], ['wrong-host', 'wrong-host'], ['wrong-host', host(slot).id], ['', host(slot).id]]) {
      h.meetings.get(`${key}:${id}`).host_id = actual;
      const draft = constructZoomClassPrefill({ providerAccountKey: key, meetingId: String(id), hostId: claimed,
        topic: 'Forged', weeklySchedules: [{ startDate: h.date, weekday: new Date(`${h.date}T00:00:00Z`).getUTCDay(), startTime: '18:00', endTime: '19:00', oneTime: true }] });
      draft.weeklySlots.forEach(s => { s.teacherIds = ['qa-ngck']; });
      const saved = await h.call('qa-admin', 'app', { action: 'add_class', ...draft,
        teacherIds: ['qa-ngck'], subject: 'Math', startDate: h.date, calendarSyncEnabled: false });
      assert.ok(saved.status >= 400, JSON.stringify(saved));
      if (slot === 2) {
        assert.equal(saved.status, 400);
        assert.match(saved.body.error, /imported Zoom meeting identity/);
        assert.ok(h.calls.every(c => c.account !== key));
      } else assert.match(saved.body.error, /host is required|identity changed/i);
      assert.deepEqual(await snapshot(h), before);
    }
  }
  assert.deepEqual(providerWrites(h), []);
});

test('Preview drops provider list/detail results whose host differs from the configured host', async t => {
  const h = await zoomRepairFixture(t);
  configure(h);
  // List is valid, but detail changes host between list and hydration.
  for (const slot of [1, 2, 3, 4]) h.meetings.get(`${account(slot)}:${9100 + slot}`).type = 8;
  h.hook(call => {
    const slot = Number(call.account.slice(-1));
    if (call.path === `/v2/meetings/${9100 + slot}`) h.meetings.get(`${call.account}:${9100 + slot}`).host_id = 'wrong-host';
  });
  const preview = await h.call('qa-admin', 'zoom-import');
  assert.deepEqual(preview.body.meetings, []);
  const source = await readFile(new URL('../app/api/zoom-import/route.ts', import.meta.url), 'utf8');
  const loader = source.slice(source.indexOf('async function loadProviderAccount'), source.indexOf('// Temporary fixture-only GET diagnostic'));
  const load = compile(loader, { ...h.routeDeps, ZOOM_REQUEST_CONCURRENCY: 5,
    logRecurrenceShape: () => {}, logGetFailure: () => {},
    listZoomMeetings: async () => ({ data: { meetings: [{ id: 9999, host_id: 'wrong-host', type: 2 }] } }),
  }, 'return loadProviderAccount;');
  for (const slot of [1, 2, 3, 4]) assert.deepEqual(await load(account(slot)), []);
  assert.deepEqual(providerWrites(h), []);
});
