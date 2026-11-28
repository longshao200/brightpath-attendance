import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {constructZoomClassPrefill} from '../lib/zoom-import-prefill.mjs';
import {removeFutureZoomOccurrences} from '../lib/zoom-class-lifecycle.mjs';
import {classZoomMeetingMode,nextWeeklySlotTimes} from '../lib/class-weekly-schedule.mjs';

// Confirmed requirement (2026-11-28): one Regular / Shared Class uses one Zoom
// Account + Meeting ID across all of its Weekly Slots. Identical slot times use
// a Fixed Time recurring meeting (type 8, Rule A); any differing Start or End
// Time uses a recurring meeting with No Fixed Time (type 3, Rule B). Adding,
// removing or editing a Weekly Slot keeps that same Meeting ID.
const posts=h=>h.calls.filter(c=>c.method==='POST');
const deletes=h=>h.calls.filter(c=>c.method==='DELETE');
const patches=h=>h.calls.filter(c=>c.method==='PATCH');
const zoomDay=date=>new Date(`${date}T00:00:00Z`).getUTCDay()+1;

async function created(t,account='ZOOM_ACCOUNT_1',days=[0,2],postgres=false){
  const h=await zoomRepairFixture(t,postgres);
  // A day is an offset from the fixture date, or {offset,startTime,endTime} to vary the slot time.
  const slot=(offset,{startTime='18:00',endTime='19:00'}={})=>({id:crypto.randomUUID(),providerAccountKey:account,startDate:h.deps.addDays(h.date,offset),startTime,endTime,platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'});
  const body={action:'add_class',mutationId:crypto.randomUUID(),name:'Shared',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:days.map(day=>typeof day==='number'?slot(day):slot(day.offset,day))};
  const unrelated={mappings:await h.identity(),meetings:structuredClone([...h.meetings.entries()]),attendance:await h.exec('SELECT * FROM attendance_records ORDER BY id'),lessons:await h.exec("SELECT * FROM lesson_instances WHERE class_id='qa-fixed' ORDER BY id")};
  const saved=await h.call('qa-admin','app',body);assert.equal(saved.status,201,JSON.stringify(saved.body));assert.equal(saved.body.zoomSync,'MATCHED');
  const classId=saved.body.id;
  const edit=async slots=>{
    const result=await h.call('qa-admin','app',{...body,action:'edit_class',classId,weeklySlots:slots});
    if(result.status!==200)return result;
    const synced=await h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId,changedZoomSlotIds:result.body.changedZoomSlotIds});
    assert.equal(synced.status,200,JSON.stringify(synced.body));
    return {...result,synced};
  };
  const mappings=async()=>(await h.exec('SELECT provider_account_key,zoom_meeting_id,class_slot_id FROM zoom_class_mappings WHERE class_id=?',[classId])).results;
  // The Class Detail projection each Weekly Slot reports to the UI.
  const slotIdentities=async()=>{
    const bootstrap=await h.call('qa-admin','app');assert.equal(bootstrap.status,200);
    const ids=new Set((await h.exec("SELECT id FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE'",[classId])).results.map(row=>row.id));
    return bootstrap.body.slotProviderMappings.filter(row=>ids.has(row.slot_id)&&row.status==='ACTIVE')
      .map(row=>({slot:row.slot_id,account:row.provider_account_key,meeting:String(row.external_resource_id)}));
  };
  const unchangedUnrelated=async()=>{
    assert.deepEqual(await h.identity().then(r=>r.results.filter(row=>row.class_id==='qa-fixed')),unrelated.mappings.results.filter(row=>row.class_id==='qa-fixed'));
    for(const [key,meeting] of unrelated.meetings)assert.deepEqual(h.meetings.get(key),meeting,`unrelated meeting ${key} changed`);
    assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),unrelated.attendance);
    assert.deepEqual(await h.exec("SELECT * FROM lesson_instances WHERE class_id='qa-fixed' ORDER BY id"),unrelated.lessons);
  };
  const meeting=async()=>{const [row]=await mappings();return h.meetings.get(`${row.provider_account_key}:${row.zoom_meeting_id}`);};
  return {h,body,classId,edit,mappings,slotIdentities,unchangedUnrelated,slot,meeting};
}

