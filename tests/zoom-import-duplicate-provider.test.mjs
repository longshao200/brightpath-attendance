import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {constructZoomClassPrefill} from '../lib/zoom-import-prefill.mjs';

const posts = h => h.calls.filter(call => call.method==='POST');
const mutations = h => h.calls.filter(call => ['POST','DELETE'].includes(call.method));
async function imported(t,account='ZOOM_ACCOUNT_1',postgres=false,randomId=false) {
  const h=await zoomRepairFixture(t,postgres),meetingId='9191';
  const dates=[h.date,h.deps.addDays(h.date,2)];
  h.meetings.set(`${account}:${meetingId}`,{
    id:9191,host_id:'qa-host',topic:'Imported · Math',type:8,timezone:'Asia/Kuala_Lumpur',start_time:`${dates[0]}T18:00:00+08:00`,duration:60,join_url:'https://zoom.us/j/9191',
    recurrence:{type:2,repeat_interval:1,weekly_days:dates.map(date=>new Date(date+'T00:00:00Z').getUTCDay()+1).sort((a,b)=>a-b).join(','),end_times:50},
    occurrences:[],
  });
  // Exercise the actual SDK PATCH/GET simulation, including real recurring dates.
  await h.zoom.updateZoomMeeting(account,await h.zoom.getZoomAccessToken(account),9191,{startTime:`${dates[0]}T18:00:00`,recurrence:{type:2,repeatInterval:1,weeklyDays:h.meetings.get(`${account}:${meetingId}`).recurrence.weekly_days,endTimes:50}});
  h.calls.length=0;
  const draft=constructZoomClassPrefill({providerAccountKey:account,meetingId,hostId:'qa-host',topic:'Imported · Math',weeklySchedules:dates.map(startDate=>({startDate,startTime:'18:00',endTime:'19:00'}))},()=>crypto.randomUUID());
  if(randomId)draft.mutationId=crypto.randomUUID();
  draft.teacherIds=['qa-ngck'];draft.weeklySlots.forEach(slot=>{slot.teacherIds=['qa-ngck'];});
  const body={action:'add_class',...draft,subject:'Math',startDate:dates[0],calendarSyncEnabled:false};
  const before=[...h.meetings.keys()].sort();
  const saved=await h.call('ngck','app',body);assert.equal(saved.status,201,JSON.stringify(saved.body));
  return {h,account,meetingId,body,classId:saved.body.id,before};
}
const edit=(f,slots=f.body.weeklySlots,name=f.body.name)=>f.h.call('ngck','app',{...f.body,action:'edit_class',classId:f.classId,name,weeklySlots:slots});
const sync=(f,changedZoomSlotIds)=>f.h.call('ngck','app',{action:'sync_saved_class_zoom',classId:f.classId,...(changedZoomSlotIds===undefined?{}:{changedZoomSlotIds})});
const retry=f=>f.h.call('ngck','app',{action:'retry_zoom_class_setup',classId:f.classId});

