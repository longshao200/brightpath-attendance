import * as classFeedback from '../lib/class-lifecycle-feedback.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fixture, action } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import * as lifecycle from '../lib/zoom-class-lifecycle.mjs';
import { futureRegularDates } from '../lib/regular-lesson-dates.mjs';
import { validateZoomWeeklyMeeting } from '../lib/zoom-recurrence.mjs';

const source=await readFile(new URL('../lib/zoom-class-sync.ts',import.meta.url),'utf8');
const strip=s=>s.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const now=Date.parse('2026-10-09T08:00:00+08:00');
class Clock extends Date { static now(){return now;} }
class ZoomApiError extends Error { constructor(status,zoomCode=null){super('fake provider error');this.status=status;this.zoomCode=zoomCode;} }

function harness(t,{slots=1}={}) {
  const h=fixture(t);h.sqlite.exec(`DROP TABLE zoom_class_mappings;
    CREATE TABLE zoom_class_mappings(provider_account_key TEXT,zoom_meeting_id TEXT,class_id TEXT,class_slot_id TEXT,zoom_host_id TEXT,disposition TEXT,reconciliation_state TEXT,acted_by_account_id TEXT,updated_at TEXT);
    UPDATE classes SET platform_type='ZOOM',weekly_day=0,start_date='2026-08-30',start_time='10:00',end_time='11:00',calendar_sync_enabled=0 WHERE id='qa-class';
    UPDATE class_weekly_slots SET platform_type='ZOOM',weekday=0,start_date='2026-08-30',start_time='10:00',end_time='11:00' WHERE id='qa-slot';
    UPDATE class_weekly_slots SET platform_type='ZOOM',weekday=0,start_date='2026-08-30',start_time='12:00',end_time='13:00' WHERE id='qa-sibling-slot';`);
  if(slots===0) h.sqlite.exec("UPDATE class_weekly_slots SET status='ARCHIVED'");
  if(slots===1) h.sqlite.exec("UPDATE class_weekly_slots SET status='ARCHIVED' WHERE id='qa-sibling-slot'");
  h.calls=[];h.meetings=new Map();h.failure=null;h.materialized=0;
  const rows=slots===0?[{slot:null,account:'ZOOM_ACCOUNT_2',hour:'10'}]:[{slot:'qa-slot',account:'ZOOM_ACCOUNT_1',hour:'10'},...(slots===2?[{slot:'qa-sibling-slot',account:'ZOOM_ACCOUNT_2',hour:'12'}]:[])];
  for(const row of rows) {
    h.sqlite.prepare("INSERT INTO zoom_class_mappings VALUES(?,'101','qa-class',?,'fake-host','LINKED','MATCHED',NULL,NULL)").run(row.account,row.slot);
    if(row.slot)h.sqlite.prepare("INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status) VALUES (?,?,'ZOOM',?,'101','ACTIVE')").run(`provider-${row.slot}`,row.slot,row.account);
    const dates=['2026-09-27','2026-10-04',...futureRegularDates({weekly_day:0,start_date:'2026-08-30'},'2026-10-09',8)];
    h.meetings.set(row.account,{id:101,host_id:'fake-host',type:8,timezone:'Asia/Kuala_Lumpur',recurrence:{type:2,repeat_interval:1,weekly_days:'1'},occurrences:dates.map(date=>({occurrence_id:`${row.account}:${date}`,start_time:new Date(`${date}T${row.hour}:00:00+08:00`).toISOString(),duration:60,status:'available'}))});
  }
  const deps={...classFeedback,...h.deps,...lifecycle,ZoomApiError,Date:Clock,futureRegularDates,validateZoomWeeklyMeeting,currentMalaysiaDate:()=> '2026-10-09',
    removeFutureZoomOccurrences:options=>lifecycle.removeFutureZoomOccurrences({...options,now}),
    getZoomAccessToken:async account=>{h.calls.push({method:'TOKEN',account});return `fake-${account}`;},
    getZoomMeeting:async(account,token,id)=>{
      assert.equal(token,`fake-${account}`);assert.equal(id,101);h.calls.push({method:'GET',account,id});
      const error=h.failure?.(account);if(error)throw error;
      const meeting=h.meetings.get(account);if(!meeting)throw new ZoomApiError(404,3001);return{status:200,data:structuredClone(meeting)};
    },
    deleteZoomMeetingOccurrence:async(account,token,id,occurrenceId)=>{assert.equal(token,`fake-${account}`);assert.equal(id,101);h.calls.push({method:'DELETE_OCCURRENCE',account,id,occurrenceId});h.meetings.get(account).occurrences.find(row=>row.occurrence_id===occurrenceId).status='deleted';return{status:204};},
    updateZoomMeeting:()=>assert.fail('Restore must not rewrite a preserved series'),
    createZoomMeeting:()=>assert.fail('Restore must not create a new series'),
    deleteZoomMeeting:()=>assert.fail('Restore must not delete a series'),
    listZoomUsers:()=>assert.fail('Restore must not select a replacement host'),
  };
  h.sync=compile(strip(source),deps,'return {removeZoomClassMeeting,verifyZoomClassRestore};');
  const routeDeps={...h.deps,...h.sync,malaysiaNow:()=>({date:'2026-10-09'}),materializeFutureRegularLessons:async()=>{h.materialized++;},runBoundedCalendarCleanup:async()=>({status:'SKIPPED'}),
    reconcileZoomClassSlots:()=>assert.fail('Restore must not use general slot creation/reconciliation'),safeReconcileZoomClassMeeting:()=>assert.fail('Restore must not use legacy recreation fallback')};
  h.archive=compile(`async function run(user,body){${action('remove_class','restore_class')}}`,routeDeps,'return run;');
  h.restore=compile(`async function run(user,body){${action('restore_class','retry_calendar_sync')}}`,routeDeps,'return run;');
  h.call=async fn=>{const response=await fn(h.admin,{classId:'qa-class'});return{status:response.status,body:await response.json()};};
  h.status=()=>h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status;
  h.mappingIdentity=()=>h.sqlite.prepare('SELECT provider_account_key,zoom_meeting_id,class_slot_id,zoom_host_id FROM zoom_class_mappings ORDER BY provider_account_key').all();
  h.history=()=>[...h.meetings.entries()].map(([account,m])=>({account,rows:m.occurrences.filter(r=>Date.parse(r.start_time)<now)}));
  // Represents an owner/support recovery performed outside BrightPath; it is
  // not a fake PATCH that assumes undocumented provider recovery semantics.
  h.ownerRecovery=account=>{for(const [key,m]of h.meetings)if(!account||key===account)for(const row of m.occurrences)if(Date.parse(row.start_time)>=now)row.status='available';};
  return h;
}

