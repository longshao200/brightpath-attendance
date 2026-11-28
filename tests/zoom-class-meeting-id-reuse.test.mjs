import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {removeFutureZoomOccurrences} from '../lib/zoom-class-lifecycle.mjs';
import {classZoomMeetingMode,nextWeeklySlotTimes} from '../lib/class-weekly-schedule.mjs';

// Class Meeting V1 (owner-approved redesign, 2026-11-28). Only a Class created in
// BrightPath after this release follows these rules. It owns ONE Zoom Account +
// ONE Meeting ID whose type is fixed at creation: identical Start AND End Time on
// every Zoom slot → Fixed Time (type 8, Rule A); any difference → No Fixed Time
// (type 3, Rule B). The type never changes, and an edit that breaks it is
// rejected before any write. Imported and pre-existing Classes: see
// tests/zoom-class-meeting-legacy-parity.test.mjs.
const MISMATCH='Unable to edit Class. The updated Weekly Schedule does not match the existing Zoom Meeting Type.';
const posts=h=>h.calls.filter(c=>c.method==='POST');
const deletes=h=>h.calls.filter(c=>c.method==='DELETE');
const patches=h=>h.calls.filter(c=>c.method==='PATCH');
const writes=h=>h.calls.filter(c=>['POST','PATCH','DELETE'].includes(c.method));
const zoomDay=date=>new Date(`${date}T00:00:00Z`).getUTCDay()+1;
const days=slots=>slots.map(s=>zoomDay(s.startDate)).sort((a,b)=>a-b).join(',');
// No PATCH may ever carry a meeting type: BrightPath never converts a meeting.
const noTypePatch=h=>assert.deepEqual(patches(h).filter(c=>c.body&&'type' in c.body),[]);

