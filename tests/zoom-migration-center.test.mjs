import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { zoomAccountMigrationId } from '../lib/zoom-account-migration.mjs';
import { planZoomMigrationCenterStart, zoomMigrationCenter, ZOOM_MIGRATION_CENTER_SOURCE, ZOOM_MIGRATION_CENTER_TARGET } from '../lib/zoom-migration-center.mjs';
import { runZoomMigrationBatch } from '../lib/zoom-migration-center-client.mjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as icons from 'lucide-react';
import { component } from './support/component-runtime.mjs';

// Issue #358 / Decision Log 2026-11-30: the temporary Main Admin Zoom
// Migration Center moves owner-selected Classes from the old Zoom Account 2
// (ZOOM_ACCOUNT_2) to the new Zoom Account 2 (ZOOM_ACCOUNT_4) through the
// existing #355 engine and #356 recovery. The old meeting is never changed.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const plain = row => row && {...row};
const rows = async (h, queries) => Promise.all(queries.map(async sql => (await h.exec(sql)).results.map(plain)));
const SOURCE = 'ZOOM_ACCOUNT_2', TARGET = 'ZOOM_ACCOUNT_4';
const fixedId = zoomAccountMigrationId('qa-fixed', SOURCE, '6262', TARGET);
const teamId = zoomAccountMigrationId('qa-team', SOURCE, '7373', TARGET);

const center = (h, actor = 'qa-admin', cookie) => h.call(actor, 'zoom-migration-center', undefined, cookie);
const migrate = (h, classId, extra = {}, actor = 'qa-admin', cookie) => h.call(actor, 'zoom-migration-center', {action:'migrate_class', classId, ...extra}, cookie);
const receipt = async (h, id = fixedId) => { const row = (await h.exec('SELECT metadata FROM audit_logs WHERE id=?', [id])).results[0]; return row ? JSON.parse(row.metadata) : null; };
const mapping = async (h, classId = 'qa-fixed', slotId = 'qa-fixed-slot') => plain((await h.exec('SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,disposition FROM zoom_class_mappings WHERE class_id=? AND class_slot_id=?', [classId, slotId])).results[0]);
const pointer = async (h, slotId = 'qa-fixed-slot') => plain((await h.exec('SELECT provider_account_key,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id=?', [slotId])).results[0]);
const targetMeetings = h => [...h.meetings.keys()].filter(key => key.startsWith(`${TARGET}:`));
const posts = h => h.calls.filter(call => call.method === 'POST');
const legacyWrites = h => h.calls.filter(call => call.account === SOURCE && call.method !== 'GET');
const rowOf = (body, classId) => body.classes.find(row => row.classId === classId);

// Everything the migration must leave alone: the Class record and its basic
// information, Teaching Team, Students, Weekly Slot IDs, lessons, Attendance,
// Lesson Notes (attendance_sessions.lesson_note), Calendar links and Bookings.
const preserved = h => rows(h, [
  'SELECT * FROM classes ORDER BY id', 'SELECT * FROM class_teachers ORDER BY class_id,teacher_id', 'SELECT * FROM class_slot_teachers ORDER BY slot_id,teacher_id',
  'SELECT * FROM enrolments ORDER BY id', 'SELECT * FROM class_weekly_slots ORDER BY id', 'SELECT * FROM lesson_instances ORDER BY id',
  'SELECT * FROM attendance_records ORDER BY id', 'SELECT * FROM attendance_sessions ORDER BY id', 'SELECT * FROM lesson_calendar_links ORDER BY id',
  'SELECT * FROM zoom_booking_requests ORDER BY id',
]);
const everything = async h => [...await preserved(h), ...await rows(h, ['SELECT * FROM zoom_class_mappings ORDER BY provider_account_key,zoom_meeting_id', 'SELECT * FROM class_slot_provider_mappings ORDER BY slot_id', 'SELECT * FROM audit_logs ORDER BY id'])];

/**
 * qa-fixed: one Weekly Schedule on old Account 2 meeting 6262 with a held
 * lesson and a Lesson Note. Its sibling slot stays on Account 1 (single) or
 * also moves to old Account 2 meeting 5151 (two meetings, one Class).
 */
