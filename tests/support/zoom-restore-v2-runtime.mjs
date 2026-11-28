import {zoomRestoreFixture} from './zoom-restore-runtime.mjs';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {compile} from './route-runtime.mjs';
const adapterSource=(await readFile(new URL('../../lib/postgres-d1-adapter.ts',import.meta.url),'utf8')).replace(/^import[\s\S]*?;\n/gm,'').replace(/^export /gm,'');
const {translateSqlForPostgres,normalizePostgresRow}=compile(adapterSource,{types:{setTypeParser(){}}},'return {translateSqlForPostgres,normalizePostgresRow};');
export async function v2Fixture(t,{source='imported',account='ZOOM_ACCOUNT_1',nullStart=true,seconds=true}={}){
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
  // Legacy per-slot provenance: these mixed-account, mixed-time slots predate the
  // one-Meeting-ID-per-Class rule, so each meeting is created on its own (one
  // active Zoom slot at a time) exactly as the earlier per-slot flow did.
  h.sqlite.exec("UPDATE class_weekly_slots SET platform_type='MEET' WHERE id='qa-sibling-slot'");
  assert.equal((await h.sync.reconcileZoomClassSlots('qa-class','admin')).status,'MATCHED');
  h.sqlite.exec("UPDATE class_weekly_slots SET platform_type=CASE id WHEN 'qa-slot' THEN 'MEET' ELSE 'ZOOM' END WHERE id IN ('qa-slot','qa-sibling-slot');UPDATE zoom_class_mappings SET disposition='UNLINKED' WHERE class_slot_id='qa-slot'");
  assert.equal((await h.sync.reconcileZoomClassSlots('qa-class','admin')).status,'MATCHED');
  h.sqlite.exec("UPDATE class_weekly_slots SET platform_type='ZOOM' WHERE id='qa-slot';UPDATE zoom_class_mappings SET disposition='LINKED' WHERE class_slot_id='qa-slot'");
  assert.equal((await h.sync.reconcileZoomClassSlots('qa-class','admin',[])).status,'MATCHED');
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

export async function attachNativePostgres(t,h){
 const pg=new PGlite();t.after(()=>pg.close());
 for(const table of h.sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='table'").all()){
  await pg.exec(table.sql.replace(/\b(start_date|end_date|lesson_date|original_occurrence_date) TEXT/g,'$1 DATE').replace(/\b(start_time|end_time) TEXT/g,'$1 TIME'));
  for(const row of h.sqlite.prepare(`SELECT * FROM ${table.name}`).all()){
   const keys=Object.keys(row);await pg.query(`INSERT INTO ${table.name}(${keys.join(',')})VALUES(${keys.map((_,i)=>`$${i+1}`).join(',')})`,Object.values(row));
  }
 }
 for(const index of h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").all())await pg.exec(index.sql);
 h.sqlFailures=[];h.sqlExecutions=[];
 h.db.prepare=sql=>{let values=[];const run=async()=>{
  const query=translateSqlForPostgres(sql);
  try{const result=await pg.query(query,values);h.sqlExecutions.push({sql,changes:result.affectedRows??0});return{results:result.rows.map(normalizePostgresRow),meta:{changes:result.affectedRows??0}};}
  catch(error){h.sqlFailures.push({sql,query,code:error.code,message:error.message});throw error;}
 };return{bind(...v){values=v;return this;},all:run,run,first:async()=>(await run()).results[0]??null};};
 h.db.batch=async statements=>{await pg.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());await pg.exec('COMMIT');return results;}catch(error){await pg.exec('ROLLBACK');throw error;}};
 h.pg=pg;h.read=async(sql,values=[])=>{const r=await pg.query(translateSqlForPostgres(sql),values);return r.rows.map(normalizePostgresRow);};
 h.exec=async(sql,values=[])=>pg.query(translateSqlForPostgres(sql),values);
 return h;
}