async function created(t,account='ZOOM_ACCOUNT_1',dayList=[0,2],postgres=false){
  const h=await zoomRepairFixture(t,postgres);
  // A day is an offset from the fixture date, or {offset,startTime,endTime} to vary the slot time.
  const slot=(offset,{startTime='18:00',endTime='19:00'}={})=>({id:crypto.randomUUID(),providerAccountKey:account,startDate:h.deps.addDays(h.date,offset),startTime,endTime,platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'});
  const body={action:'add_class',mutationId:crypto.randomUUID(),name:'Shared',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:dayList.map(day=>typeof day==='number'?slot(day):slot(day.offset,day))};
  const unrelated={mappings:(await h.identity()).results.filter(r=>r.class_id==='qa-fixed'),meetings:structuredClone([...h.meetings.entries()]),attendance:await h.exec('SELECT * FROM attendance_records ORDER BY id'),lessons:await h.exec("SELECT * FROM lesson_instances WHERE class_id='qa-fixed' ORDER BY id")};
  const saved=await h.call('qa-admin','app',body);assert.equal(saved.status,201,JSON.stringify(saved.body));
  const classId=saved.body.id;
  const save=slots=>h.call('qa-admin','app',{...body,action:'edit_class',classId,weeklySlots:slots});
  const edit=async slots=>{
    const result=await save(slots);
    if(result.status!==200)return result;
    const synced=await h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId,changedZoomSlotIds:result.body.changedZoomSlotIds});
    assert.equal(synced.status,200,JSON.stringify(synced.body));
    return {...result,synced};
  };
  const mappings=async()=>(await h.exec('SELECT provider_account_key,zoom_meeting_id,class_slot_id FROM zoom_class_mappings WHERE class_id=?',[classId])).results.map(r=>({...r}));
  const meeting=async()=>{const [row]=await mappings();return h.meetings.get(`${row.provider_account_key}:${row.zoom_meeting_id}`);};
  const receipts=async()=>(await h.exec("SELECT id,action,metadata FROM audit_logs WHERE entity_id=? AND action IN ('ZOOM_CLASS_MEETING_POLICY','ZOOM_CLASS_MEETING_TYPE') ORDER BY id",[classId])).results.map(r=>({...r,metadata:JSON.parse(r.metadata)}));
  // What Class Detail projects for each active Weekly Slot.
  const slotIdentities=async()=>{
    const bootstrap=await h.call('qa-admin','app');assert.equal(bootstrap.status,200);
    const ids=new Set((await h.exec("SELECT id FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE'",[classId])).results.map(row=>row.id));
    return bootstrap.body.slotProviderMappings.filter(row=>ids.has(row.slot_id)&&row.status==='ACTIVE').map(row=>({slot:row.slot_id,account:row.provider_account_key,meeting:String(row.external_resource_id)}));
  };
  const snapshot=async()=>({slots:await h.exec('SELECT * FROM class_weekly_slots WHERE class_id=? ORDER BY id',[classId]),lessons:await h.exec('SELECT * FROM lesson_instances WHERE class_id=? ORDER BY id',[classId]),pm:await h.exec('SELECT * FROM class_slot_provider_mappings WHERE slot_id IN (SELECT id FROM class_weekly_slots WHERE class_id=?) ORDER BY id',[classId]),zcm:await h.exec('SELECT * FROM zoom_class_mappings WHERE class_id=?',[classId]),cls:await h.exec('SELECT * FROM classes WHERE id=?',[classId]),meetings:structuredClone([...h.meetings.entries()])});
  const unchangedUnrelated=async()=>{
    assert.deepEqual((await h.identity()).results.filter(r=>r.class_id==='qa-fixed'),unrelated.mappings);
    for(const [key,value] of unrelated.meetings)assert.deepEqual(h.meetings.get(key),value,`unrelated meeting ${key} changed`);
    assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),unrelated.attendance);
    assert.deepEqual(await h.exec("SELECT * FROM lesson_instances WHERE class_id='qa-fixed' ORDER BY id"),unrelated.lessons);
  };
  return {h,body,classId,save,edit,mappings,meeting,receipts,slotIdentities,snapshot,unchangedUnrelated,slot};
}
const rejected=async(f,slots,code='ZOOM_MEETING_TYPE_LOCKED')=>{
  const before=await f.snapshot();f.h.calls.length=0;
  const result=await f.save(slots);
  assert.equal(result.status,409,JSON.stringify(result.body));assert.equal(result.body.code,code);
  if(code==='ZOOM_MEETING_TYPE_LOCKED')assert.equal(result.body.error,MISMATCH);
  assert.deepEqual(await f.snapshot(),before,'a rejected edit must not be partially saved');
  assert.deepEqual(writes(f.h),[],'a rejected edit must not reach Zoom');
  return result;
};

// T1 — Rule A at creation.
for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} T1 Rule A: Wed/Sat/Thu at 20:00–21:00 create one Fixed Time (type 8) Meeting ID for every slot`,async t=>{
  const same={startTime:'20:00',endTime:'21:00'};
  const f=await created(t,'ZOOM_ACCOUNT_1',[{offset:0,...same},{offset:3,...same},{offset:1,...same}],postgres),{h}=f;
  assert.equal(posts(h).length,1);assert.equal(posts(h)[0].body.type,8);
  const meeting=await f.meeting();assert.equal(meeting.type,8);assert.equal(meeting.recurrence.weekly_days,days(f.body.weeklySlots));
  const identities=await f.slotIdentities();assert.equal(identities.length,3);
  assert.ok(identities.every(row=>row.account==='ZOOM_ACCOUNT_1'&&row.meeting===String(meeting.id)));
  assert.deepEqual((await f.receipts()).map(r=>[r.action,r.metadata.meetingType??null,r.metadata.providerAccountKey??null]),[['ZOOM_CLASS_MEETING_TYPE',8,'ZOOM_ACCOUNT_1'],['ZOOM_CLASS_MEETING_POLICY',null,null]]);
  await f.unchangedUnrelated();
});

// T2 — Rule B at creation.
for(const [label,times] of [['Start Time',[['20:00','21:00'],['09:00','21:00']]],['End Time',[['20:00','21:00'],['20:00','22:00']]],['Start and End Time',[['20:00','21:00'],['09:00','10:00'],['20:00','21:00']]]])
for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} T2 Rule B: a different ${label} creates one No Fixed Time (type 3) Meeting ID for every slot`,async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_2',times.map(([startTime,endTime],offset)=>({offset,startTime,endTime})),postgres),{h}=f;
  assert.equal(posts(h).length,1);
  const post=posts(h)[0];assert.equal(post.account,'ZOOM_ACCOUNT_2');assert.equal(post.body.type,3);
  assert.equal(post.body.start_time,undefined);assert.equal(post.body.recurrence,undefined);
  const meeting=await f.meeting();assert.equal(meeting.type,3);
  const identities=await f.slotIdentities();assert.equal(identities.length,times.length);
  assert.ok(identities.every(row=>row.account==='ZOOM_ACCOUNT_2'&&row.meeting===String(meeting.id)),JSON.stringify(identities));
  assert.equal((await f.receipts()).find(r=>r.action==='ZOOM_CLASS_MEETING_TYPE').metadata.meetingType,3);
  const saved=(await h.exec('SELECT start_time,end_time FROM class_weekly_slots WHERE class_id=? ORDER BY start_date',[f.classId])).results.map(r=>[String(r.start_time).slice(0,5),String(r.end_time).slice(0,5)]);
  assert.deepEqual(saved,times);
  await f.unchangedUnrelated();
});