async function legacyClass(t, postgres = false, { single = true, second = false } = {}) {
  const h = await zoomRepairFixture(t, postgres);
  h.meetings.set(`${SOURCE}:6262`, {...structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151')), id:6262, join_url:'https://zoom.us/j/6262?pwd=qa'});
  await h.exec(`UPDATE zoom_class_mappings SET provider_account_key='${SOURCE}',zoom_meeting_id='6262' WHERE class_id='qa-fixed' AND class_slot_id='qa-fixed-slot'`);
  await h.exec(`UPDATE class_slot_provider_mappings SET provider_account_key='${SOURCE}',external_resource_id='6262' WHERE slot_id='qa-fixed-slot'`);
  if (single) {
    await h.exec("UPDATE zoom_class_mappings SET provider_account_key='ZOOM_ACCOUNT_1' WHERE class_slot_id='qa-zoom-sibling-slot'");
    await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1' WHERE slot_id='qa-zoom-sibling-slot'");
    h.meetings.delete(`${SOURCE}:5151`);
  } else h.meetings.delete('ZOOM_ACCOUNT_1:5151');
  const held = h.deps.addDays(h.today, -7);
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('qa-mc-held','qa-fixed','qa-fixed-slot','qa-junwei','REGULAR','COMPLETED',?,'09:00','10:00',0)", [held]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at,closed_at)VALUES('qa-mc-session','qa-mc-held','qa-fixed','qa-junwei','qa-mc-hash','QAMC','CLOSED','Covered chapter 4',?,?)", [`${held}T03:00:00Z`, `${held}T03:00:00Z`]);
  if (second) {
    // qa-team: a second, independent Class on old Account 2 meeting 7373.
    await h.exec("UPDATE classes SET platform_type='ZOOM',name='QA Second',subject='Science' WHERE id='qa-team'");
    await h.exec("UPDATE class_weekly_slots SET platform_type='ZOOM',start_time='09:00',end_time='10:00' WHERE id='qa-team-slot'");
    await h.exec("UPDATE lesson_instances SET start_time='09:00',end_time='10:00' WHERE id='qa-team-occ'");
    await h.exec(`INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('map-qa-team-slot','qa-team-slot','ZOOM','${SOURCE}','7373','ACTIVE')`);
    await h.exec(`INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state)VALUES('${SOURCE}','7373','qa-team','qa-team-slot','qa-host','QA Second · Science','LINKED','MATCHED')`);
    h.meetings.set(`${SOURCE}:7373`, {...structuredClone(h.meetings.get(`${SOURCE}:6262`)), id:7373, topic:'QA Second · Science', join_url:'https://zoom.us/j/7373?pwd=qa'});
  }
  h.legacy = () => [...h.meetings.entries()].filter(([key]) => key.startsWith(`${SOURCE}:`)).map(([key, value]) => [key, structuredClone(value)]);
  return h;
}

test('permissions: only the Main Admin can read or migrate; Teachers, Teacher View and signed-out requests are refused server-side with no writes', async t => {
  const h = await legacyClass(t);
  const before = await everything(h);
  for (const [actor, cookie, status] of [['ngck', undefined, 403], ['junwei', undefined, 403], ['nobody', undefined, 401], ['qa-admin', await h.teacherView('ngck'), 403]]) {
    assert.equal((await center(h, actor, cookie)).status, status, `GET as ${actor}`);
    const denied = await migrate(h, 'qa-fixed', {}, actor, cookie);
    assert.equal(denied.status, status, `POST as ${actor}`);
  }
  assert.deepEqual(await everything(h), before);
  assert.equal(h.calls.length, 0);
  assert.equal(await receipt(h), null);
});

test('inventory is read-only: GET lists server-derived Class rows and counts without any write or Zoom call', async t => {
  const h = await legacyClass(t, false, { second: true });
  const before = await everything(h);
  const response = await center(h);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(await everything(h), before);
  assert.equal(h.calls.length, 0);
  const body = response.body;
  assert.equal(body.sourceAccount, SOURCE); assert.equal(body.targetAccount, TARGET);
  assert.equal(body.sourceLabel, 'Zoom Account 2 (Old)'); assert.equal(body.targetLabel, 'Zoom Account 2 (New)');
  assert.deepEqual(body.summary, { eligible: 2, inProgress: 0, completed: 0, needsReview: 0 });
  assert.deepEqual(body.classes.map(row => [row.classId, row.className, row.state, row.action, row.meetings.map(m => m.fromMeetingId)]),
    [['qa-team', 'QA Second', 'ELIGIBLE', 'MIGRATE', ['7373']], ['qa-fixed', 'QA Zoom', 'ELIGIBLE', 'MIGRATE', ['6262']]]);
  // The page states what is not copied instead of claiming a full clone.
  assert.ok(body.notCopied.some(item => /settings/i.test(item)));
  assert.ok(body.notCopied.some(item => /Meeting ID/.test(item)));
  // The Account 1 sibling meeting is not on the source account and is not listed.
  assert.equal(body.classes.flatMap(row => row.meetings).some(m => m.fromMeetingId === '5151'), false);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} migrating one selected Class creates one verified Account 4 meeting, keeps the same Class and history, and never touches the old meeting`, async t => {
  const h = await legacyClass(t, postgres);
  const before = await preserved(h), legacy = h.legacy(), sibling = await mapping(h, 'qa-fixed', 'qa-zoom-sibling-slot');
  assert.ok(before[7].some(row => row.lesson_note === 'Covered chapter 4'));
  const observed = [];
  // While the new meeting is read back, BrightPath still points at the old one.
  h.hook(async call => { if (call.account === TARGET && call.method === 'GET' && /^\/v2\/meetings\/\d+$/.test(call.path)) observed.push(await mapping(h)); });
  // Client-supplied accounts, meeting IDs and status are ignored.
  const result = await migrate(h, 'qa-fixed', { sourceAccount: 'ZOOM_ACCOUNT_1', targetAccount: 'ZOOM_ACCOUNT_3', meetingId: '999', mappingId: 'x', status: 'COMPLETED' });
  h.hook(null);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.ok, true);

  const created = targetMeetings(h);
  assert.equal(created.length, 1);
  const meetingId = created[0].split(':')[1];
  assert.deepEqual(posts(h).map(call => [call.account, call.path]), [[TARGET, '/v2/users/qa-host/meetings']]);
  assert.deepEqual(result.body.results.map(row => [row.status, row.fromAccount, row.fromMeetingId, row.toAccount, row.meetingId, row.oldMeetingRetained]), [['COMMITTED', SOURCE, '6262', TARGET, meetingId, true]]);
  assert.ok(observed.length >= 1 && observed.every(row => row.provider_account_key === SOURCE && row.zoom_meeting_id === '6262'));

  // New meeting: same Class name/subject topic and the active Weekly Slot schedule; new ID and link.
  const meeting = h.meetings.get(created[0]);
  assert.equal(meeting.topic, 'QA Zoom · Math'); assert.equal(meeting.duration, 60); assert.equal(meeting.type, 8);
  assert.equal(meeting.timezone, 'Asia/Kuala_Lumpur');
  assert.notEqual(String(meeting.id), '6262'); assert.notEqual(meeting.join_url, legacy[0][1].join_url);
  assert.match(meeting.agenda, /^BrightPath Account Migration /);

  assert.deepEqual(await mapping(h), { provider_account_key: TARGET, zoom_meeting_id: meetingId, zoom_host_id: 'qa-host', class_slot_id: 'qa-fixed-slot', disposition: 'LINKED' });
  assert.deepEqual(await pointer(h), { provider_account_key: TARGET, external_resource_id: meetingId, status: 'ACTIVE' });
  const done = await receipt(h);
  assert.equal(done.phase, 'COMMITTED'); assert.equal(done.oldMeetingRetained, true);
  assert.equal(done.fromAccount, SOURCE); assert.equal(done.fromMeetingId, '6262'); assert.equal(done.fromHostId, 'qa-host'); assert.equal(done.requestedBy, 'qa-admin');

  // The old Account 2 meeting is never PATCHed, cancelled or deleted.
  assert.deepEqual(legacyWrites(h), []);
  assert.deepEqual(h.legacy(), legacy);
  assert.equal(h.calls.some(call => call.method === 'DELETE'), false);
  // Same Class ID, name and basic information; Teacher, Students, slot IDs, lessons, Attendance, Lesson Notes, Calendar unchanged.
  assert.deepEqual(await preserved(h), before);
  assert.deepEqual(await mapping(h, 'qa-fixed', 'qa-zoom-sibling-slot'), sibling);
  assert.equal(h.calls.some(call => call.account === 'ZOOM_ACCOUNT_1'), false);
  assert.equal(h.providerCalls(), 0, 'Google Calendar is not contacted');

  // Persisted state drives the page.
  assert.equal(result.body.class.state, 'COMPLETED');
  const after = await center(h);
  assert.deepEqual(after.body.summary, { eligible: 0, inProgress: 0, completed: 1, needsReview: 0 });
  assert.deepEqual(rowOf(after.body, 'qa-fixed').completed.map(row => [row.fromMeetingId, row.newMeetingId, row.activeOnTarget, row.oldMeetingRetained]), [['6262', meetingId, true, true]]);

  // A repeated click after completion makes no Zoom call and no duplicate.
  h.calls.length = 0;
  const again = await migrate(h, 'qa-fixed');
  assert.equal(again.status, 200); assert.equal(again.body.class.state, 'COMPLETED');
  assert.equal(h.calls.length, 0); assert.equal(targetMeetings(h).length, 1);
});

test('several selected Classes run independently: one failure keeps its old mapping and does not block or corrupt the other', async t => {
  const h = await legacyClass(t, false, { second: true });
  const before = await preserved(h), legacy = h.legacy();
  let failFor = 'qa-fixed', current = null;
  h.fail(call => failFor !== null && current === failFor && call.account === TARGET && call.path === '/v2/users');
  const seen = [];
  const results = await runZoomMigrationBatch({
    classIds: ['qa-fixed', 'qa-team'], inFlight: new Set(),
    migrate: async classId => { current = classId; const response = await migrate(h, classId); current = null; return { ok: response.body.ok, status: response.status, class: response.body.class }; },
    onResult: result => seen.push(result.classId),
  });
  assert.deepEqual(seen, ['qa-fixed', 'qa-team']);
  assert.deepEqual(results.map(row => [row.classId, row.ok, row.status, row.class.state]), [['qa-fixed', false, 502, 'IN_PROGRESS'], ['qa-team', true, 200, 'COMPLETED']]);
  // The failed Class still points at its old meeting; its receipt is open and reusable.
  assert.deepEqual(await mapping(h), { provider_account_key: SOURCE, zoom_meeting_id: '6262', zoom_host_id: 'qa-host', class_slot_id: 'qa-fixed-slot', disposition: 'LINKED' });
  assert.equal((await pointer(h)).status, 'DISABLED');
  assert.equal((await receipt(h)).phase, 'READY');
  assert.equal((await mapping(h, 'qa-team', 'qa-team-slot')).provider_account_key, TARGET);
  assert.equal((await receipt(h, teamId)).phase, 'COMMITTED');
  const listed = await center(h);
  assert.deepEqual(listed.body.summary, { eligible: 0, inProgress: 1, completed: 1, needsReview: 0 });
  assert.equal(rowOf(listed.body, 'qa-fixed').action, 'RESUME');

  // Retry the failed Class: exactly one meeting per Class in total.
  failFor = null;
  const retried = await migrate(h, 'qa-fixed');
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal(targetMeetings(h).length, 2); assert.equal(posts(h).length, 2);
  assert.deepEqual(legacyWrites(h), []); assert.deepEqual(h.legacy(), legacy);
  assert.deepEqual(await preserved(h), before);
});

test('batch helper: an exception for one Class is reported for that Class only, and a Class already in flight is not sent twice', async () => {
  const sent = [];
  const inFlight = new Set(['busy']);
  const results = await runZoomMigrationBatch({ classIds: ['a', 'busy', 'b', 'a'], inFlight, migrate: async classId => { sent.push(classId); if (classId === 'a') throw new Error('network timeout'); return { ok: true }; } });
  assert.deepEqual(sent, ['a', 'b']);
  assert.deepEqual(results, [{ classId: 'a', ok: false, error: 'network timeout' }, { classId: 'busy', skipped: true }, { classId: 'b', ok: true }]);
  assert.deepEqual([...inFlight], ['busy']);
});

test('retry after a lost Zoom response resumes the existing receipt (IN_PROGRESS) and never creates a second meeting', async t => {
  const h = await legacyClass(t);
  h.loseResponse('POST');
  const lost = await migrate(h, 'qa-fixed');
  assert.equal(lost.status, 502);
  assert.equal((await receipt(h)).phase, 'CREATING');
  assert.equal((await mapping(h)).provider_account_key, SOURCE);
  const listed = rowOf((await center(h)).body, 'qa-fixed');
  assert.deepEqual([listed.state, listed.action, listed.meetings[0].phase, listed.meetings[0].migrationId], ['IN_PROGRESS', 'RESUME', 'CREATING', fixedId]);
  const resumed = await migrate(h, 'qa-fixed');
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.equal(targetMeetings(h).length, 1); assert.equal(posts(h).length, 1);
  assert.equal((await mapping(h)).zoom_meeting_id, targetMeetings(h)[0].split(':')[1]);
  assert.deepEqual(legacyWrites(h), []);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} concurrent clicks and refresh-retries for one Class create at most one target meeting`, async t => {
  const h = await legacyClass(t, postgres);
  const responses = await Promise.all([migrate(h, 'qa-fixed'), migrate(h, 'qa-fixed'), migrate(h, 'qa-fixed')]);
  assert.ok(responses.every(response => [200, 409, 502].includes(response.status)), JSON.stringify(responses.map(r => r.body)));
  const settled = await migrate(h, 'qa-fixed');
  assert.equal(settled.status, 200, JSON.stringify(settled.body));
  assert.equal(targetMeetings(h).length, 1); assert.equal(posts(h).length, 1);
  assert.equal((await receipt(h)).phase, 'COMMITTED');
  // Exactly one receipt for the Class's old meeting.
  assert.equal((await h.exec("SELECT COUNT(*) AS n FROM audit_logs WHERE action='ZOOM_ACCOUNT_MIGRATION' AND entity_id='qa-fixed'")).results[0].n * 1, 1);
  assert.deepEqual(legacyWrites(h), []);
});

test('a superseded receipt from an earlier Edit Class attempt is reopened and its already created meeting is reused', async t => {
  const h = await legacyClass(t);
  // Start a 2 -> 4 move through the old path, fail verification, then let it be superseded.
  const open = (await h.exec("SELECT metadata FROM audit_logs WHERE id=?", [fixedId])).results[0];
  assert.equal(open, undefined);
  h.fail(call => call.account === TARGET && call.method === 'GET' && /^\/v2\/meetings\/\d+$/.test(call.path));
  assert.equal((await migrate(h, 'qa-fixed')).status, 502);
  h.fail(null);
  const first = await receipt(h);
  assert.equal(first.phase, 'CREATED');
  await h.exec("UPDATE audit_logs SET metadata=? WHERE id=?", [JSON.stringify({...first, superseded: true}), fixedId]);
  await h.exec(`UPDATE class_slot_provider_mappings SET provider_account_key='${SOURCE}',status='ACTIVE' WHERE slot_id='qa-fixed-slot'`);
  assert.equal(rowOf((await center(h)).body, 'qa-fixed').state, 'ELIGIBLE');
  const moved = await migrate(h, 'qa-fixed');
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(posts(h).length, 1);
  assert.equal((await mapping(h)).zoom_meeting_id, first.meetingId);
  assert.equal((await receipt(h)).superseded, undefined);
});

test('Copy & Switch blocks a host mismatch but reuses the CREATED target despite topic, duration, time and recurrence differences', async t => {
  const h = await legacyClass(t);
  const legacy = h.legacy(), before = await preserved(h);
  h.hook(call => { const id = call.path.match(/^\/v2\/meetings\/(\d+)$/)?.[1]; if (call.account === TARGET && call.method === 'GET' && id) h.meetings.get(`${TARGET}:${id}`).host_id = 'someone-else'; });
  const hostMismatch = await migrate(h, 'qa-fixed');
  h.hook(null);
  assert.equal(hostMismatch.status, 502);
  assert.match(hostMismatch.body.error, /host/);
  assert.deepEqual(await mapping(h), { provider_account_key: SOURCE, zoom_meeting_id: '6262', zoom_host_id: 'qa-host', class_slot_id: 'qa-fixed-slot', disposition: 'LINKED' });
  assert.equal((await pointer(h)).status, 'DISABLED');
  assert.notEqual((await receipt(h)).phase, 'COMMITTED');
  assert.equal(hostMismatch.body.class.state, 'IN_PROGRESS');

  // Identity, marker, status and a usable join link remain hard guards.
  const targetKey = targetMeetings(h)[0];
  const originalTarget = {...h.meetings.get(targetKey), host_id: 'qa-host'};
  for (const change of [{id: 999}, {agenda: 'another operation'}, {join_url: ''}, {status: 'deleted'}]) {
    h.meetings.set(targetKey, {...originalTarget, ...change});
    assert.equal((await migrate(h, 'qa-fixed')).status, 502);
    assert.equal((await mapping(h)).provider_account_key, SOURCE);
    assert.equal(posts(h).length, 1);
    assert.equal(h.calls.some(call => call.method === 'PATCH'), false);
  }
  h.meetings.set(targetKey, originalTarget);

  // Tarran English regression: the target exists already. Zoom reports a
  // different schedule, but no PATCH, new POST or repeated GET is needed.
  const id = targetMeetings(h)[0].split(':')[1];
  Object.assign(h.meetings.get(`${TARGET}:${id}`), {
    host_id: 'qa-host', topic: 'Zoom retained topic', duration: 45,
    start_time: '2030-01-01T15:00:00Z', type: 2, recurrence: undefined,
  });
  h.calls.length = 0;
  const switched = await migrate(h, 'qa-fixed');
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  assert.equal(posts(h).length, 0);
  assert.equal(targetMeetings(h).length, 1);
  assert.deepEqual(h.calls.filter(call => call.method !== 'GET'), []);
  assert.equal(h.calls.filter(call => call.path === `/v2/meetings/${id}`).length, 1);
  assert.equal((await mapping(h)).zoom_meeting_id, id);
  assert.equal((await receipt(h)).phase, 'COMMITTED');
  assert.equal((await pointer(h)).status, 'ACTIVE');
  assert.deepEqual(legacyWrites(h), []); assert.deepEqual(h.legacy(), legacy);
  assert.deepEqual(await preserved(h), before);
});

test('REVIEW Classes are visible with reasons and cannot be migrated: archived Class, missing host, and an open move to another account', async t => {
  const h = await legacyClass(t, false, { second: true });
  await h.exec("UPDATE classes SET status='ARCHIVED' WHERE id='qa-team'");
  await h.exec(`UPDATE zoom_class_mappings SET zoom_host_id=NULL WHERE class_id='qa-fixed' AND provider_account_key='${SOURCE}'`);
  const listed = await center(h);
  assert.deepEqual(listed.body.summary, { eligible: 0, inProgress: 0, completed: 0, needsReview: 2 });
  assert.deepEqual(rowOf(listed.body, 'qa-team').reasons, ['CLASS_ARCHIVED']);
  assert.deepEqual(rowOf(listed.body, 'qa-fixed').reasons, ['HOST_MISSING']);
  assert.ok(listed.body.classes.every(row => row.action === null));
  const before = await everything(h);
  for (const classId of ['qa-team', 'qa-fixed']) {
    const refused = await migrate(h, classId);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /needs review/);
    assert.equal(refused.body.class.state, 'NEEDS_REVIEW');
  }
  assert.deepEqual(await everything(h), before);
  assert.equal(h.calls.length, 0);
  // A Class this page does not know about is refused, not created.
  assert.equal((await migrate(h, 'no-such-class')).status, 404);
  assert.equal((await migrate(h, '')).status, 400);
  assert.equal((await h.call('qa-admin', 'zoom-migration-center', { action: 'migrate_all' })).status, 400);
});

