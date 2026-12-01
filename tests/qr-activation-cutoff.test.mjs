import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness} from './support/qr-workflow-runtime.mjs';
import {qrWindow} from './support/qr-window-runtime.mjs';

for (const pg of [false,true]) {
 const label=pg?'Postgres':'SQLite';
 for (const activation of ['09:00','09:15','09:30','10:00','10:10']) test(`${label}: activation at ${activation} UTC retains the 6:30 PM scheduled cutoff`,async t=>{
  const h=await qrHarness(t,{pg});
  await h.exec("UPDATE lesson_instances SET end_time='18:15' WHERE id='lesson'");
  await h.settings(0);h.clock(`2026-10-19T${activation}:00Z`);
  const token=(await h.issue()).access_code;
  if(activation<'10:00')assert.equal((await h.get(token)).status,410);
  const started=await h.start('lesson');assert.equal(started.status,200);
  const credential=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];
  const session=(await h.exec('SELECT * FROM attendance_sessions')).results[0];
  assert.equal(session.expires_at,'2026-10-19T10:30:00.000Z');
  assert.equal(session.lesson_instance_id,'lesson');
  assert.equal(credential.first_check_in_at,null);
  assert.equal(credential.manual_cutoff_at,activation<'10:00'?'2026-10-19T10:30:00.000Z':null);
  assert.equal((await h.get(token)).status,200);
  h.clock(`2026-10-19T${activation}:01Z`);
  assert.equal((await h.start('lesson')).body.sessionId,started.body.sessionId);
  assert.deepEqual({...((await h.exec('SELECT * FROM lesson_qr_credentials')).results[0])},{...credential,lock_version:credential.lock_version+1});
  assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_records')).results[0].n,0);
  assert.equal((await h.exec('SELECT COUNT(*) n FROM audit_logs')).results[0].n,1);
  // Cross the old activation-relative deadline without closing the lesson.
  h.clock('2026-10-19T10:29:59.999Z');assert.equal((await h.get(token)).status,200);
  assert.deepEqual(await h.auto(),{finalized:0});
  h.clock('2026-10-19T10:30:00Z');assert.equal((await h.get(token)).status,410);
  assert.equal((await h.start('lesson')).status,409);
  assert.deepEqual(await h.auto(),{finalized:1});assert.deepEqual(await h.auto(),{finalized:0});
  assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'CLOSED');
  assert.equal((await h.exec("SELECT COUNT(*) n FROM attendance_records WHERE status='ABSENT'")).results[0].n,3);
 });
 test(`${label}: early activation preserves first-success duration and repeated activation cannot reset expiry`,async t=>{
  const h=await qrHarness(t,{pg});await h.settings(5);h.clock('2026-10-19T09:00:00Z');
  const token=(await h.issue()).access_code;assert.equal((await h.start('lesson')).status,200);
  const roster=(await h.get(token)).body.students;
  h.clock('2026-10-19T09:01:00Z');assert.equal((await h.post({token,selection:roster[0].selection})).status,201);
  const before=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];
  assert.equal(before.qr_expires_at,'2026-10-19T09:06:00.000Z');
  assert.equal(before.manual_cutoff_at,'2026-10-19T10:45:00.000Z');
  h.clock('2026-10-19T09:05:59.999Z');assert.equal((await h.start('lesson')).status,200);
  assert.equal((await h.get(token)).status,200);
  assert.deepEqual({...((await h.exec('SELECT * FROM lesson_qr_credentials')).results[0])},{...before,lock_version:before.lock_version+1});
  h.clock('2026-10-19T09:06:00Z');assert.equal((await h.start('lesson')).status,409);
  assert.equal((await h.get(token)).status,410);assert.deepEqual(await h.auto(),{finalized:1});
 });
}

test('shared window preserves existing saved bounds and independent expiry at exact boundaries',()=>{
 const row={lesson_date:'2026-10-19',start_time:'18:00',end_time:'18:15',manual_activated_at:'2026-10-19T09:00:00Z',manual_cutoff_at:'2026-10-19T10:30:00Z'};
 const at=time=>qrWindow(row,Date.parse(`2026-10-19T${time}Z`));
 assert.equal(at('08:59:59.999').active,false);assert.equal(at('09:00:00').active,true);
 assert.equal(at('10:29:59.999').active,true);assert.equal(at('10:30:00').active,false);
 assert.equal(at('10:30:00').downloadable,false);
 row.qr_expires_at='2026-10-19T09:05:00Z';
 assert.equal(at('09:04:59.999').active,true);assert.equal(at('09:05:00').active,false);
 delete row.qr_expires_at;row.manual_cutoff_at='2026-10-19T09:45:00Z';
 assert.equal(at('09:45:00').active,false); // No rewrite/extension of existing saved deadlines.
 row.manual_cutoff_at='2026-10-20T10:30:00Z';
 assert.equal(at('10:30:00').active,false); // Scheduled hard cap always wins.
});