// T3 / T4 — the Meeting Type is immutable.
test('T3 a Type 8 Class edited to a differing time is rejected whole, before any write or Zoom call',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0,2,4]);
  await rejected(f,f.body.weeklySlots.map((s,i)=>i===1?{...s,startTime:'09:00',endTime:'10:00'}:s));
  await rejected(f,[...f.body.weeklySlots,f.slot(6,{startTime:'09:00',endTime:'10:00'})]);
  await rejected(f,f.body.weeklySlots.map((s,i)=>i===2?{...s,endTime:'19:30'}:s));
  assert.equal((await f.meeting()).type,8);noTypePatch(f.h);
});

test('T4 a Type 3 Class edited to all-identical times is rejected whole, before any write or Zoom call',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_2',[{offset:0,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'}]);
  await rejected(f,f.body.weeklySlots.map(s=>({...s,startTime:'20:00',endTime:'21:00'})));
  assert.equal((await f.meeting()).type,3);noTypePatch(f.h);
});

// T5 — Type 8 schedule changes stay on the same Meeting ID.
test('T5 a Type 8 Class adds and removes slots at its time by PATCHing weekly days on the same Meeting ID',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0,2]),{h}=f;
  const [original]=await f.mappings();const id=String(original.zoom_meeting_id);h.calls.length=0;
  const added=f.slot(4);
  assert.equal((await f.edit([...f.body.weeklySlots,added])).status,200);
  assert.equal((await f.meeting()).recurrence.weekly_days,days([...f.body.weeklySlots,added]));
  // Remove the anchor slot (the one owning the mapping): only its weekday leaves; the meeting stays.
  const anchor=f.body.weeklySlots.find(s=>s.id===original.class_slot_id);assert.ok(anchor);
  const kept=[...f.body.weeklySlots.filter(s=>s!==anchor),added];
  assert.equal((await f.edit([{...anchor,status:'DISABLED'},...kept])).status,200);
  const meeting=await f.meeting();assert.equal(String(meeting.id),id);assert.equal(meeting.type,8);assert.equal(meeting.recurrence.weekly_days,days(kept));
  assert.notEqual((await f.mappings())[0].class_slot_id,anchor.id,'ownership moves to an active slot');
  // Every slot moved to one new common time: same ID, new time.
  const retimed=kept.map(s=>({...s,startTime:'19:30',endTime:'21:00'}));
  assert.equal((await f.edit([{...anchor,status:'DISABLED'},...retimed])).status,200);
  assert.ok((await f.meeting()).start_time.includes('T19:30:00'));assert.equal((await f.meeting()).duration,90);
  assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);noTypePatch(h);
  assert.deepEqual((await f.mappings()).map(r=>[r.provider_account_key,r.zoom_meeting_id]),[['ZOOM_ACCOUNT_1',id]]);
  assert.ok((await f.slotIdentities()).every(r=>r.meeting===id));
  // The retired anchor's own pointer is kept as it was.
  assert.equal((await h.exec('SELECT external_resource_id FROM class_slot_provider_mappings WHERE slot_id=?',[anchor.id])).results[0].external_resource_id,id);
  await f.unchangedUnrelated();
});

