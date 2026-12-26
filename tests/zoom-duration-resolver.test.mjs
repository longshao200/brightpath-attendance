import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveZoomMeetingDuration } from '../lib/zoom-recurrence.mjs';
import { normalizeZoomMeeting } from '../lib/zoom-import.mjs';
import { zoomAccountMigrationId, zoomMigrationIssueSummary, zoomMigrationMeetingIssues } from '../lib/zoom-account-migration.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';

// One duration rule for Import and Account Migration: applicable occurrence
// durations win, a missing one falls back to a valid top-level value, and
// invalid or conflicting durations fail closed.

const occ = (date, duration, status = 'available') => ({ start_time: `${date}T09:00:00+08:00`, ...(duration === undefined ? {} : { duration }), status });
const weekly = (duration, occurrences) => ({ id: 9, host_id: 'h', topic: 'T', type: 8, timezone: 'Asia/Kuala_Lumpur', start_time: '2026-12-08T09:00:00+08:00',
  ...(duration === undefined ? {} : { duration }), recurrence: { type: 2, repeat_interval: 1, weekly_days: '3', end_times: 20 }, occurrences });

test('consistent occurrence durations win over a different top-level duration (diagnostic only)', () => {
  const result = resolveZoomMeetingDuration(weekly(90, [occ('2026-12-08', 60), occ('2026-12-15', 60)]), { expectedDuration: 60 });
  assert.deepEqual(result, { ok: true, duration: 60, reason: null, expectedDuration: 60, topLevelDuration: 90, occurrenceDurations: [60, 60], resolvedDuration: 60,
    source: 'OCCURRENCES', topLevelMismatch: true, matchesExpected: true });
});

test('a missing occurrence duration falls back to a valid top-level duration', () => {
  const result = resolveZoomMeetingDuration(weekly(60, [occ('2026-12-08', 60), occ('2026-12-15')]));
  assert.equal(result.ok, true); assert.equal(result.duration, 60); assert.deepEqual(result.occurrenceDurations, [60, 60]);
  assert.equal(resolveZoomMeetingDuration(weekly(undefined, [occ('2026-12-08')])).reason, 'OCCURRENCE_DURATION_MISSING');
});

test('a top-level fallback that conflicts with explicit occurrence durations is rejected', () => {
  const result = resolveZoomMeetingDuration(weekly(90, [occ('2026-12-08', 60), occ('2026-12-15')]));
  assert.equal(result.ok, false); assert.equal(result.reason, 'OCCURRENCE_DURATION_CONFLICT'); assert.deepEqual(result.occurrenceDurations, [60, 90]);
});

test('conflicting explicit occurrence durations are rejected', () => {
  const result = resolveZoomMeetingDuration(weekly(60, [occ('2026-12-08', 60), occ('2026-12-15', 45)]), { expectedDuration: 60 });
  assert.equal(result.ok, false); assert.equal(result.reason, 'OCCURRENCE_DURATION_CONFLICT'); assert.equal(result.duration, null);
  assert.equal(result.matchesExpected, null); assert.equal(result.expectedDuration, 60); assert.deepEqual(result.occurrenceDurations, [60, 45]);
});

test('any explicit invalid duration fails closed', () => {
  for (const bad of [0, -30, 'abc', Number.NaN, Infinity, {}, true]) {
    assert.equal(resolveZoomMeetingDuration(weekly(60, [occ('2026-12-08', 60), occ('2026-12-15', bad)])).reason, 'OCCURRENCE_DURATION_INVALID', String(bad));
    assert.equal(resolveZoomMeetingDuration(weekly(bad, [occ('2026-12-08', 60)])).reason, 'TOP_LEVEL_DURATION_INVALID', String(bad));
  }
  assert.equal(resolveZoomMeetingDuration(weekly(60, [occ('2026-12-08', '60')])).duration, 60);
});

test('deleted and cancelled occurrences are not applicable', () => {
  const result = resolveZoomMeetingDuration(weekly(60, [occ('2026-12-08', 60), occ('2026-12-15', 45, 'deleted'), occ('2026-12-22', 'bad', 'Cancelled')]));
  assert.equal(result.ok, true); assert.equal(result.duration, 60); assert.deepEqual(result.occurrenceDurations, [60]);
});

