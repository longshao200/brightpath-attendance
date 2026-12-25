import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {zoomAccountAvailability} from '../lib/zoom-account-occupancy.mjs';
import {fixture as recoveryFixture} from './support/attendance-integrity-runtime.mjs';
import {defaultScheduleLessonPlatform,effectiveLessonPlatform,requestedLessonPlatform,lessonPlatformTypeSql} from '../lib/lesson-platform.mjs';

// Lesson-level Platform override for Replacement / Extra lessons.
// Zoom provider calls are counted through the fixture's fake Zoom API.
const row=async(h,id)=>(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[id])).results[0];
const writes=h=>h.calls.filter(c=>['POST','PATCH','DELETE','PUT'].includes(c.method));
const mappings=async h=>({zoom:await h.exec('SELECT * FROM zoom_class_mappings ORDER BY provider_account_key,zoom_meeting_id'),slot:await h.exec('SELECT * FROM class_slot_provider_mappings ORDER BY id')});
const busy=async(h,account,lesson)=>{const s=await h.call('qa-admin','zoom-schedule');assert.equal(s.status,200,JSON.stringify(s));return zoomAccountAvailability([...s.body.items,...s.body.providerReservations],{date:String(lesson.lesson_date).slice(0,10),start:String(lesson.start_time).slice(0,5),end:String(lesson.end_time).slice(0,5)}).states.find(a=>a.key===account).busy;};