// T6 / T7 — Type 3 schedule changes stay inside BrightPath.
test('T6 a Type 3 Class adds, removes and retimes slots with no Zoom write while a differing time remains',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[{offset:0,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'}]),{h}=f;
  const id=String((await f.mappings())[0].zoom_meeting_id),slotIds=f.body.weeklySlots.map(s=>s.id);h.calls.length=0;
  const extra=f.slot(4,{startTime:'15:00',endTime:'16:00'});
  assert.equal((await f.edit([...f.body.weeklySlots,extra])).status,200);
  assert.equal((await f.edit([{...f.body.weeklySlots[0],status:'DISABLED'},f.body.weeklySlots[1],extra])).status,200);
  assert.equal((await f.edit([{...f.body.weeklySlots[0],status:'DISABLED'},{...f.body.weeklySlots[1],startTime:'08:00',endTime:'09:30'},extra])).status,200);
  assert.deepEqual(writes(h),[]);
  const meeting=await f.meeting();assert.equal(String(meeting.id),id);assert.equal(meeting.type,3);
  const identities=await f.slotIdentities();assert.deepEqual(identities.map(r=>r.slot).sort(),[slotIds[1],extra.id].sort());
  assert.ok(identities.every(r=>r.meeting===id&&r.account==='ZOOM_ACCOUNT_1'));
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM class_weekly_slots WHERE id IN (?,?)',slotIds)).results[0].n,2);
});

test('T7 a Type 3 Class cannot be reduced to one slot or to identical times (U2)',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[{offset:0,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'}]);
  await rejected(f,[f.body.weeklySlots[0],{...f.body.weeklySlots[1],status:'DISABLED'}]);
});

// T8 — the Class's Zoom Account is fixed.
for(const action of ['add_class','edit_class'])test(`T8 ${action}: a Zoom slot on another Zoom Account is rejected before any write`,async t=>{
  if(action==='edit_class'){const f=await created(t,'ZOOM_ACCOUNT_1',[0,2]);await rejected(f,f.body.weeklySlots.map((s,i)=>i?{...s,providerAccountKey:'ZOOM_ACCOUNT_2'}:s),'ZOOM_CLASS_MEETING_ACCOUNT_MISMATCH');await rejected(f,f.body.weeklySlots.map(s=>({...s,providerAccountKey:'ZOOM_ACCOUNT_2'})),'ZOOM_CLASS_MEETING_ACCOUNT_MISMATCH');return;}
  const h=await zoomRepairFixture(t),before=await h.exec('SELECT id FROM classes ORDER BY id');h.calls.length=0;
  const slots=[0,2].map((offset,i)=>({id:crypto.randomUUID(),providerAccountKey:i?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1',startDate:h.deps.addDays(h.date,offset),startTime:'18:00',endTime:'19:00',platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'}));
  const result=await h.call('qa-admin','app',{action,mutationId:crypto.randomUUID(),name:'Mixed',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:slots});
  assert.equal(result.status,409);assert.equal(result.body.code,'ZOOM_CLASS_MEETING_ACCOUNT_MISMATCH');
  assert.deepEqual(await h.exec('SELECT id FROM classes ORDER BY id'),before);assert.deepEqual(writes(h),[]);
});

test('U4 a V1 Class with a Zoom meeting must keep at least one Zoom Weekly Slot; the meeting is never deleted by an edit',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0,2]);
  await rejected(f,f.body.weeklySlots.map(s=>({...s,status:'DISABLED'})),'ZOOM_CLASS_MEETING_SLOT_REQUIRED');
  await rejected(f,f.body.weeklySlots.map(s=>({...s,platformType:'GOOGLE_MEET',providerAccountKey:''})),'ZOOM_CLASS_MEETING_SLOT_REQUIRED');
});

