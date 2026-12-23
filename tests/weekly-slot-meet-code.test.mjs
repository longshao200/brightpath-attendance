import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { crossAccountFixture } from './support/cross-account-runtime.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { normalizeGoogleMeetCode, googleMeetUrl } from '../lib/google-meet.mjs';

const read = name => readFile(new URL(`../${name}`, import.meta.url), 'utf8');

test('Google Meet code accepts a code or a meet.google.com link and stores only the code', () => {
  assert.equal(normalizeGoogleMeetCode('abc-defg-hij'), 'abc-defg-hij');
  assert.equal(normalizeGoogleMeetCode('  ABC-DEFG-HIJ '), 'abc-defg-hij');
  assert.equal(normalizeGoogleMeetCode('https://meet.google.com/abc-defg-hij'), 'abc-defg-hij');
  assert.equal(normalizeGoogleMeetCode('https://meet.google.com/abc-defg-hij?authuser=0'), 'abc-defg-hij');
  assert.equal(normalizeGoogleMeetCode('meet.google.com/abc-defg-hij'), 'abc-defg-hij');
  assert.equal(normalizeGoogleMeetCode(''), null);
  assert.equal(normalizeGoogleMeetCode(undefined), null);
  for (const bad of ['abc', 'abc-defg-hi1', 'https://evil.example/abc-defg-hij', 'https://meet.google.com.evil.example/abc-defg-hij', 'https://user:pw@meet.google.com/abc-defg-hij', 'https://meet.google.com/lookup/xyz'])
    assert.throws(() => normalizeGoogleMeetCode(bad), /valid Google Meet/, bad);
  assert.equal(googleMeetUrl('abc-defg-hij'), 'https://meet.google.com/abc-defg-hij');
  assert.equal(googleMeetUrl('javascript:alert(1)'), null);
});

const slot = (h, extra = {}) => ({ id: 'qa-fixed-slot', startDate: h.today, startTime: '00:00', endTime: '23:59', assignmentMode: 'FIXED', teacherIds: ['qa-junwei'], platformType: 'GOOGLE_MEET', ...extra });
const edit = (h, slots) => h.call('qa-admin', { action: 'edit_class', classId: 'qa-fixed', name: 'QA FIXED shared', subject: 'FIXED', startDate: h.today, teacherIds: ['qa-junwei', 'qa-ngck'], weeklySlots: slots });
const savedCode = async h => (await h.db.prepare("SELECT meet_code FROM class_weekly_slots WHERE id='qa-fixed-slot'").first())?.meet_code ?? null;

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} Edit Class saves, shows and clears a Weekly Slot Google Meet code`, async t => {
  const h = await crossAccountFixture(t, postgres);
  let saved = await edit(h, [slot(h, { meetCode: 'https://meet.google.com/ABC-DEFG-HIJ' })]);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(await savedCode(h), 'abc-defg-hij');
  const page = await h.get('junwei');
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.equal(page.body.weeklySlots.find(row => row.id === 'qa-fixed-slot')?.meet_code, 'abc-defg-hij');

  const rejected = await edit(h, [slot(h, { meetCode: 'not a meet link' })]);
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /Weekly Schedule 1: Enter a valid Google Meet code/);
  assert.equal(await savedCode(h), 'abc-defg-hij', 'a rejected save keeps the old code');

  saved = await edit(h, [slot(h, { meetCode: '' })]);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(await savedCode(h), null);

  await edit(h, [slot(h, { meetCode: 'abc-defg-hij' })]);
  saved = await edit(h, [slot(h, { platformType: 'OTHER', platformOtherName: 'QA Room', meetCode: 'abc-defg-hij' })]);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(await savedCode(h), null, 'another Platform does not keep a Meet code');
});

const passcodeRequest = { action: 'meeting_link', type: 'CLASS', classId: 'qa-fixed', classSlotId: 'qa-zoom-sibling-slot' };

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} Class Detail reads the Zoom passcode live only when asked`, async t => {
  const h = await zoomRepairFixture(t, postgres), before = await h.identity();
  const meeting = h.meetings.get('ZOOM_ACCOUNT_2:5151');
  meeting.join_url = 'https://zoom.us/j/5151?pwd=account-two';
  meeting.password = '482913';
  const plain = await h.call('ngck', 'zoom-schedule', passcodeRequest);
  assert.deepEqual(plain.body, { meetingUrl: 'https://zoom.us/j/5151?pwd=account-two', status: 'AVAILABLE' });
  const withPasscode = await h.call('ngck', 'zoom-schedule', { ...passcodeRequest, includePasscode: true });
  assert.deepEqual(withPasscode.body, { meetingUrl: 'https://zoom.us/j/5151?pwd=account-two', status: 'AVAILABLE', passcode: '482913' });
  assert.ok(h.calls.every(call => call.method === 'GET'), 'reading the passcode never writes to Zoom');
  assert.deepEqual(await h.identity(), before);
  const outsider = await h.call('qa-outsider', 'zoom-schedule', { ...passcodeRequest, includePasscode: true });
  assert.equal(outsider.status, 404);
  assert.equal(outsider.body.passcode, undefined);
  delete meeting.password;
  const none = await h.call('ngck', 'zoom-schedule', { ...passcodeRequest, includePasscode: true });
  assert.equal(none.body.passcode, null);
});

test('Class Detail shows Show Passcode beside Copy Zoom URL and a Google Meet line per slot', async () => {
  const [copy, page, meet] = await Promise.all(['components/zoom-meeting-copy.tsx', 'app/page.tsx', 'components/google-meet-copy.tsx'].map(read));
  assert.match(copy, /includePasscode: true/);
  assert.match(copy, /canCopyUrl && passcode === null && <Button[^>]*>.*Show Passcode/);
  assert.match(copy, /const meetingText = passcode \? `\$\{meetingId\}\(\$\{passcode\}\)` : meetingId;/);
  assert.match(copy, /copy\(Promise\.resolve\(meetingText\)/);
  assert.match(page, /slot\.platform_type === "GOOGLE_MEET" && slot\.status === "ACTIVE"/);
  assert.match(page, /<GoogleMeetCopy meetCode=/);
  assert.match(page, /Google Meet code or link/);
  assert.match(meet, /Copy Meet URL/);
});