for(const postgres of [false,true])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])test(`${postgres?'PostgreSQL':'SQLite'} ${account}: multi-day import, repeated/concurrent retry, ordinary refresh and Edit preserve one exact resource`,async t=>{
  const f=await imported(t,account,postgres),{h}=f;
  const slots=await h.exec('SELECT slot_id,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id IN (?,?) ORDER BY slot_id',f.body.weeklySlots.map(s=>s.id));
  assert.equal(slots.results.length,2);assert.ok(slots.results.every(s=>s.status==='ACTIVE'));
  assert.equal(new Set(slots.results.map(s=>s.external_resource_id)).size,2); // Retain existing unique index.
  const history=await h.exec('SELECT * FROM attendance_records ORDER BY id'),enrolment=await h.exec('SELECT * FROM enrolments ORDER BY id'),calendar=await h.exec('SELECT * FROM lesson_calendar_links ORDER BY id');
  for(const response of await Promise.all([retry(f),retry(f),sync(f,[]),sync(f)]))assert.equal(response.status,200,JSON.stringify(response.body));
  const savedAgain=await h.call('ngck','app',f.body);assert.equal(savedAgain.status,200);
  assert.equal((await edit(f)).status,200);assert.equal((await sync(f,[])).status,200);
  const recurrence=structuredClone(h.meetings.get(`${account}:9191`).recurrence);
  assert.equal((await edit(f,f.body.weeklySlots,'Renamed')).status,200);assert.equal((await sync(f,[])).status,200);
  assert.deepEqual(h.meetings.get(`${account}:9191`).recurrence,recurrence);
  const bootstrap=await h.call('ngck','app');assert.equal(bootstrap.status,200);
  for(const slot of f.body.weeklySlots){
    const mapping=bootstrap.body.slotProviderMappings.find(row=>row.slot_id===slot.id);
    assert.equal(mapping.external_resource_id,'9191');assert.equal(mapping.provider_account_key,account);
    assert.equal(mapping.zoom_topic_snapshot,'Renamed · Math');
    const link=await h.call('ngck','zoom-schedule',{action:'meeting_link',classId:f.classId,classSlotId:slot.id,lessonDate:slot.startDate,type:'REGULAR'});
    assert.equal(link.status,200);assert.equal(link.body.status,'AVAILABLE');assert.equal(link.body.meetingUrl,'https://zoom.us/j/9191');
    assert.equal(h.calls.at(-1).account,account);assert.equal(h.calls.at(-1).path,'/v2/meetings/9191');
  }
  assert.deepEqual(mutations(h),[]);assert.deepEqual([...h.meetings.keys()].sort(),f.before);
  assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),history);assert.deepEqual(await h.exec('SELECT * FROM enrolments ORDER BY id'),enrolment);
  assert.deepEqual(await h.exec('SELECT * FROM lesson_calendar_links ORDER BY id'),calendar);assert.equal(h.providerCalls(),0);
});

for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])test(`${account}: shared schedule Edit patches one recurring resource, keeps both weekdays, and retries a lost PATCH response without POST`,async t=>{
  const f=await imported(t,account),{h}=f;
  const slots=f.body.weeklySlots.map(s=>({...s,startTime:'19:00',endTime:'20:00'}));
  const saved=await edit(f,slots);assert.equal(saved.status,200);
  h.losePatchResponse();assert.equal((await sync(f,saved.body.changedZoomSlotIds)).status,502);
  assert.ok(h.meetings.get(`${account}:9191`).start_time.includes('T19:00:00'));
  h.calls.length=0;
  assert.equal((await retry(f)).status,200);
  const patches=h.calls.filter(c=>c.method==='PATCH');assert.equal(patches.length,1);assert.equal(patches[0].account,account);assert.equal(patches[0].path,'/v2/meetings/9191');
  assert.equal(patches[0].body.recurrence.weekly_days.split(',').length,2);
  assert.equal((await retry(f)).status,200);assert.equal(posts(h).length,0);assert.deepEqual([...h.meetings.keys()].sort(),f.before);
});

for(const loss of ['pointer','ownership','both'])test(`missing imported ${loss} fails closed on retry without a replacement POST`,async t=>{
  const f=await imported(t),{h}=f;
  if(loss!=='ownership')await h.exec('DELETE FROM class_slot_provider_mappings WHERE slot_id=?',[f.body.weeklySlots[1].id]);
  if(loss!=='pointer')await h.exec('DELETE FROM zoom_class_mappings WHERE class_id=?',[f.classId]);
  assert.equal((await retry(f)).status,502);assert.equal((await sync(f)).status,502);assert.deepEqual(mutations(h),[]);assert.deepEqual([...h.meetings.keys()].sort(),f.before);
});

for(const randomId of [false,true])test(`pre-repair import ${randomId?'arbitrary':'deterministic'} Class ID with missing sibling linkage is blocked rather than guessed from title/time`,async t=>{
  const f=await imported(t,'ZOOM_ACCOUNT_1',false,randomId),{h}=f;
  await h.exec("DELETE FROM audit_logs WHERE id=?",[`zoom-class-import:${f.classId}`]);
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='DISABLED' WHERE slot_id=?",[`slot:${f.body.weeklySlots[1].id}`,f.body.weeklySlots[1].id]);
  assert.equal((await retry(f)).status,502);assert.equal(posts(h).length,0);
  const untouched=h.meetings.get('ZOOM_ACCOUNT_2:5151');assert.equal(untouched.id,5151);
});