// T9 / T10 — idempotency and failure safety.
for(const type of [8,3])test(`T9 Type ${type}: retries, repeated saves, renames and concurrent retries never create a second meeting`,async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',type===8?[0,2]:[{offset:0,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'}]),{h}=f;
  const id=String((await f.mappings())[0].zoom_meeting_id);
  const retry=()=>h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:f.classId});
  for(const response of await Promise.all([retry(),retry(),retry()]))assert.equal(response.status,200,JSON.stringify(response.body));
  assert.equal((await h.call('qa-admin','app',f.body)).status,200);
  assert.equal((await f.edit(f.body.weeklySlots)).status,200);
  const renamed=await h.call('qa-admin','app',{...f.body,action:'edit_class',classId:f.classId,name:'Renamed'});assert.equal(renamed.status,200);
  assert.equal((await h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId:f.classId,changedZoomSlotIds:renamed.body.changedZoomSlotIds})).status,200);
  const meeting=await f.meeting();assert.equal(meeting.topic,'Renamed · Math');assert.equal(meeting.type,type);assert.equal(String(meeting.id),id);
  assert.equal(posts(h).length,1);assert.equal(deletes(h).length,0);noTypePatch(h);
  assert.deepEqual((await f.mappings()).map(r=>r.zoom_meeting_id),[id]);
});

for(const type of [8,3])test(`T10 Type ${type}: an unconfirmed create removes that meeting, writes no mapping, keeps the policy, and Retry creates exactly one`,async t=>{
  const h=await zoomRepairFixture(t);
  h.fail(({method,path})=>method==='GET'&&/^\/v2\/meetings\/\d+$/.test(path));
  const slots=[0,2].map((offset,i)=>({id:crypto.randomUUID(),providerAccountKey:'ZOOM_ACCOUNT_1',startDate:h.deps.addDays(h.date,offset),startTime:type===3&&i?'09:00':'18:00',endTime:type===3&&i?'10:00':'19:00',platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'}));
  const keys=[...h.meetings.keys()].sort();
  const saved=await h.call('qa-admin','app',{action:'add_class',mutationId:crypto.randomUUID(),name:'Retry',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:slots});
  assert.equal(saved.status,201);assert.equal(saved.body.zoomSync,'FAILED');
  assert.deepEqual([...h.meetings.keys()].sort(),keys,'the unconfirmed meeting is removed');
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM zoom_class_mappings WHERE class_id=?',[saved.body.id])).results[0].n,0);
  assert.equal((await h.exec("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id=? AND action IN ('ZOOM_CLASS_MEETING_POLICY','ZOOM_CLASS_MEETING_TYPE')",[saved.body.id])).results[0].n,2);
  h.fail(null);
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:saved.body.id})).status,200);
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:saved.body.id})).status,200);
  const rows=(await h.exec('SELECT provider_account_key,zoom_meeting_id FROM zoom_class_mappings WHERE class_id=?',[saved.body.id])).results;
  assert.equal(rows.length,1);assert.equal(h.meetings.get(`${rows[0].provider_account_key}:${rows[0].zoom_meeting_id}`).type,type);
  assert.equal([...h.meetings.keys()].length,keys.length+1);
});

test('a provider meeting whose type differs from the locked type is reported, never converted or replaced',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0,2]),{h}=f;
  const meeting=await f.meeting();meeting.type=3;delete meeting.recurrence;h.calls.length=0;
  const retry=await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:f.classId});
  assert.equal(retry.status,502);assert.match(retry.body.error,/does not convert meeting types/);
  assert.deepEqual(writes(h),[]);assert.equal((await f.mappings()).length,1);
});