for(const postgres of [false,true])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])test(`${postgres?'PostgreSQL':'SQLite'} ${account}: Create Class with two weekdays establishes one Meeting ID shared by both Weekly Slots`,async t=>{
  const f=await created(t,account,[0,2],postgres),{h}=f;
  assert.equal(posts(h).length,1);assert.equal(posts(h)[0].account,account);
  const [mapping]=await f.mappings();assert.equal((await f.mappings()).length,1);
  const meeting=h.meetings.get(`${account}:${mapping.zoom_meeting_id}`);
  assert.equal(meeting.recurrence.weekly_days,f.body.weeklySlots.map(s=>zoomDay(s.startDate)).sort((a,b)=>a-b).join(','));
  const identities=await f.slotIdentities();
  assert.deepEqual(identities.map(row=>row.slot).sort(),f.body.weeklySlots.map(s=>s.id).sort());
  assert.ok(identities.every(row=>row.account===account&&row.meeting===String(mapping.zoom_meeting_id)),JSON.stringify(identities));
  // Retry and repeated sync are idempotent: still one meeting.
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:f.classId})).status,200);
  assert.equal((await h.call('qa-admin','app',f.body)).status,200);
  assert.equal(posts(h).length,1);assert.equal(deletes(h).length,0);
  await f.unchangedUnrelated();
});

test('adding Weekly Slots to a single-slot Class reuses its Meeting ID; no additional meeting is created',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0]),{h}=f;
  const [original]=await f.mappings();assert.equal(posts(h).length,1);
  h.calls.length=0;
  const thursday=f.slot(2),later=f.slot(4);
  assert.equal((await f.edit([...f.body.weeklySlots,thursday])).status,200);
  assert.equal((await f.edit([...f.body.weeklySlots,thursday,later])).status,200);
  assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);
  assert.ok(patches(h).every(c=>c.path===`/v2/meetings/${original.zoom_meeting_id}`&&c.account==='ZOOM_ACCOUNT_1'));
  const meeting=h.meetings.get(`ZOOM_ACCOUNT_1:${original.zoom_meeting_id}`);
  assert.equal(meeting.recurrence.weekly_days,[...f.body.weeklySlots,thursday,later].map(s=>zoomDay(s.startDate)).sort((a,b)=>a-b).join(','));
  assert.deepEqual((await f.mappings()).map(r=>[r.provider_account_key,r.zoom_meeting_id]),[['ZOOM_ACCOUNT_1',original.zoom_meeting_id]]);
  const identities=await f.slotIdentities();assert.equal(identities.length,3);
  assert.ok(identities.every(row=>row.meeting===String(original.zoom_meeting_id)&&row.account==='ZOOM_ACCOUNT_1'));
  await f.unchangedUnrelated();
});

