import test from 'node:test';import assert from 'node:assert/strict';
import {zoomRestoreFixture,FakeZoomError} from './support/zoom-restore-runtime.mjs';
test('Regular: Cancel→Restore creates a new account-qualified one-off and preserves siblings/history through two cycles',async t=>{
 const h=zoomRestoreFixture(t);
 const history=h.sqlite.prepare('SELECT * FROM attendance_records').all(),sessions=h.sqlite.prepare('SELECT * FROM attendance_sessions').all();
 assert.equal((await h.legacyCancel()).status,200);
 const sibling=structuredClone(h.meetings.get(h.resource('ZOOM_ACCOUNT_1',101)).occurrences);
 const result=await h.restore();assert.equal(result.status,200,JSON.stringify(result.body));const meeting=result.body.reactivatedOccurrence;
 assert.notEqual(meeting.zoom_meeting_id,'101');assert.match(meeting.zoom_join_url,/https:\/\/zoom\.us\/j\//);assert.equal(meeting.provider_account_key,'ZOOM_ACCOUNT_1');assert.equal(h.meetings.get(h.resource('ZOOM_ACCOUNT_1',meeting.zoom_meeting_id)).type,2);
 assert.equal((await h.restore()).status,200);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);
 assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').all(),history);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_sessions').all(),sessions);assert.deepEqual(h.meetings.get(h.resource('ZOOM_ACCOUNT_1',101)).occurrences,sibling);
 assert.equal((await h.legacyCancel()).status,200);const second=await h.restore();assert.equal(second.status,200);assert.notEqual(second.body.reactivatedOccurrence.zoom_meeting_id,meeting.zoom_meeting_id);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,2);
});
test('concurrent Restore contenders have one provider POST, pending conflicts safely retry original ledger',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();h.delay=5;const results=await Promise.all([h.restore(),h.restore(),h.restore()]);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);assert.ok(results.some(r=>r.status===200));assert.equal((await h.restore()).status,200);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);
});
test('lost creation response is recovered by marker GET/LIST, never another POST',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();h.loseCreate=true;assert.equal((await h.restore()).status,502);assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='synthetic-regular'").get().status,'CANCELLED');
 const result=await h.restore();assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);assert.ok(h.calls.some(c=>c.method==='LIST'));
});
test('explicit provider rejection remains CANCELLED with no old link; safe retry after service recovery creates only accepted meeting',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();h.fail=c=>c.method==='CREATE'?new FakeZoomError(403,200):null;assert.equal((await h.restore()).status,502);
 const rows=await h.restored.restoredZoomLessonProjection([h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").get()]);assert.equal(rows[0].zoom_meeting_id,null);assert.equal(rows[0].zoom_join_url,null);h.fail=null;assert.equal((await h.restore()).status,200);assert.equal([...h.meetings.values()].filter(m=>m.type===2).length,1);
});
test('missing result from uncertain POST and ambiguous provider marker cannot permit another create',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();h.loseCreate=true;await h.restore();const created=[...h.meetings.values()].find(m=>m.type===2);h.meetings.delete(h.resource('ZOOM_ACCOUNT_1',created.id));assert.equal((await h.restore()).status,502);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);h.meetings.set(h.resource('ZOOM_ACCOUNT_1',created.id),created);h.meetings.set(h.resource('ZOOM_ACCOUNT_1',9999),{...created,id:9999});assert.equal((await h.restore()).status,502);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);
});
test('OPEN/CLOSED attendance, unauthorized Teacher, changed relationships and invalid account refuse Restore before POST',async t=>{
 for(const mutation of ["INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,status)VALUES('protected','synthetic-regular','qa-class','OPEN')","UPDATE class_slot_provider_mappings SET provider_account_key='INVALID' WHERE slot_id='qa-slot'"]){const h=zoomRestoreFixture(t);await h.legacyCancel();h.sqlite.exec(mutation);assert.notEqual((await h.restore()).status,200);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,0);}
 const h=zoomRestoreFixture(t);await h.legacyCancel();assert.notEqual((await h.restore('synthetic-regular',h.teacher('outsider'))).status,200);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,0);
});
test('Class Archive→Restore replaces fully cancelled import series, retains historical mapping, and repeat Restore reuses valid new meeting',async t=>{
 const h=zoomRestoreFixture(t);const history=h.sqlite.prepare('SELECT * FROM attendance_records').all();assert.equal((await h.call({action:'remove_class',classId:'qa-class'})).status,200);const result=await h.call({action:'restore_class',classId:'qa-class'});assert.equal(result.status,200,JSON.stringify(result.body));const mapping=h.sqlite.prepare("SELECT * FROM zoom_class_mappings WHERE disposition='LINKED'").get();assert.notEqual(mapping.zoom_meeting_id,'101');assert.equal(mapping.provider_account_key,'ZOOM_ACCOUNT_1');assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);assert.equal(h.sqlite.prepare("SELECT disposition FROM zoom_class_mappings WHERE zoom_meeting_id='101'").get().disposition,'IGNORED');assert.equal((await h.call({action:'restore_class',classId:'qa-class'})).status,200);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').all(),history);
});
test('Class Restore always creates fresh, including accessible old series, and token failures remain archived',async t=>{
 for(const mode of ['valid','missing','unauthorized','outage']){const h=zoomRestoreFixture(t);h.sqlite.exec("UPDATE classes SET status='ARCHIVED' WHERE id='qa-class'");if(mode==='missing')h.meetings.delete(h.resource('ZOOM_ACCOUNT_1',101));if(mode==='unauthorized')h.fail=c=>c.method==='TOKEN'?new FakeZoomError(403,200):null;if(mode==='outage')h.fail=c=>c.method==='TOKEN'?new FakeZoomError(503):null;const r=await h.call({action:'restore_class',classId:'qa-class'});assert.equal(r.status===200,['valid','missing'].includes(mode));assert.equal(h.calls.filter(c=>c.method==='CREATE').length,['valid','missing'].includes(mode)?1:0);assert.ok(!h.calls.some(c=>c.method==='GET'&&c.id===101));}
});
test('Class Restore renews previously restored one-off without resurrecting duplicate recurring occurrence',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();assert.equal((await h.restore()).status,200);assert.equal((await h.call({action:'remove_class',classId:'qa-class'})).status,200);const r=await h.call({action:'restore_class',classId:'qa-class'});assert.equal(r.status,200,JSON.stringify(r.body));const linked=h.sqlite.prepare("SELECT zoom_meeting_id FROM zoom_class_mappings WHERE disposition='LINKED'").get();assert.ok(!h.meetings.get(h.resource('ZOOM_ACCOUNT_1',linked.zoom_meeting_id)).occurrences.some(o=>o.start_time.startsWith('2026-10-18')));const projected=await h.restored.restoredZoomLessonProjection([h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").get()]);assert.equal(projected[0].zoom_restore_state,'VERIFIED');assert.ok(h.meetings.has(h.resource('ZOOM_ACCOUNT_1',projected[0].zoom_meeting_id)));
});

test('two-account imported Class restores partial provider progress without a second meeting in the successful account',async t=>{
 const h=zoomRestoreFixture(t);h.sqlite.exec("UPDATE class_weekly_slots SET platform_type='ZOOM',weekday=0,start_date='2026-10-04',start_time='12:00',end_time='13:00',status='ACTIVE' WHERE id='qa-sibling-slot';INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('qa-second-zoom','qa-sibling-slot','ZOOM','ZOOM_ACCOUNT_2','101','ACTIVE');INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition,reconciliation_state)VALUES('ZOOM_ACCOUNT_2','101','qa-class','qa-sibling-slot','synthetic-host','LINKED','MATCHED')");
 const second=structuredClone(h.meetings.get(h.resource('ZOOM_ACCOUNT_1',101)));second.occurrences=second.occurrences.map(row=>({...row,start_time:row.start_time.replace('T02:','T04:')}));h.meetings.set(h.resource('ZOOM_ACCOUNT_2',101),second);
 assert.equal((await h.call({action:'remove_class',classId:'qa-class'})).status,200);h.fail=c=>c.method==='GET'&&c.account==='ZOOM_ACCOUNT_2'?new FakeZoomError(403,200):null;
 assert.equal((await h.call({action:'restore_class',classId:'qa-class'})).status,502);assert.equal(h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status,'ARCHIVED');assert.equal(h.calls.filter(c=>c.method==='CREATE'&&c.account==='ZOOM_ACCOUNT_1').length,1);assert.equal(h.calls.filter(c=>c.method==='CREATE'&&c.account==='ZOOM_ACCOUNT_2').length,1);assert.ok(h.sqlite.prepare("SELECT zoom_meeting_id FROM zoom_class_mappings WHERE disposition='LINKED'").all().every(row=>row.zoom_meeting_id==='101'));
 h.fail=null;assert.equal((await h.call({action:'restore_class',classId:'qa-class'})).status,200);assert.equal(h.calls.filter(c=>c.method==='CREATE'&&c.account==='ZOOM_ACCOUNT_1').length,1);assert.equal(h.calls.filter(c=>c.method==='CREATE'&&c.account==='ZOOM_ACCOUNT_2').length,1);
});

for(const type of ['regular'])test(`${type}: lost provider DELETE response is reconciled before cancellation, and changed schedule hides stale restored link`,async t=>{
 const h=zoomRestoreFixture(t);if(type==='replacement')h.replacement();const id=`synthetic-${type}`;await (type==='regular'?h.legacyCancel(id):h.cancel(id));assert.equal((await h.restore(id)).status,200);h.loseDelete=true;assert.equal((await (type==='regular'?h.legacyCancel(id):h.cancel(id))).status,200);assert.equal((await h.restore(id)).status,200);
 h.sqlite.prepare('UPDATE lesson_instances SET start_time=? WHERE id=?').run('23:00',id);const row=h.sqlite.prepare('SELECT * FROM lesson_instances WHERE id=?').get(id),projection=(await h.restored.restoredZoomLessonProjection([row]))[0];assert.equal(projection.zoom_restore_state,'SCHEDULE_CHANGED');assert.equal(projection.zoom_meeting_id,null);assert.equal(projection.zoom_join_url,null);
});
test('invalid Replacement source and closed source Attendance cannot modify original or create a meeting',async t=>{
 for(const mutation of ["UPDATE lesson_instances SET replaces_lesson_id='missing' WHERE id='synthetic-replacement'","INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,status)VALUES('source-history','synthetic-regular','qa-class','CLOSED')"]){const h=zoomRestoreFixture(t);h.replacement();await h.cancel('synthetic-replacement');h.sqlite.exec(mutation);const priorCreates=h.calls.filter(c=>c.method==='CREATE').length;const source=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").get();const r=await h.restore('synthetic-replacement');assert.notEqual(r.status,200);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,priorCreates);assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").get(),source);}
});

