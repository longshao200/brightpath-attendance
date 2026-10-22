import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, route, between } from './support/attendance-integrity-runtime.mjs';

const graph = h => Object.fromEntries(['attendance_sessions','attendance_records','lesson_instances','class_weekly_slots'].map(table => [table,h.sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
const finalized = h => h.finalize(h.teacher('bob'), { sessionId: 'qa-session', lessonNote: 'QA completed lesson note' });

test('permanent Class removal and recovery preserve original completed graph, actual Teacher, note and roster snapshots', async (t) => {
  const h = fixture(t); assert.equal((await finalized(h)).status,200);
  h.sqlite.exec("INSERT INTO class_slot_provider_mappings VALUES ('qa-provider-mapping','qa-slot','ZOOM','ZOOM_ACCOUNT_1','qa-old-provider-id','ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)");
  const original = graph(h);
  const response = await h.remove(h.teacher('alice'), {classId:'qa-class'});
  assert.equal(response.status,200); const saved = await response.json();
  assert.deepEqual(graph(h), original, 'Permanent removal must not delete or mutate Attendance and identity parents');
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM class_slot_provider_mappings').get().count,0);
  await assert.rejects(h.deps.ensureClassAccess(h.teacher('alice'),'qa-class'),e => e instanceof Response && e.status===403);
  await assert.rejects(h.deps.ensureClassLifecycleAccess(h.admin,'qa-class'),e => e instanceof Response && e.status===403);
  const removedQuery = between(route, "`SELECT c.*, CASE WHEN c.status", 'loadActiveClassRoster(db, user),');
  assert.match(removedQuery,/snapshot_version=3/);
  assert.equal(h.sqlite.prepare(`SELECT id FROM classes c WHERE c.status='ARCHIVED' AND NOT EXISTS
    (SELECT 1 FROM recovery_snapshots r WHERE r.entity_type='CLASS' AND r.entity_id=c.id AND r.snapshot_version=3 AND r.restore_status IN ('AVAILABLE','RESTORING'))`).all().length,0);
  const restored = await h.recovery.restoreSnapshot(saved.recoverySnapshotId,'admin'); assert.equal(restored.status,200);
  assert.deepEqual(graph(h),original); assert.equal((await h.deps.ensureClassAccess(h.teacher('alice'),'qa-class')).id,'qa-class');
  const mapping=h.sqlite.prepare('SELECT id,status,external_resource_id FROM class_slot_provider_mappings').get();
  assert.deepEqual({...mapping},{id:'qa-provider-mapping',status:'DISABLED',external_resource_id:'slot:qa-slot'},'Retained Slots must follow the existing provider reconciliation rules');
  // Execute the actual History query and Teacher scope, after restore.
  const query = between(route,'`SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status, s.closed_at, s.lesson_note, li.id AS occurrence_id, li.status AS lesson_status, li.type','`,' ).slice(1);
  const scope = `(c.teacher_id=? OR s.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct_access WHERE ct_access.class_id=c.id AND ct_access.teacher_id=?) OR EXISTS(SELECT 1 FROM class_weekly_slots ws_access JOIN class_slot_teachers st_access ON st_access.slot_id=ws_access.id WHERE ws_access.class_id=c.id AND st_access.teacher_id=?))`;
  const sql = query.replace('${sessionTeacherFilter}',` AND ${scope}`);
  for (const id of ['alice','bob']) {
    const rows = h.sqlite.prepare(sql).all(id,id,id,id); assert.equal(rows.length,1); assert.equal(rows[0].id,'qa-session');
    assert.equal(rows[0].teacher_id,'bob'); assert.equal(rows[0].lesson_note,'QA completed lesson note'); assert.equal(rows[0].total_count,3);
  }
  assert.equal(h.sqlite.prepare(sql).all('outsider','outsider','outsider','outsider').length,0);
  const second = await h.recovery.restoreSnapshot(saved.recoverySnapshotId,'admin'); assert.equal(second.body.alreadyRestored,true); assert.deepEqual(graph(h),original);

});

test('provider/delete failure leaves Class accessible and history intact; expiry never exposes a removed anchor', async (t) => {
  const h=fixture(t); const original=graph(h);
  // Snapshot creation alone cannot hide an archived Class before provider cleanup succeeds.
  h.sqlite.exec("UPDATE classes SET status='ARCHIVED'");
  const snapshot=await h.recovery.createClassRecoverySnapshot('qa-class',h.admin);
  assert.equal(h.sqlite.prepare('SELECT restore_status FROM recovery_snapshots').get().restore_status,'DELETE_FAILED');
  assert.equal((await h.deps.ensureClassLifecycleAccess(h.admin,'qa-class')).id,'qa-class'); assert.deepEqual(graph(h),original);
  h.sqlite.exec("DELETE FROM recovery_snapshots; UPDATE classes SET status='ACTIVE'");
  const response=await h.remove(h.admin,{classId:'qa-class'}); const saved=await response.json();
  h.sqlite.exec("UPDATE recovery_snapshots SET expires_at='2000-01-01'");
  assert.equal((await h.recovery.restoreSnapshot(saved.recoverySnapshotId,'admin')).status,410);
  await assert.rejects(h.deps.ensureClassLifecycleAccess(h.admin,'qa-class'),e=>e instanceof Response&&e.status===403);
  assert.deepEqual(graph(h),original); assert.ok(snapshot.snapshotId);
});

test('older snapshots explain missing data and never manufacture sessions; V2 same-day sibling slots both restore',async(t)=>{
  const h=fixture(t);
  h.sqlite.exec("UPDATE lesson_instances SET lesson_date=date('now','+7 days')");
  const snapshot=await h.recovery.createClassRecoverySnapshot('qa-class',h.admin);
  const original=JSON.parse(h.sqlite.prepare('SELECT snapshot_json FROM recovery_snapshots').get().snapshot_json);
  assert.equal(original.futureLessons.length,2);
  // Simulate the old destructive removal in a local QA fixture only.
  h.sqlite.exec('DELETE FROM attendance_records; DELETE FROM attendance_sessions; DELETE FROM lesson_instances; DELETE FROM enrolments; DELETE FROM classes');
  h.sqlite.prepare("UPDATE recovery_snapshots SET snapshot_version=2,restore_status='AVAILABLE'").run();
  const result=await h.recovery.restoreSnapshot(snapshot.snapshotId,'admin'); assert.equal(result.status,200);
  assert.match(result.body.warnings.join(' '),/only Attendance references.*cannot be recovered/);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_sessions').get().count,0);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_records').get().count,0);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM lesson_instances').get().count,original.futureLessons.length);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM class_weekly_slots').get().count,2);
  assert.deepEqual(h.sqlite.prepare('SELECT id,class_slot_id FROM lesson_instances ORDER BY id').all().map(row=>({...row})),[
    {id:'qa-occurrence',class_slot_id:'qa-slot'},{id:'qa-sibling',class_slot_id:'qa-sibling-slot'},
  ]);

});