test('an open Edit Class move from old Account 2 to Account 3 is shown for review and is never resumed or redirected to Account 4', async t => {
  const h = await legacyClass(t);
  const slots = (await h.exec(`SELECT ws.*,pm.provider_account_key FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id WHERE ws.class_id='qa-fixed' ORDER BY ws.id`)).results
    .map(row => ({id:row.id,startDate:String(row.start_date).slice(0,10),startTime:String(row.start_time).slice(0,5),endTime:String(row.end_time).slice(0,5),platformType:'ZOOM',providerAccountKey:row.id==='qa-fixed-slot'?'ZOOM_ACCOUNT_3':row.provider_account_key,assignmentMode:row.assignment_mode,teacherIds:row.assignment_mode==='FIXED'?['qa-junwei']:[],status:'ACTIVE'}));
  const saved = await h.call('qa-admin', 'app', {action:'edit_class',classId:'qa-fixed',name:'QA Zoom',subject:'Math',teacherIds:['qa-junwei','qa-ngck'],startDate:h.today,startTime:'09:00',endTime:'10:00',calendarSyncEnabled:false,weeklySlots:slots});
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const other = zoomAccountMigrationId('qa-fixed', SOURCE, '6262', 'ZOOM_ACCOUNT_3');
  const before = await receipt(h, other);
  const row = rowOf((await center(h)).body, 'qa-fixed');
  assert.equal(row.state, 'NEEDS_REVIEW'); assert.ok(row.reasons.includes('OPEN_MIGRATION_TO_OTHER_ACCOUNT'));
  assert.equal((await migrate(h, 'qa-fixed')).status, 409);
  assert.deepEqual(await receipt(h, other), before);
  assert.equal(await receipt(h), null);
  assert.equal(h.calls.length, 0);
});

