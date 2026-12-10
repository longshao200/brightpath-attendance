import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { planZoomAccountMigrations, zoomAccountMigrationId, zoomAccountRevertCandidates, zoomAccountRevertId } from '../lib/zoom-account-migration.mjs';

// Owner request 2026-12-07: move Classes back from the new Zoom Account 2
// (ZOOM_ACCOUNT_4) to their ORIGINAL old Zoom Account 2 (ZOOM_ACCOUNT_2)
// meeting, which every migration retained. The revert only reads Zoom and
// switches BrightPath's mapping and Weekly Slot pointers back.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const plain = row => row && {...row};
const rows = async (h, queries) => Promise.all(queries.map(async sql => (await h.exec(sql)).results.map(plain)));
const SOURCE = 'ZOOM_ACCOUNT_2', TARGET = 'ZOOM_ACCOUNT_4';
const fixedId = zoomAccountMigrationId('qa-fixed', SOURCE, '6262', TARGET);

const center = h => h.call('qa-admin', 'zoom-migration-center');
const migrate = (h, classId = 'qa-fixed') => h.call('qa-admin', 'zoom-migration-center', {action:'migrate_class', classId});
const preview = (h, classId = 'qa-fixed', actor = 'qa-admin', cookie) => h.call(actor, 'zoom-migration-center', {action:'revert_preview', classId}, cookie);
const revert = (h, classId = 'qa-fixed', extra = {}, actor = 'qa-admin', cookie) => h.call(actor, 'zoom-migration-center', {action:'revert_to_source', classId, ...extra}, cookie);
const receipt = async (h, id = fixedId) => { const row = (await h.exec('SELECT metadata FROM audit_logs WHERE id=?', [id])).results[0]; return row ? JSON.parse(row.metadata) : null; };
const mapping = async (h, slotId = 'qa-fixed-slot') => plain((await h.exec('SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,disposition,zoom_topic_snapshot FROM zoom_class_mappings WHERE class_slot_id=?', [slotId])).results[0]);
const pointer = async (h, slotId = 'qa-fixed-slot') => plain((await h.exec('SELECT provider_account_key,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id=?', [slotId])).results[0]);
const writes = h => h.calls.filter(call => call.method !== 'GET');
const rowOf = (body, classId) => body.classes.find(row => row.classId === classId);
const meetingsSnapshot = h => new Map([...h.meetings.entries()].map(([key, value]) => [key, structuredClone(value)]));

// Class record and history the revert must leave exactly as they are.
const preserved = h => rows(h, [
  'SELECT * FROM classes ORDER BY id', 'SELECT * FROM class_teachers ORDER BY class_id,teacher_id', 'SELECT * FROM class_slot_teachers ORDER BY slot_id,teacher_id',
  'SELECT * FROM enrolments ORDER BY id', 'SELECT * FROM class_weekly_slots ORDER BY id', 'SELECT * FROM lesson_instances ORDER BY id',
  'SELECT * FROM attendance_records ORDER BY id', 'SELECT * FROM attendance_sessions ORDER BY id', 'SELECT * FROM lesson_calendar_links ORDER BY id',
  'SELECT * FROM zoom_booking_requests ORDER BY id',
]);
const everything = async h => [...await preserved(h), ...await rows(h, ['SELECT * FROM zoom_class_mappings ORDER BY provider_account_key,zoom_meeting_id', 'SELECT * FROM class_slot_provider_mappings ORDER BY slot_id', 'SELECT id,action,metadata FROM audit_logs ORDER BY id'])];

/** qa-fixed on old Account 2 meeting 6262 (host qa-host) with a held lesson and Lesson Note, then moved to Account 4. */
async function movedClass(t, postgres = false, { single = true } = {}) {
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
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('qa-rv-held','qa-fixed','qa-fixed-slot','qa-junwei','REGULAR','COMPLETED',?,'09:00','10:00',0)", [held]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at,closed_at)VALUES('qa-rv-session','qa-rv-held','qa-fixed','qa-junwei','qa-rv-hash','QARV','CLOSED','Covered chapter 4',?,?)", [`${held}T03:00:00Z`, `${held}T03:00:00Z`]);
  h.beforeMove = await preserved(h);
  const moved = await migrate(h);
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  h.newMeetingId = (await receipt(h)).meetingId;
  assert.equal((await mapping(h)).provider_account_key, TARGET);
  h.calls.length = 0;
  return h;
}