for(const removed of [0,1])test(`removing the ${removed===0?'first (anchor)':'second'} Weekly Slot removes only its weekday from the same meeting`,async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0,2]),{h}=f;
  const [original]=await f.mappings();h.calls.length=0;
  const kept=f.body.weeklySlots[1-removed],gone=f.body.weeklySlots[removed];
  const history=await h.exec('SELECT * FROM lesson_instances WHERE class_slot_id=? AND lesson_date<? ORDER BY id',[gone.id,h.date]);
  const saved=await f.edit(f.body.weeklySlots.map(s=>s.id===gone.id?{...s,status:'DISABLED'}:s));assert.equal(saved.status,200);
  assert.equal(posts(h).length,0);assert.equal(deletes(h).filter(c=>!c.query).length,0,'the shared meeting must never be deleted');
  const meeting=h.meetings.get(`ZOOM_ACCOUNT_1:${original.zoom_meeting_id}`);assert.ok(meeting,'meeting kept');
  assert.equal(meeting.recurrence.weekly_days,String(zoomDay(kept.startDate)));
  const [anchor]=await f.mappings();assert.equal(anchor.zoom_meeting_id,original.zoom_meeting_id);assert.equal(anchor.class_slot_id,kept.id);
  const identities=await f.slotIdentities();assert.deepEqual(identities,[{slot:kept.id,account:'ZOOM_ACCOUNT_1',meeting:String(original.zoom_meeting_id)}]);
  assert.equal((await h.exec("SELECT status FROM classes WHERE id=?",[f.classId])).results[0].status,'ACTIVE');
  assert.equal((await h.exec('SELECT status FROM class_weekly_slots WHERE id=?',[kept.id])).results[0].status,'ACTIVE');
  assert.deepEqual(await h.exec('SELECT * FROM lesson_instances WHERE class_slot_id=? AND lesson_date<? ORDER BY id',[gone.id,h.date]),history);
  // A later sync is stable, and re-adding the retired slot rejoins the same meeting.
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:f.classId})).status,200);
  assert.equal((await f.edit(f.body.weeklySlots)).status,200);
  assert.equal(h.meetings.get(`ZOOM_ACCOUNT_1:${original.zoom_meeting_id}`).recurrence.weekly_days,f.body.weeklySlots.map(s=>zoomDay(s.startDate)).sort((a,b)=>a-b).join(','));
  assert.equal(posts(h).length,0);assert.equal((await f.slotIdentities()).length,2);
  await f.unchangedUnrelated();
});

test('changing every slot time updates the existing recurring meeting in place',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_2',[0,2]),{h}=f;
  const [original]=await f.mappings();h.calls.length=0;
  assert.equal((await f.edit(f.body.weeklySlots.map(s=>({...s,startTime:'19:30',endTime:'21:00'})))).status,200);
  const meeting=h.meetings.get(`ZOOM_ACCOUNT_2:${original.zoom_meeting_id}`);
  assert.ok(meeting.start_time.includes('T19:30:00'));assert.equal(meeting.duration,90);
  assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);assert.deepEqual(await f.mappings(),[original]);
  assert.ok((await f.slotIdentities()).every(row=>row.meeting===String(original.zoom_meeting_id)));
});

test('editing Class details preserves the Meeting ID and its recurrence',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0,2]),{h}=f;
  const [original]=await f.mappings(),recurrence=structuredClone(h.meetings.get(`ZOOM_ACCOUNT_1:${original.zoom_meeting_id}`).recurrence);h.calls.length=0;
  const saved=await h.call('qa-admin','app',{...f.body,action:'edit_class',classId:f.classId,name:'Shared Renamed'});assert.equal(saved.status,200);
  assert.equal((await h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId:f.classId,changedZoomSlotIds:saved.body.changedZoomSlotIds})).status,200);
  const meeting=h.meetings.get(`ZOOM_ACCOUNT_1:${original.zoom_meeting_id}`);
  assert.equal(meeting.topic,'Shared Renamed · Math');assert.deepEqual(meeting.recurrence,recurrence);
  assert.ok(patches(h).every(c=>c.body&&!('recurrence' in c.body)));
  assert.equal(posts(h).length,0);assert.deepEqual(await f.mappings(),[original]);
});

// Rule A: identical Start AND End Time on every slot → Fixed Time (type 8).
test('Rule A: Wednesday/Saturday/Thursday at 20:00–21:00 share one Fixed Time (type 8) Meeting ID',async t=>{
  const same={startTime:'20:00',endTime:'21:00'};
  const f=await created(t,'ZOOM_ACCOUNT_1',[{offset:0,...same},{offset:3,...same},{offset:1,...same}]),{h}=f;
  const meeting=await f.meeting();
  assert.equal(posts(h).length,1);assert.equal(posts(h)[0].body.type,8);assert.equal(meeting.type,8);
  assert.equal(meeting.recurrence.weekly_days,f.body.weeklySlots.map(s=>zoomDay(s.startDate)).sort((a,b)=>a-b).join(','));
  const identities=await f.slotIdentities();assert.equal(identities.length,3);
  assert.ok(identities.every(row=>row.account==='ZOOM_ACCOUNT_1'&&row.meeting===String(meeting.id)));
});