for(const accounts of [['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'],['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_1'],['ZOOM_ACCOUNT_2','ZOOM_ACCOUNT_2']])test(`Created Class ${accounts.join('/')}: genuinely independent slots create and verify one meeting per slot`,async t=>{
  const h=await zoomRepairFixture(t),body={action:'add_class',mutationId:crypto.randomUUID(),name:'Created',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false,weeklySlots:accounts.map((account,i)=>({id:crypto.randomUUID(),providerAccountKey:account,startDate:h.deps.addDays(h.date,i),startTime:'18:00',endTime:'19:00',platformType:'ZOOM',assignmentMode:'FIXED',teacherIds:['qa-ngck'],status:'ACTIVE'}))};
  const saved=await h.call('ngck','app',body);assert.equal(saved.status,201);assert.equal(saved.body.zoomSync,'MATCHED');
  assert.deepEqual(posts(h).map(c=>c.account).sort(),[...accounts].sort());
  const identities=(await h.exec('SELECT provider_account_key,zoom_meeting_id FROM zoom_class_mappings WHERE class_id=?',[saved.body.id])).results;
  assert.equal(identities.length,2);assert.ok(identities.every(row=>h.meetings.has(`${row.provider_account_key}:${row.zoom_meeting_id}`)));
  assert.equal((await h.call('ngck','app',{action:'retry_zoom_class_setup',classId:saved.body.id})).status,200);assert.equal(posts(h).length,2);
});

test('same numeric meeting ID on another account and same titles do not link a new independent slot to the import',async t=>{
  const f=await imported(t),{h}=f;
  h.meetings.set('ZOOM_ACCOUNT_2:9191',{...structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:9191')),host_id:'different-host'});
  const independent={...f.body.weeklySlots[0],id:crypto.randomUUID(),providerAccountKey:'ZOOM_ACCOUNT_2',startDate:h.deps.addDays(h.date,1)};
  const saved=await edit(f,[...f.body.weeklySlots,independent]);assert.equal(saved.status,200);
  assert.equal((await sync(f,saved.body.changedZoomSlotIds)).status,200);
  assert.deepEqual(posts(h).map(c=>c.account),['ZOOM_ACCOUNT_2']);
  assert.equal(h.meetings.get('ZOOM_ACCOUNT_2:9191').host_id,'different-host');
  assert.equal((await retry(f)).status,200);assert.equal(posts(h).length,1);
});

for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'} failed import verification commits no Class or mapping and cannot POST`,async t=>{
  const h=await zoomRepairFixture(t,postgres),account='ZOOM_ACCOUNT_1';
  const draft=constructZoomClassPrefill({providerAccountKey:account,meetingId:'5151',hostId:'wrong-host',weeklySchedules:[{startDate:h.date,startTime:'18:00',endTime:'19:00'}]},()=>crypto.randomUUID());
  draft.weeklySlots[0].teacherIds=['qa-ngck'];
  const before=(await h.exec('SELECT id FROM classes ORDER BY id')).results;
  const result=await h.call('ngck','app',{...draft,action:'add_class',name:'Wrong source',subject:'Math',teacherIds:['qa-ngck'],startDate:h.date,calendarSyncEnabled:false});
  assert.notEqual(result.status,201);assert.deepEqual((await h.exec('SELECT id FROM classes ORDER BY id')).results,before);assert.deepEqual(mutations(h),[]);
});

test('shared import anchor retirement preserves the active sibling provider resource',async t=>{
  const f=await imported(t),{h}=f;
  const changed=f.body.weeklySlots.map((s,i)=>({...s,status:i===0?'DISABLED':'ACTIVE'}));
  const saved=await edit(f,changed);assert.equal(saved.status,200);assert.equal((await sync(f,saved.body.changedZoomSlotIds)).status,200);
  const anchor=(await h.exec('SELECT class_slot_id FROM zoom_class_mappings WHERE class_id=?',[f.classId])).results[0];
  assert.equal(anchor.class_slot_id,f.body.weeklySlots[1].id);assert.deepEqual(mutations(h),[]);
  assert.equal((await retry(f)).status,200);
});