test('#356 recovery: a Class whose mapping already switched but whose receipt stayed open is shown IN_PROGRESS and Resume commits with read-backs only', async t => {
  const h = await legacyClass(t);
  assert.equal((await migrate(h, 'qa-fixed')).status, 200);
  const committed = await receipt(h);
  const stale = {...committed, phase: 'VERIFIED'}; delete stale.committedAt; delete stale.committedBy; delete stale.oldMeetingRetained;
  await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?', [JSON.stringify(stale), fixedId]);
  await h.exec("UPDATE class_slot_provider_mappings SET status='DISABLED' WHERE slot_id='qa-fixed-slot'");
  const row = rowOf((await center(h)).body, 'qa-fixed');
  assert.deepEqual([row.state, row.action, row.reasons], ['IN_PROGRESS', 'RESUME', ['MAPPING_SWITCHED_RECEIPT_OPEN']]);
  Object.assign(h.meetings.get(`${TARGET}:${committed.meetingId}`), {duration: 45, topic: 'Different', recurrence: undefined});
  h.calls.length = 0;
  const resumed = await migrate(h, 'qa-fixed');
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.deepEqual(h.calls.filter(call => call.method !== 'GET'), []);
  assert.deepEqual(await pointer(h), { provider_account_key: TARGET, external_resource_id: committed.meetingId, status: 'ACTIVE' });
  assert.equal((await receipt(h)).reconciledFromPhase, 'VERIFIED');
  assert.equal(resumed.body.class.state, 'COMPLETED');
});

