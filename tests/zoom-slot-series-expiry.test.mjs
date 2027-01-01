import { homePageSource } from './support/app-source.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { compile } from './support/route-runtime.mjs';
import { zoomSlotSeriesExpiry } from '../lib/zoom-recurrence.mjs';
import { normalizeZoomMeeting } from '../lib/zoom-import.mjs';
import { constructZoomClassPrefill } from '../lib/zoom-import-prefill.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const weekly = (extra = {}) => ({ id: 555, type: 8, timezone: 'Asia/Kuala_Lumpur', topic: 'Physics', host_id: 'host', duration: 60,
  start_time: '2026-11-02T12:00:00Z', recurrence: { type: 2, repeat_interval: 1, weekly_days: '2,4', ...extra.recurrence }, ...extra.meeting });
const occurrence = (iso, status = 'available') => ({ occurrence_id: iso, start_time: iso, duration: 60, status });

// ---------------------------------------------------------------------------
// Pure expiry rules
// ---------------------------------------------------------------------------
test('reliable expiry from recurrence.end_date_time, per weekday of a multi-day meeting', () => {
  const meeting = weekly({ recurrence: { end_date_time: '2026-12-31T15:59:00Z' } });
  assert.deepEqual(zoomSlotSeriesExpiry(meeting, { weekday: 1 }), { status: 'RELIABLE', expiryDate: '2026-12-28', source: 'END_DATE_TIME', reason: null });
  assert.deepEqual(zoomSlotSeriesExpiry(meeting, { weekday: 3 }), { status: 'RELIABLE', expiryDate: '2026-12-30', source: 'END_DATE_TIME', reason: null });
  // The end instant is read in the meeting time zone, not UTC.
  // 2026-12-31T16:30Z is Friday 2027-01-01 00:30 in Kuala Lumpur (UTC would give Friday 2026-12-25).
  assert.equal(zoomSlotSeriesExpiry(weekly({ recurrence: { weekly_days: '6', end_date_time: '2026-12-31T16:30:00Z' } }), { weekday: 5 }).expiryDate, '2027-01-01');
});

test('occurrences are used only when the list is proven complete; deleted occurrences are ignored', () => {
  const list = [occurrence('2026-11-02T12:00:00Z'), occurrence('2026-11-04T12:00:00Z'), occurrence('2026-11-09T12:00:00Z'), occurrence('2026-11-11T12:00:00Z', 'deleted')];
  const complete = weekly({ recurrence: { end_times: 4 }, meeting: { occurrences: list } });
  assert.deepEqual(zoomSlotSeriesExpiry(complete, { weekday: 1 }), { status: 'RELIABLE', expiryDate: '2026-11-09', source: 'COMPLETE_OCCURRENCES', reason: null });
  assert.deepEqual(zoomSlotSeriesExpiry(complete, { weekday: 3 }), { status: 'RELIABLE', expiryDate: '2026-11-04', source: 'COMPLETE_OCCURRENCES', reason: null });
  // A partial list (e.g. past occurrences omitted by Zoom) never yields a guess.
  const partial = weekly({ recurrence: { end_times: 50 }, meeting: { occurrences: list } });
  assert.equal(zoomSlotSeriesExpiry(partial, { weekday: 1 }).status, 'UNKNOWN');
  assert.equal(zoomSlotSeriesExpiry(partial, { weekday: 1 }).expiryDate, null);
  assert.equal(zoomSlotSeriesExpiry(weekly({ meeting: { occurrences: list } }), { weekday: 1 }).status, 'UNKNOWN');
});

