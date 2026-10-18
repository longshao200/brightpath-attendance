import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRestoreFixture} from './support/zoom-restore-runtime.mjs';
const creates=h=>h.calls.filter(c=>c.method==='CREATE').length;
const regular=h=>h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").get();
const receipt=h=>JSON.parse(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE id='zoom-restored-provider:synthetic-regular'").get().metadata);

for(const source of ['imported','created'])for(const entry of ['restore','cancel-replacement'])test(`${source} Class / ${entry}: fresh Regular identity and complete verified schedule, preserving Class/slot/history`,async t=>{
 const h=zoomRestoreFixture(t);
 if(source==='created'){
  // Run the actual BrightPath recurring creation/mapping service against mock Zoom.
  h.sqlite.exec("DELETE FROM zoom_class_mappings;UPDATE class_slot_provider_mappings SET external_resource_id=NULL WHERE slot_id='qa-slot'");
  const setup=await h.sync.reconcileZoomClassSlots('qa-class','qa-admin');assert.equal(setup.status,'MATCHED');
 }
 const beforeClasses=h.sqlite.prepare('SELECT * FROM classes').all(),beforeSlots=h.sqlite.prepare('SELECT * FROM class_weekly_slots').all(),history=h.sqlite.prepare('SELECT * FROM attendance_records').all();
 const old=h.sqlite.prepare("SELECT zoom_meeting_id FROM zoom_class_mappings WHERE class_slot_id='qa-slot'").get().zoom_meeting_id;
 let result;
 if(entry==='restore'){
  await h.legacyCancel();
  // Simulate still-readable old occurrence. Restore must not GET it or reuse it.
  const meeting=h.meetings.get(h.resource('ZOOM_ACCOUNT_1',old));meeting.occurrences.push({occurrence_id:'still-readable',start_time:'2026-10-18T02:00:00Z',duration:60,status:'available'});
  h.calls.length=0;result=await h.restore();
 }else{h.replacement();h.calls.length=0;result=await h.cancel('synthetic-replacement');assert.equal(result.body.cancellationStatus,'CANCELLED');assert.equal(result.body.originalRestoreStatus,'RESTORED');}
 assert.equal(result.status,200,JSON.stringify(result.body));const row=result.body.reactivatedOccurrence;
 assert.notEqual(row.zoom_meeting_id,old);assert.notEqual(row.zoom_join_url,`https://zoom.us/j/${old}`);assert.equal(row.zoom_host_id,'synthetic-host');assert.equal(row.provider_account_key,'ZOOM_ACCOUNT_1');
 assert.equal(row.zoom_start_time,'2026-10-18T02:00:00.000Z');assert.equal(row.zoom_duration,60);assert.equal(row.zoom_timezone,'Asia/Kuala_Lumpur');assert.equal(receipt(h).input.duration,60);assert.equal(receipt(h).phase,'VERIFIED');assert.equal(regular(h).status,'ACTIVE');assert.equal(creates(h),1);
 assert.ok(!h.calls.some(c=>c.method==='GET'&&String(c.id)===old));assert.deepEqual(h.sqlite.prepare('SELECT * FROM classes').all(),beforeClasses);assert.deepEqual(h.sqlite.prepare('SELECT * FROM class_weekly_slots').all(),beforeSlots);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').all(),history);
});

for(const type of ['REPLACEMENT','EXTRA'])test(`Zoom ${type} itself refuses Restore at API and shared service, without provider requests`,async t=>{
 const h=zoomRestoreFixture(t);h.replacement();h.sqlite.prepare("UPDATE lesson_instances SET type=?,status='CANCELLED' WHERE id='synthetic-replacement'").run(type);
 const before=regular(h);const r=await h.restore('synthetic-replacement');assert.equal(r.status,409);assert.equal(r.body.code,'MANUAL_ZOOM_BOOKING_REQUIRED');
 assert.equal((await h.sync.restoreZoomClassOccurrence('qa-class','2026-10-19','14:00','qa-slot','15:00','synthetic-replacement','qa-admin')).status,'FAILED');assert.equal(h.calls.length,0);assert.deepEqual(regular(h),before);
});

test('Regular second cycle rejects the previously cancelled one-off ID and keeps the operation for reconciliation',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();const first=await h.restore();const previous=first.body.reactivatedOccurrence.zoom_meeting_id;await h.legacyCancel();h.next=Number(previous)-1;
 assert.equal((await h.restore()).status,502);assert.equal(regular(h).status,'CANCELLED');assert.equal(receipt(h).phase,'CREATING');assert.equal(receipt(h).supersededMeetingId,previous);
 const count=creates(h);assert.equal((await h.restore()).status,502);assert.equal(creates(h),count);
});