async function setup(t,postgres=false){
 const h=await zoomRepairFixture(t,postgres),source=await row(h,'qa-zoom-source'),meeting=h.meetings.get('ZOOM_ACCOUNT_1:5151');
 meeting.password='unchanged-passcode';
 const initial=structuredClone(meeting),identity=await mappings(h);
 const lessonDate=h.deps.addDays(h.date,1);
 const replace=(platformType='GOOGLE_MEET',extra={},actor='qa-admin')=>h.call(actor,'app',{action:'schedule_lesson',classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',originalOccurrenceId:'qa-zoom-source',originalOccurrenceDate:h.date,lessonDate,startTime:'15:00',endTime:'16:00',platformType,allowSimilar:true,calendarSyncEnabled:false,...extra});
 const replacementOf=async()=> (await h.exec("SELECT * FROM lesson_instances WHERE replaces_lesson_id='qa-zoom-source' ORDER BY created_at DESC")).results[0];
 const remove=(id,actor='qa-admin')=>h.call(actor,'app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:id,lessonDate});
 h.calls.length=0;
 return {h,source,meeting,initial,identity,lessonDate,replace,replacementOf,remove};
}

for(const postgres of [false,true])for(const platformType of ['GOOGLE_MEET','MICROSOFT_TEAMS','OTHER'])test(`${postgres?'PostgreSQL':'SQLite'} Zoom Regular -> ${platformType} Replacement keeps the Zoom meeting, releases occupancy and Remove restores the same Regular`,async t=>{
 const f=await setup(t,postgres),{h}=f;
 const attendance=await h.exec('SELECT * FROM attendance_records ORDER BY id'),siblings=await h.exec("SELECT * FROM lesson_instances WHERE id!='qa-zoom-source' ORDER BY id");
 assert.equal(await busy(h,'ZOOM_ACCOUNT_1',f.source),true);
 const created=await f.replace(platformType,platformType==='OTHER'?{platformOtherName:'Classroom 3'}:{});
 assert.equal(created.status,201,JSON.stringify(created));assert.equal(created.body.zoomProviderMutation,'NONE');
 assert.deepEqual(writes(h),[],'no Zoom POST/PATCH/DELETE');assert.deepEqual(f.meeting,f.initial,'original Zoom meeting untouched');assert.deepEqual(await mappings(h),f.identity,'account mapping preserved');
 const original=await row(h,'qa-zoom-source'),replacement=await f.replacementOf();
 assert.equal(original.status,'REPLACED');assert.equal(replacement.status,'ACTIVE');assert.equal(replacement.replaces_lesson_id,'qa-zoom-source');assert.equal(replacement.class_slot_id,'qa-fixed-slot');
 assert.equal(replacement.platform_type,platformType);assert.equal(replacement.platform_other_name,platformType==='OTHER'?'Classroom 3':null);
 assert.equal((await h.exec("SELECT COUNT(*) AS n FROM class_weekly_slots WHERE class_id='qa-fixed'")).results[0].n,2,'no Weekly Slot created');
 const others=(await h.exec("SELECT * FROM lesson_instances WHERE id!='qa-zoom-source' ORDER BY id")).results.filter(r=>r.id!==replacement.id);
 assert.deepEqual(others,siblings.results,'unrelated occurrences unchanged');
 // Occupancy: the original time is released for other Zoom bookings; the Replacement occupies no Zoom account.
 assert.equal(await busy(h,'ZOOM_ACCOUNT_1',f.source),false);
 assert.equal(await busy(h,'ZOOM_ACCOUNT_1',replacement),false);assert.equal(await busy(h,'ZOOM_ACCOUNT_2',replacement),false);
 const schedule=await h.call('qa-admin','zoom-schedule');assert.ok(!schedule.body.items.some(r=>r.id===replacement.id||r.occurrence_id===replacement.id),'non-Zoom Replacement is not a Zoom Schedule lesson');
 // Projections show the lesson-level Platform.
 const app=await h.call('qa-admin','app');assert.equal(app.status,200);
 const projected=app.body.upcoming.find(r=>r.occurrence_id===replacement.id);assert.equal(projected.platform_type,platformType);assert.equal(projected.lesson_platform_type,platformType);
 if(platformType==='OTHER')assert.equal(projected.platform_other_name,'Classroom 3');
 assert.equal(app.body.upcoming.find(r=>r.occurrence_id==='qa-zoom-source').platform_type,'ZOOM');
 const link=await h.call('qa-admin','zoom-schedule',{action:'meeting_link',classId:'qa-fixed',occurrenceId:replacement.id,type:'REPLACEMENT',lessonDate:f.lessonDate});assert.notEqual(link.body.status,'AVAILABLE');
 // Remove Replacement restores the exact original with its existing mapping; no new meeting.
 const removed=await f.remove(replacement.id);assert.equal(removed.status,200,JSON.stringify(removed));
 assert.equal(removed.body.originalRestoreStatus,'RESTORED');assert.equal(removed.body.reactivatedOccurrence.zoom_meeting_id,'5151');assert.equal(removed.body.reactivatedOccurrence.provider_account_key,'ZOOM_ACCOUNT_1');
 assert.equal((await row(h,replacement.id)).status,'CANCELLED');const restored=await row(h,'qa-zoom-source');assert.equal(restored.status,'ACTIVE');assert.equal(restored.id,original.id);
 assert.deepEqual(writes(h),[]);assert.deepEqual(f.meeting,f.initial);assert.deepEqual(await mappings(h),f.identity);
 assert.equal(await busy(h,'ZOOM_ACCOUNT_1',f.source),true,'original re-occupies its account');
 const again=await f.remove(replacement.id);assert.equal(again.status,200);assert.equal(again.body.unchanged,true);assert.deepEqual(writes(h),[]);
 assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),attendance);
});

test('Remove is blocked entirely when the released time was booked on the same Zoom account',async t=>{
 const f=await setup(t),{h}=f;
 assert.equal((await f.replace()).status,201);const replacement=await f.replacementOf();
 const booking=await h.call('ngck','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',classSlotId:'qa-fixed-slot',lessonDate:h.date,startTime:'09:00',endTime:'10:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});
 assert.equal(booking.status,201,JSON.stringify(booking));
 const removed=await f.remove(replacement.id);assert.equal(removed.status,409,JSON.stringify(removed));assert.equal(removed.body.code,'ZOOM_SOFT_REPLACEMENT_TIME_BUSY');
 assert.equal((await row(h,replacement.id)).status,'ACTIVE');assert.equal((await row(h,'qa-zoom-source')).status,'REPLACED');assert.deepEqual(writes(h),[]);
 assert.equal((await h.call('ngck','zoom-schedule',{action:'cancel',bookingId:booking.body.id})).status,200);
 const retried=await f.remove(replacement.id);assert.equal(retried.status,200,JSON.stringify(retried));assert.equal(retried.body.originalRestoreStatus,'RESTORED');assert.deepEqual(writes(h),[]);
});

for(const drift of ['occurrence missing','host changed','mapping changed'])test(`Remove with ${drift}: Replacement cancelled, original stays REPLACED, no meeting created; retry restores after repair`,async t=>{
 const f=await setup(t),{h}=f;
 assert.equal((await f.replace()).status,201);const replacement=await f.replacementOf();const saved=structuredClone(f.meeting);
 if(drift==='occurrence missing')f.meeting.occurrences=[];
 if(drift==='host changed')f.meeting.host_id='other-host';
 if(drift==='mapping changed')await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='9999' WHERE slot_id='qa-fixed-slot'");
 const removed=await f.remove(replacement.id);assert.equal(removed.status,200,JSON.stringify(removed));assert.equal(removed.body.originalRestoreStatus,'BLOCKED');assert.equal(removed.body.partialSuccess,true);
 assert.equal((await row(h,replacement.id)).status,'CANCELLED');assert.equal((await row(h,'qa-zoom-source')).status,'REPLACED');assert.deepEqual(writes(h),[]);
 Object.assign(f.meeting,saved);await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='5151' WHERE slot_id='qa-fixed-slot'");
 const restore=await h.call('qa-admin','app',{action:'restore_lesson',classId:'qa-fixed',occurrenceId:'qa-zoom-source'});
 assert.equal(restore.status,200,JSON.stringify(restore));assert.equal(restore.body.originalRestoreStatus,'RESTORED');assert.equal((await row(h,'qa-zoom-source')).status,'ACTIVE');assert.deepEqual(writes(h),[]);
 const restoreReplacement=await h.call('qa-admin','app',{action:'restore_lesson',classId:'qa-fixed',occurrenceId:replacement.id});assert.equal(restoreReplacement.status,409);assert.equal(restoreReplacement.body.code,'SOFT_REPLACEMENT_RESTORE_UNSUPPORTED');
});

test('Zoom provider transport failure during Remove changes nothing and is retryable',async t=>{
 const f=await setup(t),{h}=f;
 assert.equal((await f.replace()).status,201);const replacement=await f.replacementOf();
 h.fail(c=>c.method==='GET'&&c.path==='/v2/meetings/5151');
 const failed=await f.remove(replacement.id);assert.equal(failed.status,502,JSON.stringify(failed));
 assert.equal((await row(h,replacement.id)).status,'ACTIVE');assert.equal((await row(h,'qa-zoom-source')).status,'REPLACED');
 h.fail(null);const retried=await f.remove(replacement.id);assert.equal(retried.status,200,JSON.stringify(retried));assert.equal(retried.body.originalRestoreStatus,'RESTORED');assert.deepEqual(writes(h),[]);
});

for(const guard of ['pending Zoom request','attendance','unverifiable original'])test(`Zoom -> non-Zoom Replacement is refused for ${guard} without any provider write`,async t=>{
 const f=await setup(t),{h}=f;
 if(guard==='pending Zoom request'){
  const pending=await h.call('ngck','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:f.lessonDate,startTime:'16:00',endTime:'17:00',providerAccountKey:'ZOOM_ACCOUNT_2',originalLessonId:'qa-zoom-source',calendarSyncEnabled:false});
  assert.equal(pending.status,201,JSON.stringify(pending));
 }
 if(guard==='attendance')await h.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at)VALUES('s1','qa-fixed','qa-junwei','qa-zoom-source','OPEN','t','c','2099-01-01T00:00:00Z')");
 if(guard==='unverifiable original')f.meeting.occurrences=[];
 const created=await f.replace();assert.equal(created.status,409,JSON.stringify(created));
 assert.equal((await row(h,'qa-zoom-source')).status,'ACTIVE');assert.equal(await f.replacementOf(),undefined);assert.deepEqual(writes(h),[]);
});

test('schedule_lesson refuses Zoom and invalid Platform values; Zoom must use the Zoom Slot Request',async t=>{
 const f=await setup(t),{h}=f;
 const zoom=await f.replace('ZOOM');assert.equal(zoom.status,409);assert.equal(zoom.body.code,'ZOOM_BOOKING_REQUIRED');
 const other=await f.replace('OTHER');assert.equal(other.status,400);assert.equal(other.body.code,'INVALID_LESSON_PLATFORM');
 const bogus=await f.replace('SKYPE');assert.equal(bogus.status,400);
 const legacy=await h.call('qa-admin','app',{action:'schedule_lesson',classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',lessonDate:f.lessonDate,startTime:'15:00',endTime:'16:00',allowSimilar:true});
 assert.equal(legacy.status,409,'legacy clients without Platform keep the existing Zoom Class rule');assert.equal(legacy.body.code,'ZOOM_BOOKING_REQUIRED');
 assert.equal((await row(h,'qa-zoom-source')).status,'ACTIVE');assert.deepEqual(writes(h),[]);
});

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} Extra on a Zoom Class with Microsoft Teams schedules without Zoom and keeps the Class unchanged`,async t=>{
 const f=await setup(t,postgres),{h}=f;
 const classBefore=await h.exec("SELECT * FROM classes WHERE id='qa-fixed'"),slotsBefore=await h.exec("SELECT * FROM class_weekly_slots WHERE class_id='qa-fixed' ORDER BY id");
 const extra=await h.call('ngck','app',{action:'schedule_lesson',classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',lessonDate:f.lessonDate,startTime:'18:00',endTime:'19:00',platformType:'MICROSOFT_TEAMS',allowSimilar:true,calendarSyncEnabled:false});
 assert.equal(extra.status,201,JSON.stringify(extra));
 const lesson=(await h.exec("SELECT * FROM lesson_instances WHERE class_id='qa-fixed' AND type='EXTRA'")).results[0];
 assert.equal(lesson.platform_type,'MICROSOFT_TEAMS');assert.equal(lesson.platform_other_name,null);
 assert.deepEqual(await h.exec("SELECT * FROM classes WHERE id='qa-fixed'"),classBefore);assert.deepEqual(await h.exec("SELECT * FROM class_weekly_slots WHERE class_id='qa-fixed' ORDER BY id"),slotsBefore);
 assert.deepEqual(writes(h),[]);
 const schedule=await h.call('qa-admin','zoom-schedule');assert.ok(!schedule.body.items.some(r=>r.id===lesson.id));
});

test('schedule_lesson stores a lesson-specific Other name without modifying the Class / Weekly Slot name',async t=>{
 const h=await zoomRepairFixture(t);
 const date=h.deps.addDays(h.date,2);
 const created=await h.call('qa-admin','app',{action:'schedule_lesson',classId:'qa-team',teacherId:'qa-ngck',type:'EXTRA',lessonDate:date,startTime:'18:00',endTime:'19:00',platformType:'OTHER',platformOtherName:'  Library Room  ',allowSimilar:true,calendarSyncEnabled:false});
 assert.equal(created.status,201,JSON.stringify(created));
 const lesson=(await h.exec("SELECT * FROM lesson_instances WHERE class_id='qa-team' AND type='EXTRA'")).results[0];assert.equal(lesson.platform_type,'OTHER');assert.equal(lesson.platform_other_name,'Library Room');
 assert.equal((await h.exec("SELECT platform_other_name FROM classes WHERE id='qa-team'")).results[0].platform_other_name,'QA Room');
 assert.equal((await h.exec("SELECT platform_other_name FROM class_weekly_slots WHERE id='qa-team-slot'")).results[0].platform_other_name,'QA Room');
});

test('database rejects inconsistent lesson Platform values (SQLite trigger)',async t=>{
 const h=await zoomRepairFixture(t);
 for(const [type,name] of [['SKYPE',null],['OTHER',null],['OTHER','  '],['ZOOM','Room'],[null,'Room']])
  await assert.rejects(h.exec("UPDATE lesson_instances SET platform_type=?,platform_other_name=? WHERE id='qa-zoom-source'",[type,name]),/invalid lesson platform/);
 await assert.rejects(h.exec("UPDATE lesson_instances SET platform_type='OTHER',platform_other_name='Room' WHERE id='qa-zoom-sibling'"));
});

test('database rejects inconsistent lesson Platform values (PostgreSQL CHECK)',async t=>{
 const h=await zoomRepairFixture(t,true);
 for(const [type,name] of [['SKYPE',null],['OTHER',null],['ZOOM','Room'],[null,'Room']])
  await assert.rejects(h.exec("UPDATE lesson_instances SET platform_type=?,platform_other_name=? WHERE id='qa-zoom-source'",[type,name]),/lesson_instances_platform_check/);
 await assert.rejects(h.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_platform_type)VALUES('x','qa-fixed','qa-ngck','EXTRA','2099-01-01','09:00','10:00','SKYPE')"),/zoom_booking_requests_original_platform_check/);
 await assert.rejects(h.exec("UPDATE lesson_instances SET platform_type='OTHER',platform_other_name='Room' WHERE id='qa-zoom-sibling'"));
});

test('shared resolver: lesson override, then Weekly Slot, then Class; confirmed defaults',()=>{
 assert.equal(lessonPlatformTypeSql(),'COALESCE(li.platform_type,ws.platform_type,c.platform_type)');
 const classRow={id:'c1',platform_type:'ZOOM',platform_other_name:null};
 assert.deepEqual(effectiveLessonPlatform(null,{platform_type:'GOOGLE_MEET'},classRow),{platformType:'GOOGLE_MEET',platformOtherName:null});
 assert.deepEqual(effectiveLessonPlatform({platform_type:'OTHER',platform_other_name:'Hall'},{platform_type:'OTHER',platform_other_name:'Room'},classRow),{platformType:'OTHER',platformOtherName:'Hall'});
 assert.deepEqual(effectiveLessonPlatform({platform_type:null},null,classRow),{platformType:'ZOOM',platformOtherName:null});
 // Replacement default = exact original Regular's effective Platform.
 assert.deepEqual(defaultScheduleLessonPlatform({type:'REPLACEMENT',originalLesson:{platform_type:'OTHER',platform_other_name:'Room 2'},classRow}),{platformType:'OTHER',platformOtherName:'Room 2'});
 assert.equal(defaultScheduleLessonPlatform({type:'REPLACEMENT',originalLesson:null,classRow}),null);
 // Extra default = Class / Weekly Slot effective Platform.
 const slots=[{class_id:'c1',status:'ACTIVE',platform_type:'MICROSOFT_TEAMS'},{class_id:'c1',status:'ACTIVE',platform_type:'MICROSOFT_TEAMS'},{class_id:'c1',status:'DISABLED',platform_type:'OTHER',platform_other_name:'x'},{class_id:'c2',status:'ACTIVE',platform_type:'OTHER',platform_other_name:'y'}];
 assert.deepEqual(defaultScheduleLessonPlatform({type:'EXTRA',classRow,weeklySlots:slots}),{platformType:'MICROSOFT_TEAMS',platformOtherName:null});
 assert.deepEqual(defaultScheduleLessonPlatform({type:'EXTRA',classRow,weeklySlots:[...slots,{class_id:'c1',status:'ACTIVE',platform_type:'ZOOM'}]}),{platformType:'ZOOM',platformOtherName:null});
 assert.deepEqual(defaultScheduleLessonPlatform({type:'EXTRA',classRow:{id:'c3',platform_type:'OTHER',platform_other_name:'Hall'},weeklySlots:slots}),{platformType:'OTHER',platformOtherName:'Hall'});
 assert.equal(requestedLessonPlatform({}),null);assert.deepEqual(requestedLessonPlatform({platformType:'other',platformOtherName:' A '}),{platformType:'OTHER',platformOtherName:'A'});
 assert.throws(()=>requestedLessonPlatform({platformType:'OTHER'}));
});

// ---- Non-Zoom Regular / Extra -> Zoom: new meeting through the existing request + Main Admin approval ----
const posts=h=>h.calls.filter(c=>c.method==='POST'&&c.path.endsWith('/meetings'));
async function nonZoom(t,postgres=false){
 const h=await zoomRepairFixture(t,postgres);
 const source=await row(h,'qa-team-occ'),lessonDate=h.deps.addDays(h.date,1);
 h.calls.length=0;
 const submit=(actor,extra={})=>h.call(actor,'zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:'qa-team',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate,startTime:'15:00',endTime:'16:00',providerAccountKey:'ZOOM_ACCOUNT_1',originalLessonId:'qa-team-occ',calendarSyncEnabled:false,...extra});
 return {h,source,lessonDate,submit};
}

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} non-Zoom Regular -> Zoom Replacement: Teacher request is PENDING without Zoom calls; approval creates exactly one new meeting`,async t=>{
 const f=await nonZoom(t,postgres),{h}=f;
 const classBefore=await h.exec("SELECT * FROM classes WHERE id='qa-team'"),slotBefore=await h.exec("SELECT * FROM class_weekly_slots WHERE class_id='qa-team'");
 const sources=await h.call('ngck','zoom-schedule');assert.equal(sources.status,200,JSON.stringify(sources));
 const listed=sources.body.replacementSourceLessons.find(r=>r.id==='qa-team-occ');assert.ok(listed,'non-Zoom source is offered');assert.equal(listed.original_platform_type,'OTHER');
 assert.ok(sources.body.requestClasses.some(r=>r.id==='qa-team'));assert.ok(!sources.body.classes.some(r=>r.id==='qa-team'),'board rows stay Zoom-only');
 const pending=await f.submit('ngck');assert.equal(pending.status,201,JSON.stringify(pending));assert.equal(pending.body.status,'PENDING');
 assert.deepEqual(h.calls.filter(c=>c.path!=='/oauth/token'),[],'Teacher submit makes no Zoom call');
 assert.equal((await row(h,'qa-team-occ')).status,'ACTIVE');
 const booking=(await h.exec('SELECT * FROM zoom_booking_requests WHERE id=?',[pending.body.id])).results[0];assert.equal(booking.original_platform_type,'OTHER');assert.equal(booking.original_lesson_id,'qa-team-occ');
 // The pending request reserves the exact source.
 const competing=await h.call('qa-admin','app',{action:'schedule_lesson',classId:'qa-team',teacherId:'qa-ngck',type:'REPLACEMENT',originalOccurrenceId:'qa-team-occ',originalOccurrenceDate:String(f.source.lesson_date).slice(0,10),lessonDate:f.lessonDate,startTime:'18:00',endTime:'19:00',platformType:'GOOGLE_MEET',allowSimilar:true});
 assert.equal(competing.status,409);assert.equal(competing.body.code,'REPLACEMENT_SOURCE_RESERVED');
 const teacherApprove=await h.call('ngck','zoom-schedule',{action:'approve',bookingId:pending.body.id});assert.equal(teacherApprove.status,403,'Teachers never approve');
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:pending.body.id,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(approved.status,200,JSON.stringify(approved));assert.equal(approved.body.status,'BOOKED');assert.ok(approved.body.providerMeetingId);
 assert.equal(posts(h).length,1);assert.equal(h.calls.filter(c=>['PATCH','DELETE'].includes(c.method)).length,0,'no source cleanup for a non-Zoom original');
 const replacement=await row(h,approved.body.lessonId);assert.equal(replacement.platform_type,'ZOOM');assert.equal(replacement.replaces_lesson_id,'qa-team-occ');assert.equal(replacement.class_slot_id,'qa-team-slot');
 assert.equal((await row(h,'qa-team-occ')).status,'REPLACED');
 const again=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:pending.body.id});assert.equal(again.body.status,'BOOKED');assert.equal(posts(h).length,1,'approval retry never creates a second meeting');
 assert.deepEqual(await h.exec("SELECT * FROM classes WHERE id='qa-team'"),classBefore);assert.deepEqual(await h.exec("SELECT * FROM class_weekly_slots WHERE class_id='qa-team'"),slotBefore);
 const schedule=await h.call('qa-admin','zoom-schedule');assert.ok(schedule.body.items.some(r=>r.id===replacement.id&&r.provider_account_key==='ZOOM_ACCOUNT_1'),'Zoom Replacement appears on its account');
 assert.equal(await busy(h,'ZOOM_ACCOUNT_1',replacement),true);
 const app=await h.call('qa-admin','app');assert.equal(app.body.upcoming.find(r=>r.occurrence_id===replacement.id).platform_type,'ZOOM');
 const removed=await h.call('qa-admin','app',{action:'cancel_lesson',classId:'qa-team',occurrenceId:replacement.id,lessonDate:f.lessonDate});
 assert.equal(removed.status,200,JSON.stringify(removed));assert.notEqual(removed.body.originalRestoreStatus,'BLOCKED');
 assert.equal((await row(h,replacement.id)).status,'CANCELLED');assert.equal((await row(h,'qa-team-occ')).status,'ACTIVE','Remove restores the exact non-Zoom original');
});

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} Zoom Extra without a recurring Class mapping is blocked without creating a one-off`,async t=>{
 const f=await nonZoom(t,postgres),{h}=f;
 const result=await h.call('ngck','zoom-schedule',{action:'submit',classId:'qa-team',teacherId:'qa-ngck',type:'EXTRA',lessonDate:f.lessonDate,startTime:'18:00',endTime:'19:00',providerAccountKey:'ZOOM_ACCOUNT_2',calendarSyncEnabled:false});
 assert.equal(result.status,409,JSON.stringify(result));assert.deepEqual(writes(h),[]);
 assert.equal((await h.exec("SELECT COUNT(*) AS n FROM zoom_booking_requests WHERE class_id='qa-team'")).results[0].n,0);
});

test('Main Admin direct non-Zoom Regular -> Zoom Replacement creates one meeting and links the exact original',async t=>{
 const f=await nonZoom(t),{h}=f;
 const created=await f.submit('qa-admin');assert.equal(created.status,201,JSON.stringify(created));assert.equal(created.body.status,'BOOKED');
 assert.equal(posts(h).length,1);assert.equal(h.calls.filter(c=>['PATCH','DELETE'].includes(c.method)).length,0);
 const replacement=await row(h,created.body.lessonId);assert.equal(replacement.replaces_lesson_id,'qa-team-occ');assert.equal(replacement.platform_type,'ZOOM');assert.equal((await row(h,'qa-team-occ')).status,'REPLACED');
});

test('Zoom Regular -> Zoom Replacement keeps the existing specific-occurrence workflow (same-account PATCH, no new meeting)',async t=>{
 const h=await zoomRepairFixture(t);h.calls.length=0;
 const lessonDate=h.deps.addDays(h.date,1);
 const pending=await h.call('ngck','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate,startTime:'16:00',endTime:'17:00',providerAccountKey:'ZOOM_ACCOUNT_1',originalLessonId:'qa-zoom-source',calendarSyncEnabled:false});
 assert.equal(pending.status,201,JSON.stringify(pending));assert.equal((await h.exec('SELECT original_platform_type FROM zoom_booking_requests WHERE id=?',[pending.body.id])).results[0].original_platform_type,'ZOOM');
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:pending.body.id,providerAccountKey:'ZOOM_ACCOUNT_1'});
 assert.equal(approved.status,200,JSON.stringify(approved));assert.equal(approved.body.status,'BOOKED');
 assert.deepEqual(writes(h).map(c=>c.method),['PATCH'],'exact occurrence PATCH only');assert.equal(posts(h).length,0);
 const replacement=await row(h,approved.body.lessonId);assert.equal(replacement.platform_type,null,'existing Zoom-source Replacement keeps inherited Platform');
 const removed=await h.call('qa-admin','app',{action:'cancel_lesson',classId:'qa-fixed',occurrenceId:replacement.id,lessonDate});
 assert.equal(removed.status,200,JSON.stringify(removed));assert.equal(removed.body.originalRestoreStatus,'RESTORED');assert.deepEqual(writes(h).map(c=>c.method),['PATCH','PATCH']);
});

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} non-Zoom Regular -> Google Meet Replacement uses the normal workflow and Remove restores the original`,async t=>{
 const f=await nonZoom(t,postgres),{h}=f;
 const created=await h.call('ngck','app',{action:'schedule_lesson',classId:'qa-team',teacherId:'qa-ngck',type:'REPLACEMENT',originalOccurrenceId:'qa-team-occ',originalOccurrenceDate:String(f.source.lesson_date).slice(0,10),lessonDate:f.lessonDate,startTime:'18:00',endTime:'19:00',platformType:'GOOGLE_MEET',allowSimilar:true,calendarSyncEnabled:false});
 assert.equal(created.status,201,JSON.stringify(created));
 const replacement=(await h.exec("SELECT * FROM lesson_instances WHERE replaces_lesson_id='qa-team-occ'")).results[0];assert.equal(replacement.platform_type,'GOOGLE_MEET');assert.equal((await row(h,'qa-team-occ')).status,'REPLACED');
 assert.deepEqual(h.calls.filter(c=>c.path!=='/oauth/token'),[]);
 const removed=await h.call('ngck','app',{action:'cancel_lesson',classId:'qa-team',occurrenceId:replacement.id,lessonDate:f.lessonDate});assert.equal(removed.status,200,JSON.stringify(removed));
 assert.equal((await row(h,'qa-team-occ')).status,'ACTIVE');assert.equal((await row(h,replacement.id)).status,'CANCELLED');
});