// U6 — Cancel / Restore of a Type 3 Regular change BrightPath only.
test('U6 cancelling and restoring a Type 3 Regular lesson makes no Zoom write and creates no meeting',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[{offset:1,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'21:30',endTime:'22:30'}]),{h}=f;
  const lesson=(await h.exec("SELECT id,lesson_date FROM lesson_instances WHERE class_id=? AND type='REGULAR' AND status='ACTIVE' ORDER BY lesson_date LIMIT 1",[f.classId])).results[0];
  const keys=[...h.meetings.keys()].sort(),meeting=structuredClone(await f.meeting());h.calls.length=0;
  const cancelled=await h.call('qa-admin','app',{action:'cancel_lesson',classId:f.classId,occurrenceId:lesson.id,lessonDate:String(lesson.lesson_date).slice(0,10)});
  assert.equal(cancelled.status,200,JSON.stringify(cancelled.body));
  assert.equal((await h.exec('SELECT status FROM lesson_instances WHERE id=?',[lesson.id])).results[0].status,'CANCELLED');
  const restored=await h.call('qa-admin','app',{action:'restore_lesson',classId:f.classId,occurrenceId:lesson.id});
  assert.equal(restored.status,200,JSON.stringify(restored.body));
  assert.equal((await h.exec('SELECT status FROM lesson_instances WHERE id=?',[lesson.id])).results[0].status,'ACTIVE');
  assert.deepEqual(writes(h),[]);assert.deepEqual([...h.meetings.keys()].sort(),keys);assert.deepEqual(await f.meeting(),meeting);
});

// U5 / U7 — Replacement and Zoom Extra are refused for a Type 3 Class only.
for(const type of ['REPLACEMENT','EXTRA'])test(`U5/U7 a Zoom ${type} request on a Type 3 Class is refused with a clear message; a Type 8 Class is not affected by the guard`,async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[{offset:1,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'}]),{h}=f;
  h.calls.length=0;
  const result=await h.call('qa-admin','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:f.classId,teacherId:'qa-ngck',type,classSlotId:f.body.weeklySlots[0].id,lessonDate:h.deps.addDays(h.date,5),startTime:'16:00',endTime:'17:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});
  assert.equal(result.status,409);assert.equal(result.body.code,'ZOOM_NO_FIXED_TIME_UNSUPPORTED');
  assert.match(result.body.error,type==='REPLACEMENT'?/^Replacement is not available for Classes using a No Fixed Time Zoom meeting\.$/:/^Zoom Extra Lessons are not available yet/);
  assert.deepEqual(writes(h),[]);
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM zoom_booking_requests WHERE class_id=?',[f.classId])).results[0].n,0);
  const fixed=await created(t,'ZOOM_ACCOUNT_1',[1,2]);
  const allowed=await fixed.h.call('qa-admin','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:fixed.classId,teacherId:'qa-ngck',type,classSlotId:fixed.body.weeklySlots[0].id,lessonDate:fixed.h.deps.addDays(fixed.h.date,5),startTime:'16:00',endTime:'17:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});
  assert.notEqual(allowed.body.code,'ZOOM_NO_FIXED_TIME_UNSUPPORTED');
});

test('Type 3 archive cleanup is a no-op only when flagged; every other meeting keeps the existing behaviour',async()=>{
  const deleted=[];
  await removeFutureZoomOccurrences({noFixedTime:true,getMeeting:async()=>({id:1,type:3}),deleteOccurrence:async id=>deleted.push(id)});
  assert.deepEqual(deleted,[]);
  await assert.rejects(removeFutureZoomOccurrences({getMeeting:async()=>({id:1,type:3}),deleteOccurrence:async()=>{}}),/zoom_archive_occurrences_unavailable/);
  await assert.rejects(removeFutureZoomOccurrences({noFixedTime:true,getMeeting:async()=>({id:1,type:2}),deleteOccurrence:async()=>{}}),/zoom_archive_occurrences_unavailable/);
});

