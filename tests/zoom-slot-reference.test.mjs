import { classSlotMeetingsSql, indexSlotMeetings, meetingReferenceSql, replacementSourceJoinSql, slotMeetingJoinSql, slotMeetingMatchSql } from '../lib/zoom-meeting-resolver.mjs';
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

function mappingFixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE classes(id);
    CREATE TABLE class_weekly_slots(id,class_id,status,platform_type);
    CREATE TABLE class_slot_provider_mappings(slot_id,provider_account_key,external_resource_id,provider,status);
    CREATE TABLE zoom_class_mappings(class_slot_id,class_id,provider_account_key,zoom_meeting_id,zoom_host_id,disposition);
    INSERT INTO classes VALUES ('c'),('legacy');
    INSERT INTO zoom_class_mappings VALUES ('A','c','one','5151','host','LINKED'),
       ('X','c','two','5151','other','LINKED'),(NULL,'legacy','one','6161','host','LINKED'),
       ('B','different','one','7171','foreign','LINKED'),('D','c','one','8181','old','REMOVED');`);
  const add = (slot, account, ref) => {
    db.prepare("INSERT INTO class_weekly_slots VALUES (?,'c','ACTIVE','ZOOM')").run(slot);
    if (account) db.prepare("INSERT INTO class_slot_provider_mappings VALUES (?,?,?,'ZOOM','ACTIVE')").run(slot, account, ref);
  };
  add('A','one','5151');
  add('B','one',zoomSeriesReference('5151','B'));
  add('X','two','5151');
  add('D','one','8181');
  const select = (join, alias = 'm') => db.prepare(`SELECT c.id,ws.id AS slot,${alias}.provider_account_key AS account,
    ${alias}.zoom_meeting_id AS meeting FROM classes c LEFT JOIN class_weekly_slots ws ON ws.class_id=c.id
    LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
    ${join} ORDER BY c.id,ws.id`).all();
  return { db, add, select };
}

test('Class Detail, Schedule, Recording and Join agree with pre-refactor SQL for valid mappings', t => {
  const {select} = mappingFixture(t);
  const shared = zoomSeriesReferenceSql('pm.external_resource_id','m.zoom_meeting_id','ws.id');
  const account = 'm.provider_account_key=pm.provider_account_key';
  const anchor = 'm.class_slot_id=ws.id';
  const direct = 'pm.external_resource_id=m.zoom_meeting_id';
  const old = {
    detail: `((${account} AND (${direct} OR ${shared})) OR (${anchor} AND (pm.external_resource_id IS NULL OR pm.external_resource_id='slot:'||ws.id)))`,
    schedule: `((${shared} AND ${account}) OR ((${anchor} OR (m.class_slot_id IS NULL AND ws.id IS NULL)) AND COALESCE(pm.external_resource_id,'') NOT LIKE 'zoom-series:%'))`,
    strict: `((${anchor} AND ${direct}) OR ${shared}) AND ${account}`
  };
  for (const [policy, predicate] of Object.entries(old)) {
    const join = policy === 'strict' ? 'JOIN' : 'LEFT JOIN';
    const before = select(`${join} zoom_class_mappings m ON m.class_id=c.id AND m.disposition='LINKED' AND ${predicate}`);
    const after = select(slotMeetingJoinSql('ws.id', policy), policy === 'detail' ? 'zcm' : 'm');
    assert.deepEqual(after, before, policy);
    assert.deepEqual(after.filter(x => x.meeting).map(x => x.account), policy === 'schedule' ? ['one','one','two','one'] : ['one','one','two']);
  }
});

test('conflicting accounts, malformed shared references and unlinked slots cannot select a different meeting', t => {
  const {db,add,select} = mappingFixture(t);
  db.exec("UPDATE class_slot_provider_mappings SET provider_account_key='absent' WHERE slot_id='A'");
  add('C','one',zoomSeriesReference('5151','B'));
  add('E','one',zoomSeriesReference('7171','E'));
  add('F',null,null);
  for (const mode of ['strict','schedule','detail','replacement']) {
    const rows = select(slotMeetingJoinSql('ws.id',mode),mode === 'detail' ? 'zcm' : 'm');
    assert.deepEqual(rows.filter(x => x.meeting && x.id==='c').map(x => x.slot),['B','X']);
  }
});

test('Extra resolves many slots in one SELECT, preserving all candidates for ambiguity checks', t => {
  const {db,add} = mappingFixture(t);
  for(let i=0;i<40;i++) add('s'+i,'one',zoomSeriesReference('5151','s'+i));
  const rows = db.prepare(classSlotMeetingsSql(false)).all('c');
  assert.equal(indexSlotMeetings(rows).size,43);
  assert.deepEqual(db.prepare(classSlotMeetingsSql(true)).all('c','B'),rows.filter(row=>row.slot_id==='B'));
  assert.deepEqual(db.prepare(classSlotMeetingsSql(true)).all('legacy','B'),[]);
  assert.equal(indexSlotMeetings([...rows,...rows]).get('B').length,2);
});

test('legacy placeholder is display-only and a conflicting account cannot inherit the anchor', t => {
  const {db,select} = mappingFixture(t);
  db.exec("UPDATE class_slot_provider_mappings SET external_resource_id='slot:A' WHERE slot_id='A'");
  const forAnchor = mode => select(slotMeetingJoinSql('ws.id',mode),mode==='detail'?'zcm':'m').find(x=>x.slot==='A')?.meeting;
  assert.equal(forAnchor('detail'),'5151');
  assert.equal(forAnchor('schedule'),'5151');
  assert.equal(forAnchor('strict'),undefined);
  db.exec("UPDATE class_slot_provider_mappings SET provider_account_key='two' WHERE slot_id='A'");
  assert.equal(forAnchor('detail'),null);
  assert.equal(forAnchor('schedule'),null);
  assert.throws(()=>slotMeetingMatchSql('ws.id','unknown'));
});

test('Class Detail rejects a sibling direct ID but accepts an explicit shared reference', t => {
  const {db,select} = mappingFixture(t);
  const detail = () => select(slotMeetingJoinSql('ws.id','detail'),'zcm').find(row=>row.slot==='B');
  assert.equal(detail().meeting,'5151');
  db.exec("UPDATE class_slot_provider_mappings SET external_resource_id='slot:A' WHERE slot_id='A'");
  db.exec("UPDATE class_slot_provider_mappings SET external_resource_id='5151' WHERE slot_id='B'");
  assert.equal(detail().meeting,null);
  assert.equal(select(slotMeetingJoinSql('ws.id','schedule')).find(row=>row.slot==='B').meeting,null);
});

test('Schedule distinguishes a disabled Zoom row from a missing legacy row for slots and saved lessons', t => {
  const {db,select} = mappingFixture(t);
  const schedule = () => select(slotMeetingJoinSql('ws.id','schedule')).find(row=>row.slot==='A').meeting;
  const lesson = () => db.prepare(`SELECT m.zoom_meeting_id AS meeting FROM classes c
    JOIN (SELECT 'A' AS class_slot_id) li ON 1=1
    LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=li.class_slot_id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
    ${slotMeetingJoinSql('li.class_slot_id','schedule')} WHERE c.id='c'`).get().meeting;
  db.exec("UPDATE class_slot_provider_mappings SET status='DISABLED',provider_account_key='other' WHERE slot_id='A'");
  assert.deepEqual([schedule(),lesson()],[null,null]);
  db.exec("DELETE FROM class_slot_provider_mappings WHERE slot_id='A'");
  assert.deepEqual([schedule(),lesson()],['5151','5151']);
});

test('Replacement source and Restore checks resolve the same shared slot on the requested account', t => {
  const {db} = mappingFixture(t);
  const sources = db.prepare(`SELECT source_m.provider_account_key AS account
    FROM classes c JOIN (SELECT ? AS class_slot_id) li ON 1=1
    ${replacementSourceJoinSql()} WHERE c.id=?`);
  assert.deepEqual(sources.all('B','c').map(x=>x.account),['one']);
  assert.deepEqual(sources.all(null,'legacy').map(x=>x.account),['one']);
  const restore = db.prepare(`SELECT zoom_host_id FROM zoom_class_mappings
    WHERE class_id=? AND provider_account_key=? AND ${meetingReferenceSql('?', 'zoom_meeting_id', '?')} AND disposition='LINKED'`);
  const ref = zoomSeriesReference('5151','B');
  assert.equal(restore.get('c','one',ref,ref,'B').zoom_host_id,'host');
  assert.equal(restore.get('c','one',ref,ref,'X'),undefined);
  assert.equal(restore.get('c','absent',ref,ref,'B'),undefined);
});