test('with no applicable occurrences a valid top-level duration is used', () => {
  assert.deepEqual([resolveZoomMeetingDuration(weekly(60, [])).duration, resolveZoomMeetingDuration(weekly(60, [])).source], [60, 'TOP_LEVEL']);
  assert.equal(resolveZoomMeetingDuration(weekly(60, [occ('2026-12-08', 45, 'deleted')])).duration, 60);
  assert.equal(resolveZoomMeetingDuration(weekly(undefined, [])).reason, 'DURATION_MISSING');
  assert.equal(resolveZoomMeetingDuration(null).reason, 'DURATION_MISSING');
});

test('Import uses the shared resolver and keeps recurrence validation', () => {
  const stale = normalizeZoomMeeting(weekly(90, [occ('2026-12-08', 60), occ('2026-12-15', 60)]));
  assert.deepEqual([stale.recurrenceSupportState, stale.startTime, stale.endTime, stale.durationMinutes], ['SUPPORTED_WEEKLY', '09:00', '10:00', 60]);
  assert.equal(stale.durationDiagnostics.topLevelMismatch, true);
  // Owner request 2026-12-26: lessons of different lengths are separate rows, not a malformed schedule.
  const mixed = normalizeZoomMeeting(weekly(60, [occ('2026-12-08', 60), occ('2026-12-15', 45)]));
  assert.deepEqual([mixed.recurrenceSupportState, mixed.durationMinutes], ['SUPPORTED_WEEKLY', 60]);
  assert.deepEqual(mixed.weeklySchedules.map(row => [row.startDate, row.endDate, row.endTime]), [['2026-12-08', '2026-12-08', '10:00'], ['2026-12-15', '2026-12-15', '09:45']]);
  assert.equal(normalizeZoomMeeting(weekly(60, [occ('2026-12-08', 60), occ('2026-12-15', 0)])).recurrenceSupportState, 'MALFORMED_SCHEDULE');
  // No occurrences: top-level fallback, recurrence rules unchanged.
  assert.equal(normalizeZoomMeeting(weekly(60, [])).recurrenceSupportState, 'SUPPORTED_WEEKLY');
  assert.equal(normalizeZoomMeeting({ ...weekly(60, []), recurrence: { type: 1 } }).recurrenceSupportState, 'DAILY_UNSUPPORTED');
  assert.equal(normalizeZoomMeeting({ ...weekly(60, []), recurrence: { type: 2, repeat_interval: 2, weekly_days: '3' } }).recurrenceSupportState, 'NON_WEEKLY_INTERVAL');
});

const expected = { meetingId: '9', hostId: 'h', agenda: 'BrightPath Account Migration op', account: 'ZOOM_ACCOUNT_2', topic: 'T', duration: 60, startTime: '09:00', weeklyDays: '3', startDates: ['2026-12-08'] };
const series = (duration, durations) => ({ ...weekly(duration, Array.from({ length: 8 }, (_, index) => occ(new Date(Date.UTC(2026, 11, 8 + index * 7)).toISOString().slice(0, 10), durations(index)))),
  agenda: expected.agenda, join_url: 'https://zoom.us/j/9?pwd=secret' });
const at = { currentDate: '2026-12-01' };

test('Migration accepts consistent occurrence durations despite a stale top-level duration', () => {
  const issues = zoomMigrationMeetingIssues(series(90, () => 60), { ...expected, ...at });
  assert.equal(issues.schedule.includes('duration'), false, JSON.stringify(issues));
  assert.equal(issues.duration.topLevelMismatch, true); assert.equal(issues.duration.resolvedDuration, 60);
});

test('Migration fails closed on conflicting, invalid or unexpected durations, and identity still wins', () => {
  assert.ok(zoomMigrationMeetingIssues(series(60, i => (i === 3 ? 45 : 60)), expected).schedule.includes('duration'));
  assert.ok(zoomMigrationMeetingIssues(series(60, i => (i === 3 ? 'x' : 60)), expected).schedule.includes('duration'));
  assert.ok(zoomMigrationMeetingIssues(series(60, () => 90), expected).schedule.includes('duration'));
  assert.ok(zoomMigrationMeetingIssues(series(60, () => 60), { ...expected, duration: 'bad' }).schedule.includes('duration'));
  const wrongHost = zoomMigrationMeetingIssues({ ...series(60, () => 60), host_id: 'other' }, expected);
  assert.deepEqual([wrongHost.identity, wrongHost.schedule, wrongHost.duration], [['host'], [], null]);
});