/** A REVIEW case: preview and revert both refuse with the reason, write nothing and send no Zoom write. */
async function assertRefused(h, reason) {
  const before = await everything(h), meetings = meetingsSnapshot(h);
  for (const call of [preview, revert]) {
    const result = await call(h);
    assert.equal(result.body.status, 'REVIEW', JSON.stringify(result.body));
    assert.ok(result.body.items[0].reasons.includes(reason), JSON.stringify(result.body.items[0].reasons));
    if (call === revert) assert.equal(result.status, 409);
  }
  assert.deepEqual(await everything(h), before);
  assert.deepEqual(writes(h), []);
  assert.deepEqual(meetingsSnapshot(h), meetings);
}

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} revert points the Class back at its original old Account 2 meeting with Zoom reads only, keeps both meetings and all history, and is idempotent`, async t => {
  const h = await movedClass(t, postgres);
  const meetings = meetingsSnapshot(h);

  // Preview: database reads plus one GET of the original meeting; nothing written.
  const before = await everything(h);
  const seen = await preview(h);
  assert.equal(seen.status, 200, JSON.stringify(seen.body));
  assert.equal(seen.body.status, 'READY');
  assert.deepEqual(seen.body.items.map(item => [item.status, item.fromMeetingId, item.currentMeetingId, item.slotIds, item.reasons]), [['READY', '6262', h.newMeetingId, ['qa-fixed-slot'], []]]);
  assert.deepEqual(await everything(h), before);
  assert.deepEqual(h.calls.map(call => [call.account, call.method, call.path]), [[SOURCE, 'GET', '/v2/meetings/6262']]);

  // Revert: client-supplied IDs are ignored; only classId counts.
  h.calls.length = 0;
  const done = await revert(h, 'qa-fixed', { meetingId: '999', toAccount: 'ZOOM_ACCOUNT_1', fromMeetingId: '5151' });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, 'REVERTED');
  assert.deepEqual(writes(h), []);
  assert.ok(h.calls.every(call => call.account === SOURCE && call.method === 'GET'));
  assert.deepEqual(await mapping(h), { provider_account_key: SOURCE, zoom_meeting_id: '6262', zoom_host_id: 'qa-host', class_slot_id: 'qa-fixed-slot', disposition: 'LINKED', zoom_topic_snapshot: 'QA Zoom · Math' });
  assert.deepEqual(await pointer(h), { provider_account_key: SOURCE, external_resource_id: '6262', status: 'ACTIVE' });
  // Both meetings still exist and were not changed; the Class record and its history were not touched.
  assert.deepEqual(meetingsSnapshot(h), meetings);
  assert.ok(h.meetings.has(`${TARGET}:${h.newMeetingId}`));
  assert.deepEqual(await preserved(h), h.beforeMove);
  assert.ok((await preserved(h))[7].some(row => row.lesson_note === 'Covered chapter 4'));

  // Receipts: the original move is kept and marked reverted; the revert has its own receipt.
  const moved = await receipt(h);
  assert.equal(moved.phase, 'COMMITTED'); assert.equal(moved.meetingId, h.newMeetingId); assert.equal(typeof moved.revertedAt, 'string');
  const reverted = await receipt(h, zoomAccountRevertId(fixedId));
  assert.deepEqual([reverted.phase, reverted.fromAccount, reverted.fromMeetingId, reverted.toAccount, reverted.toMeetingId, reverted.providerWrites],
    ['COMMITTED', TARGET, h.newMeetingId, SOURCE, '6262', 0]);
  assert.deepEqual(reverted.retainedMeetingIds, [h.newMeetingId]);

  // Repeating it makes no Zoom call and changes nothing.
  h.calls.length = 0;
  const snapshot = await everything(h);
  const again = await revert(h);
  assert.equal(again.status, 200); assert.equal(again.body.status, 'REVERTED');
  assert.deepEqual(h.calls, []);
  assert.deepEqual(await everything(h), snapshot);

  // The Migration Center shows the Class for review and will not move it forward again by accident.
  const row = rowOf((await center(h)).body, 'qa-fixed');
  assert.equal(row.state, 'NEEDS_REVIEW'); assert.ok(row.reasons.includes('MIGRATION_REVERTED'));
  assert.equal(typeof row.completed[0].revertedAt, 'string');
  const forward = await migrate(h);
  assert.equal(forward.status, 409);
  assert.deepEqual(await mapping(h).then(m => [m.provider_account_key, m.zoom_meeting_id]), [SOURCE, '6262']);
  assert.deepEqual(writes(h), []);
});

test('permissions: Teachers, Main Admin in Teacher View and signed-out requests cannot preview or revert; nothing is written and Zoom is not called', async t => {
  const h = await movedClass(t);
  const before = await everything(h);
  for (const [actor, cookie, status] of [['ngck', undefined, 403], ['junwei', undefined, 403], ['nobody', undefined, 401], ['qa-admin', await h.teacherView('ngck'), 403]]) {
    assert.equal((await preview(h, 'qa-fixed', actor, cookie)).status, status, actor);
    assert.equal((await revert(h, 'qa-fixed', {}, actor, cookie)).status, status, actor);
  }
  assert.deepEqual(await everything(h), before);
  assert.deepEqual(h.calls, []);
});

test('fail closed: the original meeting is missing on old Account 2', async t => {
  const h = await movedClass(t);
  h.meetings.delete(`${SOURCE}:6262`);
  await assertRefused(h, 'ORIGINAL_MEETING_MISSING');
});

test('fail closed: the original meeting now has a different host', async t => {
  const h = await movedClass(t);
  h.meetings.get(`${SOURCE}:6262`).host_id = 'someone-else';
  await assertRefused(h, 'ORIGINAL_HOST_CHANGED');
});

test('fail closed: the original series has no upcoming dates left', async t => {
  const h = await movedClass(t);
  h.meetings.get(`${SOURCE}:6262`).occurrences = [{ occurrence_id: 'past', start_time: '2020-01-01T01:00:00Z', duration: 60, status: 'available' }];
  await assertRefused(h, 'ORIGINAL_SERIES_HAS_NO_UPCOMING_DATES');
});

test('fail closed: the Weekly Schedule pointer changed after the move', async t => {
  const h = await movedClass(t);
  await h.exec("UPDATE class_slot_provider_mappings SET status='DISABLED' WHERE slot_id='qa-fixed-slot'");
  await assertRefused(h, 'WEEKLY_SCHEDULES_CHANGED');
});

test('fail closed: an archived Class is listed for review and not reverted', async t => {
  const h = await movedClass(t);
  await h.exec("UPDATE classes SET status='ARCHIVED' WHERE id='qa-fixed'");
  await assertRefused(h, 'CLASS_ARCHIVED');
});

test('fail closed: a live upcoming Replacement on the new meeting would not carry over', async t => {
  const h = await movedClass(t);
  const date = h.deps.addDays(h.today, 7);
  await h.exec(`INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,provider_status,provider_account_key,provider_meeting_id,provider_meeting_kind,lesson_date,start_time,end_time)
    VALUES('qa-rv-booking','qa-fixed','qa-junwei','REPLACEMENT','BOOKED','BOOKED','${TARGET}',?,'RECURRING',?,'15:00','16:00')`, [h.newMeetingId, date]);
  await assertRefused(h, 'LIVE_BOOKING_ON_NEW_MEETING');
});

test('fail closed: upcoming lesson-level Zoom state (soft cancel/restore) on the new meeting would not carry over', async t => {
  const h = await movedClass(t);
  const lesson = (await h.exec("SELECT id FROM lesson_instances WHERE class_id='qa-fixed' AND lesson_date>=? ORDER BY lesson_date LIMIT 1", [h.today])).results[0];
  assert.ok(lesson);
  await h.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES ('qa-rv-v3','qa-admin','ZOOM_LIFECYCLE_V3','LESSON_INSTANCE',?,?)",
    [lesson.id, JSON.stringify({ resource: { account: TARGET, meetingId: h.newMeetingId }, phase: 'SOFT_CANCELLED' })]);
  await assertRefused(h, 'UPCOMING_OCCURRENCE_STATE_ON_NEW_MEETING');
});

test('a past occurrence receipt on the new meeting does not block the revert', async t => {
  const h = await movedClass(t);
  await h.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES ('qa-rv-old-occ','qa-admin','ZOOM_OCCURRENCE_CANCEL_TARGET','ZOOM_OCCURRENCE',?,?)",
    [`qa-fixed:qa-fixed-slot:2020-01-02:09:00`, JSON.stringify({ meetingId: h.newMeetingId })]);
  const done = await revert(h);
  assert.equal(done.body.status, 'REVERTED', JSON.stringify(done.body));
});

test('schedule differences on the original meeting are reported as a warning and keep the original meeting topic as the snapshot', async t => {
  const h = await movedClass(t);
  h.meetings.get(`${SOURCE}:6262`).topic = 'Old topic';
  const seen = await preview(h);
  assert.equal(seen.body.status, 'READY');
  assert.match(seen.body.items[0].scheduleWarning, /topic/);
  const done = await revert(h);
  assert.equal(done.body.status, 'REVERTED', JSON.stringify(done.body));
  assert.equal((await mapping(h)).zoom_topic_snapshot, 'Old topic');
  assert.ok((await receipt(h, zoomAccountRevertId(fixedId))).scheduleWarnings.includes('topic'));
  assert.deepEqual(writes(h), []);
});

test('concurrent revert requests revert once and both report REVERTED', async t => {
  const h = await movedClass(t);
  const [a, b] = await Promise.all([revert(h), revert(h)]);
  assert.deepEqual([a.body.status, b.body.status], ['REVERTED', 'REVERTED'], JSON.stringify([a.body, b.body]));
  assert.equal((await h.exec("SELECT COUNT(*) AS n FROM audit_logs WHERE action='ZOOM_ACCOUNT_REVERT'")).results[0].n * 1, 1);
  assert.deepEqual([(await mapping(h)).zoom_meeting_id, (await pointer(h)).external_resource_id], ['6262', '6262']);
  assert.deepEqual(writes(h), []);
});

test('a Class that moved two old meetings reverts each one to its own original meeting', async t => {
  const h = await movedClass(t, false, { single: false });
  const done = await revert(h);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body.items.map(item => [item.fromMeetingId, item.status]).sort(), [['5151', 'REVERTED'], ['6262', 'REVERTED']]);
  assert.deepEqual([(await mapping(h)).zoom_meeting_id, (await mapping(h, 'qa-zoom-sibling-slot')).zoom_meeting_id].sort(), ['5151', '6262']);
  assert.deepEqual([(await pointer(h)).provider_account_key, (await pointer(h, 'qa-zoom-sibling-slot')).provider_account_key], [SOURCE, SOURCE]);
  assert.deepEqual(writes(h), []);
});

test('a Class with no completed move to the new account has nothing to revert', async t => {
  const h = await zoomRepairFixture(t);
  const result = await revert(h);
  assert.equal(result.status, 409);
  assert.equal(result.body.status, 'NOTHING_TO_REVERT');
  assert.deepEqual(h.calls, []);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'} after a Tarran host recovery the revert starts from the recovered meeting and keeps all three meetings`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  const source = '89136577092', wrong = '87401425288';
  const old = {...structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151')), id: Number(source), join_url: `https://zoom.us/j/${source}?pwd=qa`};
  h.meetings.delete(`${SOURCE}:5151`);
  h.meetings.set(`${SOURCE}:${source}`, old);
  h.meetings.set(`${TARGET}:${wrong}`, { ...structuredClone(old), id: Number(wrong), host_id: 'shared-owner' });
  h.usersByAccount.set(TARGET, [{ id: 'shared-owner', email: 'onlinezoomtuition@gmail.com', type: 2 }, { id: 'tarran-target-host', email: 'onlinezoomtuition02@gmail.com', type: 2 }]);
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key=?,zoom_meeting_id=?,zoom_host_id='shared-owner' WHERE class_slot_id='qa-fixed-slot'", [TARGET, wrong]);
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key=?,external_resource_id=? WHERE slot_id='qa-fixed-slot'", [TARGET, wrong]);
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key='ZOOM_ACCOUNT_1' WHERE class_slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1' WHERE slot_id='qa-zoom-sibling-slot'");
  const originalId = zoomAccountMigrationId('qa-fixed', SOURCE, source, TARGET);
  await h.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,'qa-admin','ZOOM_ACCOUNT_MIGRATION','CLASS','qa-fixed',?)", [originalId, JSON.stringify({
    phase: 'COMMITTED', operationId: 'previous-attempt', classId: 'qa-fixed', fromAccount: SOURCE, toAccount: TARGET, fromMeetingId: source, fromHostId: 'qa-host',
    meetingId: wrong, hostId: 'shared-owner', slotIds: ['qa-fixed-slot'], oldMeetingRetained: true })]);
  const recovered = await h.call('qa-admin', 'zoom-migration-center', { action: 'recover_tarran_host', classId: 'qa-fixed' });
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  const meetings = meetingsSnapshot(h);
  h.calls.length = 0;

  const done = await revert(h);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body.items.map(item => [item.fromMeetingId, item.currentMeetingId, item.status]), [[source, recovered.body.meetingId, 'REVERTED']]);
  assert.deepEqual([(await mapping(h)).provider_account_key, (await mapping(h)).zoom_meeting_id, (await mapping(h)).zoom_host_id], [SOURCE, source, 'qa-host']);
  assert.deepEqual(writes(h), []);
  assert.deepEqual(meetingsSnapshot(h), meetings);
  assert.deepEqual((await receipt(h, zoomAccountRevertId(originalId))).retainedMeetingIds, [wrong, recovered.body.meetingId]);
});