test('the Zoom helper cannot express a meeting type change on update',async()=>{
  const api=await readFile(new URL('../lib/zoom-api.ts',import.meta.url),'utf8');
  const update=api.slice(api.indexOf('export async function updateZoomMeeting'),api.indexOf('export async function deleteZoomMeeting'));
  // `recurrence: { type: … }` is the weekly recurrence kind, not the meeting type.
  assert.doesNotMatch(update.replace(/recurrence: \{ type: input\.recurrence\.type/,''),/\btype\b/);assert.doesNotMatch(update,/meetingType/);
  assert.match(api,/export type UpdateZoomMeetingInput = Partial<Omit<CreateZoomMeetingInput, "meetingType">>;/);
});

// T12 — Weekly Schedule UI.
test('T12 Weekly Schedule draft: Rule A/B mode recalculates on add, edit and remove; new rows copy the previous time',()=>{
  const zoom=(startTime,endTime,status='ACTIVE',providerAccountKey='ZOOM_ACCOUNT_1')=>({platformType:'ZOOM',providerAccountKey,startTime,endTime,status});
  assert.equal(classZoomMeetingMode([{platformType:'OTHER',startTime:'09:00',endTime:'10:00'}]),null);
  const fixed=[zoom('20:00','21:00'),zoom('20:00','21:00'),zoom('20:00','21:00')];
  assert.deepEqual(classZoomMeetingMode(fixed),{mode:'FIXED_TIME',zoomType:8,slotCount:3,accountMismatch:false});
  const edited=fixed.map((s,i)=>i===1?{...s,startTime:'09:00',endTime:'10:00'}:s);
  assert.equal(classZoomMeetingMode(edited).zoomType,3);
  assert.equal(classZoomMeetingMode([zoom('20:00','21:00'),zoom('20:00','22:00')]).zoomType,3);
  assert.equal(classZoomMeetingMode(edited.filter((_,i)=>i!==1)).zoomType,8);
  assert.equal(classZoomMeetingMode([...fixed,zoom('09:00','10:00','DISABLED')]).zoomType,8);
  assert.equal(classZoomMeetingMode([zoom('20:00','21:00'),zoom('20:00','21:00','ACTIVE','ZOOM_ACCOUNT_2')]).accountMismatch,true);
  assert.deepEqual(nextWeeklySlotTimes([zoom('08:00','09:00'),zoom('20:00','21:30')]),{startTime:'20:00',endTime:'21:30'});
  assert.deepEqual(nextWeeklySlotTimes([zoom('08:00','09:00'),zoom('20:00','21:30','DISABLED')]),{startTime:'08:00',endTime:'09:00'});
  assert.deepEqual(nextWeeklySlotTimes([]),{startTime:'09:00',endTime:'10:00'});
});

test('T12 Edit Class shows the locked type for V1 Classes only; bootstrap exposes each V1 Class type',async t=>{
  const page=await readFile(new URL('../app/page.tsx',import.meta.url),'utf8');
  const editor=page.slice(page.indexOf('function WeeklyScheduleEditor'),page.indexOf('type View ='));
  assert.match(editor,/Day<Input aria-label=\{`Weekly Schedule \$\{index \+ 1\} Day`\} readOnly/);
  assert.match(editor,/startDate: event\.target\.value, weekday: event\.target\.value \? weekdayFromCalendarDate\(event\.target\.value\)/);
  assert.match(editor,/const times = nextWeeklySlotTimes\(slots\);[\s\S]*startTime: times\.startTime, endTime: times\.endTime/);
  assert.match(editor,/Unable to edit Class\. The updated Weekly Schedule does not match the existing Zoom Meeting Type/);
  assert.match(page,/lockedZoomType=\{lockedZoomType\}/);
  const f=await created(t,'ZOOM_ACCOUNT_1',[{offset:0,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'}]);
  const bootstrap=await f.h.call('qa-admin','app');
  assert.deepEqual(bootstrap.body.classZoomMeetingTypes,[{class_id:f.classId,meeting_type:3}]);
});