test('non-recurring, non-weekly and unrelated weekdays are not reported as an expiry', () => {
  assert.equal(zoomSlotSeriesExpiry({ type: 2 }, { weekday: 1 }).status, 'NOT_RECURRING');
  assert.equal(zoomSlotSeriesExpiry({ type: 3 }, { weekday: 1 }).status, 'NOT_RECURRING');
  assert.equal(zoomSlotSeriesExpiry(weekly({ recurrence: { type: 1, end_date_time: '2026-12-31T15:59:00Z' } }), { weekday: 1 }).status, 'UNKNOWN');
  assert.equal(zoomSlotSeriesExpiry(weekly({ recurrence: { end_date_time: '2026-12-31T15:59:00Z' } }), { weekday: 5 }).reason, 'WEEKDAY_NOT_IN_SERIES');
  assert.equal(zoomSlotSeriesExpiry(weekly({ recurrence: { end_date_time: 'not-a-date' } }), { weekday: 1 }).status, 'UNKNOWN');
});

// ---------------------------------------------------------------------------
// Zoom Import prefill
// ---------------------------------------------------------------------------
test('Import prefills End Date only from a reliable provider recurrence end', () => {
  const occurrences = [occurrence('2026-11-02T12:00:00Z'), occurrence('2026-11-04T12:00:00Z')];
  const reliable = normalizeZoomMeeting(weekly({ recurrence: { end_date_time: '2026-12-31T15:59:00Z' }, meeting: { occurrences } }), 'Host', 'ZOOM_ACCOUNT_2');
  assert.deepEqual(reliable.weeklySchedules.map(row => [row.weekday, row.startDate, row.endDate, row.endDateReliable]), [[1, '2026-11-02', '2026-12-28', true], [3, '2026-11-04', '2026-12-30', true]]);
  const draft = constructZoomClassPrefill(reliable, () => 'slot-id');
  assert.deepEqual(draft.weeklySlots.map(slot => [slot.endDate, slot.zoomExpiryDate]), [['2026-12-28', '2026-12-28'], ['2026-12-30', '2026-12-30']]);
  assert.deepEqual(draft.importSource, { providerAccountKey: 'ZOOM_ACCOUNT_2', meetingId: '555', hostId: 'host', topic: 'Physics' });

  const unknown = normalizeZoomMeeting(weekly({ recurrence: { end_times: 50 }, meeting: { occurrences } }), 'Host', 'ZOOM_ACCOUNT_2');
  assert.ok(unknown.weeklySchedules.every(row => row.endDate === null && row.endDateReliable === false));
  assert.ok(constructZoomClassPrefill(unknown, () => 'slot-id').weeklySlots.every(slot => slot.endDate === '' && slot.zoomExpiryDate === ''));
  // Start Date / weekday detection is unchanged by the End Date addition.
  assert.deepEqual(unknown.weeklySchedules.map(row => [row.weekday, row.startDate, row.startTime, row.endTime]), [[1, '2026-11-02', '20:00', '21:00'], [3, '2026-11-04', '20:00', '21:00']]);
});

// ---------------------------------------------------------------------------
// Read-only provider inspection with the exact linked account + meeting ID
// ---------------------------------------------------------------------------
class ZoomApiError extends Error { constructor(status, zoomCode = null) { super('zoom_api_request_failed'); this.status = status; this.zoomCode = zoomCode; } }