test('concurrent initial imports share the mutation ID and never POST or publish a second Class',async t=>{
  const f=await imported(t),{h}=f,meetingId='9292';
  h.meetings.set(`ZOOM_ACCOUNT_1:${meetingId}`,{...structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:9191')),id:9292});
  const draft=constructZoomClassPrefill({providerAccountKey:'ZOOM_ACCOUNT_1',meetingId,hostId:'qa-host',topic:'Imported · Math',weeklySchedules:f.body.weeklySlots},()=>crypto.randomUUID());
  draft.teacherIds=['qa-ngck'];draft.weeklySlots.forEach(s=>{s.teacherIds=['qa-ngck'];});
  const body={...f.body,...draft,subject:'Math',allowDuplicate:true};
  const results=await Promise.all([h.call('ngck','app',body),h.call('ngck','app',body)]);
  assert.ok(results.some(r=>r.status===201||r.status===200),JSON.stringify(results));
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM classes WHERE id=?',[draft.mutationId])).results[0].n,1);
  assert.equal((await h.exec('SELECT COUNT(*) AS n FROM zoom_class_mappings WHERE class_id=?',[draft.mutationId])).results[0].n,1);
  assert.equal((await h.call('ngck','app',body)).status,200);assert.deepEqual(mutations(h),[]);
});

test('retiring an independent mapped slot still deletes only its account-qualified resource',async t=>{
  const h=await zoomRepairFixture(t),history=await h.exec('SELECT * FROM attendance_records ORDER BY id');
  await h.exec("UPDATE class_weekly_slots SET status='DISABLED' WHERE id='qa-fixed-slot'");
  assert.equal((await h.sync.reconcileZoomClassSlots('qa-fixed','qa-admin',[])).status,'MATCHED');
  assert.deepEqual(h.calls.filter(c=>c.method==='DELETE').map(c=>[c.account,c.path]),[['ZOOM_ACCOUNT_1','/v2/meetings/5151']]);
  assert.equal(h.meetings.has('ZOOM_ACCOUNT_2:5151'),true);assert.equal(posts(h).length,0);
  assert.deepEqual(await h.exec('SELECT * FROM attendance_records ORDER BY id'),history);
});

for(const mismatch of ['topic','duration','weekly_days','occurrence_dates'])test(`imported Retry reports ${mismatch} verification failure, retains identity and cannot falsely publish success`,async t=>{
 const f=await imported(t),{h}=f,before=await h.identity();
 const saved=await edit(f,f.body.weeklySlots.map(s=>({...s,startTime:'19:00',endTime:'20:00'})));assert.equal(saved.status,200);
 let patched=false;
 h.hook(call=>{
  if(call.path!=='/v2/meetings/9191')return;
  if(call.method==='PATCH')patched=true;
  if(call.method==='GET'&&patched){const m=h.meetings.get('ZOOM_ACCOUNT_1:9191');
   if(mismatch==='topic')m.topic='Provider returned an old title';
   if(mismatch==='duration')m.duration=61;
   if(mismatch==='weekly_days')m.recurrence.weekly_days='1';
   if(mismatch==='occurrence_dates')m.occurrences=m.occurrences.slice(8);
  }
 });
 const failed=await retry(f);assert.equal(failed.status,502);assert.equal(failed.body.ok,false);assert.equal(failed.body.zoomSync,'FAILED');
 assert.match(failed.body.error,new RegExp(mismatch));assert.deepEqual(await h.identity(),before);
 const pointers=await h.exec('SELECT status FROM class_slot_provider_mappings WHERE slot_id IN (?,?)',f.body.weeklySlots.map(s=>s.id));assert.ok(pointers.results.every(row=>row.status==='DISABLED'));
 assert.equal(posts(h).length,0);h.hook(null);
 assert.equal((await retry(f)).body.zoomSync,'MATCHED');assert.deepEqual(await h.identity(),before);assert.equal(posts(h).length,0);
});

for (const postgres of [false, true]) test(`${postgres ? 'PostgreSQL' : 'SQLite'}: unresolved NULL-slot legacy ownership cannot create a duplicate V2 meeting`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  // Reproduce the pre-receipt import → V2 conversion gap with an arbitrary Class ID.
  await h.exec("UPDATE zoom_class_mappings SET class_slot_id=NULL WHERE class_id='qa-fixed' AND provider_account_key='ZOOM_ACCOUNT_1'");
  await h.exec("UPDATE class_slot_provider_mappings SET external_resource_id='slot:qa-fixed-slot',status='DISABLED' WHERE slot_id='qa-fixed-slot'");
  const before = await h.identity(), meetings = [...h.meetings.keys()].sort();
  const result = await h.sync.reconcileZoomClassSlots('qa-fixed', 'qa-admin', []);
  assert.equal(result.status, 'FAILED');
  assert.match(JSON.stringify(result), /legacy meeting mapping is unresolved/);
  assert.deepEqual(mutations(h), []);
  assert.deepEqual(await h.identity(), before);
  assert.deepEqual([...h.meetings.keys()].sort(), meetings);
});

test('legacy residue does not change valid independent V2 meetings or collapse same-title Import candidates', async t => {
  const h = await zoomRepairFixture(t);
  const original = h.meetings.get('ZOOM_ACCOUNT_1:5151');
  h.meetings.set('ZOOM_ACCOUNT_1:6161', {...structuredClone(original), id:6161, join_url:'https://zoom.us/j/6161'});
  await h.exec("INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state) VALUES('ZOOM_ACCOUNT_1','6161','qa-fixed',NULL,'qa-host','QA Zoom · Math','LINKED','MATCHED')");
  const before = await h.identity();
  assert.equal((await h.sync.reconcileZoomClassSlots('qa-fixed','qa-admin',[])).status,'MATCHED');
  assert.deepEqual(mutations(h),[]);
  const imports = await h.call('qa-admin','zoom-import');
  assert.equal(imports.status,200);
  const rows = imports.body.meetings.filter(row => row.providerAccountKey==='ZOOM_ACCOUNT_1' && ['5151','6161'].includes(row.meetingId));
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(row=>row.meetingId).sort(),['5151','6161']);
  assert.deepEqual(await h.identity(),before);
});

