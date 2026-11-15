import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRestoreFixture,FakeZoomError} from './support/zoom-restore-runtime.mjs';
const archive=h=>h.call({action:'remove_class',classId:'qa-class'});
const restore=h=>h.call({action:'restore_class',classId:'qa-class'});
const mappings=h=>['zoom_class_mappings','class_slot_provider_mappings'].map(table=>h.sqlite.prepare(`SELECT * FROM ${table}`).all());
const status=h=>h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status;
const writes=h=>h.calls.filter(row=>!['TOKEN','GET','HOSTS','LIST'].includes(row.method));

test('Archive/Restore reuses original series and every slot without changing provider recurrence, roster or Attendance',async t=>{
 const h=zoomRestoreFixture(t),before=mappings(h),provider=structuredClone(h.meetings),history=h.sqlite.prepare('SELECT * FROM attendance_records').all(),roster=h.sqlite.prepare('SELECT * FROM enrolments').all();
 for(let i=0;i<2;i++){assert.equal((await archive(h)).status,200);assert.equal(h.calls.length,i*2);assert.equal((await restore(h)).status,200);assert.equal(status(h),'ACTIVE');}
 assert.deepEqual(mappings(h),before);assert.deepEqual(h.meetings,provider);assert.deepEqual(writes(h),[]);
 assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').all(),history);assert.deepEqual(h.sqlite.prepare('SELECT * FROM enrolments').all(),roster);
});

test('shared series is verified once; Account 2 with the same Meeting ID is independent',async t=>{
 const h=zoomRestoreFixture(t);h.sqlite.exec("UPDATE class_weekly_slots SET status='ACTIVE',platform_type='ZOOM',weekday=0,start_date='2026-10-04',start_time='10:00',end_time='11:00' WHERE id='qa-sibling-slot';INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('pm2','qa-sibling-slot','ZOOM','ZOOM_ACCOUNT_1','zoom-series:101:slot:qa-sibling-slot','ACTIVE')");
 const before=mappings(h);await archive(h);assert.equal((await restore(h)).status,200);assert.equal(h.calls.filter(c=>c.method==='GET').length,1);assert.deepEqual(mappings(h),before);
 await archive(h);h.sqlite.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_2',external_resource_id='101' WHERE id='pm2';INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition,reconciliation_state)VALUES('ZOOM_ACCOUNT_2','101','qa-class','qa-sibling-slot','synthetic-host','LINKED','MATCHED')");
 h.meetings.set('ZOOM_ACCOUNT_2:101',structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:101')));h.calls.length=0;
 assert.equal((await restore(h)).status,200);assert.deepEqual(h.calls.filter(c=>c.method==='GET').map(c=>c.account).sort(),['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2']);assert.deepEqual(writes(h),[]);
});

for(const [label,error,reason] of [['missing',new FakeZoomError(400,3001),'ORIGINAL_MEETING_MISSING'],['generic 404',new FakeZoomError(404),'RESTORE_VERIFICATION_FAILED'],['permission',new FakeZoomError(403),'PROVIDER_PERMISSION_REQUIRED'],['timeout',Object.assign(new Error('timeout'),{name:'AbortError'}),'PROVIDER_TIMEOUT']])test(`Restore ${label} reports verification failure without recreating`,async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const before=mappings(h);h.fail=row=>row.method==='GET'?error:null;const r=await restore(h);
 assert.equal(r.status,502);assert.equal(r.body.zoomFailures[0].reason,reason);assert.equal(status(h),'ARCHIVED');assert.deepEqual(mappings(h),before);assert.deepEqual(writes(h),[]);
});
for(const mutation of ['host','recurrence','schedule','empty'])test(`Restore rejects changed ${mutation} without provider repair`,async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const m=h.meetings.get('ZOOM_ACCOUNT_1:101');
 if(mutation==='host')m.host_id='other';if(mutation==='recurrence')m.recurrence.weekly_days='2';if(mutation==='schedule')m.occurrences.forEach(row=>row.duration=90);if(mutation==='empty')m.occurrences=[];
 assert.equal((await restore(h)).status,409);assert.equal(status(h),'ARCHIVED');assert.deepEqual(writes(h),[]);
});
test('local Restore failure can retry without allocating any provider resource',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);const before=mappings(h);h.sqlite.exec("CREATE TRIGGER fail_save BEFORE UPDATE OF status ON classes WHEN NEW.status='ACTIVE' BEGIN SELECT RAISE(ABORT,'synthetic save');END");
 assert.equal((await restore(h)).status,503);assert.equal(status(h),'ARCHIVED');assert.deepEqual(mappings(h),before);h.sqlite.exec('DROP TRIGGER fail_save');assert.equal((await restore(h)).status,200);assert.deepEqual(writes(h),[]);
});
test('permission and mapping changes during verification cannot activate the Class',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);assert.equal((await h.call({action:'restore_class',classId:'qa-class'},h.teacher('outsider'))).status,403);
 h.fail=row=>{if(row.method==='GET')h.sqlite.exec("UPDATE class_slot_provider_mappings SET external_resource_id='999' WHERE slot_id='qa-slot'");return null;};
 assert.equal((await restore(h)).status,503);assert.equal(status(h),'ARCHIVED');assert.deepEqual(writes(h),[]);
});

test('missing previously restored occurrence is reported without another meeting creation',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();const result=await h.restore();assert.equal(result.status,200);
 const meetingId=result.body.reactivatedOccurrence.zoom_meeting_id;
 await archive(h);h.meetings.delete(h.resource('ZOOM_ACCOUNT_1',meetingId));h.calls.length=0;
 const response=await restore(h);assert.equal(response.status,502);assert.equal(response.body.zoomFailures[0].reason,'ORIGINAL_MEETING_MISSING');assert.equal(status(h),'ARCHIVED');assert.deepEqual(writes(h),[]);
});

test('ended Weekly Slot restores locally without reading even a missing provider meeting',async t=>{
 const h=zoomRestoreFixture(t);h.sqlite.exec("UPDATE class_weekly_slots SET end_date='2000-01-01' WHERE id='qa-slot'");
 await archive(h);const before=mappings(h);h.meetings.delete('ZOOM_ACCOUNT_1:101');h.calls.length=0;
 const response=await restore(h);assert.equal(response.status,200,JSON.stringify(response.body));assert.deepEqual(h.calls,[]);assert.deepEqual(mappings(h),before);assert.equal(status(h),'ACTIVE');
});
test('End Date change during provider verification cannot publish a stale Restore',async t=>{
 const h=zoomRestoreFixture(t);await archive(h);
 h.fail=row=>{if(row.method==='GET')h.sqlite.exec("UPDATE class_weekly_slots SET end_date='2000-01-01' WHERE id='qa-slot'");return null;};
 assert.equal((await restore(h)).status,503);assert.equal(status(h),'ARCHIVED');assert.deepEqual(writes(h),[]);
});