async function inspectionHarness(t, meetings) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE audit_logs(id TEXT PRIMARY KEY,account_id TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata TEXT);
    CREATE TABLE class_weekly_slots(id TEXT PRIMARY KEY,class_id TEXT,weekday INTEGER,status TEXT,platform_type TEXT,created_at TEXT,end_date TEXT);
    CREATE TABLE class_slot_provider_mappings(id TEXT,slot_id TEXT,provider TEXT,provider_account_key TEXT,external_resource_id TEXT,status TEXT);
    CREATE TABLE zoom_class_mappings(provider_account_key TEXT,zoom_meeting_id TEXT,class_id TEXT,class_slot_id TEXT,disposition TEXT,reconciliation_state TEXT);
    INSERT INTO class_weekly_slots VALUES ('mon','class',1,'ACTIVE','ZOOM','1',NULL),('wed','class',3,'ACTIVE','ZOOM','2','2026-11-25'),('fri','class',5,'ACTIVE','ZOOM','3',NULL),
      ('sat','class',6,'ACTIVE','ZOOM','4',NULL),('room','class',2,'ACTIVE','OTHER','5',NULL);
    INSERT INTO class_slot_provider_mappings VALUES ('m1','mon','ZOOM','ZOOM_ACCOUNT_1','555','ACTIVE'),('m2','wed','ZOOM','ZOOM_ACCOUNT_1','zoom-series:555:slot:wed','ACTIVE'),
      ('m3','fri','ZOOM','ZOOM_ACCOUNT_2','777','ACTIVE'),('m4','sat','ZOOM','ZOOM_ACCOUNT_2','slot:sat','DISABLED');
    INSERT INTO zoom_class_mappings VALUES ('ZOOM_ACCOUNT_1','555','class','mon','LINKED','MATCHED'),('ZOOM_ACCOUNT_2','777','class','fri','LINKED','MATCHED'),
      ('ZOOM_ACCOUNT_1','555','other-class','x','LINKED','MATCHED');`);
  const db = { prepare(sql) { let bindings = []; return { bind(...values) { bindings = values; return this; },
    async all() { return { results: sqlite.prepare(sql).all(...bindings) }; }, async first() { return sqlite.prepare(sql).get(...bindings) ?? null; },
    async run() { throw new Error(`inspection must not write: ${sql}`); } }; } };
  const calls = [];
  const forbidden = name => async () => { calls.push(name); throw new Error(`${name} must not be called`); };
  const deps = { getDb: () => db, ZoomApiError, zoomSlotSeriesExpiry,
    getZoomAccessToken: async account => `token:${account}`,
    getZoomMeeting: async (account, token, meetingId, options) => {
      calls.push(['GET', account, meetingId, options]);
      const meeting = meetings[`${account}:${meetingId}`];
      if (meeting instanceof Error) throw meeting;
      return { status: 200, data: meeting };
    },
    createZoomMeeting: forbidden('createZoomMeeting'), updateZoomMeeting: forbidden('updateZoomMeeting'), deleteZoomMeeting: forbidden('deleteZoomMeeting'),
    deleteZoomMeetingOccurrence: forbidden('deleteZoomMeetingOccurrence'), listZoomUsers: forbidden('listZoomUsers') };
  const source = (await read('lib/zoom-class-sync.ts')).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  const inspect = compile(source, deps, 'return inspectZoomSlotSeriesExpiry;');
  const snapshot = () => ['class_weekly_slots', 'class_slot_provider_mappings', 'zoom_class_mappings'].map(table => sqlite.prepare(`SELECT * FROM ${table}`).all());
  return { inspect, calls, snapshot };
}

test('inspection uses only exact linked identities, one GET per shared series, and writes nothing', async t => {
  const h = await inspectionHarness(t, {
    'ZOOM_ACCOUNT_1:555': weekly({ recurrence: { end_date_time: '2026-12-31T15:59:00Z' } }),
    'ZOOM_ACCOUNT_2:777': new ZoomApiError(404, 3001),
  });
  const before = h.snapshot();
  const result = await h.inspect('class');
  assert.deepEqual(result, [
    { classSlotId: 'mon', providerAccountKey: 'ZOOM_ACCOUNT_1', meetingId: '555', status: 'RELIABLE', expiryDate: '2026-12-28', source: 'END_DATE_TIME', reason: null },
    { classSlotId: 'wed', providerAccountKey: 'ZOOM_ACCOUNT_1', meetingId: '555', status: 'RELIABLE', expiryDate: '2026-12-30', source: 'END_DATE_TIME', reason: null },
    { classSlotId: 'fri', providerAccountKey: 'ZOOM_ACCOUNT_2', meetingId: '777', status: 'MEETING_MISSING', expiryDate: null, source: null, reason: 'ZOOM_MEETING_NOT_FOUND' },
    { classSlotId: 'sat', providerAccountKey: 'ZOOM_ACCOUNT_2', meetingId: null, status: 'NOT_LINKED', expiryDate: null, source: null, reason: 'NO_EXACT_LINKED_MEETING' },
  ]);
  assert.deepEqual(h.calls, [
    ['GET', 'ZOOM_ACCOUNT_1', 555, { showPreviousOccurrences: true }],
    ['GET', 'ZOOM_ACCOUNT_2', 777, { showPreviousOccurrences: true }],
  ]);
  assert.deepEqual(h.snapshot(), before);
});

test('UNKNOWN and provider read failures are reported without guessing or failing', async t => {
  const h = await inspectionHarness(t, {
    'ZOOM_ACCOUNT_1:555': weekly({ recurrence: { end_times: 50 }, meeting: { occurrences: [occurrence('2026-11-02T12:00:00Z')] } }),
    'ZOOM_ACCOUNT_2:777': new ZoomApiError(500),
  });
  const result = await h.inspect('class');
  assert.deepEqual(result.map(row => [row.classSlotId, row.status, row.expiryDate]), [
    ['mon', 'UNKNOWN', null], ['wed', 'UNKNOWN', null], ['fri', 'UNAVAILABLE', null], ['sat', 'NOT_LINKED', null],
  ]);
});

test('a provider response for a different meeting ID is never trusted', async t => {
  const h = await inspectionHarness(t, {
    'ZOOM_ACCOUNT_1:555': weekly({ meeting: { id: 556 }, recurrence: { end_date_time: '2026-12-31T15:59:00Z' } }),
    'ZOOM_ACCOUNT_2:777': new ZoomApiError(404, 3001),
  });
  const [mon] = await h.inspect('class');
  assert.deepEqual([mon.status, mon.reason, mon.expiryDate], ['UNAVAILABLE', 'IDENTITY_MISMATCH', null]);
});

test('getZoomMeeting keeps its default request and only adds previous occurrences on request', async () => {
  const api = await read('lib/zoom-api.ts');
  assert.match(api, /const query = options\.showPreviousOccurrences \? "\?show_previous_occurrences=true" : "";/);
  assert.match(api, /`\/meetings\/\$\{meetingId\}\$\{query\}`/);
  // Create/update payloads (recurrence end_times) are unchanged by this feature.
  assert.match(api, /end_times: input\.recurrence\.endTimes \} \} : \{\}\),\n    \}\),\n  \}\);\n  return \{ status: result\.status, data: safeMeeting\(result\.data\) \};/);
});

test('UI shows the expiry notice beside the Zoom Account and never changes Zoom', async () => {
  const page = await homePageSource();
  const editor = page.slice(page.indexOf('function WeeklyScheduleEditor'), page.indexOf('type View ='));
  assert.ok(editor.indexOf('Zoom Account *') < editor.indexOf('<ZoomExpiryNotice'));
  assert.ok(editor.indexOf('Start Date *') < editor.indexOf('End Date<Input type="date"'));
  const notice = page.slice(page.indexOf('function ZoomExpiryNotice'), page.indexOf('function WeeklyScheduleEditor'));
  // Wording lives in the pure helper (tests/zoom-expiry-end-date-autofill.test.mjs); the notice renders it without side effects.
  const wording = await read('lib/zoom-expiry-end-date.mjs');
  assert.match(wording, /BrightPath will not create or change any Zoom meeting\./);
  assert.match(wording, /Keep this End Date, or change it manually\./);
  assert.match(wording, /missing meeting, not an expired recurrence/);
  assert.match(notice, /zoomExpiryNotice\(\{ expiry, endDate, startDate, derived \}\)/);
  assert.doesNotMatch(notice, /api\(|post\(|setSlots/);
  assert.match(page, /data\.user\.role === "MAIN_ADMIN" && initialSlots\.some\(\(slot\) => slot\.platformType === "ZOOM"\)/);
  assert.match(page, /action: "inspect_zoom_slot_expiry", classId/);
});