test('occurrence-specific Replacement/Extra Bookings on old Account 2 are not migrated as Class meetings', async t => {
  const h = await legacyClass(t);
  const date = h.deps.addDays(h.today, 7);
  await h.exec(`INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,provider_status,provider_account_key,provider_meeting_id,lesson_date,start_time,end_time)VALUES
    ('qa-mc-replacement','qa-fixed','qa-junwei','REPLACEMENT','BOOKED','BOOKED','${SOURCE}','8181',?,'15:00','16:00'),
    ('qa-mc-extra','qa-fixed','qa-junwei','EXTRA','BOOKED','BOOKED','${SOURCE}','8282',?,'17:00','18:00')`, [date, date]);
  const bookings = await rows(h, ['SELECT * FROM zoom_booking_requests ORDER BY id']);
  const listed = await center(h);
  const row = rowOf(listed.body, 'qa-fixed');
  assert.deepEqual(row.meetings.map(m => m.fromMeetingId), ['6262']);
  assert.equal(row.liveBookings, 2); assert.equal(listed.body.retained.liveBookings, 2);
  assert.equal((await migrate(h, 'qa-fixed')).status, 200);
  assert.deepEqual(await rows(h, ['SELECT * FROM zoom_booking_requests ORDER BY id']), bookings);
  assert.equal(targetMeetings(h).length, 1);
  assert.equal(h.calls.some(call => /8181|8282/.test(call.path)), false);
});

test('a Class with two old Account 2 meetings gets one receipt and one new meeting per old meeting, each verified', async t => {
  const h = await legacyClass(t, false, { single: false });
  const row = rowOf((await center(h)).body, 'qa-fixed');
  assert.deepEqual(row.meetings.map(m => m.fromMeetingId), ['5151', '6262']);
  const result = await migrate(h, 'qa-fixed');
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.results.map(r => [r.fromMeetingId, r.status]).sort(), [['5151', 'COMMITTED'], ['6262', 'COMMITTED']]);
  assert.equal(targetMeetings(h).length, 2);
  assert.equal((await mapping(h, 'qa-fixed', 'qa-zoom-sibling-slot')).provider_account_key, TARGET);
  assert.deepEqual(legacyWrites(h), []);
  assert.equal((await migrate(h, 'qa-fixed')).status, 200);
  assert.equal(targetMeetings(h).length, 2);
});

test('staging shape: a Zoom rejection while listing hosts on Account 4 names the step, HTTP status and Zoom code, leaves READY and creates nothing', async t => {
  const h = await legacyClass(t);
  const legacy = h.legacy(), before = await preserved(h);
  h.fail(call => call.account === TARGET && call.path === '/v2/users' && { status: 400, code: 4711 });
  const failed = await migrate(h, 'qa-fixed');
  assert.equal(failed.status, 502);
  assert.equal(failed.body.results[0].failureReason, 'Zoom could not complete the migration request (step: list hosts on the target Zoom account; HTTP 400, Zoom code 4711). The original meeting and association are retained; retry safely, no duplicate meeting will be created.');
  assert.equal(failed.body.error, failed.body.results[0].failureReason);
  // Same persisted state as observed on staging: READY, no hostId, IN_PROGRESS / Resume.
  const state = await receipt(h);
  assert.equal(state.phase, 'READY'); assert.equal(state.hostId, undefined); assert.equal(state.meetingId, undefined);
  assert.deepEqual([failed.body.class.state, failed.body.class.action, failed.body.class.meetings[0].phase], ['IN_PROGRESS', 'RESUME', 'READY']);
  assert.equal(posts(h).length, 0); assert.equal(targetMeetings(h).length, 0);
  assert.equal((await mapping(h)).provider_account_key, SOURCE);
  assert.deepEqual(legacyWrites(h), []); assert.deepEqual(h.legacy(), legacy); assert.deepEqual(await preserved(h), before);
  // Once the account is fixed, one Resume creates exactly one meeting.
  h.fail(null);
  assert.equal((await migrate(h, 'qa-fixed')).status, 200);
  assert.equal(posts(h).length, 1); assert.equal(targetMeetings(h).length, 1);
});

test('staging shape: an explicit Zoom rejection of the create call resets to READY, names the create step and code, and creates nothing', async t => {
  const h = await legacyClass(t);
  h.fail(call => call.account === TARGET && call.method === 'POST' && { status: 400, code: 4711 });
  const failed = await migrate(h, 'qa-fixed');
  assert.equal(failed.status, 502);
  assert.match(failed.body.error, /\(step: create the new meeting; HTTP 400, Zoom code 4711\)/);
  const state = await receipt(h);
  assert.equal(state.phase, 'READY'); assert.equal(state.hostId, undefined);
  assert.equal(targetMeetings(h).length, 0);
  assert.equal((await mapping(h)).provider_account_key, SOURCE);
  assert.deepEqual(legacyWrites(h), []);
});

