import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fixture, action } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import * as lifecycle from '../lib/zoom-class-lifecycle.mjs';
import { ZoomTokenCache } from '../lib/zoom-token-cache.mjs';

const source = await readFile(new URL('../lib/zoom-class-sync.ts', import.meta.url), 'utf8');
const apiSource = await readFile(new URL('../lib/zoom-api.ts', import.meta.url), 'utf8');
const strip = s => s.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const api = compile(strip(apiSource), { env: {}, ZoomTokenCache }, 'return {ZoomApiError,zoomConfig};');
const future = id => ({ occurrence_id: id, start_time: '2099-10-11T02:00:00Z' });
const past = { occurrence_id: 'history', start_time: '2000-10-11T02:00:00Z' };
const absent = () => new api.ZoomApiError(400, 3001);

function harness(t) {
  const h = fixture(t);
  h.sqlite.exec(`DROP TABLE zoom_class_mappings;
    CREATE TABLE zoom_class_mappings(provider_account_key TEXT,zoom_meeting_id TEXT,class_id TEXT,class_slot_id TEXT,zoom_host_id TEXT,disposition TEXT,reconciliation_state TEXT,updated_at TEXT);
    INSERT INTO zoom_class_mappings VALUES
      ('ZOOM_ACCOUNT_1','101','qa-class','qa-sibling-slot','host1','LINKED','MATCHED',NULL),
      ('ZOOM_ACCOUNT_2','101','qa-class','qa-slot','host2','LINKED','MATCHED',NULL),
      ('ZOOM_ACCOUNT_2','202','qa-class','second-slot','host2','LINKED','MATCHED',NULL),
      ('ZOOM_ACCOUNT_2','303',NULL,NULL,'host2','IGNORED','MATCHED',NULL),
      ('ZOOM_ACCOUNT_2','404','other-class',NULL,'host2','LINKED','MATCHED',NULL);`);
  const key = (account,id) => `${account}:${id}`;
  h.meetings = new Map(['ZOOM_ACCOUNT_1:101','ZOOM_ACCOUNT_2:101','ZOOM_ACCOUNT_2:202'].map(k => [k,{type:8,occurrences:[past,future('first'),future('second')]}]));
  h.calls=[]; h.failure=null;
  const provider = async (phase,account,id,occurrenceId) => {
    h.calls.push({phase,account,id,...(occurrenceId?{occurrenceId}:{})});
    const failure = h.failure?.({phase,account,id,occurrenceId});
    if (failure) throw failure;
    const meeting=h.meetings.get(key(account,id)); if (!meeting) throw absent();
    if (phase==='GET') return {status:200,data:{id,host_id:account==='ZOOM_ACCOUNT_1'?'host1':'host2',...structuredClone(meeting)}};
    meeting.occurrences=meeting.occurrences.filter(o=>o.occurrence_id!==occurrenceId);
    return {status:204};
  };
  h.sync=compile(strip(source),{...h.deps,...lifecycle,ZoomApiError:api.ZoomApiError,
    getZoomAccessToken:async account=>{h.calls.push({phase:'TOKEN',account});return `fake-${account}`;},
    getZoomMeeting:(account,token,id)=>{assert.equal(token,`fake-${account}`);return provider('GET',account,id);},
    deleteZoomMeetingOccurrence:(account,token,id,occurrenceId)=>{assert.equal(token,`fake-${account}`);return provider('DELETE',account,id,occurrenceId);},
    deleteZoomMeeting:()=>assert.fail('Archive must never delete the recurring series'),
  },'return {removeZoomClassMeeting,clearArchiveCleanupReceipts};');
  h.run=compile(`async function run(user,body){${action('remove_class','restore_class')}}`,{...h.deps,...h.sync,
    malaysiaNow:()=>({date:'2026-10-09'}),runBoundedCalendarCleanup:async()=>({status:'SKIPPED'}),
  },'return run;');
  h.archive=()=>h.run(h.admin,{classId:'qa-class'});
  h.status=()=>h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status;
  h.receipts=()=>h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_ARCHIVE_CLEANED'").all();
  return h;
}