test('retained restore refuses a missing graph and resets its claim without creating history',async(t)=>{
  const h=fixture(t); const saved=await (await h.remove(h.admin,{classId:'qa-class'})).json();
  h.sqlite.exec('DELETE FROM attendance_records; DELETE FROM attendance_sessions');
  await assert.rejects(h.recovery.restoreSnapshot(saved.recoverySnapshotId,'admin'),/graph is incomplete/);
  assert.equal(h.sqlite.prepare('SELECT restore_status FROM recovery_snapshots').get().restore_status,'AVAILABLE');
  assert.equal(h.sqlite.prepare('SELECT status FROM classes').get().status,'ARCHIVED');
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_sessions').get().count,0);
});

test('Attendance opened after the removal snapshot was read is retained, never deleted by a stale empty-history decision',async(t)=>{
  const h=fixture(t);h.sqlite.exec('DELETE FROM attendance_records; DELETE FROM attendance_sessions');
  const batch=h.db.batch;let interleaved=false;
  h.db.batch=async statements=>{
    if(!interleaved){
      interleaved=true;
      h.sqlite.exec(`INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,opened_at,expires_at,closed_at) VALUES ('qa-racing-session','qa-occurrence','qa-class','bob','qa-racing-hash','qa-racing-token','CLOSED','QA racing completion','2026-10-08T12:00:00Z','2026-10-08T13:00:00Z','2026-10-08T13:01:00Z');
        INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method,check_in_time)
        VALUES ('qa-racing-record','qa-racing-session','qa-student','qa-class','QA original roster snapshot','PRESENT','QR','2026-10-08T12:01:00Z');`);
    }
    return batch(statements);
  };
  const removed=await h.remove(h.admin,{classId:'qa-class'});assert.equal(removed.status,200);const saved=await removed.json();
  assert.equal(h.sqlite.prepare('SELECT id FROM attendance_sessions').get()?.id,'qa-racing-session');
  assert.equal(h.sqlite.prepare('SELECT student_name_snapshot FROM attendance_records').get()?.student_name_snapshot,'QA original roster snapshot');
  assert.equal((await h.recovery.restoreSnapshot(saved.recoverySnapshotId,'admin')).status,200);
  assert.equal(h.sqlite.prepare('SELECT lesson_note FROM attendance_sessions').get().lesson_note,'QA racing completion');
});
