import { appRouteSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {crossAccountFixture,strip} from './support/cross-account-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import {classRestoreFailureMessage} from '../lib/class-lifecycle-feedback.mjs';
const route=await appRouteSource();
const recoverySource=await readFile(new URL('../lib/recovery.ts',import.meta.url),'utf8');
async function harness(t,postgres){
 const h=await crossAccountFixture(t,postgres);
 if(!postgres) for(const column of ['deleted_by_role','expires_at','calendar_cleanup_status','restored_at']) await h.exec(`ALTER TABLE recovery_snapshots ADD COLUMN ${column} TEXT`);
 let cleanup='FAILED',verify={status:'MATCHED',failures:[]},snapshotFailure=false;
 const deps={...h.deps,classRestoreFailureMessage,resetZoomToWeeklySchedule:async()=>({ok:true}),resumeZoomAfterReset:async()=>({ok:true}),removeZoomClassMeeting:async()=>({status:'SKIPPED'}),removeFutureZoomClassBookings:async()=>({status:'SKIPPED'}),verifyZoomClassRestore:async()=>verify,
  deleteOwnedGoogleEventMapping:async()=>{if(cleanup==='THROW')throw new Error('QA transport');return{status:cleanup};}};
 Object.assign(deps,compile(strip(recoverySource),deps,'return {createClassRecoverySnapshot,markDeleteFailed};'));
 const snapshot=deps.createClassRecoverySnapshot;deps.createClassRecoverySnapshot=(...args)=>snapshotFailure?Promise.reject(new Error('QA snapshot failure')):snapshot(...args);
 const api=compile(strip(route),deps,'return {POST,GET};');
 const call=async(actor,body)=>{const response=await api.POST(h.request(actor,'/api/app',body));return{status:response.status,body:await response.json()};};
 const get=async actor=>{const r=await api.GET(h.request(actor,`/api/app?weekStart=${h.today}`));return r.json();};
 await h.exec("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,provider,google_calendar_id,google_event_id,sync_status)VALUES('qa-link','qa-fixed-occ','qa-junwei','GOOGLE','qa-calendar','qa-event','SYNCED')");
 return{...h,call,get,cleanup:v=>cleanup=v,verify:v=>verify=v,snapshotFailure:()=>snapshotFailure=true};
}
for(const postgres of [false,true]){
 const engine=postgres?'PostgreSQL':'SQLite';
 test(`${engine}: actual authenticated deletion succeeds despite Calendar cleanup failure; list, Recovery and status stay authoritative`,async t=>{
  const h=await harness(t,postgres),before=await h.get('junwei');assert.ok(before.classes.some(c=>c.id==='qa-fixed'));
  const denied=await h.call('qa-outsider',{action:'class_lifecycle_status',classId:'qa-fixed',lifecycleAction:'permanent_delete_class'});assert.equal(denied.status,403);
  const r=await h.call('junwei',{action:'permanent_delete_class',classId:'qa-fixed'});assert.equal(r.status,200);assert.equal(r.body.permanentlyDeleted,true);assert.equal(r.body.calendarCleanupStatus,'FAILED');assert.match(r.body.calendarCleanupWarning,/Calendar cleanup/);
  assert.ok(r.body.studentMemberships.every(s=>s.classes==='QA TEAM shared'&&s.active_enrolment_count===1));
  const after=await h.get('junwei');assert.ok(![...after.classes,...after.removedClasses].some(c=>c.id==='qa-fixed'));assert.equal(after.students.length,before.students.length);
  const status=await h.call('ngck',{action:'class_lifecycle_status',classId:'qa-fixed',lifecycleAction:'permanent_delete_class'});assert.equal(status.body.permanentlyDeleted,true);assert.match(status.body.calendarCleanupWarning,/Calendar/);
  const retry=await h.call('junwei',{action:'permanent_delete_class',classId:'qa-fixed'});assert.equal(retry.status,403);
  const snap=await h.db.prepare("SELECT * FROM recovery_snapshots WHERE entity_id='qa-fixed'").first();assert.equal(snap.restore_status,'AVAILABLE');assert.ok(Date.parse(snap.expires_at)>Date.now()+89*86400000);
 });
 test(`${engine}: failed deletion does not remove Class; status cannot claim completion`,async t=>{
  const h=await harness(t,postgres);h.snapshotFailure();const r=await h.call('junwei',{action:'permanent_delete_class',classId:'qa-fixed'});
  assert.equal(r.status,503);assert.equal(r.body.classMutationCommitted,false);assert.ok((await h.get('junwei')).classes.some(c=>c.id==='qa-fixed'));
  const status=await h.call('junwei',{action:'class_lifecycle_status',classId:'qa-fixed',lifecycleAction:'permanent_delete_class'});assert.equal(status.body.outcome,'UNCONFIRMED');
 });
 test(`${engine}: unexpected cleanup rejection does not turn the committed deletion into failure`,async t=>{
  const h=await harness(t,postgres);h.cleanup('THROW');const r=await h.call('junwei',{action:'permanent_delete_class',classId:'qa-fixed'});assert.equal(r.status,200);assert.equal(r.body.permanentlyDeleted,true);assert.match(r.body.calendarCleanupWarning,/Calendar/);
 });
 test(`${engine}: blocked Restore stays ARCHIVED with reason/next step; verified retry alone restores ACTIVE`,async t=>{
  const h=await harness(t,postgres);await h.exec("UPDATE classes SET status='ARCHIVED',platform_type='ZOOM' WHERE id='qa-fixed'");
  for(const [reason,next]of [['PROVIDER_PERMISSION_REQUIRED',/permission.*Main Admin/],['ORIGINAL_MEETING_MISSING',/could not be confirmed.*Main Admin/],['PROVIDER_TIMEOUT',/timed out.*Retry/],['RESTORE_VERIFICATION_FAILED',/temporarily.*Retry/]]){
   h.verify({status:reason==='ORIGINAL_MEETING_MISSING'?'BLOCKED':'FAILED',failures:[{providerAccountKey:'ZOOM_ACCOUNT_2',reason}]});const r=await h.call('ngck',{action:'restore_class',classId:'qa-fixed'});
   assert.equal(r.body.classMutationCommitted,false);assert.match(r.body.error,next);assert.match(r.body.error,/remains archived/);assert.equal((await h.db.prepare("SELECT status FROM classes WHERE id='qa-fixed'").first()).status,'ARCHIVED');
  }
  h.verify({status:'MATCHED',failures:[]});const r=await h.call('ngck',{action:'restore_class',classId:'qa-fixed'});assert.equal(r.status,200);assert.equal(r.body.restored,true);
  assert.ok((await h.get('ngck')).classes.some(c=>c.id==='qa-fixed'&&c.status==='ACTIVE'));
  const status=await h.call('ngck',{action:'class_lifecycle_status',classId:'qa-fixed',lifecycleAction:'restore_class'});assert.equal(status.body.restored,true);
 });
}
