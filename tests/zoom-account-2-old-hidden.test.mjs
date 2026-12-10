import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  ZOOM_PROVIDER_ACCOUNTS, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, isZoomProviderAccountKey, isZoomProviderAccountSelectable,
  zoomProviderAccountLabel, zoomProviderAccountOptions,
} from '../lib/zoom-provider-accounts.mjs';
import { zoomAccountAvailability } from '../lib/zoom-account-occupancy.mjs';

// Old Zoom Account 2 (ZOOM_ACCOUNT_2) is hidden from every picker for new
// assignments. Its backend identity stays: server validation, labels and the
// registry still know it, so Classes on the old Meeting ID keep their mapping.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('registry keeps old Account 2 as a backend identity but hides it from pickers', () => {
  assert.deepEqual(ZOOM_PROVIDER_ACCOUNTS.map(({ key, label }) => [key, label]), [
    ['ZOOM_ACCOUNT_1', 'Zoom Account 1'], ['ZOOM_ACCOUNT_2', 'Zoom Account 2 (Old)'], ['ZOOM_ACCOUNT_3', 'Zoom Account 3'], ['ZOOM_ACCOUNT_4', 'Zoom Account 2 (New)'],
  ]);
  assert.deepEqual(ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map(({ label }) => label), ['Zoom Account 1', 'Zoom Account 3', 'Zoom Account 2 (New)']);
  assert.equal(isZoomProviderAccountKey('ZOOM_ACCOUNT_2'), true);
  assert.equal(isZoomProviderAccountSelectable('ZOOM_ACCOUNT_2'), false);
  assert.equal(isZoomProviderAccountSelectable('ZOOM_ACCOUNT_4'), true);
  assert.equal(zoomProviderAccountLabel('ZOOM_ACCOUNT_2'), 'Zoom Account 2 (Old)');
});

test('picker options include a hidden account only when the record already uses it', () => {
  assert.deepEqual(zoomProviderAccountOptions().map(({ key }) => key), ['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4']);
  assert.deepEqual(zoomProviderAccountOptions('', null, undefined).map(({ key }) => key), ['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4']);
  assert.deepEqual(zoomProviderAccountOptions('ZOOM_ACCOUNT_2').map(({ key }) => key), ['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4']);
  assert.deepEqual(zoomProviderAccountOptions('ZOOM_ACCOUNT_1').map(({ key }) => key), ['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4']);
});

test('availability can be limited to picker options and still sees bookings on the hidden account', () => {
  const interval = { date: '2026-12-14', start: '16:00', end: '17:00' };
  const items = [{ provider_account_key: 'ZOOM_ACCOUNT_2', status: 'BOOKED', lesson_date: '2026-12-14', start_time: '16:00', end_time: '17:00' }];
  const picker = zoomAccountAvailability(items, interval, zoomProviderAccountOptions());
  assert.deepEqual(picker.states.map(({ key }) => key), ['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4']);
  assert.equal(picker.full, false);
  const sameAccountReplacement = zoomAccountAvailability(items, interval, zoomProviderAccountOptions('ZOOM_ACCOUNT_2'));
  assert.equal(sameAccountReplacement.states.find(({ key }) => key === 'ZOOM_ACCOUNT_2').busy, true);
  assert.equal(zoomAccountAvailability(items, interval).states.length, 4, 'default keeps the full registry');
});

test('server validation still accepts old Account 2 for existing data', async () => {
  for (const path of ['app/api/app/route.ts', 'app/api/zoom-schedule/route.ts', 'app/api/zoom-import/route.ts']) {
    const source = await read(path);
    assert.doesNotMatch(source, /ZOOM_SELECTABLE_PROVIDER_ACCOUNTS|isZoomProviderAccountSelectable|zoomProviderAccountOptions/, `${path} must not narrow backend identity`);
  }
});

test('every new-assignment picker uses the visibility filter', async () => {
  const page = await read('app/page.tsx');
  assert.match(page, /zoomProviderAccountOptions\(loadedAccounts\.current\.get\(slot\.id\), slot\.providerAccountKey\)\.map/);
  assert.doesNotMatch(page, /ZOOM_PROVIDER_ACCOUNTS\.map/);
  const schedule = await read('components/zoom-schedule.tsx');
  assert.match(schedule, /zoomProviderAccountOptions\(form\.type === "REPLACEMENT" \? form\.originalProviderAccountKey : ""\)/);
  assert.match(schedule, /zoomProviderAccountOptions\(selected\.provider_account_key, selected\.original_provider_account_key\)/);
  assert.match(schedule, /!account\.hidden \|\| String\(account\.key\) === boardAccount \|\| items\.some/);
  const importer = await read('components/zoom-import.tsx');
  assert.match(importer, /\.filter\(\(account\) => isZoomProviderAccountSelectable\(account\.providerAccountKey\)\)/);
  assert.match(importer, /visibleMeetings\.filter\(\(meeting\) => meeting\.providerAccountKey === account\.providerAccountKey\)/);
});
