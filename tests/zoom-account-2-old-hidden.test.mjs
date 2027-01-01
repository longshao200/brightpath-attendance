import { homePageSource, sourceOf } from './support/app-source.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  ZOOM_PROVIDER_ACCOUNTS, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, isZoomProviderAccountKey, isZoomProviderAccountSelectable,
  zoomProviderAccountLabel,
} from '../lib/zoom-provider-accounts.mjs';
import { zoomAccountAvailability } from '../lib/zoom-account-occupancy.mjs';

// Old Zoom Account 2 (ZOOM_ACCOUNT_2) is no longer used. It never appears in a
// frontend picker, not even for a record that already uses it. Its backend
// identity stays: the registry, server validation, labels and mappings still
// know it, so historical Classes on the old Meeting ID keep their mapping.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('registry keeps old Account 2 as a backend identity but hides it from pickers', () => {
  assert.deepEqual(ZOOM_PROVIDER_ACCOUNTS.map(({ key, label }) => [key, label]), [
    ['ZOOM_ACCOUNT_1', 'Zoom Account 1'], ['ZOOM_ACCOUNT_4', 'Zoom Account 2'], ['ZOOM_ACCOUNT_3', 'Zoom Account 3'], ['ZOOM_ACCOUNT_2', 'Zoom Account 2 (Old)'],
  ]);
  assert.deepEqual(ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map(({ key, label }) => [key, label]), [
    ['ZOOM_ACCOUNT_1', 'Zoom Account 1'], ['ZOOM_ACCOUNT_4', 'Zoom Account 2'], ['ZOOM_ACCOUNT_3', 'Zoom Account 3'],
  ]);
  assert.equal(isZoomProviderAccountKey('ZOOM_ACCOUNT_2'), true);
  assert.equal(isZoomProviderAccountSelectable('ZOOM_ACCOUNT_2'), false);
  assert.equal(isZoomProviderAccountSelectable('ZOOM_ACCOUNT_4'), true);
  assert.equal(zoomProviderAccountLabel('ZOOM_ACCOUNT_2'), 'Zoom Account 2 (Old)');
});

test('booking and approval availability never offers old Account 2, even when a lesson is on it', () => {
  const interval = { date: '2026-12-14', start: '16:00', end: '17:00' };
  const items = [{ provider_account_key: 'ZOOM_ACCOUNT_2', status: 'BOOKED', lesson_date: '2026-12-14', start_time: '16:00', end_time: '17:00' }];
  const picker = zoomAccountAvailability(items, interval, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS);
  assert.deepEqual(picker.states.map(({ key }) => key), ['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_4', 'ZOOM_ACCOUNT_3']);
  assert.equal(picker.full, false);
  assert.equal(zoomAccountAvailability(items, interval).states.length, 4, 'default keeps the full registry');
});

test('server validation still accepts old Account 2 for existing data', async () => {
  const importer = await read('app/api/zoom-import/route.ts');
  assert.match(importer, /ZOOM_SELECTABLE_PROVIDER_ACCOUNTS\.map/);
  assert.match(importer, /isZoomProviderAccountSelectable\(value\)/);
  for (const path of ['app/api/app/route.ts', 'app/api/zoom-schedule/route.ts']) {
    const source = sourceOf(path);
    assert.doesNotMatch(source, /ZOOM_SELECTABLE_PROVIDER_ACCOUNTS|isZoomProviderAccountSelectable/, `${path} must not narrow backend identity`);
    assert.match(source, /ZOOM_PROVIDER_ACCOUNTS/);
  }
});

test('Edit Class Weekly Schedule offers only selectable accounts, with no loaded-slot exception', async () => {
  const page = await homePageSource();
  assert.match(page, /Zoom Account \*<Select value=\{slot\.providerAccountKey\}[\s\S]*?\{ZOOM_SELECTABLE_PROVIDER_ACCOUNTS\.map\(\(account\) => <SelectItem/);
  assert.doesNotMatch(page, /ZOOM_PROVIDER_ACCOUNTS\.map|loadedAccounts/);
});

test('Replacement, Add Schedule, approval, board and Import pickers never re-add old Account 2', async () => {
  const schedule = await read('components/zoom-schedule.tsx');
  assert.match(schedule, /const selectedAvailability = zoomAccountAvailability\(activeItems, \{ date: form\.lessonDate, start: form\.startTime, end: form\.endTime \}, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS\);/);
  assert.match(schedule, /const reviewAvailability = selected \? zoomAccountAvailability\([\s\S]*?, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS\) : null;/);
  assert.doesNotMatch(schedule, /originalProviderAccountKey : ""\)|selected\.original_provider_account_key\)/);
  assert.match(schedule, /ZOOM_PROVIDER_ACCOUNTS\)\.filter\(\(account\) => !account\.hidden\);/);
  const importer = await read('components/zoom-import.tsx');
  assert.match(importer, /\.filter\(\(account\) => isZoomProviderAccountSelectable\(account\.providerAccountKey\)\)/);
  assert.match(importer, /visibleMeetings\.filter\(\(meeting\) => meeting\.providerAccountKey === account\.providerAccountKey\)/);
});
