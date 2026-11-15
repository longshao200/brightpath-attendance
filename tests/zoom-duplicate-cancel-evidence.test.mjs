import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRestoreFixture} from './support/zoom-restore-runtime.mjs';
import {v2Fixture} from './support/zoom-restore-v2-runtime.mjs';

for(const source of ['created','imported'])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])for(const lost of ['create','delete'])
test(`${source} ${account} lost ${lost}: cancellation removes exact account-qualified Replacement and recovers one fresh original under concurrent retry`,async t=>{
  const h=await v2Fixture(t,{source,account});h.replacement();
  const parent=h.sqlite.prepare("SELECT * FROM zoom_class_mappings WHERE class_slot_id='qa-slot'").get();
  const other=account==='ZOOM_ACCOUNT_1'?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1';
  // Identical digits on different accounts must remain different resources.
  const replacement=h.meetings.get(h.resource('ZOOM_ACCOUNT_2',202));h.meetings.delete(h.resource('ZOOM_ACCOUNT_2',202));
  h.meetings.set(h.resource(other,parent.zoom_meeting_id),replacement);
  h.sqlite.prepare("UPDATE zoom_booking_requests SET provider_account_key=?,provider_meeting_id=? WHERE id='synthetic-booking'").run(other,parent.zoom_meeting_id);
  const recurring=structuredClone(h.meetings.get(h.resource(account,parent.zoom_meeting_id)));
  const history=h.sqlite.prepare('SELECT * FROM attendance_records ORDER BY id').all(),sibling=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get();
  h.calls.length=0;h.delay=2;if(lost==='create')h.loseCreate=true;else h.loseDelete=true;
  await Promise.all([h.cancel('synthetic-replacement'),h.cancel('synthetic-replacement'),h.cancel('synthetic-replacement')]);
  const result=await h.cancel('synthetic-replacement');assert.equal(result.body.originalRestoreStatus,'RESTORED',JSON.stringify(result.body));
  const creates=h.calls.filter(c=>c.method==='CREATE');assert.equal(creates.length,1);assert.equal(creates[0].account,account);
  const deletes=h.calls.filter(c=>c.method==='DELETE');assert.deepEqual(deletes.map(c=>[c.account,String(c.id)]),[[other,String(parent.zoom_meeting_id)]]);
  assert.equal(h.meetings.has(h.resource(other,parent.zoom_meeting_id)),false);
  assert.deepEqual(h.meetings.get(h.resource(account,parent.zoom_meeting_id)),recurring);
  const fresh=result.body.reactivatedOccurrence;
  assert.equal(fresh.provider_account_key,account);assert.notEqual(fresh.zoom_meeting_id,String(parent.zoom_meeting_id));assert.equal(fresh.zoom_host_id,parent.zoom_host_id);
  assert.ok(h.meetings.has(h.resource(account,fresh.zoom_meeting_id)));
  const saved=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-replacement'").get();assert.equal(saved.status,'CANCELLED');assert.equal(saved.replaces_lesson_id,'synthetic-regular');
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records ORDER BY id').all(),history);assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(),sibling);
  const receipts=h.sqlite.prepare("SELECT action,metadata FROM audit_logs WHERE action IN ('ZOOM_REPLACEMENT_CANCEL','ZOOM_RESTORE_PROVIDER')").all().map(r=>({action:r.action,...JSON.parse(r.metadata)}));
  assert.ok(receipts.some(r=>r.action==='ZOOM_REPLACEMENT_CANCEL'&&r.phase==='CONFIRMED'&&r.providerAccountKey===other));
  assert.ok(receipts.some(r=>r.action==='ZOOM_RESTORE_PROVIDER'&&r.phase==='VERIFIED'&&r.providerAccountKey===account&&r.meetingId===fresh.zoom_meeting_id));
});

test('shared pointer keeps Archive/Restore lifecycle and occurrence identity',async t=>{
 const h=zoomRestoreFixture(t);
 h.sqlite.exec("UPDATE class_weekly_slots SET status='ACTIVE',platform_type='ZOOM',weekday=0,start_date='2026-10-04',start_time='10:00',end_time='11:00' WHERE id='qa-sibling-slot'; INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('shared-slot','qa-sibling-slot','ZOOM','ZOOM_ACCOUNT_1','zoom-series:101:slot:qa-sibling-slot','ACTIVE')");
 const archived=await h.call({action:'remove_class',classId:'qa-class'});assert.equal(archived.status,200,JSON.stringify(archived.body));
 const restored=await h.call({action:'restore_class',classId:'qa-class'});assert.equal(restored.status,200,JSON.stringify(restored.body));
 assert.equal(h.calls.filter(c=>c.method==='CREATE').length,0);
 assert.equal(h.sqlite.prepare("SELECT external_resource_id FROM class_slot_provider_mappings WHERE id='shared-slot'").get().external_resource_id,'zoom-series:101:slot:qa-sibling-slot');
});