test('access denied on Account 4 keeps its own wording and adds the failing step and Zoom code', async t => {
  const h = await legacyClass(t);
  h.fail(call => call.account === TARGET && call.path === '/v2/users' && { status: 401, code: 124 });
  const denied = await migrate(h, 'qa-fixed');
  assert.equal(denied.body.error, 'Zoom denied access to the target account (step: list hosts on the target Zoom account; HTTP 401, Zoom code 124). The original meeting and association are retained.');
  assert.equal((await receipt(h)).phase, 'READY');
});

test('pure planner: source and target are fixed server constants, and only ELIGIBLE meetings get a receipt', () => {
  assert.equal(ZOOM_MIGRATION_CENTER_SOURCE, SOURCE); assert.equal(ZOOM_MIGRATION_CENTER_TARGET, TARGET);
  const input = {
    today: '2026-12-01',
    classes: [{ id: 'c1', name: 'One', subject: 'Math', status: 'ACTIVE' }],
    mappings: [{ provider_account_key: SOURCE, zoom_meeting_id: '11', class_id: 'c1', class_slot_id: 's1', zoom_host_id: 'h', disposition: 'LINKED' }],
    slotPointers: [{ slot_id: 's1', class_id: 'c1', provider: 'ZOOM', provider_account_key: SOURCE, external_resource_id: '11', status: 'ACTIVE' }],
  };
  const centerView = zoomMigrationCenter(input);
  assert.deepEqual(input.mappings[0].provider_account_key, SOURCE, 'input not mutated');
  const plan = planZoomMigrationCenterStart({ center: centerView, classId: 'c1', actorId: 'admin', previousSlots: [{ id: 's1', provider_account_key: SOURCE, external_resource_id: '11' }],
    mappings: input.mappings, receipts: [], operationId: () => 'op-1' });
  assert.deepEqual(plan.migrationIds, [zoomAccountMigrationId('c1', SOURCE, '11', TARGET)]);
  assert.deepEqual(plan.inserts[0].state, { phase: 'READY', operationId: 'op-1', classId: 'c1', fromAccount: SOURCE, fromMeetingId: '11', fromHostId: 'h', toAccount: TARGET, slotIds: ['s1'], requestedBy: 'admin' });
  assert.deepEqual(plan.pointerSlotIds, ['s1']);
  // A slot that changed since the inventory read stops the request instead of guessing.
  assert.equal(planZoomMigrationCenterStart({ center: centerView, classId: 'c1', actorId: 'admin', previousSlots: [], mappings: input.mappings, receipts: [] }).error.status, 409);
});

