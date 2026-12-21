import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {withDatabaseUpdates} from '../lib/database-update-context.ts';
import {zoomAccountAvailability} from '../lib/zoom-account-occupancy.mjs';
const row=async(h,id)=>(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[id])).results[0];
const writes=h=>h.calls.filter(c=>['POST','PATCH','DELETE'].includes(c.method));
async function setup(t,postgres=false,account='ZOOM_ACCOUNT_1',v3=false){
 const h=await zoomRepairFixture(t,postgres,v3),id=account==='ZOOM_ACCOUNT_1'?'qa-zoom-source':'qa-zoom-sibling';
 const source=await row(h,id),meeting=h.meetings.get(`${account}:5151`);
 meeting.password='unchanged-passcode';meeting.occurrences.push({occurrence_id:'sibling',start_time:`${h.deps.addDays(h.date,7)}T09:00:00+08:00`,duration:60,status:'available'});
 const initial=structuredClone(meeting);
 const cancel=(actor='qa-admin')=>h.call(actor,'app',{action:'cancel_lesson',classId:source.class_id,occurrenceId:id,lessonDate:h.date,reason:'Soft Cancel test'});
 const restore=(actor='qa-admin')=>h.call(actor,'app',{action:'restore_lesson',classId:source.class_id,occurrenceId:id});
 return{h,id,source,meeting,initial,cancel,restore};
}
for(const postgres of [false,true])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])for(const v3 of [false,true])test(`Soft Cancel/Restore has zero Zoom mutations (${postgres?'Postgres':'SQLite'}, ${account}, V3=${v3})`,async t=>{
 const f=await setup(t,postgres,account,v3),{h}=f;
 const slots=await h.identity(),history=await h.exec('SELECT * FROM attendance_records ORDER BY id');
 const cancelled=await f.cancel();assert.equal(cancelled.status,200,JSON.stringify(cancelled));assert.equal(cancelled.body.softCancelled,true);assert.match(cancelled.body.zoomCancellationWarning,/actual Zoom meeting remains scheduled and joinable/);
 assert.equal((await row(h,f.id)).status,'CANCELLED');assert.equal((await f.cancel()).status,200);assert.deepEqual(f.meeting,f.initial);
 const schedule=await h.call('qa-admin','zoom-schedule');assert.equal(schedule.status,200,JSON.stringify(schedule));assert.ok(!schedule.body.items.some(r=>r.occurrence_id===f.id));
 assert.ok(!schedule.body.providerReservations.some(r=>r.occurrence_id===f.id));
 assert.equal(zoomAccountAvailability([...schedule.body.items,...schedule.body.providerReservations],{date:h.date,start:f.source.start_time,end:f.source.end_time}).states.find(a=>a.key===account).busy,false);
 const bookingId=crypto.randomUUID();
 const collision=await h.call('ngck','zoom-schedule',{action:'submit',bookingId,classId:f.source.class_id,teacherId:'qa-ngck',type:'EXTRA',classSlotId:f.source.class_slot_id,lessonDate:h.date,startTime:String(f.source.start_time).slice(0,5),endTime:String(f.source.end_time).slice(0,5),providerAccountKey:account,calendarSyncEnabled:false});
 assert.equal(collision.status,201,JSON.stringify(collision));assert.equal(collision.body.status,'PENDING');
 const busyRestore=await f.restore();assert.equal(busyRestore.status,409,JSON.stringify(busyRestore));assert.match(busyRestore.body.error,/now booked/);assert.equal((await row(h,f.id)).status,'CANCELLED');
 const duplicate=await h.call('ngck','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:f.source.class_id,teacherId:'qa-ngck',type:'EXTRA',classSlotId:f.source.class_slot_id,lessonDate:h.date,startTime:String(f.source.start_time).slice(0,5),endTime:String(f.source.end_time).slice(0,5),providerAccountKey:account,calendarSyncEnabled:false});
 assert.equal(duplicate.status,409);assert.equal(duplicate.body.code,'ZOOM_ACCOUNT_BUSY');
 assert.equal((await h.call('ngck','zoom-schedule',{action:'cancel',bookingId})).status,200);
 const app=await h.call('qa-admin','app');assert.equal(app.status,200);assert.ok(app.body.upcoming.some(r=>r.occurrence_id===f.id&&r.zoom_soft_cancelled));
 const restored=await f.restore();assert.equal(restored.status,200,JSON.stringify(restored));assert.equal(restored.body.zoomRestoreMode,'ORIGINAL_OCCURRENCE');assert.equal(restored.body.providerMeetingId,'5151');assert.equal(restored.body.reactivatedOccurrence.zoom_join_url,f.initial.join_url);
 assert.equal((await row(h,f.id)).status,'ACTIVE');assert.equal((await f.restore()).status,200);assert.deepEqual(writes(h),[]);assert.deepEqual(f.meeting,f.initial);assert.deepEqual(await h.identity(),slots);assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),history);
 const active=await h.call('qa-admin','zoom-schedule');assert.ok(active.body.items.some(r=>r.occurrence_id===f.id));assert.ok(!active.body.providerReservations.some(r=>r.occurrence_id===f.id));
 assert.equal((await f.cancel()).status,200);assert.equal((await f.restore()).status,200);assert.deepEqual(writes(h),[]);
});
for(const mismatch of ['missing','host','link','occurrence','schedule','mapping','local schedule','platform','permission'])test(`Soft Restore blocks ${mismatch} without creating a meeting`,async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.cancel()).status,200);
 if(mismatch==='missing')h.meetings.delete('ZOOM_ACCOUNT_1:5151');
 if(mismatch==='host')f.meeting.host_id='other-host';
 if(mismatch==='link')f.meeting.join_url='https://zoom.us/j/changed';
 if(mismatch==='occurrence')f.meeting.occurrences.shift();
 if(mismatch==='schedule')f.meeting.occurrences[0].duration=90;
 if(mismatch==='platform')await h.exec("UPDATE class_weekly_slots SET platform_type='OTHER' WHERE id='qa-fixed-slot'");
 if(mismatch==='mapping')await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='9999' WHERE slot_id='qa-fixed-slot'");
 if(mismatch==='local schedule'){await h.exec("UPDATE lesson_instances SET start_time='08:00' WHERE id=?",[f.id]);const schedule=await h.call('qa-admin','zoom-schedule');assert.ok(!schedule.body.providerReservations.some(r=>r.occurrence_id===f.id));}
 const failed=await f.restore(mismatch==='permission'?'qa-outsider':'qa-admin');assert.equal(failed.status,mismatch==='permission'?403:409,JSON.stringify(failed));assert.equal((await row(h,f.id)).status,'CANCELLED');assert.deepEqual(writes(h),[]);
});
for(const status of ['OPEN','CLOSED'])test(`Attendance ${status} blocks Soft Cancel and preserves Note`,async t=>{
 const f=await setup(t),{h}=f;
 await h.exec('INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at,lesson_note)VALUES(?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),f.source.class_id,f.source.teacher_id,f.id,status,crypto.randomUUID(),crypto.randomUUID(),'2099-01-01T00:00:00Z','Preserve Note']);
 const before=await h.exec('SELECT * FROM attendance_sessions');assert.equal((await f.cancel()).status,409);assert.equal((await row(h,f.id)).status,'ACTIVE');assert.deepEqual(await h.exec('SELECT * FROM attendance_sessions'),before);assert.deepEqual(writes(h),[]);
});
for(const v3 of [false,true])test(`historically deleted Regular retains verified fresh recovery (V3=${v3})`,async t=>{
 const f=await setup(t,false,'ZOOM_ACCOUNT_1',v3),{h}=f;await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?",[f.id]);await h.exec('UPDATE class_weekly_slots SET weekday=? WHERE id=?',[new Date(h.date+'T00:00:00Z').getUTCDay(),f.source.class_slot_id]);f.meeting.occurrences.shift();
 const restored=await f.restore();assert.equal(restored.status,200,JSON.stringify(restored));assert.notEqual(restored.body.reactivatedOccurrence.zoom_meeting_id,'5151');assert.equal(writes(h).filter(c=>c.method==='POST').length,1);assert.ok(f.meeting.occurrences.every(o=>o.occurrence_id==='sibling'));
 const fresh=restored.body.reactivatedOccurrence.zoom_meeting_id;assert.equal((await f.cancel()).status,200);const reused=await f.restore();assert.equal(reused.status,200,JSON.stringify(reused));assert.equal(reused.body.providerMeetingId,fresh);assert.deepEqual(writes(h).map(c=>c.method),['POST']);
});
for(const action of ['cancel_lesson','restore_lesson'])test(`${action} publishes team refresh scopes without reload`,async t=>{
 const f=await setup(t),{h}=f;if(action==='restore_lesson')assert.equal((await f.cancel()).status,200);
 h.notices.length=0;const body={action,classId:f.source.class_id,occurrenceId:f.id,lessonDate:h.date};
 const capture=await h.publication.captureUpdateRecipients(h.db,'/api/app',body,false,'qa-admin'),tasks=[];
 const response=await withDatabaseUpdates(time=>tasks.push(h.publication.publishCommittedUpdate(h.db,h.env,capture,body,{ok:true},time)),()=>h.call('qa-admin','app',body));
 assert.equal(response.status,200,JSON.stringify(response));await Promise.all(tasks);assert.ok(h.notices.some(n=>n.account==='qa-ngck'&&n.scopes.includes('app')&&n.scopes.includes('zoom')));assert.ok(h.notices.some(n=>n.account==='qa-junwei'));assert.ok(!h.notices.some(n=>n.account==='qa-outsider'));
});
test('Soft Cancel/Restore frozen snapshots tolerate Postgres microsecond timestamps',async t=>{
 const f=await setup(t,true),{h}=f;
 for(const table of ['accounts','teachers','classes','class_weekly_slots','class_slot_provider_mappings','zoom_class_mappings','lesson_instances','audit_logs'])
  for(const column of ['created_at','updated_at'])await h.exec(`UPDATE ${table} SET ${column}='2026-01-01T00:00:00.123456Z' WHERE ${column} IS NOT NULL`).catch(()=>undefined);
 const cancelled=await f.cancel();assert.equal(cancelled.status,200,JSON.stringify(cancelled));assert.equal((await row(h,f.id)).status,'CANCELLED');
 const restored=await f.restore();assert.equal(restored.status,200,JSON.stringify(restored));assert.equal((await row(h,f.id)).status,'ACTIVE');
 assert.equal(writes(h).length,0);assert.deepEqual(f.meeting,f.initial);
});
test('Cancel Lesson dialogs stay simple; Class Detail hides Soft Cancelled rows by default',async()=>{
 for(const path of ['app/page.tsx','components/zoom-schedule.tsx']){const source=await readFile(new URL(`../${path}`,import.meta.url),'utf8');assert.doesNotMatch(source,/Cancelling in BrightPath does not cancel the actual Zoom meeting/);}
 const dialog=(await readFile(new URL('../app/page.tsx',import.meta.url),'utf8')).split('<AlertDialogTitle>Cancel Lesson?</AlertDialogTitle>')[1].split('</AlertDialogFooter>')[0];assert.doesNotMatch(dialog,/Reason|Textarea/);for(const text of ['Class','Date','Time','Cancel','Replacement','Back','Continue'])assert.ok(dialog.includes(text),text);
 const page=await readFile(new URL('../app/page.tsx',import.meta.url),'utf8');assert.match(page,/showCancelledLessons \|\| !row.zoom_soft_cancelled/);assert.match(page,/Show cancelled lessons/);
});
test('concurrent Soft Cancel/Restore converge without provider writes',async t=>{
 const f=await setup(t),{h}=f;
 const cancelled=await Promise.all([f.cancel(),f.cancel()]);assert.ok(cancelled.some(r=>r.status===200),JSON.stringify(cancelled));assert.equal((await f.cancel()).status,200);
 const restored=await Promise.all([f.restore(),f.restore()]);assert.ok(restored.some(r=>r.status===200),JSON.stringify(restored));assert.equal((await f.restore()).status,200);assert.equal((await row(h,f.id)).status,'ACTIVE');assert.deepEqual(writes(h),[]);
});
for(const timing of ['before','after'])test(`Soft Restore survives ${timing} local commit failure without provider creation`,async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.cancel()).status,200);
 const batch=h.db.batch.bind(h.db);let fail=true;
 h.db.batch=async entries=>{if(!entries.some(entry=>entry.sql.startsWith('UPDATE lesson_instances SET')))return batch(entries);if(fail&&timing==='before'){fail=false;throw new Error('Synthetic rollback');}const result=await batch(entries);if(fail){fail=false;throw new Error('Synthetic lost commit response');}return result;};
 assert.equal((await f.restore()).status,409);assert.equal((await row(h,f.id)).status,timing==='before'?'CANCELLED':'ACTIVE');assert.equal((await f.restore()).status,200);assert.deepEqual(writes(h),[]);
});
test('mapping/permission changes during original verification cannot publish Soft Restore',async t=>{
 const f=await setup(t),{h}=f;assert.equal((await f.cancel()).status,200);let changed=false;
 h.hook(async c=>{if(!changed&&c.method==='GET'){changed=true;await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='9999' WHERE slot_id='qa-fixed-slot'");}});
 assert.equal((await f.restore()).status,409);assert.equal((await row(h,f.id)).status,'CANCELLED');assert.deepEqual(writes(h),[]);
});
test('an ongoing Regular without Attendance can Soft Cancel and Restore until it ends',async t=>{
 const f=await setup(t),{h}=f;await h.exec("UPDATE auth_sessions SET expires_at='2099-12-31T00:00:00Z'");t.mock.timers.enable({apis:['Date'],now:Date.parse(`${h.date}T09:15:00+08:00`)});
 assert.equal((await f.cancel()).status,200);assert.equal((await f.restore()).status,200);assert.deepEqual(writes(h),[]);assert.deepEqual(f.meeting,f.initial);
});
for(const v3 of [false,true])test(`one-time Zoom meeting (type 2) Soft Cancels and Restores without Zoom writes (V3=${v3})`,async t=>{
 const f=await setup(t,false,'ZOOM_ACCOUNT_1',v3),{h}=f,[occurrence]=f.meeting.occurrences;
 // Zoom returns a one-time meeting as type 2 with no recurrence or occurrences.
 Object.assign(f.meeting,{type:2,start_time:occurrence.start_time,duration:occurrence.duration});delete f.meeting.recurrence;delete f.meeting.occurrences;
 const initial=structuredClone(f.meeting);
 const cancelled=await f.cancel();assert.equal(cancelled.status,200,JSON.stringify(cancelled));assert.equal(cancelled.body.softCancelled,true);
 assert.equal((await row(h,f.id)).status,'CANCELLED');assert.equal((await f.cancel()).status,200);
 const restored=await f.restore();assert.equal(restored.status,200,JSON.stringify(restored));assert.equal((await row(h,f.id)).status,'ACTIVE');
 assert.deepEqual(writes(h),[]);assert.deepEqual(f.meeting,initial);
});