test('Class Save feedback explains the duration failure without provider text, links or IDs', () => {
  const conflict = zoomMigrationMeetingIssues(series(60, i => (i === 3 ? 45 : 60)), expected);
  const summary = zoomMigrationIssueSummary(conflict);
  assert.match(summary, /duration: expected 60 min; Zoom occurrences have different durations, occurrences 60\/45 min/);
  const mismatch = zoomMigrationIssueSummary(zoomMigrationMeetingIssues(series(60, () => 90), expected));
  assert.match(mismatch, /duration: expected 60 min; Zoom has 90 min/);
  for (const text of [summary, mismatch]) assert.doesNotMatch(text, /https?:|pwd|secret|zoom\.us|Account Migration op/);
  assert.equal(zoomMigrationIssueSummary({ identity: ['host', 'evil <a href="https://x">'], schedule: [] }), 'host');
});

// End to end through Edit Class sync: the fake Zoom reports a stale top-level
// duration on every read-back while every occurrence keeps the saved 60 min.
const slots = async h => (await h.exec(`SELECT ws.*,pm.provider_account_key FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id WHERE ws.class_id='qa-fixed' ORDER BY ws.id`)).results
  .map(row => ({id:row.id,startDate:String(row.start_date).slice(0,10),startTime:String(row.start_time).slice(0,5),endTime:String(row.end_time).slice(0,5),platformType:'ZOOM',providerAccountKey:row.id==='qa-fixed-slot'?'ZOOM_ACCOUNT_3':row.provider_account_key,assignmentMode:row.assignment_mode,teacherIds:row.assignment_mode==='FIXED'?['qa-junwei']:[],status:'ACTIVE'}));
const migrate = async h => {
  const saved = await h.call('qa-admin','app',{action:'edit_class',classId:'qa-fixed',name:'QA Zoom',subject:'Math',teacherIds:['qa-junwei','qa-ngck'],startDate:h.today,startTime:'09:00',endTime:'10:00',calendarSyncEnabled:false,weeklySlots:await slots(h)});
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  return h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId:'qa-fixed',changedZoomSlotIds:saved.body.changedZoomSlotIds});
};
const receipt = async h => JSON.parse((await h.exec('SELECT metadata FROM audit_logs WHERE id=?',[zoomAccountMigrationId('qa-fixed','ZOOM_ACCOUNT_1','5151','ZOOM_ACCOUNT_3')])).results[0].metadata);
const mapping = async h => ({...(await h.exec("SELECT provider_account_key,zoom_meeting_id FROM zoom_class_mappings WHERE class_id='qa-fixed' AND class_slot_id='qa-fixed-slot'")).results[0]});
const onTargetRead = (h, mutate) => h.hook(async call => {
  if (call.account !== 'ZOOM_ACCOUNT_3' || call.method !== 'GET' || !/^\/v2\/meetings\/\d+$/.test(call.path)) return;
  mutate(h.meetings.get(`ZOOM_ACCOUNT_3:${call.path.split('/').at(-1)}`));
});

for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} migration commits when only the top-level duration is stale`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  const original = structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151'));
  onTargetRead(h, meeting => { meeting.duration = 90; });
  const synced = await migrate(h);
  h.hook(null);
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.zoomMigrations[0].status, 'COMMITTED');
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 1);
  assert.equal((await receipt(h)).phase, 'COMMITTED');
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_3');
  assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_1:5151'), original);
});

// Copy & Switch: an unresolvable duration on the target is a schedule warning, not an identity failure.
for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} migration commits with a warning on conflicting occurrence durations and never PATCHes`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  const original = structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151'));
  onTargetRead(h, meeting => { meeting.occurrences[2].duration = 45; });
  const synced = await migrate(h);
  h.hook(null);
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  const migration = synced.body.zoomMigrations[0];
  assert.equal(migration.status, 'COMMITTED');
  assert.match(migration.scheduleWarning, /duration: expected 60 min; Zoom occurrences have different durations, occurrences 60\/45 min/);
  assert.doesNotMatch(JSON.stringify(synced.body), /pwd=|https:\/\/zoom\.us\/j\/[0-9]+\?/);
  assert.equal((await receipt(h)).phase, 'COMMITTED');
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_3');
  assert.deepEqual(h.calls.filter(call => call.method === 'PATCH'), []);
  // A retry is a no-op: no second POST.
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'})).status, 200);
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 1);
  assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_1:5151'), original);
});
