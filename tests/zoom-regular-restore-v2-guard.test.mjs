import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRestoreFixture} from './support/zoom-restore-runtime.mjs';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {compile} from './support/route-runtime.mjs';
const adapterSource=(await readFile(new URL('../lib/postgres-d1-adapter.ts',import.meta.url),'utf8')).replace(/^import[\s\S]*?;\n/gm,'').replace(/^export /gm,'');
const {translateSqlForPostgres,normalizePostgresRow}=compile(adapterSource,{types:{setTypeParser(){}}},'return {translateSqlForPostgres,normalizePostgresRow};');

const posts=h=>h.calls.filter(call=>call.method==='CREATE');
const target=h=>h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='synthetic-regular'").get();
const receipt=h=>JSON.parse(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE id='zoom-restored-provider:synthetic-regular'").get().metadata);

async function v2Fixture(t,{source='imported',account='ZOOM_ACCOUNT_1',nullStart=true,seconds=true}={}){
 const h=zoomRestoreFixture(t);
 h.bob=h.teacher('bob');
 h.users={ZOOM_ACCOUNT_1:[{id:'synthetic-host',type:2}],ZOOM_ACCOUNT_2:[{id:'sibling-host',type:2},{id:'synthetic-host',type:2}]};
 // Two active Zoom slots, different saved teachers, accounts and hosts. Class
 // legacy timing deliberately differs: only a NULL slot date may fall back.
 h.sqlite.exec(`UPDATE classes SET start_time='08:00',end_time='09:00' WHERE id='qa-class';
 UPDATE class_weekly_slots SET assignment_mode='FIXED' WHERE id='qa-slot';
 INSERT INTO class_slot_teachers(slot_id,teacher_id)VALUES('qa-slot','bob'),('qa-sibling-slot','alice');
 UPDATE classes SET calendar_sync_enabled=1 WHERE id='qa-class';
 UPDATE lesson_instances SET teacher_id='bob',calendar_sync_enabled=1 WHERE id='synthetic-regular';
 UPDATE class_weekly_slots SET status='ACTIVE',platform_type='ZOOM',weekday=0,start_time='12:00',end_time='13:00' WHERE id='qa-sibling-slot';
 INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('qa-sibling-zoom','qa-sibling-slot','ZOOM','ZOOM_ACCOUNT_2','102','ACTIVE');
 INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition,reconciliation_state)VALUES('ZOOM_ACCOUNT_2','102','qa-class','qa-sibling-slot','sibling-host','LINKED','MATCHED');`);
 const series=h.meetings.get(h.resource('ZOOM_ACCOUNT_1',101));
 h.meetings.set(h.resource('ZOOM_ACCOUNT_2',102),{...structuredClone(series),id:102,host_id:'sibling-host',join_url:'https://zoom.us/j/102'});
 if(source==='created'){
  h.sqlite.exec("DELETE FROM zoom_class_mappings;UPDATE class_slot_provider_mappings SET external_resource_id=NULL");
  assert.equal((await h.sync.reconcileZoomClassSlots('qa-class','admin')).status,'MATCHED');
 }
 const old=h.sqlite.prepare("SELECT * FROM zoom_class_mappings WHERE class_slot_id='qa-slot'").get();
 if(account!==old.provider_account_key){
  h.meetings.set(h.resource(account,old.zoom_meeting_id),h.meetings.get(h.resource(old.provider_account_key,old.zoom_meeting_id)));
  h.sqlite.prepare("UPDATE zoom_class_mappings SET provider_account_key=? WHERE class_slot_id='qa-slot'").run(account);
  h.sqlite.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=? WHERE slot_id='qa-slot'").run(account);
 }
 if(nullStart)h.sqlite.exec("UPDATE class_weekly_slots SET start_date=NULL WHERE id='qa-slot'");
 if(seconds)h.sqlite.exec("UPDATE lesson_instances SET start_time=time(start_time),end_time=time(end_time) WHERE id='synthetic-regular'");
 h.calls.length=0;
 return h;
}

for(const source of ['created','imported'])for(const entry of ['restore','cancel-replacement'])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])for(const variant of ['date fallback','SQLite time','both'])
test(`${source} / ${entry} / ${account} / ${variant}: exact V2 Regular gets one verified fresh meeting`,async t=>{
 const h=await v2Fixture(t,{source,account,nullStart:variant!=='SQLite time',seconds:variant!=='date fallback'});
 const before={classes:h.sqlite.prepare('SELECT * FROM classes').all(),slots:h.sqlite.prepare('SELECT * FROM class_weekly_slots').all(),mappings:h.sqlite.prepare('SELECT * FROM zoom_class_mappings').all(),slotMappings:h.sqlite.prepare('SELECT * FROM class_slot_provider_mappings').all(),history:h.sqlite.prepare('SELECT * FROM attendance_records').all(),siblings:h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id!='synthetic-regular'").all()};
 if(entry==='restore')assert.equal((await h.cancel()).status,200);else h.replacement();
 const providerSiblings=[...h.meetings].map(([key,value])=>[key,structuredClone(value)]).filter(([key])=>entry==='restore'||key!==h.resource('ZOOM_ACCOUNT_2',202));
 const sessions=h.sqlite.prepare('SELECT * FROM attendance_sessions').all();
 h.calls.length=0;
 const result=entry==='restore'?await h.restore('synthetic-regular',h.bob):await h.cancel('synthetic-replacement',h.bob);
 assert.equal(result.status,200,JSON.stringify(result.body));
 if(entry==='cancel-replacement'){assert.equal(result.body.cancellationStatus,'CANCELLED');assert.equal(result.body.originalRestoreStatus,'RESTORED',JSON.stringify(result.body));assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='synthetic-replacement'").get().status,'CANCELLED');}
 assert.equal(target(h).status,'ACTIVE');assert.equal(target(h).teacher_id,'bob');assert.equal(target(h).class_slot_id,'qa-slot');
 const identity=result.body.reactivatedOccurrence,old=before.mappings.find(row=>row.class_slot_id==='qa-slot');
 assert.equal(identity.provider_account_key,account);assert.equal(identity.zoom_host_id,old.zoom_host_id);assert.notEqual(identity.zoom_meeting_id,old.zoom_meeting_id);assert.equal(identity.zoom_duration,60);assert.equal(identity.zoom_start_time,'2026-10-18T02:00:00.000Z');assert.equal(identity.zoom_timezone,'Asia/Kuala_Lumpur');assert.equal(posts(h).length,1);assert.equal(posts(h)[0].account,account);assert.equal(receipt(h).phase,'VERIFIED');
 for(const [key,table]of [['classes','classes'],['slots','class_weekly_slots'],['mappings','zoom_class_mappings'],['slotMappings','class_slot_provider_mappings'],['history','attendance_records']])assert.deepEqual(h.sqlite.prepare(`SELECT * FROM ${table}`).all(),before[key]);
 assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_sessions').all(),sessions);
 for(const [key,value]of providerSiblings)assert.deepEqual(h.meetings.get(key),value);
 assert.ok(h.calendarSyncCalls.some(call=>call.action==='restore_lesson'&&call.ids.length===1&&call.ids[0]==='synthetic-regular'));
 assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id NOT IN ('synthetic-regular','synthetic-replacement')").all(),before.siblings);
 const operation=receipt(h).operationId;
 const retry=entry==='restore'?await h.restore('synthetic-regular',h.bob):await h.cancel('synthetic-replacement',h.bob);
 assert.equal(retry.status,200);assert.equal(receipt(h).operationId,operation);assert.equal(posts(h).length,1,'retry must verify the same provider identity');
});

// Mutate between the initial snapshot and a repeated guard, before external POST
// or after GET verification. No guard is stubbed or bypassed.
const changes=[
 ['Class status',"UPDATE classes SET status='ARCHIVED' WHERE id='qa-class'"],
 ['occurrence status',"UPDATE lesson_instances SET status='COMPLETED' WHERE id='synthetic-regular'"],
 ['occurrence date',"UPDATE lesson_instances SET lesson_date='2026-10-25' WHERE id='synthetic-regular'"],
 ['occurrence start',"UPDATE lesson_instances SET start_time='10:01:00' WHERE id='synthetic-regular'"],
 ['occurrence end',"UPDATE lesson_instances SET end_time='11:01:00' WHERE id='synthetic-regular'"],
 ['occurrence teacher',"UPDATE lesson_instances SET teacher_id='alice' WHERE id='synthetic-regular'"],
 ['occurrence slot',"UPDATE lesson_instances SET class_slot_id='qa-sibling-slot' WHERE id='synthetic-regular'"],
 ['occurrence type',"UPDATE lesson_instances SET type='EXTRA' WHERE id='synthetic-regular'"],
 ['occurrence linkage',"UPDATE lesson_instances SET replaces_lesson_id='qa-sibling' WHERE id='synthetic-regular'"],
 ['protected Attendance',"INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status)VALUES('target-session','synthetic-regular','qa-class','bob','OPEN')"],
 ['competing Replacement',"INSERT INTO lesson_instances(id,class_id,type,status,replaces_lesson_id)VALUES('competing','qa-class','REPLACEMENT','ACTIVE','synthetic-regular')"],
 ['inactive slot',"UPDATE class_weekly_slots SET status='ARCHIVED' WHERE id='qa-slot'"],
 ['slot platform',"UPDATE class_weekly_slots SET platform_type='OTHER' WHERE id='qa-slot'"],
 ['inherited date',"UPDATE classes SET start_date='2026-10-19' WHERE id='qa-class'"],
 ['slot weekday',"UPDATE class_weekly_slots SET weekday=1 WHERE id='qa-slot'"],
 ['slot start',"UPDATE class_weekly_slots SET start_time='10:00:01' WHERE id='qa-slot'"],
 ['slot end',"UPDATE class_weekly_slots SET end_time='11:00:01' WHERE id='qa-slot'"],
 ['mapping account',"UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_2' WHERE slot_id='qa-slot'"],
 ['mapping meeting',"UPDATE zoom_class_mappings SET zoom_meeting_id='103' WHERE class_slot_id='qa-slot';UPDATE class_slot_provider_mappings SET external_resource_id='103' WHERE slot_id='qa-slot'"],
 ['mapping host',"UPDATE zoom_class_mappings SET zoom_host_id='sibling-host' WHERE class_slot_id='qa-slot'"],
 ['mapping status',"UPDATE class_slot_provider_mappings SET status='FAILED' WHERE slot_id='qa-slot'"],
];
for(const phase of ['TOKEN','GET'])for(const [name,sql]of changes)test(`repeated guard rejects changed ${name} at ${phase}; no duplicate or success`,async t=>{
 const h=await v2Fixture(t);await h.cancel();h.calls.length=0;let changed=false;
 h.fail=call=>{if(!changed&&call.method===phase){changed=true;h.sqlite.exec(sql);}return null;};
 const result=await h.restore();assert.notEqual(result.status,200,JSON.stringify(result.body));assert.equal(posts(h).length,phase==='TOKEN'?0:1);assert.notEqual(target(h).status,'ACTIVE');
 if(phase==='GET'){assert.equal(receipt(h).phase,'CREATED');const count=posts(h).length;await h.restore();assert.equal(posts(h).length,count,'a new authorized snapshot may reconcile, but never re-POST');}
});

for(const sql of ["UPDATE lesson_instances SET status='ACTIVE' WHERE id='synthetic-replacement'","UPDATE lesson_instances SET replaces_lesson_id='qa-sibling' WHERE id='synthetic-replacement'","INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status)VALUES('replacement-session','synthetic-replacement','qa-class','alice','CLOSED')"])
test(`cancelled Replacement guard retains exact status/linkage/Attendance: ${sql}`,async t=>{
 const h=await v2Fixture(t);h.replacement();h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='synthetic-replacement'");h.sqlite.exec(sql);h.calls.length=0;
 const row=target(h),result=await h.sync.restoreZoomClassOccurrence('qa-class',row.lesson_date,row.start_time,'qa-slot',row.end_time,row.id,'admin',{replacementId:'synthetic-replacement',operationId:'exact-cancellation'});
 assert.equal(result.status,'FAILED');assert.equal(posts(h).length,0);assert.equal(target(h).status,'REPLACED');
});

for(const entry of ['restore','cancel-replacement'])test(`${entry}: unavailable original host refuses creation rather than choosing a different host`,async t=>{
 const h=await v2Fixture(t);if(entry==='restore')await h.cancel();else h.replacement();h.calls.length=0;h.users.ZOOM_ACCOUNT_1=[{id:'other-host',type:2}];
 const result=entry==='restore'?await h.restore():await h.cancel('synthetic-replacement');
 assert.equal(posts(h).length,0);assert.notEqual(target(h).status,'ACTIVE');if(entry==='restore')assert.notEqual(result.status,200);else assert.notEqual(result.body.originalRestoreStatus,'RESTORED');
});

for(const source of ['created','imported'])for(const entry of ['restore','cancel-replacement'])test(`PostgreSQL ${source} / ${entry}: NULL slot date and SQLite-style second precision publish the verified original`,async t=>{
 const account=source==='created'?'ZOOM_ACCOUNT_1':'ZOOM_ACCOUNT_2',h=await v2Fixture(t,{source,account});
 if(entry==='cancel-replacement')h.replacement();
 const pg=new PGlite();t.after(()=>pg.close());
 // Copy the multi-teacher fixture into PostgreSQL, using native date columns
 // and the production SQL translator/row normalizer, rather than a SQL mock.
 for(const table of h.sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='table'").all()){
  await pg.exec(table.sql.replace(/\b(start_date|lesson_date|original_occurrence_date) TEXT/g,'$1 DATE'));
  for(const row of h.sqlite.prepare(`SELECT * FROM ${table.name}`).all()){
   const keys=Object.keys(row);await pg.query(`INSERT INTO ${table.name}(${keys.join(',')})VALUES(${keys.map((_,i)=>`$${i+1}`).join(',')})`,Object.values(row));
  }
 }
 for(const index of h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").all())await pg.exec(index.sql);
 h.db.prepare=sql=>{let values=[];const run=async()=>{const result=await pg.query(translateSqlForPostgres(sql),values);return{results:result.rows.map(normalizePostgresRow),meta:{changes:result.affectedRows??0}};};return{bind(...v){values=v;return this;},all:run,run,first:async()=>(await run()).results[0]??null};};
 h.db.batch=async statements=>{await pg.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());await pg.exec('COMMIT');return results;}catch(error){await pg.exec('ROLLBACK');throw error;}};
 const history=(await pg.query('SELECT * FROM attendance_records ORDER BY id')).rows,siblings=(await pg.query("SELECT * FROM lesson_instances WHERE id NOT IN ('synthetic-regular','synthetic-replacement') ORDER BY id")).rows;
 if(entry==='restore')assert.equal((await h.cancel()).status,200);h.calls.length=0;
 const result=entry==='restore'?await h.restore('synthetic-regular',h.bob):await h.cancel('synthetic-replacement',h.bob);
 assert.equal(result.status,200,JSON.stringify(result.body));if(entry==='cancel-replacement')assert.equal(result.body.originalRestoreStatus,'RESTORED',JSON.stringify(result.body));
 assert.equal(result.body.reactivatedOccurrence.provider_account_key,account);assert.equal(result.body.reactivatedOccurrence.zoom_host_id,'synthetic-host');assert.equal((await pg.query("SELECT status FROM lesson_instances WHERE id='synthetic-regular'")).rows[0].status,'ACTIVE');assert.equal(posts(h).length,1);
 assert.deepEqual((await pg.query('SELECT * FROM attendance_records ORDER BY id')).rows,history);assert.deepEqual((await pg.query("SELECT * FROM lesson_instances WHERE id NOT IN ('synthetic-regular','synthetic-replacement') ORDER BY id")).rows,siblings);
 const retry=entry==='restore'?await h.restore('synthetic-regular',h.bob):await h.cancel('synthetic-replacement',h.bob);assert.equal(retry.status,200);assert.equal(posts(h).length,1);
});

for(const entry of ['restore','cancel-replacement'])test(`multi-slot ${entry}: lost POST retry reconciles one receipt; next cancellation creates a new generation`,async t=>{
 const h=await v2Fixture(t,{account:'ZOOM_ACCOUNT_2'});if(entry==='restore')await h.cancel();else h.replacement();h.calls.length=0;h.loseCreate=true;
 const run=()=>entry==='restore'?h.restore():h.cancel('synthetic-replacement');
 const failed=await run();if(entry==='restore')assert.equal(failed.status,502);else{assert.equal(failed.body.cancellationStatus,'CANCELLED');assert.equal(failed.body.originalRestoreStatus,'UNCONFIRMED');}
 assert.notEqual(target(h).status,'ACTIVE');assert.equal(receipt(h).phase,'CREATING');const operation=receipt(h).operationId;
 const recovered=await run();assert.equal(recovered.status,200);assert.equal(target(h).status,'ACTIVE');assert.equal(receipt(h).operationId,operation);assert.equal(posts(h).length,1);
 const first=receipt(h).meetingId;assert.equal((await h.cancel()).status,200);assert.equal(receipt(h).phase,'CANCELLED');
 const next=await h.restore();assert.equal(next.status,200);assert.notEqual(receipt(h).meetingId,first);assert.notEqual(receipt(h).operationId,operation);assert.equal(posts(h).length,2);assert.equal(receipt(h).supersededMeetingId,first);
});

test('a changed saved host rejects a created receipt without another POST or false success',async t=>{
 const h=await v2Fixture(t);await h.cancel();h.loseCreate=true;await h.restore();assert.equal(receipt(h).phase,'CREATING');
 h.sqlite.exec("UPDATE zoom_class_mappings SET zoom_host_id='other-host' WHERE class_slot_id='qa-slot'");h.users.ZOOM_ACCOUNT_1.push({id:'other-host',type:2});
 const result=await h.restore();assert.equal(result.status,409);assert.equal(posts(h).length,1);assert.equal(target(h).status,'CANCELLED');assert.equal(receipt(h).phase,'CREATING');
});

for(const mutation of ["UPDATE class_weekly_slots SET start_date='2026-10-19' WHERE id='qa-slot'","UPDATE class_weekly_slots SET start_time='10:00:01' WHERE id='qa-slot'"])
test(`V2 restore retains exact schedule protection: ${mutation}`,async t=>{
 const h=await v2Fixture(t);await h.cancel();h.sqlite.exec(mutation);h.calls.length=0;
 const row=target(h),result=await h.sync.restoreZoomClassOccurrence('qa-class',row.lesson_date,row.start_time,'qa-slot',row.end_time,row.id,'admin');
 assert.equal(result.status,'FAILED');assert.equal(posts(h).length,0);assert.equal(target(h).status,'CANCELLED');
});