test('permanent Class removal snapshot and recovery keep lesson-level Platform overrides and historical Attendance',async t=>{
 const h=recoveryFixture(t);
 h.sqlite.exec("UPDATE lesson_instances SET lesson_date=date('now','+7 days')");
 h.sqlite.exec("UPDATE lesson_instances SET type='EXTRA',platform_type='OTHER',platform_other_name='Library Room' WHERE id='qa-occurrence'");
 const before=h.sqlite.prepare('SELECT * FROM lesson_instances ORDER BY id').all().map(r=>({...r}));
 const snapshot=await h.recovery.createClassRecoverySnapshot('qa-class',h.admin);
 h.sqlite.exec('DELETE FROM attendance_records; DELETE FROM attendance_sessions; DELETE FROM lesson_instances; DELETE FROM enrolments; DELETE FROM classes');
 h.sqlite.prepare("UPDATE recovery_snapshots SET snapshot_version=2,restore_status='AVAILABLE'").run();
 const restored=await h.recovery.restoreSnapshot(snapshot.snapshotId,'admin');assert.equal(restored.status,200,JSON.stringify(restored));
 const after=h.sqlite.prepare("SELECT id,platform_type,platform_other_name FROM lesson_instances ORDER BY id").all().map(r=>({...r}));
 assert.deepEqual(after,before.map(r=>({id:r.id,platform_type:r.platform_type,platform_other_name:r.platform_other_name})));
 assert.equal(after.find(r=>r.id==='qa-occurrence').platform_other_name,'Library Room');
});

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} frozen non-Zoom source still creates a new meeting after Class Platform changes`,async t=>{
 const f=await nonZoom(t,postgres),{h}=f;
 const pending=await f.submit('ngck');assert.equal(pending.status,201,JSON.stringify(pending));
 await h.exec("UPDATE classes SET platform_type='ZOOM' WHERE id='qa-team'");
 await h.exec("UPDATE class_weekly_slots SET platform_type='ZOOM' WHERE id='qa-team-slot'");
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:pending.body.id});
 assert.equal(approved.status,200,JSON.stringify(approved));assert.equal(posts(h).length,1);
 assert.equal(h.calls.filter(c=>['PATCH','DELETE'].includes(c.method)).length,0);
 assert.equal((await row(h,approved.body.lessonId)).platform_type,'ZOOM');
 assert.equal((await h.exec('SELECT original_platform_type FROM zoom_booking_requests WHERE id=?',[pending.body.id])).results[0].original_platform_type,'OTHER');
});

test('non-Zoom source approval reconciles a lost CREATE response without a duplicate meeting',async t=>{
 const f=await nonZoom(t),{h}=f;const pending=await f.submit('ngck');
 h.loseResponse('POST');
 const first=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:pending.body.id});assert.notEqual(first.status,200);
 const cancelled=await h.call('ngck','zoom-schedule',{action:'cancel',bookingId:pending.body.id});assert.equal(cancelled.status,409);
 assert.equal(cancelled.body.code,'ZOOM_PROVIDER_RECONCILIATION_REQUIRED');
 const again=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:pending.body.id});
 assert.equal(again.status,200,JSON.stringify(again));assert.equal(posts(h).length,1);
 assert.equal((await row(h,'qa-team-occ')).status,'REPLACED');
});

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} team change during read-only verification rolls back soft Replacement publication`,async t=>{
 const f=await setup(t,postgres),{h}=f;
 h.hook(async call=>{if(call.method==='GET'&&call.path==='/v2/meetings/5151'){h.hook(null);await h.exec("DELETE FROM class_teachers WHERE class_id='qa-fixed' AND teacher_id='qa-ngck'");}});
 const result=await f.replace();assert.ok(result.status>=400,JSON.stringify(result));
 assert.equal((await row(h,'qa-zoom-source')).status,'ACTIVE');assert.equal(await f.replacementOf(),undefined);assert.deepEqual(writes(h),[]);
});