test('local receipt save failure after successful POST reconciles the original marker without a second POST',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();const prepare=h.db.prepare.bind(h.db);let fail=true;
 h.db.prepare=sql=>{const statement=prepare(sql);if(sql.startsWith('UPDATE audit_logs SET metadata=')){const bind=statement.bind.bind(statement);statement.bind=(...values)=>{bind(...values);const run=statement.run.bind(statement);statement.run=async()=>{if(fail&&JSON.parse(values[0]).phase==='CREATED'){fail=false;throw new Error('Synthetic receipt persistence failure');}return run();};return statement;};}return statement;};
 assert.equal((await h.restore()).status,502);assert.equal(regular(h).status,'CANCELLED');const operation=receipt(h).operationId;assert.equal(receipt(h).phase,'CREATING');
 assert.equal((await h.restore()).status,200);assert.equal(receipt(h).operationId,operation);assert.equal(creates(h),1);
});

for(const mutation of ["UPDATE lesson_instances SET lesson_date='2000-01-02' WHERE id='synthetic-regular'","UPDATE class_weekly_slots SET platform_type='OTHER' WHERE id='qa-slot'","UPDATE class_weekly_slots SET weekday=1 WHERE id='qa-slot'"])
test(`shared Regular service rejects changed eligibility before POST: ${mutation}`,async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();h.sqlite.exec(mutation);const row=regular(h);const r=await h.sync.restoreZoomClassOccurrence('qa-class',row.lesson_date,row.start_time,'qa-slot',row.end_time,row.id,'qa-admin');assert.equal(r.status,'FAILED');assert.equal(creates(h),0);assert.equal(regular(h).status,'CANCELLED');
});

for(const field of ['host_id','start_time','duration','join_url'])test(`invalid new meeting ${field} never activates Regular; retry verifies the same created ID`,async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();let original;
 h.fail=call=>{if(call.method==='GET'&&call.id>1000){const meeting=h.meetings.get(h.resource(call.account,call.id));original??=structuredClone(meeting);meeting[field]={host_id:'wrong-host',start_time:'2000-01-01T00:00:00Z',duration:30,join_url:'javascript:invalid'}[field];}return null;};
 assert.equal((await h.restore()).status,502);assert.equal(regular(h).status,'CANCELLED');assert.equal(receipt(h).phase,'CREATED');const operation=receipt(h).operationId;
 h.fail=null;h.meetings.set(h.resource('ZOOM_ACCOUNT_1',original.id),original);const retry=await h.restore();assert.equal(retry.status,200);assert.equal(receipt(h).operationId,operation);assert.equal(creates(h),1);assert.equal(receipt(h).startTime,retry.body.reactivatedOccurrence.zoom_start_time);assert.equal(receipt(h).duration,60);
});

test('shared service refuses a mismatched requested slot or time before provider access',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();h.calls.length=0;
 for(const [slot,start,end] of [['qa-sibling-slot','10:00','11:00'],['qa-slot','12:00','13:00']])assert.equal((await h.sync.restoreZoomClassOccurrence('qa-class','2026-10-18',start,slot,end,'synthetic-regular','qa-admin')).status,'FAILED');assert.equal(h.calls.length,0);
});
