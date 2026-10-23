import assert from 'node:assert/strict';
import test from 'node:test';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {zoomImportMutationId} from '../lib/zoom-import.mjs';
import {constructZoomClassPrefill} from '../lib/zoom-import-prefill.mjs';

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'}: released 8817 imports independently despite retained deterministic Class; 5375 and history remain intact`,async t=>{
 const h=await zoomRepairFixture(t,postgres),account='ZOOM_ACCOUNT_1',oldId='86458348817',validId='81377615375',retainedId=zoomImportMutationId(account,oldId),weekday=new Date(h.date+'T00:00:00Z').getUTCDay();
 assert.equal(retainedId,'3da74a4e-0659-49ec-aa3e-289ee668f0b8');
 await h.exec("INSERT INTO classes(id,name,subject,teacher_id,status,weekly_day,start_date,start_time,end_time,platform_type,calendar_sync_enabled)VALUES(?,'Retained Class','Math','qa-ngck','ARCHIVED',?,?,'19:30','21:30','ZOOM',0)",[retainedId,weekday,h.date]);
 await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,platform_type,assignment_mode)VALUES('retained-5375-slot',?,?,?,'19:30','21:30','ZOOM','FIXED')",[retainedId,weekday,h.date]);
 await h.exec("INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('retained-5375-pointer','retained-5375-slot','ZOOM',?,?,'ACTIVE')",[account,validId]);
 for(const [meetingId,slot] of [[oldId,null],[validId,'retained-5375-slot']]){
  await h.exec("INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state)VALUES(?,?,?,?,'qa-host','Retained Class','LINKED','MATCHED')",[account,meetingId,retainedId,slot]);
  h.meetings.set(`${account}:${meetingId}`,{id:Number(meetingId),host_id:'qa-host',topic:'Retained Class',type:8,timezone:'Asia/Kuala_Lumpur',start_time:`${h.date}T19:30:00+08:00`,duration:120,join_url:`https://zoom.us/j/${meetingId}`,recurrence:{type:2,repeat_interval:1,weekly_days:String(weekday+1),end_times:50},occurrences:[{occurrence_id:'synthetic',start_time:`${h.date}T19:30:00+08:00`,duration:120,status:'available'}]});
 }
 const protectedState=async()=>({class:(await h.exec('SELECT * FROM classes WHERE id=?',[retainedId])).results,slot:(await h.exec("SELECT * FROM class_weekly_slots WHERE id='retained-5375-slot'")).results,pointer:(await h.exec("SELECT * FROM class_slot_provider_mappings WHERE id='retained-5375-pointer'")).results,mapping:(await h.exec('SELECT * FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=?',[account,validId])).results,attendance:await h.exec('SELECT * FROM attendance_records ORDER BY id'),notes:await h.exec('SELECT id,lesson_note FROM attendance_sessions ORDER BY id')});
 const before=await protectedState(),providerBefore=structuredClone(h.meetings.get(`${account}:${validId}`));
 let preview=(await h.call('qa-admin','zoom-import')).body.meetings.find(row=>row.providerAccountKey===account&&row.meetingId===oldId);assert.equal(preview.disposition,'REVIEW_REQUIRED');assert.equal(preview.importMutationId,undefined);
 // Local fixture only: simulate the separately approved exact-row release.
 await h.exec("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? AND class_slot_id IS NULL",[account,oldId,retainedId]);
 preview=(await h.call('qa-admin','zoom-import')).body.meetings.find(row=>row.providerAccountKey===account&&row.meetingId===oldId);assert.equal(preview.disposition,'UNLINKED');assert.notEqual(preview.importMutationId,retainedId);
 const draft=constructZoomClassPrefill(preview,()=>crypto.randomUUID());assert.equal(draft.mutationId,preview.importMutationId);
 draft.teacherIds=['qa-ngck'];draft.weeklySlots.forEach(slot=>{slot.teacherIds=['qa-ngck'];});
 const body={action:'add_class',...draft,subject:'Math',startDate:draft.weeklySlots[0].startDate,calendarSyncEnabled:false};
 const saved=await h.call('qa-admin','app',body);assert.equal(saved.status,201,JSON.stringify(saved.body));assert.notEqual(saved.body.id,retainedId);
 const retry=await h.call('qa-admin','app',body);assert.equal(retry.status,200);assert.equal(retry.body.classId,saved.body.id);
 const rows=(await h.call('qa-admin','zoom-import')).body.meetings;
 assert.equal(rows.find(r=>r.providerAccountKey===account&&r.meetingId===oldId).classId,saved.body.id);
 assert.equal(rows.find(r=>r.providerAccountKey===account&&r.meetingId===validId).classId,retainedId);
 assert.deepEqual(await protectedState(),before);assert.deepEqual(h.meetings.get(`${account}:${validId}`),providerBefore);
 assert.deepEqual(h.calls.filter(c=>['POST','DELETE'].includes(c.method)),[]);
});

test('Import preserves the normal deterministic draft ID when it is unoccupied',async t=>{
 const h=await zoomRepairFixture(t),meeting=structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151'));
 h.meetings.set('ZOOM_ACCOUNT_1:9292',{...meeting,id:9292});
 const preview=(await h.call('qa-admin','zoom-import')).body.meetings.find(r=>r.providerAccountKey==='ZOOM_ACCOUNT_1'&&r.meetingId==='9292');
 assert.equal(preview.disposition,'UNLINKED');assert.equal(preview.importMutationId,undefined);
 assert.equal(constructZoomClassPrefill(preview).mutationId,zoomImportMutationId('ZOOM_ACCOUNT_1','9292'));
});
