import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {constructZoomClassPrefill} from '../lib/zoom-import-prefill.mjs';

// Differential parity with `main` e9d81634 for Classes that are NOT Class
// Meeting V1: imported Zoom Classes and BrightPath Classes created before the
// release (no policy receipt). Each expectation below is the provider call list
// and mapping state recorded from unchanged `main` during the PR #348 audit
// (probes P1–P5). These Classes must never take the V1 path: no type change,
// no shared-meeting PATCH, no new save-time rejection, no pointer rewrite.
const zoomDay=date=>new Date(`${date}T00:00:00Z`).getUTCDay()+1;
const writes=h=>h.calls.filter(c=>['POST','PATCH','DELETE'].includes(c.method)).map(c=>({method:c.method,account:c.account,path:c.path.replace(/\/\d+$/,'/<id>'),type:c.body?.type,weekly_days:c.body?.recurrence?.weekly_days}));
const noTypePatch=h=>assert.deepEqual(h.calls.filter(c=>c.method==='PATCH'&&c.body&&'type' in c.body),[]);

async function imported(t,postgres){
  const h=await zoomRepairFixture(t,postgres),dates=[h.date,h.deps.addDays(h.date,2)];
  h.meetings.set('ZOOM_ACCOUNT_1:9191',{id:9191,host_id:'qa-host',topic:'Imported · Math',type:8,timezone:'Asia/Kuala_Lumpur',start_time:`${dates[0]}T18:00:00+08:00`,duration:60,join_url:'https://zoom.us/j/9191',recurrence:{type:2,repeat_interval:1,weekly_days:dates.map(zoomDay).sort((a,b)=>a-b).join(','),end_times:50},occurrences:[]});
  await h.zoom.updateZoomMeeting('ZOOM_ACCOUNT_1',await h.zoom.getZoomAccessToken('ZOOM_ACCOUNT_1'),9191,{startTime:`${dates[0]}T18:00:00`,recurrence:{type:2,repeatInterval:1,weeklyDays:h.meetings.get('ZOOM_ACCOUNT_1:9191').recurrence.weekly_days,endTimes:50}});
  const draft=constructZoomClassPrefill({providerAccountKey:'ZOOM_ACCOUNT_1',meetingId:'9191',hostId:'qa-host',topic:'Imported · Math',weeklySchedules:dates.map(startDate=>({startDate,startTime:'18:00',endTime:'19:00'}))},()=>crypto.randomUUID());
  draft.teacherIds=['qa-ngck'];draft.weeklySlots.forEach(s=>{s.teacherIds=['qa-ngck'];});
  const body={action:'add_class',...draft,subject:'Math',startDate:dates[0],calendarSyncEnabled:false};
  const saved=await h.call('ngck','app',body);assert.equal(saved.status,201,JSON.stringify(saved.body));
  assert.equal((await h.exec("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id=? AND action IN ('ZOOM_CLASS_MEETING_POLICY','ZOOM_CLASS_MEETING_TYPE')",[saved.body.id])).results[0].n,0,'an import never becomes Class Meeting V1');
  h.calls.length=0;
  return classHandle(h,'ngck',body,saved.body.id);
}