for(const postgres of [true])test(`${postgres?'PostgreSQL':'SQLite'} system snapshot carries overrides and frozen request metadata without provider identities`,async t=>{
 const {compile}=await import('./support/route-runtime.mjs');const {readFile}=await import('node:fs/promises');
 const f=await nonZoom(t,postgres),{h}=f;const pending=await f.submit('ngck');
 assert.equal(pending.status,201,JSON.stringify(pending));
 const extra=await h.call('ngck','app',{action:'schedule_lesson',classId:'qa-team',teacherId:'qa-ngck',type:'EXTRA',lessonDate:f.lessonDate,startTime:'18:00',endTime:'19:00',platformType:'OTHER',platformOtherName:'Lab',allowSimilar:true,calendarSyncEnabled:false});assert.equal(extra.status,201,JSON.stringify(extra));
 const source=(await readFile(new URL('../lib/system-recovery.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
 const service=compile(source,{},'return {createSystemRecoveryPoint,restoreSystemRecoveryPoint};');
 const objects=new Map(),bucket={put:async(key,value)=>{objects.set(key,value);return{};},get:async key=>objects.has(key)?{text:async()=>objects.get(key)}:null};
 const options={environment:'local-fixture',applicationVersion:'issue-346'};
 const backup=await service.createSystemRecoveryPoint(h.db,bucket,options);assert.equal(backup.status,'HEALTHY',JSON.stringify(backup));
 const point=(await h.exec('SELECT * FROM system_recovery_points WHERE id=?',[backup.id])).results[0];
 const object=JSON.parse(objects.get(point.storage_key));const lesson=object.payload.tables.lesson_instances.rows.find(r=>r.type==='EXTRA');assert.equal(lesson.platform_type,'OTHER');assert.equal(lesson.platform_other_name,'Lab');
 const booking=object.payload.tables.zoom_booking_requests.rows.find(r=>r.id===pending.body.id);assert.deepEqual(Object.keys(booking).sort(),['id','original_platform_type']);assert.equal(booking.original_platform_type,'OTHER');
 await h.exec('UPDATE zoom_booking_requests SET original_platform_type=NULL WHERE id=?',[pending.body.id]);
 await service.restoreSystemRecoveryPoint(h.db,bucket,point,'qa-admin',['LESSONS','TEACHERS','CLASSES_ENROLMENTS','STUDENTS','IDENTITY'],'RESTORE',false,options);
 assert.equal((await h.exec('SELECT original_platform_type FROM zoom_booking_requests WHERE id=?',[pending.body.id])).results[0].original_platform_type,'OTHER');
 assert.deepEqual(writes(h),[]);
});

test('Remove restores the original Regular when Zoom gave it a new occurrence ID meanwhile, and not when it was moved',async t=>{
 for(const moved of [false,true]){
  const f=await setup(t),{h}=f;assert.equal((await f.replace()).status,201);const replacement=await f.replacementOf();
  const original=f.meeting.occurrences[0];
  if(moved)f.meeting.occurrences.push({...original,occurrence_id:'other'}),original.start_time=`${h.deps.addDays(h.date,3)}T09:00:00+08:00`;else original.occurrence_id='renumbered';
  const removed=await f.remove(replacement.id);assert.equal(removed.status,200,JSON.stringify(removed));
  assert.equal(removed.body.originalRestoreStatus,moved?'BLOCKED':'RESTORED');assert.equal((await row(h,'qa-zoom-source')).status,moved?'REPLACED':'ACTIVE');assert.deepEqual(writes(h),[]);
 }
});
