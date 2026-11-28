import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';

// Confirmed requirement (2026-11-28): one Regular / Shared Class uses one Zoom
// Account + Meeting ID across all of its Weekly Slots. Adding, removing or
// editing a Weekly Slot updates that recurring meeting in place.
const posts=h=>h.calls.filter(c=>c.method==='POST');
const deletes=h=>h.calls.filter(c=>c.method==='DELETE');
const patches=h=>h.calls.filter(c=>c.method==='PATCH');
const zoomDay=date=>new Date(`${date}T00:00:00Z`).getUTCDay()+1;

async function created(t,account='ZOOM_ACCOUNT_1',days=[0,2],postgres=false){
  const h=await zoomRepairFixture(t,postgres);
  const slot=(offset)=>({id:crypto.randomUUID(),providerAccountKey:account,startDate:h.deps.addDays(h.date,offset),startTime:'18:00',endTime:'19:00',platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'});
  const body={action:'add_class',mutationId:crypto.randomUUID(),name:'Shared',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:days.map(slot)};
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
  return {h,body,classId,edit,mappings,slotIdentities,unchangedUnrelated,slot};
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

for(const action of ['add_class','edit_class'])test(`${action}: slots Zoom cannot represent in one series are rejected before any write or provider call`,async t=>{
  const f=action==='edit_class'?await created(t,'ZOOM_ACCOUNT_1',[0,2]):null;
  const h=f?.h??await zoomRepairFixture(t);h.calls.length=0;
  const slots=f?f.body.weeklySlots.map((s,i)=>i===1?{...s,startTime:'10:00',endTime:'12:00'}:s)
    :[0,2].map((offset,i)=>({id:crypto.randomUUID(),providerAccountKey:'ZOOM_ACCOUNT_1',startDate:h.deps.addDays(h.date,offset),startTime:i?'10:00':'18:00',endTime:i?'12:00':'19:00',platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'}));
  const before=await h.exec('SELECT id,start_time,end_time FROM class_weekly_slots ORDER BY id'),meetings=structuredClone([...h.meetings.entries()]);
  const body=f?{...f.body,action,classId:f.classId,weeklySlots:slots}:{action,mutationId:crypto.randomUUID(),name:'Mixed',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:slots};
  const result=await h.call('qa-admin','app',body);
  assert.equal(result.status,409);assert.equal(result.body.code,'ZOOM_CLASS_MEETING_SCHEDULE_UNSUPPORTED');assert.match(result.body.error,/same Start and End Time/);
  assert.deepEqual(await h.exec('SELECT id,start_time,end_time FROM class_weekly_slots ORDER BY id'),before);
  assert.deepEqual([...h.meetings.entries()],meetings);assert.deepEqual(h.calls,[]);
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