// A BrightPath Class created before the release: same rows, minus the V1 receipts.
async function preExisting(t,slotCount,postgres){
  const h=await zoomRepairFixture(t,postgres);
  const slots=Array.from({length:slotCount},(_,i)=>({id:crypto.randomUUID(),providerAccountKey:'ZOOM_ACCOUNT_1',startDate:h.deps.addDays(h.date,i*2),startTime:'18:00',endTime:'19:00',platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'}));
  const body={action:'add_class',mutationId:crypto.randomUUID(),name:'Legacy',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:slots.slice(0,1)};
  const saved=await h.call('qa-admin','app',body);assert.equal(saved.status,201);
  await h.exec("DELETE FROM audit_logs WHERE entity_id=? AND action IN ('ZOOM_CLASS_MEETING_POLICY','ZOOM_CLASS_MEETING_TYPE')",[saved.body.id]);
  const f=classHandle(h,'qa-admin',body,saved.body.id);
  // A second per-slot meeting, as `main` creates for a pre-existing Class.
  if(slotCount>1){assert.equal((await f.edit(slots)).edit,200);}
  h.calls.length=0;
  return {...f,slots};
}

function classHandle(h,actor,body,classId){
  const edit=async slots=>{
    const r=await h.call(actor,'app',{...body,action:'edit_class',classId,weeklySlots:slots});
    const s=r.status===200?await h.call(actor,'app',{action:'sync_saved_class_zoom',classId,changedZoomSlotIds:r.body.changedZoomSlotIds}):null;
    return {edit:r.status,code:r.body.code,sync:s?.status};
  };
  const pm=async()=>(await h.exec('SELECT slot_id,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id IN (SELECT id FROM class_weekly_slots WHERE class_id=?) ORDER BY slot_id',[classId])).results.map(r=>({...r}));
  const zcm=async()=>(await h.exec('SELECT provider_account_key,zoom_meeting_id,class_slot_id FROM zoom_class_mappings WHERE class_id=? ORDER BY zoom_meeting_id',[classId])).results.map(r=>({...r}));
  return {h,body,classId,edit,pm,zcm};
}

for(const postgres of [false,true]){
  const db=postgres?'PostgreSQL':'SQLite';
  test(`${db} P1 imported: removing one slot makes no Zoom write and keeps every pointer (main)`,async t=>{
    const f=await imported(t,postgres),before=await f.pm();
    assert.deepEqual(await f.edit(f.body.weeklySlots.map((s,i)=>i?s:{...s,status:'DISABLED'})),{edit:200,code:undefined,sync:200});
    assert.deepEqual(writes(f.h),[]);
    assert.equal(f.h.meetings.get('ZOOM_ACCOUNT_1:9191').recurrence.weekly_days,f.body.weeklySlots.map(s=>zoomDay(s.startDate)).sort((a,b)=>a-b).join(','));
    assert.deepEqual((await f.pm()).map(r=>[r.slot_id,r.external_resource_id]),before.map(r=>[r.slot_id,r.external_resource_id]));
  });
  test(`${db} P2 imported: adding a same-time slot creates its own meeting and leaves the imported meeting unchanged (main)`,async t=>{
    const f=await imported(t,postgres),imported9191=structuredClone(f.h.meetings.get('ZOOM_ACCOUNT_1:9191'));
    const add={...f.body.weeklySlots[0],id:crypto.randomUUID(),startDate:f.h.deps.addDays(f.h.date,4)};
    assert.deepEqual(await f.edit([...f.body.weeklySlots,add]),{edit:200,code:undefined,sync:200});
    assert.deepEqual(writes(f.h),[{method:'POST',account:'ZOOM_ACCOUNT_1',path:'/v2/users/qa-host/meetings',type:8,weekly_days:String(zoomDay(add.startDate))}]);
    assert.deepEqual(f.h.meetings.get('ZOOM_ACCOUNT_1:9191'),imported9191);
  });
  test(`${db} P2b imported: adding a different-time slot is saved and gets its own Fixed Time meeting (main)`,async t=>{
    const f=await imported(t,postgres);
    const add={...f.body.weeklySlots[0],id:crypto.randomUUID(),startDate:f.h.deps.addDays(f.h.date,4),startTime:'09:00',endTime:'10:00'};
    assert.deepEqual(await f.edit([...f.body.weeklySlots,add]),{edit:200,code:undefined,sync:200});
    assert.deepEqual(writes(f.h),[{method:'POST',account:'ZOOM_ACCOUNT_1',path:'/v2/users/qa-host/meetings',type:8,weekly_days:String(zoomDay(add.startDate))}]);
    assert.equal(f.h.meetings.get('ZOOM_ACCOUNT_1:9191').type,8);
  });
  test(`${db} P2c imported: a slot on the other Zoom Account is saved and gets its own meeting there (main)`,async t=>{
    const f=await imported(t,postgres);
    const add={...f.body.weeklySlots[0],id:crypto.randomUUID(),providerAccountKey:'ZOOM_ACCOUNT_2',startDate:f.h.deps.addDays(f.h.date,4)};
    assert.deepEqual(await f.edit([...f.body.weeklySlots,add]),{edit:200,code:undefined,sync:200});
    assert.deepEqual(writes(f.h),[{method:'POST',account:'ZOOM_ACCOUNT_2',path:'/v2/users/qa-host/meetings',type:8,weekly_days:String(zoomDay(add.startDate))}]);
  });
  test(`${db} P3 imported: a rename PATCHes only the topic (main)`,async t=>{
    const f=await imported(t,postgres);
    const r=await f.h.call('ngck','app',{...f.body,action:'edit_class',classId:f.classId,name:'Renamed'});assert.equal(r.status,200);
    assert.equal((await f.h.call('ngck','app',{action:'sync_saved_class_zoom',classId:f.classId,changedZoomSlotIds:r.body.changedZoomSlotIds})).status,200);
    const patchesSent=f.h.calls.filter(c=>c.method==='PATCH');
    assert.deepEqual(patchesSent.map(c=>Object.keys(c.body).sort()),[['topic']]);
    assert.equal(f.h.meetings.get('ZOOM_ACCOUNT_1:9191').type,8);
  });
  test(`${db} P4 pre-existing single-slot Class: adding a same-time slot creates a second per-slot meeting (main)`,async t=>{
    const f=await preExisting(t,1,postgres);
    const add={...f.body.weeklySlots[0],id:crypto.randomUUID(),startDate:f.h.deps.addDays(f.h.date,2)};
    assert.deepEqual(await f.edit([...f.body.weeklySlots,add]),{edit:200,code:undefined,sync:200});
    assert.deepEqual(writes(f.h),[{method:'POST',account:'ZOOM_ACCOUNT_1',path:'/v2/users/qa-host/meetings',type:8,weekly_days:String(zoomDay(add.startDate))}]);
    assert.equal((await f.zcm()).length,2);
  });
  test(`${db} P5 pre-existing single-slot Class: adding a different-time slot creates a second Fixed Time meeting, never a conversion (main)`,async t=>{
    const f=await preExisting(t,1,postgres),[original]=await f.zcm(),originalMeeting=structuredClone(f.h.meetings.get(`ZOOM_ACCOUNT_1:${original.zoom_meeting_id}`));
    const add={...f.body.weeklySlots[0],id:crypto.randomUUID(),startDate:f.h.deps.addDays(f.h.date,2),startTime:'09:00',endTime:'10:00'};
    assert.deepEqual(await f.edit([...f.body.weeklySlots,add]),{edit:200,code:undefined,sync:200});
    assert.deepEqual(writes(f.h),[{method:'POST',account:'ZOOM_ACCOUNT_1',path:'/v2/users/qa-host/meetings',type:8,weekly_days:String(zoomDay(add.startDate))}]);
    assert.deepEqual(f.h.meetings.get(`ZOOM_ACCOUNT_1:${original.zoom_meeting_id}`),originalMeeting);noTypePatch(f.h);
  });
  test(`${db} pre-existing multi-meeting Class: adding a slot creates its own meeting and differing times or accounts are not rejected (main)`,async t=>{
    const f=await preExisting(t,2,postgres);assert.equal((await f.zcm()).length,2);
    const add={...f.slots[0],id:crypto.randomUUID(),providerAccountKey:'ZOOM_ACCOUNT_2',startDate:f.h.deps.addDays(f.h.date,4),startTime:'09:00',endTime:'10:00'};
    assert.deepEqual(await f.edit([...f.slots,add]),{edit:200,code:undefined,sync:200});
    assert.deepEqual(writes(f.h),[{method:'POST',account:'ZOOM_ACCOUNT_2',path:'/v2/users/qa-host/meetings',type:8,weekly_days:String(zoomDay(add.startDate))}]);
    assert.equal((await f.zcm()).length,3);noTypePatch(f.h);
  });
}