for(const slots of [0,1,2]) test(`Archive -> blocked Restore -> owner recovery -> repeated Restore preserves history/account/meeting; slots=${slots}`,async t=>{
  const h=harness(t,{slots});const identity=h.mappingIdentity(),history=structuredClone(h.history());
  assert.equal((await h.call(h.archive)).status,200);assert.equal(h.status(),'ARCHIVED');const count=h.calls.length;
  const blocked=await h.call(h.restore);assert.equal(blocked.status,409);assert.equal(blocked.body.code,'ZOOM_RESTORE_BLOCKED');assert.equal(h.status(),'ARCHIVED');assert.equal(h.materialized,0);
  assert.ok(blocked.body.zoomFailures.every(row=>row.reason==='FUTURE_OCCURRENCES_NOT_RECOVERED'));
  assert.ok(h.calls.slice(count).every(row=>['GET','TOKEN'].includes(row.method)));
  h.ownerRecovery();assert.equal((await h.call(h.restore)).status,200);assert.equal(h.status(),'ACTIVE');
  assert.equal((await h.call(h.restore)).status,200);assert.deepEqual(h.mappingIdentity(),identity);assert.deepEqual(h.history(),history);
  assert.equal(h.materialized,2);assert.ok(h.calls.slice(count).every(row=>['GET','TOKEN'].includes(row.method)));
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action='ZOOM_ARCHIVE_CLEANED'").get().count,0);
  // A fresh Archive after Restore must not skip the preserved series because
  // of stale cleanup receipts.
  assert.equal((await h.call(h.archive)).status,200);assert.deepEqual(h.history(),history);
});
test('multi-slot partial verification failure and retry never creates a series or switches Account 2 identity',async t=>{
  const h=harness(t,{slots:2});await h.call(h.archive);h.ownerRecovery();const identity=h.mappingIdentity(),history=structuredClone(h.history());
  h.failure=account=>account==='ZOOM_ACCOUNT_2'?new ZoomApiError(403,4711):null;
  const failure=await h.call(h.restore);assert.equal(failure.status,502);assert.equal(failure.body.code,'ZOOM_RESTORE_INCOMPLETE');assert.equal(h.status(),'ARCHIVED');assert.equal(h.materialized,0);
  assert.equal(failure.body.zoomFailures.length,1);assert.equal(failure.body.zoomFailures[0].providerAccountKey,'ZOOM_ACCOUNT_2');assert.equal(failure.body.zoomFailures[0].providerStatus,403);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action='ZOOM_ARCHIVE_CLEANED'").get().count,1);
  h.failure=null;assert.equal((await h.call(h.restore)).status,200);assert.equal((await h.call(h.restore)).status,200);
  assert.deepEqual(h.mappingIdentity(),identity);assert.deepEqual(h.history(),history);assert.equal(h.meetings.size,2);
});
test('partial owner recovery remains blocked and verifies the same identities on retry',async t=>{
  const h=harness(t,{slots:2});await h.call(h.archive);h.ownerRecovery('ZOOM_ACCOUNT_1');const before=h.mappingIdentity();
  const first=await h.call(h.restore);assert.equal(first.status,409);assert.equal(first.body.zoomFailures.length,1);assert.equal(first.body.zoomFailures[0].providerAccountKey,'ZOOM_ACCOUNT_2');assert.equal(h.status(),'ARCHIVED');
  h.ownerRecovery('ZOOM_ACCOUNT_2');assert.equal((await h.call(h.restore)).status,200);assert.deepEqual(h.mappingIdentity(),before);
});
for(const slots of [0,1,2]) test(`missing original meeting is BLOCKED with no creation fallback; slots=${slots}`,async t=>{
  const h=harness(t,{slots});await h.call(h.archive);h.meetings.delete(slots===2?'ZOOM_ACCOUNT_2':slots===0?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1');
  const response=await h.call(h.restore);assert.equal(response.status,409);assert.equal(h.status(),'ARCHIVED');assert.ok(response.body.zoomFailures.some(row=>row.reason==='ORIGINAL_MEETING_MISSING'));
});
test('missing/ambiguous/changed original mapping cannot create, retire or retarget a series',async t=>{
  for(const mutation of ["DELETE FROM zoom_class_mappings", "INSERT INTO zoom_class_mappings SELECT provider_account_key,'202',class_id,class_slot_id,zoom_host_id,disposition,reconciliation_state,acted_by_account_id,updated_at FROM zoom_class_mappings", "UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_2'", "UPDATE class_slot_provider_mappings SET external_resource_id='202'"]) {
    const h=harness(t);await h.call(h.archive);h.ownerRecovery();h.sqlite.exec(mutation);const count=h.calls.length;
    const response=await h.call(h.restore);assert.equal(response.status,409);assert.equal(h.status(),'ARCHIVED');assert.equal(h.calls.length,count);
  }
});
test('deleted future tombstone, wrong time/duration or provider identity cannot produce false Restore success',async t=>{
  for(const mutate of [m=>m.occurrences.at(-1).status='deleted',m=>m.occurrences.at(-1).status='unknown',m=>m.occurrences.at(-1).start_time='2026-11-29T03:00:00Z',m=>m.occurrences.at(-1).duration=30,m=>m.id=202,m=>m.host_id='different']) {
    const h=harness(t);await h.call(h.archive);h.ownerRecovery();mutate(h.meetings.get('ZOOM_ACCOUNT_1'));
    assert.equal((await h.call(h.restore)).status,409);assert.equal(h.status(),'ARCHIVED');
  }
});
test('a failed repeated Restore preserves already-ACTIVE Class state and reports it accurately',async t=>{
  const h=harness(t);h.failure=()=>new ZoomApiError(503);const response=await h.call(h.restore);
  assert.equal(response.status,502);assert.equal(h.status(),'ACTIVE');assert.match(response.body.error,/remains active/);
});
test('a recovered original series repairs stale missing/disabled flags without creation or mapping replacement',async t=>{
  const h=harness(t,{slots:2});await h.call(h.archive);h.ownerRecovery();const identity=h.mappingIdentity();
  h.sqlite.exec("UPDATE zoom_class_mappings SET reconciliation_state='PROVIDER_MISSING'; UPDATE class_slot_provider_mappings SET status='DISABLED'");
  const count=h.calls.length;assert.equal((await h.call(h.restore)).status,200);
  assert.deepEqual(h.mappingIdentity(),identity);assert.ok(h.calls.slice(count).every(row=>['GET','TOKEN'].includes(row.method)));
  assert.ok(h.sqlite.prepare('SELECT reconciliation_state FROM zoom_class_mappings').all().every(row=>row.reconciliation_state==='MATCHED'));
  assert.ok(h.sqlite.prepare('SELECT status FROM class_slot_provider_mappings').all().every(row=>row.status==='ACTIVE'));
});

for(const [error,reason,next] of [[new ZoomApiError(403,200),'PROVIDER_PERMISSION_REQUIRED',/permission.*Main Admin/],[new ZoomApiError(404),'ORIGINAL_MEETING_MISSING',/not found.*Recover/],[new ZoomApiError(504),'PROVIDER_TIMEOUT',/timed out.*Retry/],[new ZoomApiError(503),'RESTORE_VERIFICATION_FAILED',/temporarily.*Retry/],[new Error('zoom_not_configured'),'PROVIDER_NOT_CONFIGURED',/not configured.*Main Admin/]]) test(`actual two-account provider verification classifies ${reason}, keeps ARCHIVED and retries original identities`,async t=>{
 const h=harness(t,{slots:2});h.sqlite.exec("UPDATE classes SET status='ARCHIVED' WHERE id='qa-class'");const identity=h.mappingIdentity();h.failure=account=>account==='ZOOM_ACCOUNT_2'?error:null;
 const blocked=await h.call(h.restore);assert.notEqual(blocked.status,200);assert.equal(h.status(),'ARCHIVED');assert.match(blocked.body.error,next);assert.equal(blocked.body.zoomFailures[0].reason,reason);assert.equal(blocked.body.zoomFailures[0].providerAccountKey,'ZOOM_ACCOUNT_2');assert.deepEqual(h.mappingIdentity(),identity);
 h.failure=null;assert.equal((await h.call(h.restore)).status,200);assert.equal(h.status(),'ACTIVE');assert.deepEqual(h.mappingIdentity(),identity);assert.ok(h.calls.every(call=>['TOKEN','GET'].includes(call.method)));
});
