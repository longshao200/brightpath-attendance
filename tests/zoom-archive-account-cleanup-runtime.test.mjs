import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,action} from './support/attendance-integrity-runtime.mjs';
import {resolveClassLifecycle} from '../lib/class-lifecycle-client.mjs';
import {compile} from './support/route-runtime.mjs';

for(const operation of ['remove_class','permanent_delete_class']) for(const origin of ['created','imported']) test(`${operation}: ${origin} recurring Class preserves both accounts and every Weekly Slot mapping`,async t=>{
 const h=fixture(t);
 h.sqlite.exec(`DROP TABLE zoom_class_mappings;
 CREATE TABLE zoom_class_mappings(provider_account_key TEXT,zoom_meeting_id TEXT,class_id TEXT,class_slot_id TEXT,zoom_host_id TEXT,disposition TEXT,reconciliation_state TEXT);
 INSERT INTO zoom_class_mappings VALUES('ZOOM_ACCOUNT_1','101','qa-class','qa-slot','host1','LINKED','MATCHED'),('ZOOM_ACCOUNT_2','101','qa-class','qa-sibling-slot','host2','LINKED','MATCHED');
 INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('pm1','qa-slot','ZOOM','ZOOM_ACCOUNT_1','101','ACTIVE'),('pm2','qa-sibling-slot','ZOOM','ZOOM_ACCOUNT_2','101','ACTIVE');`);
 if(origin==='imported')h.sqlite.exec("INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata)VALUES('import','ZOOM_CLASS_IMPORT','CLASS','qa-class','{}')");
 const tables=['zoom_class_mappings','class_slot_provider_mappings','class_weekly_slots','attendance_sessions','attendance_records'];
 const before=tables.map(table=>h.sqlite.prepare(`SELECT * FROM ${table}`).all());
 const fail=()=>assert.fail('Zoom must remain untouched, even if its credentials or mapping are unavailable');
 const run=compile(`async function run(user,body){${action(operation)}}`,{...h.deps,resetZoomToWeeklySchedule:async()=>({ok:true}),resumeZoomAfterReset:async()=>({ok:true}),removeZoomClassMeeting:fail,removeFutureZoomClassBookings:fail,archiveRestoredZoomClassOccurrences:fail,removeZoomBookingMeeting:fail,malaysiaNow:()=>({date:'2026-10-09'}),deleteOwnedFutureGoogleEvent:fail},'return run;');
 assert.equal((await run(h.admin,{classId:'qa-class'})).status,200);
 assert.deepEqual(tables.map(table=>h.sqlite.prepare(`SELECT * FROM ${table}`).all()),before);
 if(operation==='remove_class')assert.equal((await run(h.admin,{classId:'qa-class'})).status,200);
 else assert.equal(JSON.parse(h.sqlite.prepare('SELECT snapshot_json FROM recovery_snapshots').get().snapshot_json).zoomMappings.length,2);
});

test('Archive remains local with malformed/missing Zoom identity and enforces permissions',async t=>{
 const h=fixture(t),run=compile(`async function run(user,body){${action('remove_class')}}`,{...h.deps,malaysiaNow:()=>({date:'2026-10-09'})},'return run;');
 await assert.rejects(run(h.teacher('outsider'),{classId:'qa-class'}),e=>e.status===403);
 assert.equal((await run(h.admin,{classId:'qa-class'})).status,200);
});

test('lost local Archive commit response resolves from Class status without repeating the mutation',async t=>{
 const h=fixture(t),prepare=h.db.prepare;let lost=true;
 h.db.prepare=sql=>{const statement=prepare(sql);if(sql.startsWith("UPDATE classes SET status='ARCHIVED'")){const run=statement.run;statement.run=async()=>{const result=await run();if(lost){lost=false;throw new Error('synthetic lost commit response');}return result;};}return statement;};
 const deps={...h.deps,malaysiaNow:()=>({date:'2026-10-09'})};
 const handlers=Object.fromEntries(['remove_class','class_lifecycle_status'].map(name=>[name,compile(`async function run(user,body){${action(name)}}`,deps,'return run;')]));
 const calls=[];const request=async(_,options)=>{const body=JSON.parse(options.body);calls.push(body.action);const response=await handlers[body.action](h.admin,body),data=await response.json();if(response.status>=400)throw Object.assign(new Error(data.error),{status:response.status,data});return data;};
 const result=await resolveClassLifecycle(request,{action:'remove_class',classId:'qa-class'},{accountId:'admin'});
 assert.equal(result.removed,true);assert.deepEqual(calls,['remove_class','class_lifecycle_status']);assert.equal(h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status,'ARCHIVED');
});