test('explicit original-slot legacy conversion transfers exact ownership and reuses its meeting', async t => {
  const h = await zoomRepairFixture(t);
  const weekday = new Date(`${h.date}T00:00:00Z`).getUTCDay();
  await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type) VALUES('legacy-convert','Legacy','Math','qa-ngck',?,?,'09:00','10:00','ZOOM')",[weekday,h.date]);
  await h.exec("INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state) VALUES('ZOOM_ACCOUNT_1','6161','legacy-convert','qa-host','Legacy · Math','LINKED','MATCHED')");
  h.meetings.set('ZOOM_ACCOUNT_1:6161',{...structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151')),id:6161,topic:'Legacy · Math',join_url:'https://zoom.us/j/6161'});
  const saved = await h.call('ngck','app',{action:'edit_class',classId:'legacy-convert',name:'Legacy',subject:'Math',startDate:h.date,teacherIds:['qa-ngck'],weeklySlots:[{id:'legacy-converted-slot',legacyMappingSource:true,providerAccountKey:'ZOOM_ACCOUNT_1',platformType:'ZOOM',startDate:h.date,startTime:'09:00',endTime:'10:00',status:'ACTIVE',assignmentMode:'FIXED',teacherIds:['qa-ngck']}]});
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await h.sync.reconcileZoomClassSlots('legacy-convert','qa-admin',saved.body.changedZoomSlotIds)).status,'MATCHED');
  const rows = (await h.exec("SELECT provider_account_key,zoom_meeting_id,class_slot_id FROM zoom_class_mappings WHERE class_id='legacy-convert'")).results;
  assert.deepEqual(rows.map(row=>({...row})),[{provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:'6161',class_slot_id:'legacy-converted-slot'}]);
  assert.deepEqual(mutations(h),[]);
});