// Rule B: any differing Start OR End Time → No Fixed Time (type 3).
for(const [label,times] of [['Start Time',[{startTime:'20:00',endTime:'21:00'},{startTime:'09:00',endTime:'21:00'}]],['End Time',[{startTime:'20:00',endTime:'21:00'},{startTime:'20:00',endTime:'22:00'}]],['Start and End Time',[{startTime:'20:00',endTime:'21:00'},{startTime:'09:00',endTime:'10:00'},{startTime:'20:00',endTime:'21:00'}]]])
for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} Rule B: a different ${label} creates one No Fixed Time (type 3) Meeting ID shared by every slot`,async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_2',times.map((time,offset)=>({offset,...time})),postgres),{h}=f;
  assert.equal(posts(h).length,1);
  const post=posts(h)[0];assert.equal(post.account,'ZOOM_ACCOUNT_2');assert.equal(post.body.type,3);
  assert.equal(post.body.start_time,undefined);assert.equal(post.body.recurrence,undefined);
  const meeting=await f.meeting();assert.equal(meeting.type,3);
  const identities=await f.slotIdentities();assert.equal(identities.length,times.length);
  assert.ok(identities.every(row=>row.account==='ZOOM_ACCOUNT_2'&&row.meeting===String(meeting.id)),JSON.stringify(identities));
  // BrightPath keeps each slot's own time.
  const saved=(await h.exec("SELECT start_time,end_time FROM class_weekly_slots WHERE class_id=? ORDER BY start_date",[f.classId])).results.map(r=>[String(r.start_time).slice(0,5),String(r.end_time).slice(0,5)]);
  assert.deepEqual(saved,times.map(t=>[t.startTime,t.endTime]));
  // Retries and repeated saves never create a second meeting.
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:f.classId})).status,200);
  assert.equal((await h.call('qa-admin','app',f.body)).status,200);
  assert.equal((await f.edit(f.body.weeklySlots)).status,200);
  assert.equal(posts(h).length,1);assert.equal(deletes(h).length,0);
  await f.unchangedUnrelated();
});

test('editing one slot time converts Type 8 → Type 3 → Type 8 in place on the same Meeting ID',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0,2,4]),{h}=f;
  const [original]=await f.mappings();const id=String(original.zoom_meeting_id);
  const slotIds=f.body.weeklySlots.map(s=>s.id);h.calls.length=0;
  const differing=f.body.weeklySlots.map((s,i)=>i===1?{...s,startTime:'09:00',endTime:'10:00'}:s);
  assert.equal((await f.edit(differing)).status,200);
  let meeting=await f.meeting();assert.equal(String(meeting.id),id);assert.equal(meeting.type,3);
  assert.ok(patches(h).some(c=>c.path===`/v2/meetings/${id}`&&c.body.type===3));
  assert.equal((await h.exec('SELECT start_time FROM class_weekly_slots WHERE id=?',[slotIds[1]])).results[0].start_time.slice(0,5),'09:00');
  // Back to identical times → fixed series on the same ID with every weekday.
  assert.equal((await f.edit(f.body.weeklySlots)).status,200);
  meeting=await f.meeting();assert.equal(String(meeting.id),id);assert.equal(meeting.type,8);
  assert.equal(meeting.recurrence.weekly_days,f.body.weeklySlots.map(s=>zoomDay(s.startDate)).sort((a,b)=>a-b).join(','));
  assert.ok(patches(h).some(c=>c.body.type===8&&c.body.recurrence));
  assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);
  assert.deepEqual((await f.mappings()).map(r=>[r.provider_account_key,r.zoom_meeting_id]),[['ZOOM_ACCOUNT_1',id]]);
  assert.deepEqual((await h.exec("SELECT id FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' ORDER BY id",[f.classId])).results.map(r=>r.id),[...slotIds].sort());
  assert.ok((await f.slotIdentities()).every(row=>row.meeting===id));
  await f.unchangedUnrelated();
});

test('adding a differently timed slot switches to Type 3; removing it recalculates back to Type 8 on the same ID',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[0,2]),{h}=f;
  const id=String((await f.mappings())[0].zoom_meeting_id);h.calls.length=0;
  const morning=f.slot(4,{startTime:'09:00',endTime:'10:00'});
  assert.equal((await f.edit([...f.body.weeklySlots,morning])).status,200);
  assert.equal((await f.meeting()).type,3);assert.equal((await f.slotIdentities()).length,3);
  assert.equal((await f.edit([...f.body.weeklySlots,{...morning,status:'DISABLED'}])).status,200);
  const meeting=await f.meeting();assert.equal(String(meeting.id),id);assert.equal(meeting.type,8);
  assert.equal(meeting.recurrence.weekly_days,f.body.weeklySlots.map(s=>zoomDay(s.startDate)).sort((a,b)=>a-b).join(','));
  assert.deepEqual((await f.slotIdentities()).map(r=>r.slot).sort(),f.body.weeklySlots.map(s=>s.id).sort());
  assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);
});

test('removing a slot from a Type 3 Class keeps the No Fixed Time Meeting ID while times still differ',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_2',[{offset:0,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'},{offset:4,startTime:'15:00',endTime:'16:00'}]),{h}=f;
  const id=String((await f.mappings())[0].zoom_meeting_id);h.calls.length=0;
  const history=await h.exec('SELECT * FROM lesson_instances WHERE class_id=? AND lesson_date<? ORDER BY id',[f.classId,h.date]);
  assert.equal((await f.edit(f.body.weeklySlots.map((s,i)=>i===0?{...s,status:'DISABLED'}:s))).status,200);
  const meeting=await f.meeting();assert.equal(String(meeting.id),id);assert.equal(meeting.type,3);
  // No Fixed Time keeps no provider schedule: the provider is not rewritten for a slot change.
  assert.ok(patches(h).every(c=>!('type' in (c.body??{}))&&!('recurrence' in (c.body??{}))));
  assert.deepEqual((await f.slotIdentities()).map(r=>r.slot).sort(),f.body.weeklySlots.slice(1).map(s=>s.id).sort());
  assert.ok((await f.slotIdentities()).every(r=>r.meeting===id));
  assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);
  assert.deepEqual(await h.exec('SELECT * FROM lesson_instances WHERE class_id=? AND lesson_date<? ORDER BY id',[f.classId,h.date]),history);
});

for(const target of [3,8])test(`a Type ${target===3?'8 → 3':'3 → 8'} conversion Zoom does not confirm keeps the Meeting ID and mapping and creates/deletes nothing`,async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',target===3?[0,2]:[{offset:0,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'}]),{h}=f;
  const before=await f.mappings(),meetingBefore=structuredClone(await f.meeting());h.calls.length=0;
  h.ignoreTypeChange();
  const slots=target===3?f.body.weeklySlots.map((s,i)=>i===1?{...s,startTime:'09:00',endTime:'10:00'}:s):f.body.weeklySlots.map(s=>({...s,startTime:'20:00',endTime:'21:00'}));
  const saved=await h.call('qa-admin','app',{...f.body,action:'edit_class',classId:f.classId,weeklySlots:slots});assert.equal(saved.status,200);
  const synced=await h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId:f.classId,changedZoomSlotIds:saved.body.changedZoomSlotIds});
  assert.equal(synced.status,502);
  const retry=await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:f.classId});
  assert.equal(retry.status,502);assert.match(retry.body.error,new RegExp(`${target===3?'No Fixed Time':'Fixed Time'} on the same Meeting ID`));
  assert.deepEqual(await f.mappings(),before);assert.equal(posts(h).length,0);assert.equal(deletes(h).length,0);
  assert.equal((await f.meeting()).type,meetingBefore.type);assert.equal((await f.meeting()).id,meetingBefore.id);
  // Once Zoom accepts the conversion, a retry finishes on the same Meeting ID.
  h.ignoreTypeChange(false);
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:f.classId})).status,200);
  assert.equal((await f.meeting()).type,target);assert.deepEqual(await f.mappings(),before);assert.equal(posts(h).length,0);
});

test('cancelling a lesson of a Type 3 Class makes no provider deletion; the shared meeting stays intact',async t=>{
  const f=await created(t,'ZOOM_ACCOUNT_1',[{offset:0,startTime:'20:00',endTime:'21:00'},{offset:2,startTime:'09:00',endTime:'10:00'}]),{h}=f;
  const meeting=structuredClone(await f.meeting());h.calls.length=0;
  const slot=f.body.weeklySlots[1];
  const result=await h.sync.removeZoomClassOccurrence(f.classId,slot.startDate,slot.startTime,slot.id);
  assert.equal(result.status,'SKIPPED');assert.equal(deletes(h).length,0);assert.deepEqual(await f.meeting(),meeting);
});

test('an imported Class meeting is never converted: differing times are rejected before any write',async t=>{
  const h=await zoomRepairFixture(t),dates=[h.date,h.deps.addDays(h.date,2)];
  h.meetings.set('ZOOM_ACCOUNT_1:9191',{id:9191,host_id:'qa-host',topic:'Imported · Math',type:8,timezone:'Asia/Kuala_Lumpur',start_time:`${dates[0]}T18:00:00+08:00`,duration:60,join_url:'https://zoom.us/j/9191',recurrence:{type:2,repeat_interval:1,weekly_days:dates.map(zoomDay).sort((a,b)=>a-b).join(','),end_times:50},occurrences:[]});
  await h.zoom.updateZoomMeeting('ZOOM_ACCOUNT_1',await h.zoom.getZoomAccessToken('ZOOM_ACCOUNT_1'),9191,{startTime:`${dates[0]}T18:00:00`,recurrence:{type:2,repeatInterval:1,weeklyDays:h.meetings.get('ZOOM_ACCOUNT_1:9191').recurrence.weekly_days,endTimes:50}});
  const draft=constructZoomClassPrefill({providerAccountKey:'ZOOM_ACCOUNT_1',meetingId:'9191',hostId:'qa-host',topic:'Imported · Math',weeklySchedules:dates.map(startDate=>({startDate,startTime:'18:00',endTime:'19:00'}))},()=>crypto.randomUUID());
  draft.teacherIds=['qa-ngck'];draft.weeklySlots.forEach(s=>{s.teacherIds=['qa-ngck'];});
  const body={action:'add_class',...draft,subject:'Math',startDate:dates[0],calendarSyncEnabled:false};
  const saved=await h.call('ngck','app',body);assert.equal(saved.status,201,JSON.stringify(saved.body));
  h.calls.length=0;const before=await h.exec('SELECT id,start_time,end_time FROM class_weekly_slots WHERE class_id=? ORDER BY id',[saved.body.id]);
  const result=await h.call('ngck','app',{...body,action:'edit_class',classId:saved.body.id,weeklySlots:body.weeklySlots.map((s,i)=>i?{...s,startTime:'09:00',endTime:'10:00'}:s)});
  assert.equal(result.status,409);assert.equal(result.body.code,'ZOOM_IMPORTED_MEETING_TYPE_LOCKED');
  assert.deepEqual(await h.exec('SELECT id,start_time,end_time FROM class_weekly_slots WHERE class_id=? ORDER BY id',[saved.body.id]),before);
  assert.equal(h.meetings.get('ZOOM_ACCOUNT_1:9191').type,8);assert.deepEqual(h.calls,[]);
});

for(const action of ['add_class','edit_class'])test(`${action}: Zoom slots on different Zoom Accounts cannot share one Meeting ID and are rejected before any write`,async t=>{
  const f=action==='edit_class'?await created(t,'ZOOM_ACCOUNT_1',[0,2]):null;
  const h=f?.h??await zoomRepairFixture(t);h.calls.length=0;
  const slots=f?f.body.weeklySlots.map((s,i)=>i===1?{...s,providerAccountKey:'ZOOM_ACCOUNT_2'}:s)
    :[0,2].map((offset,i)=>({id:crypto.randomUUID(),providerAccountKey:i?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1',startDate:h.deps.addDays(h.date,offset),startTime:'18:00',endTime:'19:00',platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'}));
  const before=await h.exec('SELECT id,start_time,end_time FROM class_weekly_slots ORDER BY id'),meetings=structuredClone([...h.meetings.entries()]);
  const body=f?{...f.body,action,classId:f.classId,weeklySlots:slots}:{action,mutationId:crypto.randomUUID(),name:'Mixed',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:slots};
  const result=await h.call('qa-admin','app',body);
  assert.equal(result.status,409);assert.equal(result.body.code,'ZOOM_CLASS_MEETING_ACCOUNT_MISMATCH');
  assert.deepEqual(await h.exec('SELECT id,start_time,end_time FROM class_weekly_slots ORDER BY id'),before);
  assert.deepEqual([...h.meetings.entries()],meetings);assert.deepEqual(h.calls,[]);
});

test('Type 3 archive cleanup has no provider occurrences to remove; Type 8 behaviour is unchanged',async()=>{
  const deleted=[];
  await removeFutureZoomOccurrences({getMeeting:async()=>({id:1,type:3}),deleteOccurrence:async id=>deleted.push(id)});
  assert.deepEqual(deleted,[]);
  await assert.rejects(removeFutureZoomOccurrences({getMeeting:async()=>({id:1,type:2}),deleteOccurrence:async()=>{}}),/zoom_archive_occurrences_unavailable/);
});

test('Weekly Schedule draft: Rule A/B mode is recalculated on add, edit and remove; new rows copy the previous time',()=>{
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

test('Weekly Schedule editor derives Day from Start Date, prefills Add another weekly time and shows the live Zoom mode',async()=>{
  const page=await readFile(new URL('../app/page.tsx',import.meta.url),'utf8');
  const editor=page.slice(page.indexOf('function WeeklyScheduleEditor'),page.indexOf('type View ='));
  assert.match(editor,/Day<Input aria-label=\{`Weekly Schedule \$\{index \+ 1\} Day`\} readOnly/);
  assert.match(editor,/startDate: event\.target\.value, weekday: event\.target\.value \? weekdayFromCalendarDate\(event\.target\.value\)/);
  assert.match(editor,/const times = nextWeeklySlotTimes\(slots\);[\s\S]*startTime: times\.startTime, endTime: times\.endTime/);
  assert.match(editor,/const zoomMode = classZoomMeetingMode\(slots\)/);
  assert.match(editor,/No Fixed Time recurring meeting \(one Meeting ID\)/);
});

test('provider failure during multi-slot Create Class leaves no meeting and a retry still creates only one',async t=>{
  const h=await zoomRepairFixture(t);
  h.fail(({method,path})=>method==='GET'&&/^\/v2\/meetings\/\d+$/.test(path));
  const body={action:'add_class',mutationId:crypto.randomUUID(),name:'Retry',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:[0,2].map(offset=>({id:crypto.randomUUID(),providerAccountKey:'ZOOM_ACCOUNT_1',startDate:h.deps.addDays(h.date,offset),startTime:'18:00',endTime:'19:00',platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'}))};
  const keys=[...h.meetings.keys()].sort();
  const saved=await h.call('qa-admin','app',body);assert.equal(saved.status,201);assert.equal(saved.body.zoomSync,'FAILED');
  assert.deepEqual([...h.meetings.keys()].sort(),keys,'unverified meeting is removed');
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM zoom_class_mappings WHERE class_id=?',[saved.body.id])).results[0].n,0);
  h.fail(null);
  assert.equal((await h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:saved.body.id})).status,200);
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM zoom_class_mappings WHERE class_id=?',[saved.body.id])).results[0].n,1);
  assert.equal([...h.meetings.keys()].length,keys.length+1);
});
