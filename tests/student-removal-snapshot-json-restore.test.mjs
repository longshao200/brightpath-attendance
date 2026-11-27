import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { studentFixture } from './support/student-removal-runtime.mjs';
import { compile } from './support/route-runtime.mjs';

// SQLite 3.54+ drops the JSON subtype of an array returned by a scalar subquery.
// Student bulk-removal snapshots must still nest real arrays, and snapshots that
// were already written with string-encoded arrays must restore enrolments intact.
const recoverySource = (await readFile(new URL('../lib/recovery.ts', import.meta.url), 'utf8'))
  .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

const recovery = h => compile(recoverySource, {
  getDb: () => h.db,
  normalizeStudentName: value => String(value).trim().toUpperCase(),
  normalizePlatform: (type, other) => ({ platformType: String(type), platformOtherName: other ?? null }),
}, 'return {restoreSnapshot,parseSnapshot};');

async function removeOne(t, pg) {
  const h = await studentFixture(t, pg);
  if (!pg) for (const column of ['restored_at']) await h.exec(`ALTER TABLE recovery_snapshots ADD COLUMN ${column} text`);
  const [id] = await h.seed(1, true);
  await h.exec("UPDATE attendance_records SET status='LEAVE' WHERE student_id=?", [id]);
  const removed = await h.remove([id]);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const [row] = (await h.exec('SELECT id,snapshot_json FROM recovery_snapshots WHERE entity_id=?', [id])).results;
  return { h, id, row };
}

async function assertRestored(h, id, snapshotId) {
  const { restoreSnapshot } = recovery(h);
  const result = await restoreSnapshot(snapshotId, 'qa-admin');
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(!result.body.warnings.some(w => /enrolment/.test(w)), JSON.stringify(result.body.warnings));
  const enrolments = (await h.exec('SELECT id,class_id,student_id,status FROM enrolments WHERE student_id=?', [id])).results;
  assert.deepEqual(enrolments.map(e => ({ ...e })), [{ id: `enrol-${id}`, class_id: 'qa-class', student_id: id, status: 'ACTIVE' }]);
  // Permanent Remove keeps Attendance only as snapshot references; Restore never recreates them.
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM attendance_records WHERE student_id=?', [id])).results[0].n, 0);
  assert.ok(result.body.warnings.some(w => /Historical Attendance references were preserved/.test(w)), JSON.stringify(result.body.warnings));
}

for (const pg of [false, true]) {
  test(`${pg ? 'PostgreSQL' : 'SQLite'}: Student removal snapshot nests real arrays and restores the exact enrolment`, async t => {
    const { h, id, row } = await removeOne(t, pg);
    const snapshot = typeof row.snapshot_json === 'string' ? JSON.parse(row.snapshot_json) : row.snapshot_json;
    assert.ok(Array.isArray(snapshot.enrolments), typeof snapshot.enrolments);
    assert.ok(Array.isArray(snapshot.historicalAttendanceReferences), typeof snapshot.historicalAttendanceReferences);
    assert.equal(snapshot.enrolments[0].class_id, 'qa-class');
    assert.equal(snapshot.historicalAttendanceReferences[0].status, 'LEAVE');
    await assertRestored(h, id, row.id);
  });
}

test('SQLite: a snapshot already stored with string-encoded arrays restores the exact enrolment', async t => {
  const { h, id, row } = await removeOne(t, false);
  const snapshot = JSON.parse(row.snapshot_json);
  const legacy = { ...snapshot, enrolments: JSON.stringify(snapshot.enrolments), historicalAttendanceReferences: JSON.stringify(snapshot.historicalAttendanceReferences) };
  await h.exec('UPDATE recovery_snapshots SET snapshot_json=? WHERE id=?', [JSON.stringify(legacy), row.id]);
  await assertRestored(h, id, row.id);
});

test('parseSnapshot decodes only string-encoded array fields and rejects non-list values', async t => {
  const { h } = await removeOne(t, false);
  const { parseSnapshot } = recovery(h);
  const parsed = parseSnapshot(JSON.stringify({ entity: { id: 's' }, enrolments: '[{"id":"e"}]', historicalAttendanceReferences: [] }));
  assert.deepEqual(parsed, { entity: { id: 's' }, enrolments: [{ id: 'e' }], historicalAttendanceReferences: [] });
  assert.throws(() => parseSnapshot({ entity: {}, enrolments: '{"id":"e"}' }), /not a list/);
});