test('pure: revert candidates are committed old -> new moves of this Class, following a committed host recovery; the planner refuses a reverted move', () => {
  const base = { phase: 'COMMITTED', classId: 'c', fromAccount: SOURCE, toAccount: TARGET, fromMeetingId: '1', fromHostId: 'h1', meetingId: '2', hostId: 'h2', slotIds: ['s'] };
  const receipts = [
    { id: 'm', state: base },
    { id: 'r', state: { phase: 'COMMITTED', hostRecoveryOf: 'm', classId: 'c', fromAccount: TARGET, toAccount: TARGET, meetingId: '3', hostId: 'h3', slotIds: ['s'] } },
    { id: 'open', state: { ...base, phase: 'CREATED', fromMeetingId: '9' } },
    { id: 'superseded', state: { ...base, superseded: true, fromMeetingId: '8' } },
    { id: 'other-account', state: { ...base, fromAccount: 'ZOOM_ACCOUNT_1', fromMeetingId: '7' } },
    { id: 'other-class', state: { ...base, classId: 'x', fromMeetingId: '6' } },
  ];
  assert.deepEqual(zoomAccountRevertCandidates('c', receipts).map(c => [c.migrationId, c.fromMeetingId, c.currentMeetingId, c.currentHostId, c.retainedMeetingIds, c.reverted]),
    [['m', '1', '3', 'h3', ['2', '3'], false]]);
  const reverted = { id: zoomAccountMigrationId('c', SOURCE, '1', TARGET), state: { ...base, revertedAt: '2026-12-07T00:00:00Z' } };
  const plan = planZoomAccountMigrations({ classId: 'c', actorId: 'a', previousSlots: [{ id: 's', provider_account_key: SOURCE, external_resource_id: '1' }],
    submittedSlots: [{ id: 's', status: 'ACTIVE', platformType: 'ZOOM', providerAccountKey: TARGET }],
    mappings: [{ provider_account_key: SOURCE, zoom_meeting_id: '1', zoom_host_id: 'h1', class_slot_id: 's' }], receipts: [reverted] });
  assert.equal(plan.error.status, 409);
  assert.match(plan.error.message, /moved back to its original Zoom meeting/);
});

test('source pins: revert actions are Main Admin and same-origin only, and the revert path never writes to Zoom', async () => {
  const route = await read('app/api/zoom-migration-center/route.ts');
  const sameOrigin = route.indexOf('request.headers.get("origin") !== new URL(request.url).origin');
  assert.ok(sameOrigin > 0 && sameOrigin < route.indexOf('body.action === "revert_preview" || body.action === "revert_to_source"'));
  assert.ok(route.indexOf('await requireMainAdmin(request)', route.indexOf('export async function POST')) < sameOrigin);
  const sync = await read('lib/zoom-class-sync.ts');
  const start = sync.indexOf('async function prepareZoomAccountRevert'), end = sync.indexOf('Migration Center (Issue #358): run only');
  const revertCode = sync.slice(start, end);
  assert.ok(start > 0 && end > start);
  for (const write of ['createZoomMeeting(', 'updateZoomMeeting(', 'deleteZoomMeeting(', 'deleteZoomMeetingOccurrence(', 'DELETE FROM']) assert.equal(revertCode.includes(write), false, write);
  const worker = await read('worker/index.ts');
  assert.match(worker, /submitted\.action === "revert_to_source"/);
});