test('Archive isolates accounts with identical meeting IDs and retains every history/series mapping',async t=>{
  const h=harness(t);const before=h.sqlite.prepare('SELECT * FROM zoom_class_mappings').all();
  assert.equal((await h.archive()).status,200);assert.equal(h.status(),'ARCHIVED');assert.equal(h.receipts().length,3);
  for(const meeting of h.meetings.values()) assert.deepEqual(meeting.occurrences,[past]);
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM zoom_class_mappings').all(),before);
  assert.equal(h.calls.filter(c=>c.phase==='DELETE').length,6);
  assert.ok(h.calls.every(c=>!c.id||[101,202].includes(c.id)));
});
test('two Account 2 mappings: partial success stays ACTIVE; retry only the failed mapping and remaining occurrence',async t=>{
  const h=harness(t);h.failure=c=>c.phase==='DELETE'&&c.account==='ZOOM_ACCOUNT_2'&&c.id===202&&c.occurrenceId==='second'?new api.ZoomApiError(403,200):null;
  const first=await h.archive();assert.equal(first.status,502);const result=await first.json();assert.equal(result.code,'ZOOM_ARCHIVE_INCOMPLETE');assert.equal(h.status(),'ACTIVE');
  assert.deepEqual(result.zoomCleanup.failures,[{providerAccountKey:'ZOOM_ACCOUNT_2',classSlotId:'second-slot',zoomMeetingId:'202',providerStatus:403,providerCode:200,errorName:'ZoomApiError'}]);
  assert.equal(h.receipts().length,2);const count=h.calls.length;h.failure=null;
  assert.equal((await h.archive()).status,200);assert.equal(h.status(),'ARCHIVED');
  assert.ok(h.calls.slice(count).every(c=>c.account==='ZOOM_ACCOUNT_2'&&(!c.id||c.id===202)));
  assert.deepEqual(h.calls.slice(count).filter(c=>c.phase==='DELETE').map(c=>c.occurrenceId),['second']);
  const end=h.calls.length;assert.equal((await h.archive()).status,200);assert.equal(h.calls.length,end);
});
test('provider code 3001 confirms exact missing meeting; generic HTTP 404 does not',async t=>{
  const h=harness(t);h.meetings.delete('ZOOM_ACCOUNT_2:202');assert.equal((await h.archive()).status,200);
  assert.equal(h.calls.filter(c=>c.phase==='GET'&&c.account==='ZOOM_ACCOUNT_2'&&c.id===202).length,2);
  const other=harness(t);other.failure=c=>c.account==='ZOOM_ACCOUNT_2'&&c.id===202?new api.ZoomApiError(404):null;
  assert.equal((await other.archive()).status,502);assert.equal(other.status(),'ACTIVE');assert.equal(other.receipts().length,2);
});
test('timeout after occurrence deletion is confirmed; unavailable confirmation stays fail-closed',async t=>{
  const h=harness(t);let once=true;h.failure=c=>{
    if(once&&c.phase==='DELETE'&&c.id===202){once=false;h.meetings.get('ZOOM_ACCOUNT_2:202').occurrences=h.meetings.get('ZOOM_ACCOUNT_2:202').occurrences.filter(o=>o.occurrence_id!==c.occurrenceId);return new Error('fake timeout');}
  };
  assert.equal((await h.archive()).status,200);
  const other=harness(t);other.failure=c=>c.account==='ZOOM_ACCOUNT_2'&&c.id===202?new api.ZoomApiError(503):null;
  assert.equal((await other.archive()).status,502);assert.equal(other.status(),'ACTIVE');
});
test('malformed account and meeting identities fail before any provider calls for those mappings',async t=>{
  const h=harness(t);h.sqlite.exec("UPDATE zoom_class_mappings SET provider_account_key='ACCOUNT_2' WHERE zoom_meeting_id='202'");
  assert.equal((await h.archive()).status,502);assert.equal(h.status(),'ACTIVE');assert.ok(!h.calls.some(c=>c.account==='ACCOUNT_2'));
  assert.throws(()=>api.zoomConfig('ACCOUNT_2',{}),/zoom_provider_account_invalid/);
  const other=harness(t);other.sqlite.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='202garbage' WHERE zoom_meeting_id='202'");
  assert.equal((await other.archive()).status,502);assert.equal(other.status(),'ACTIVE');assert.ok(!other.calls.some(c=>c.id===202));
});
test('invalid occurrence payload fails closed; schedule reconciliation invalidates cleanup receipts',async t=>{
  const h=harness(t);h.meetings.set('ZOOM_ACCOUNT_2:202',{type:8});assert.equal((await h.archive()).status,502);assert.equal(h.status(),'ACTIVE');
  h.meetings.set('ZOOM_ACCOUNT_2:202',{type:8,occurrences:[past,future('restored')]});await h.archive();assert.equal(h.receipts().length,3);
  await h.sync.clearArchiveCleanupReceipts('qa-class');assert.equal(h.receipts().length,0);
  assert.match(source,/reconcileZoomClassSlots[\s\S]*await clearArchiveCleanupReceipts\(classId\)/);
  assert.match(source,/reconcileZoomClassMeeting[\s\S]*await clearArchiveCleanupReceipts\(classId\)/);
});
test('wrong provider meeting or host identity cannot delete any occurrence of that mapping',async t=>{
  for(const mismatch of [{id:999},{host_id:'different-host'}]) {
    const h=harness(t);h.meetings.set('ZOOM_ACCOUNT_2:202',{type:8,occurrences:[past,future('first')],...mismatch});
    const response=await h.archive();assert.equal(response.status,502);assert.equal(h.status(),'ACTIVE');
    assert.ok(!h.calls.some(c=>c.phase==='DELETE'&&c.id===202));assert.equal(h.receipts().length,2);
  }
});
test('non-fixed series and missing occurrence identity/time remain fail-closed without series deletion',async t=>{
  for(const payload of [{type:3,occurrences:[]},{type:8,occurrences:[{start_time:'2099-10-11T02:00:00Z'}]},{type:8,occurrences:[{occurrence_id:'bad',start_time:'invalid'}]}]) {
    const h=harness(t);h.meetings.set('ZOOM_ACCOUNT_2:202',payload);assert.equal((await h.archive()).status,502);assert.equal(h.status(),'ACTIVE');
    assert.ok(!h.calls.some(c=>c.phase==='DELETE'&&c.id===202));
  }
});
test('Account config selects only its own credentials and rejects unknown keys before fallback',()=>{
  const config={ZOOM_ACCOUNT_ID:'one',ZOOM_CLIENT_ID:'one-client',ZOOM_CLIENT_SECRET:'fake-one',ZOOM_ACCOUNT_2_ACCOUNT_ID:'two',ZOOM_ACCOUNT_2_CLIENT_ID:'two-client',ZOOM_ACCOUNT_2_CLIENT_SECRET:'fake-two'};
  assert.deepEqual(api.zoomConfig('ZOOM_ACCOUNT_1',config),{accountId:'one',clientId:'one-client',clientSecret:'fake-one'});
  assert.deepEqual(api.zoomConfig('ZOOM_ACCOUNT_2',config),{accountId:'two',clientId:'two-client',clientSecret:'fake-two'});
  assert.throws(()=>api.zoomConfig('UNKNOWN',config),/zoom_provider_account_invalid/);
});
test('missing meeting identity cannot silently skip cleanup and Archive the Class',async t=>{
  const h=harness(t);h.sqlite.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='' WHERE zoom_meeting_id='202'");
  const response=await h.archive();assert.equal(response.status,502);assert.equal(h.status(),'ACTIVE');
  assert.equal((await response.json()).zoomCleanup.failures[0].cleanupErrorCode,'zoom_meeting_identity_invalid');
});
test('failure persisting a successful cleanup receipt stays ACTIVE and retries without another occurrence deletion',async t=>{
  const h=harness(t);h.sqlite.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON audit_logs WHEN NEW.action='ZOOM_ARCHIVE_CLEANED' AND NEW.metadata LIKE '%202%' BEGIN SELECT RAISE(ABORT,'fake receipt failure'); END");
  assert.equal((await h.archive()).status,502);assert.equal(h.status(),'ACTIVE');assert.equal(h.receipts().length,2);
  h.sqlite.exec('DROP TRIGGER fail_receipt');const count=h.calls.length;
  assert.equal((await h.archive()).status,200);assert.equal(h.status(),'ARCHIVED');assert.ok(!h.calls.slice(count).some(c=>c.phase==='DELETE'));
  assert.ok(h.calls.slice(count).every(c=>c.account==='ZOOM_ACCOUNT_2'&&(!c.id||c.id===202)));
});