test('source pins: the page is Main Admin only and temporary; the route takes only a classId and never deletes or cancels a meeting', async () => {
  const [page, route, component, worker] = await Promise.all([read('app/page.tsx'), read('app/api/zoom-migration-center/route.ts'), read('components/zoom-migration-center.tsx'), read('worker/index.ts')]);
  // Teachers of a migrated Class get the same live refresh as a saved Class's Zoom sync.
  assert.match(worker, /url\.pathname === "\/api\/zoom-migration-center"[\s\S]*?body = \{ action: "sync_saved_class_zoom", classId: submitted\.classId \}/);
  assert.match(page, /\{ id: "zoomMigration", icon: Video, admin: true \}/);
  assert.match(page, /view === "zoomMigration" && canOpenZoomMigrationCenter && <ZoomMigrationCenter/);
  assert.match(route, /user\.role !== "MAIN_ADMIN" \|\| user\.actorRole !== "MAIN_ADMIN"/);
  assert.doesNotMatch(route, /body\.(sourceAccount|targetAccount|meetingId|mappingId|status|fromAccount|toAccount)/);
  assert.doesNotMatch(route, /deleteZoomMeeting|DELETE FROM|cancel/i);
  assert.doesNotMatch(component, /\/api\/app/);
  assert.doesNotMatch(component, /AlertDialog|setConfirm/);
  assert.match(component, /onClick=\{\(\) => void start\(\[row.classId\]\)/);
  assert.match(component, /Copy & Switch/);
  assert.match(component, /schedule equivalence is not checked/i);
});

// Exercise the actual page navigation/filter/render expressions and shared
// desktop/mobile sidebar without mounting the migration component or calling APIs.
async function migrationUiFixture(enabled, role) {
  const page = await read('app/page.tsx');
  const navSource = page.match(/  const canOpenZoomMigrationCenter = [\s\S]*?  const visible = [^\n]+;/)?.[0];
  assert.ok(navSource, 'page visibility and navigation declarations found');
  const user = { username: 'QA', role, zoomSchedulingEnabled: true };
  const navIcons = ['LayoutDashboard', 'CalendarDays', 'Video', 'Users', 'UserRoundPlus', 'BookOpen', 'QrCode', 'History', 'BarChart3', 'RotateCcw', 'Settings'];
  const deps = { ...Object.fromEntries(navIcons.map(name => [name, icons[name]])), UI_FEATURE_FLAGS: { zoomMigrationCenter: enabled }, user };
  const navigation = component(navSource, deps, '{visible, canOpenZoomMigrationCenter}');
  const sidebar = component(await read('components/application-sidebar.tsx'), {}, 'exports.ApplicationSidebar');
  return { page, deps, user, sidebar, ...navigation };
}

test('Migration Center UI flag defaults off and does not load backend code', async () => {
  const source = await read('lib/ui-feature-flags.ts');
  const flags = component(source, {}, 'exports.UI_FEATURE_FLAGS');
  assert.equal(flags.zoomMigrationCenter, false);
  assert.doesNotMatch(source, /\bimport\b|fetch\(|process\.env|localStorage/);
  assert.match(await read('app/page.tsx'), /import \{ UI_FEATURE_FLAGS \} from "@\/lib\/ui-feature-flags"/);
});

test('desktop and mobile sidebar hide Migration Center by default and restore it only for Main Admin', async () => {
  for (const role of ['MAIN_ADMIN', 'TEACHER']) {
    for (const enabled of [false, true]) {
      const ui = await migrationUiFixture(enabled, role);
      const allowed = enabled && role === 'MAIN_ADMIN';
      for (const mobileNav of [false, true]) {
        const html = renderToStaticMarkup(createElement(ui.sidebar, {
          items: ui.visible.map(item => ({ ...item, label: item.id === 'zoomMigration' ? 'Zoom Migration Center' : item.id })),
          active: 'dashboard', mobileNav, user: ui.user, onNavigate() {}, onLogout() {},
        }));
        assert.equal(html.includes('Zoom Migration Center'), allowed, `${role}, enabled=${enabled}, mobile=${mobileNav}`);
        assert.match(html, />zoom<\/button>/, 'Zoom Schedule remains visible');
        for (const id of ['classes', 'timetable', 'attendance', 'history', 'settings']) assert.ok(ui.visible.some(item => item.id === id));
      }
    }
    const off = await migrationUiFixture(false, role), on = await migrationUiFixture(true, role);
    assert.deepEqual(off.visible.map(item => item.id), on.visible.filter(item => item.id !== 'zoomMigration').map(item => item.id));
  }
});

test('hidden Migration Center rejects navigation and rendering; flag-on retains Main Admin-only access', async () => {
  for (const role of ['MAIN_ADMIN', 'TEACHER']) {
    for (const enabled of [false, true]) {
      const ui = await migrationUiFixture(enabled, role);
      const allowed = enabled && role === 'MAIN_ADMIN';
      const navigated = [];
      const callback = ui.page.match(/onNavigate=\{(target=>\{[\s\S]*?)\}\}/)?.[1];
      assert.ok(callback);
      const navigate = component(`const navigate = ${callback}};`, {
        canOpenZoomMigrationCenter: ui.canOpenZoomMigrationCenter,
        reportPage: false, view: 'dashboard',
        setHistoryContextClassId() {}, setReturnClassId() {}, setMobileNav() {},
        setView: id => navigated.push(id),
      }, 'navigate');
      navigate('zoomMigration');
      assert.deepEqual(navigated, allowed ? ['zoomMigration'] : []);
      navigate('zoom');
      assert.equal(navigated.at(-1), 'zoom', 'normal Zoom navigation unchanged');

      const renderExpression = ui.page.match(/\{(view === "zoomMigration"[^\n]+<ZoomMigrationCenter[^\n]+)\}/)?.[1];
      assert.ok(renderExpression);
      let mounted = 0;
      const render = component(`const render = () => (${renderExpression});`, {
        view: 'zoomMigration', canOpenZoomMigrationCenter: ui.canOpenZoomMigrationCenter,
        load() { throw new Error('UI check must not load data'); },
        ZoomMigrationCenter() { mounted++; return createElement('div', null, 'Migration page'); },
      }, 'render');
      assert.equal(renderToStaticMarkup(render()), allowed ? '<div>Migration page</div>' : '');
      assert.equal(mounted, allowed ? 1 : 0);
    }
  }
});

const tarranSource = '89136577092', tarranWrong = '87401425288';
const recoverTarran = (h, classId = 'qa-fixed', actor = 'qa-admin', cookie) =>
  h.call(actor, 'zoom-migration-center', { action: 'recover_tarran_host', classId }, cookie);

async function completedTarran(t, postgres) {
  const h = await legacyClass(t, postgres);
  const old = h.meetings.get(`${SOURCE}:6262`);
  h.meetings.delete(`${SOURCE}:6262`);
  h.meetings.set(`${SOURCE}:${tarranSource}`, { ...old, id: Number(tarranSource) });
  h.meetings.set(`${TARGET}:${tarranWrong}`, { ...old, id: Number(tarranWrong), host_id: 'shared-owner' });
  h.usersByAccount.set(TARGET, [
    { id: 'shared-owner', email: 'onlinezoomtuition@gmail.com', type: 2 },
    { id: 'tarran-target-host', email: 'onlinezoomtuition02@gmail.com', type: 2 },
  ]);
  await h.exec("UPDATE classes SET name='Tarran',subject='English' WHERE id='qa-fixed'");
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key=?,zoom_meeting_id=?,zoom_host_id='shared-owner' WHERE class_slot_id='qa-fixed-slot'", [TARGET, tarranWrong]);
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key=?,external_resource_id=? WHERE slot_id='qa-fixed-slot'", [TARGET, tarranWrong]);
  const originalId = zoomAccountMigrationId('qa-fixed', SOURCE, tarranSource, TARGET);
  const original = { phase: 'COMMITTED', operationId: 'previous-attempt', classId: 'qa-fixed', fromAccount: SOURCE, toAccount: TARGET,
    fromMeetingId: tarranSource, meetingId: tarranWrong, hostId: 'shared-owner', slotIds: ['qa-fixed-slot'], oldMeetingRetained: true };
  await h.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,'qa-admin','ZOOM_ACCOUNT_MIGRATION','CLASS','qa-fixed',?)", [originalId, JSON.stringify(original)]);
  return { h, originalId, original };
}

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} Tarran recovery reconciles a lost POST, verifies the correct host and preserves the original meetings and history`, async t => {
  const { h, originalId, original } = await completedTarran(t, postgres);
  const before = await preserved(h);
  const existingMeetings = structuredClone(h.meetings);
  h.loseResponse('POST');
  const lost = await recoverTarran(h);
  assert.equal(lost.status, 502, JSON.stringify(lost.body));
  assert.equal((await mapping(h)).zoom_meeting_id, tarranWrong);
  assert.equal((await pointer(h)).external_resource_id, tarranWrong);
  assert.equal((await migrate(h, 'qa-fixed')).body.class.state, 'COMPLETED');
  assert.equal(posts(h).length, 1);

  const retry = await recoverTarran(h);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  const meetingId = retry.body.meetingId;
  assert.deepEqual(posts(h).map(call => [call.account, call.path]), [[TARGET, '/v2/users/tarran-target-host/meetings']]);
  assert.equal(h.meetings.get(`${TARGET}:${meetingId}`).host_id, 'tarran-target-host');
  assert.deepEqual(await mapping(h), { provider_account_key: TARGET, zoom_meeting_id: meetingId, zoom_host_id: 'tarran-target-host', class_slot_id: 'qa-fixed-slot', disposition: 'LINKED' });
  assert.deepEqual(await pointer(h), { provider_account_key: TARGET, external_resource_id: meetingId, status: 'ACTIVE' });
  assert.deepEqual(await preserved(h), before);
  assert.deepEqual(await receipt(h, originalId), original);
  assert.equal(h.providerCalls(), 0);
  for (const [key, meeting] of existingMeetings) assert.deepEqual(h.meetings.get(key), meeting);
  assert.ok(h.calls.every(call => call.account === TARGET && ['GET', 'POST'].includes(call.method)));
  assert.deepEqual(rowOf((await center(h)).body, 'qa-fixed').completed.map(row => [row.newMeetingId, row.activeOnTarget]), [[meetingId, true]]);

  const providerCallCount = h.calls.length;
  assert.equal((await recoverTarran(h)).body.meetingId, meetingId);
  assert.equal(h.calls.length, providerCallCount);
});

test('Tarran recovery rejects non-admins, unrelated classes and stale pointers, and stops for an ineligible host', async t => {
  const { h } = await completedTarran(t);
  const before = await everything(h);
  assert.equal((await recoverTarran(h, 'qa-fixed', 'ngck')).status, 403);
  assert.equal((await recoverTarran(h, 'qa-fixed', 'qa-admin', await h.teacherView('ngck'))).status, 403);
  assert.equal((await recoverTarran(h, 'qa-team')).status, 409);
  assert.deepEqual(await everything(h), before);
  assert.equal(h.calls.length, 0);
  h.usersByAccount.set(TARGET, [{ id: 'wrong', email: 'onlinezoomtuition02@gmail.com', type: 1 }]);
  const blocked = await recoverTarran(h);
  assert.equal(blocked.status, 502);
  assert.match(blocked.body.failureReason, /inactive or ineligible/);
  assert.equal((await mapping(h)).zoom_meeting_id, tarranWrong);
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='changed' WHERE slot_id='qa-fixed-slot'");
  const stale = await recoverTarran(h);
  assert.equal(stale.status, 502);
  assert.match(stale.body.failureReason, /no longer owns/);
  assert.equal(posts(h).length, 0);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} CREATED wrong-host recovery preserves both meetings and atomically switches after lost POST retry`, async t => {
  const { h, originalId } = await completedTarran(t, postgres);
  await h.exec("DELETE FROM audit_logs WHERE id=?", [originalId]);
  const oldId = '82704222860', wrongId = '83637823619';
  const old = structuredClone(h.meetings.get(`${SOURCE}:${tarranSource}`));
  const wrong = structuredClone(h.meetings.get(`${TARGET}:${tarranWrong}`));
  h.meetings.set(`${SOURCE}:${oldId}`, { ...old, id: Number(oldId) });
  h.meetings.set(`${TARGET}:${wrongId}`, { ...wrong, id: Number(wrongId) });
  await h.exec("UPDATE classes SET name='2027 S1C 高一商科经济学补习 [许老师]',subject='Economics' WHERE id='qa-fixed'");
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key=?,zoom_meeting_id=?,zoom_host_id='qa-host' WHERE class_slot_id='qa-fixed-slot'", [SOURCE, oldId]);
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='DISABLED' WHERE slot_id='qa-fixed-slot'", [oldId]);
  const id = zoomAccountMigrationId('qa-fixed', SOURCE, oldId, TARGET);
  const initial = { phase:'CREATED',operationId:'incorrect-attempt',classId:'qa-fixed',fromAccount:SOURCE,toAccount:TARGET,
    fromMeetingId:oldId,fromHostId:'qa-host',meetingId:wrongId,hostId:'shared-owner',slotIds:['qa-fixed-slot'] };
  await h.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,'qa-admin','ZOOM_ACCOUNT_MIGRATION','CLASS','qa-fixed',?)", [id,JSON.stringify(initial)]);
  const recover = () => h.call('qa-admin','zoom-migration-center',{action:'recover_created_host',classId:'qa-fixed'});
  const before = await preserved(h), meetings = structuredClone(h.meetings);
  const originalMapping = await mapping(h), originalPointer = await pointer(h);
  h.loseResponse('POST');
  assert.equal((await recover()).status,502);
  assert.deepEqual(await mapping(h),originalMapping);
  assert.deepEqual(await pointer(h),originalPointer);
  // A changed pointer blocks reconciliation and leaves both mapping and receipt pending.
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='changed' WHERE slot_id='qa-fixed-slot'");
  assert.equal((await recover()).status,409);
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id=? WHERE slot_id='qa-fixed-slot'",[oldId]);
  // Change the pointer after the engine reads its frame but before publication.
  // The transaction guard must roll back both the receipt and mapping switch.
  let raced = false;
  h.hook(async call => {
    if (!raced && call.method==='GET' && call.path.startsWith('/v2/meetings/') && call.path!==`/v2/meetings/${wrongId}`) {
      raced = true;
      await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='raced' WHERE slot_id='qa-fixed-slot'");
    }
  });
  assert.equal((await recover()).status,502);
  h.hook(null);
  assert.ok(raced);
  assert.deepEqual(await mapping(h),originalMapping);
  assert.notEqual((await receipt(h,id)).phase,'COMMITTED');
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id=? WHERE slot_id='qa-fixed-slot'",[oldId]);
  const observations = [];
  h.hook(async call => {
    if(call.method==='GET' && call.path.startsWith('/v2/meetings/') && call.path!==`/v2/meetings/${wrongId}`)
      observations.push([await mapping(h),await pointer(h)]);
  });
  const result = await recover();
  h.hook(null);
  assert.equal(result.status,200,JSON.stringify(result.body));
  const meetingId = result.body.meetingId;
  assert.ok(observations.length && observations.every(([m,p])=>m.zoom_meeting_id===oldId && p.external_resource_id===oldId && p.status==='DISABLED'));
  assert.equal((await mapping(h)).zoom_meeting_id,meetingId);
  assert.equal((await mapping(h)).zoom_host_id,'tarran-target-host');
  assert.equal((await mapping(h)).provider_account_key,TARGET);
  assert.equal((await pointer(h)).external_resource_id,meetingId);
  assert.equal((await pointer(h)).status,'ACTIVE');
  assert.deepEqual(await preserved(h),before);
  for(const [key,value] of meetings) assert.deepEqual(h.meetings.get(key),value);
  assert.deepEqual(posts(h).map(call=>[call.account,call.path]),[[TARGET,'/v2/users/tarran-target-host/meetings']]);
  assert.ok(h.calls.every(call=>call.account===TARGET && ['GET','POST'].includes(call.method)));
  assert.deepEqual((await receipt(h,id)).previousAttempt,initial);
  assert.equal((await receipt(h,id)).phase,'COMMITTED');
  assert.equal(rowOf((await center(h)).body,'qa-fixed').state,'COMPLETED');
  const calls = h.calls.length;
  assert.equal((await recover()).body.meetingId,meetingId);
  assert.equal(h.calls.length,calls);
  assert.equal(h.providerCalls(),0);
});