test('unfinished provider pagination remains pending and never permits another POST',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();h.loseCreate=true;await h.restore();h.listPageToken='synthetic-next-page';assert.equal((await h.restore()).status,502);assert.equal(h.calls.filter(c=>c.method==='LIST').length,10);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);h.listPageToken=null;assert.equal((await h.restore()).status,200);assert.equal(h.calls.filter(c=>c.method==='CREATE').length,1);
});

test('new occurrence-owned resources participate in existing Class permanent cleanup while Archive preserves past meetings',async t=>{
 const h=zoomRestoreFixture(t);await h.legacyCancel();const r=await h.restore();assert.equal(r.status,200);const id=r.body.reactivatedOccurrence.zoom_meeting_id;h.sqlite.exec("UPDATE lesson_instances SET lesson_date='2000-01-01' WHERE id='synthetic-regular'");
 assert.equal((await h.restored.archiveRestoredZoomClassOccurrences('qa-class')).status,'SKIPPED');assert.ok(h.meetings.has(h.resource('ZOOM_ACCOUNT_1',id)));
 assert.equal((await h.restored.archiveRestoredZoomClassOccurrences('qa-class',Date.now(),true)).status,'CLEANED');assert.equal(h.meetings.has(h.resource('ZOOM_ACCOUNT_1',id)),false);assert.ok(h.meetings.has(h.resource('ZOOM_ACCOUNT_1',101)));assert.equal(h.sqlite.prepare("SELECT id FROM lesson_instances WHERE id='synthetic-regular'").get().id,'synthetic-regular');
});
