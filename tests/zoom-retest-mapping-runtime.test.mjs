import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} temporary retry read failure retains exact mapping and reports failure; recovery reuses original meeting`,async t=>{
 const h=await zoomRepairFixture(t,postgres);
 // Pending reconciliation of a known resource; no schema/data reset on failure.
 await h.exec("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH' WHERE provider_account_key='ZOOM_ACCOUNT_1'");
 const before=await h.exec('SELECT * FROM zoom_class_mappings ORDER BY provider_account_key,zoom_meeting_id');
 const pointers=await h.exec('SELECT * FROM class_slot_provider_mappings ORDER BY slot_id');
 const history=await h.exec('SELECT * FROM attendance_records ORDER BY id');
 h.fail(c=>c.method==='GET'&&c.account==='ZOOM_ACCOUNT_1');
 const failed=await h.call('ngck','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'});
 assert.equal(failed.status,502);assert.equal(failed.body.ok,false);assert.match(failed.body.error,/original association is retained/);
 assert.deepEqual(await h.exec('SELECT * FROM zoom_class_mappings ORDER BY provider_account_key,zoom_meeting_id'),before);
 assert.deepEqual(await h.exec('SELECT * FROM class_slot_provider_mappings ORDER BY slot_id'),pointers);
 assert.equal(h.calls.some(c=>['POST','PATCH','DELETE'].includes(c.method)),false);
 h.fail(null);h.calls.length=0;
 const result=await h.call('ngck','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'});
 assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.zoomSync,'MATCHED');
 assert.deepEqual(h.calls.filter(c=>c.account==='ZOOM_ACCOUNT_1').map(c=>c.method),['GET','PATCH','GET']);
 assert.equal(h.calls.some(c=>c.method==='POST'||c.method==='DELETE'),false);
 assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),history);
});

for(const state of ['PROVIDER_MISSING','SCHEDULE_MISMATCH'])test(`Retry with ${state} cannot replace a missing original meeting`,async t=>{
 const h=await zoomRepairFixture(t);
 await h.exec("UPDATE zoom_class_mappings SET reconciliation_state=? WHERE provider_account_key='ZOOM_ACCOUNT_1'",[state]);
 h.meetings.delete('ZOOM_ACCOUNT_1:5151');
 const before=await h.identity();
 const failed=await h.call('ngck','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'});
 assert.equal(failed.status,502);assert.match(failed.body.error,/original meeting is unavailable.*No replacement/);
 assert.equal(h.calls.some(c=>['POST','PATCH','DELETE'].includes(c.method)),false);assert.deepEqual(await h.identity(),before);
});

test('Retry verifies exact host before PATCH and keeps the original pointer if identity changed',async t=>{
 const h=await zoomRepairFixture(t);
 await h.exec("UPDATE class_slot_provider_mappings SET status='DISABLED' WHERE slot_id='qa-fixed-slot'");
 h.meetings.get('ZOOM_ACCOUNT_1:5151').host_id='different-host';
 const before=await h.identity();
 const response=await h.call('ngck','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'});
 assert.equal(response.status,502);assert.match(response.body.error,/identity or host changed/);
 assert.equal(h.calls.some(c=>['POST','PATCH','DELETE'].includes(c.method)),false);assert.deepEqual(await h.identity(),before);
});

test('foreign occupancy cannot resolve a link or mutate any provider mapping',async t=>{
 const h=await zoomRepairFixture(t),before=await h.identity();
 const response=await h.call('qa-outsider','zoom-schedule',{action:'meeting_link',classId:'qa-fixed',classSlotId:'qa-fixed-slot',lessonDate:h.date,type:'REGULAR'});
 assert.equal(response.status,404);assert.deepEqual(response.body,{meetingUrl:null,status:'UNAVAILABLE'});
 assert.equal(h.calls.length,0);assert.deepEqual(await h.identity(),before);
 const allowed=await h.call('ngck','zoom-schedule',{action:'meeting_link',classId:'qa-fixed',classSlotId:'qa-zoom-sibling-slot',lessonDate:h.date,type:'REGULAR'});
 assert.equal(allowed.status,200);assert.equal(allowed.body.status,'AVAILABLE');
});

test('Regular Cancel exposes auth, preflight, lifecycle and Calendar cleanup timing without changing Soft Cancel behavior',async t=>{
 const h=await zoomRepairFixture(t,false,true);
 const response=await h.app.POST(h.request('qa-admin','/api/app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:'qa-zoom-source',lessonDate:h.date,operationId:crypto.randomUUID()}));
 assert.equal(response.status,200);assert.equal((await response.json()).softCancelled,true);
 const timing=Object.fromEntries(response.headers.get('server-timing').split(', ').map(part=>{const[key,value]=part.split(';dur=');return[key,Number(value)];}));
 assert.deepEqual(Object.keys(timing),['auth','preflight','lifecycle','calendar_cleanup','total']);
 assert.ok(Object.values(timing).every(value=>Number.isFinite(value)&&value>=0));
 assert.ok(timing.total>=timing.lifecycle);assert.equal(h.calls.some(c=>['POST','PATCH','DELETE'].includes(c.method)),false);
});

for(const mismatch of ['host','pointer'])test(`Regular meeting link rejects exact ${mismatch} mismatch without clearing saved identity`,async t=>{
 const h=await zoomRepairFixture(t),before=await h.identity();
 if(mismatch==='host')h.meetings.get('ZOOM_ACCOUNT_2:5151').host_id='other-host';
 else await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='9999' WHERE slot_id='qa-zoom-sibling-slot'");
 const response=await h.call('ngck','zoom-schedule',{action:'meeting_link',classId:'qa-fixed',classSlotId:'qa-zoom-sibling-slot',lessonDate:h.date,type:'REGULAR'});
 assert.equal(response.status,200);assert.deepEqual(response.body,{meetingUrl:null,status:'UNAVAILABLE'});
 assert.deepEqual(await h.identity(),before);assert.equal(h.calls.length,mismatch==='pointer'?0:1);
 assert.equal(h.calls.some(c=>['POST','PATCH','DELETE'].includes(c.method)),false);
});

test('Account 3 exact occurrence cancellation checks the host and preserves identical IDs on Accounts 1 and 2', async t => {
  const h = await zoomRepairFixture(t);
  const third = structuredClone(h.meetings.get('ZOOM_ACCOUNT_2:5151'));
  third.host_id = 'unexpected-host';
  h.meetings.set('ZOOM_ACCOUNT_3:5151', third);
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_3' WHERE slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key='ZOOM_ACCOUNT_3' WHERE class_slot_id='qa-zoom-sibling-slot'");
  const siblings = [1, 2].map(account => structuredClone(h.meetings.get(`ZOOM_ACCOUNT_${account}:5151`)));
  const cancel = () => h.sync.removeZoomClassOccurrence('qa-fixed', h.date, '12:00', 'qa-zoom-sibling-slot');
  assert.equal((await cancel()).status, 'FAILED');
  assert.deepEqual(h.calls.map(call => [call.account, call.method]), [['ZOOM_ACCOUNT_3', 'GET']]);
  third.host_id = 'qa-host';
  h.calls.length = 0;
  assert.equal((await cancel()).status, 'REMOVED');
  assert.deepEqual(h.calls.map(call => [call.account, call.method, call.query]), [
    ['ZOOM_ACCOUNT_3', 'GET', ''],
    ['ZOOM_ACCOUNT_3', 'DELETE', '?occurrence_id=ZOOM_ACCOUNT_2-occ'],
  ]);
  assert.deepEqual([1, 2].map(account => h.meetings.get(`ZOOM_ACCOUNT_${account}:5151`)), siblings);
  assert.equal(third.occurrences.length, 0);
});
