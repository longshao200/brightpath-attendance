import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {compile} from './support/route-runtime.mjs';
const strip=s=>s.replace(/^import[\s\S]*?;\n/gm,'').replace(/^export /gm,'');
const sync=strip(await readFile(new URL('../lib/zoom-class-sync.ts',import.meta.url),'utf8'));
const adapter=strip(await readFile(new URL('../lib/postgres-d1-adapter.ts',import.meta.url),'utf8'));
const {translateSqlForPostgres,normalizePostgresRow}=compile(adapter,{types:{setTypeParser(){}}},'return {translateSqlForPostgres,normalizePostgresRow};');
async function fixture(t){
 const pg=new PGlite();t.after(()=>pg.close());await pg.exec(`CREATE SCHEMA brightpath;SET search_path TO brightpath,public;
 CREATE TABLE classes(id text PRIMARY KEY,name text,subject text,teacher_id text,status text,platform_type text,start_date date,start_time text,end_time text,weekly_day integer,updated_at timestamptz);
 CREATE TABLE class_weekly_slots(id text PRIMARY KEY,class_id text,status text,platform_type text,start_date date,start_time text,end_time text,weekday integer,end_date date);
 CREATE TABLE class_slot_provider_mappings(id text PRIMARY KEY,slot_id text,provider text,provider_account_key text,external_resource_id text,status text,updated_at timestamptz);
 CREATE TABLE zoom_class_mappings(provider_account_key text,zoom_meeting_id text,class_id text,class_slot_id text,zoom_host_id text,zoom_topic_snapshot text,disposition text,reconciliation_state text,acted_by_account_id text,updated_at timestamptz,PRIMARY KEY(provider_account_key,zoom_meeting_id));
 CREATE UNIQUE INDEX linked_slot ON zoom_class_mappings(class_slot_id) WHERE disposition='LINKED';
 CREATE TABLE audit_logs(id text PRIMARY KEY,account_id text,action text NOT NULL,entity_type text,entity_id text,metadata text);
 INSERT INTO classes VALUES('synthetic-class','Synthetic Class','Synthetic Subject','synthetic-teacher','ARCHIVED','ZOOM','2026-10-04','10:00','11:00',0,NULL);
 INSERT INTO class_weekly_slots VALUES('slot-1','synthetic-class','ACTIVE','ZOOM','2026-10-04','10:00','11:00',0),('slot-2','synthetic-class','ACTIVE','ZOOM','2026-10-04','12:00','13:00',0);
 INSERT INTO class_slot_provider_mappings VALUES('pm1','slot-1','ZOOM','ZOOM_ACCOUNT_1','101','ACTIVE',NULL),('pm2','slot-2','ZOOM','ZOOM_ACCOUNT_2','102','ACTIVE',NULL);
 INSERT INTO zoom_class_mappings VALUES('ZOOM_ACCOUNT_1','101','synthetic-class','slot-1','host-1','Original','LINKED','MATCHED',NULL,NULL),('ZOOM_ACCOUNT_2','102','synthetic-class','slot-2','host-2','Original','LINKED','MATCHED',NULL,NULL);`);
 const cycle={generation:'synthetic-cycle',phase:'ARCHIVED',metadata:JSON.stringify({generation:'synthetic-cycle',phase:'ARCHIVED'})};await pg.query("INSERT INTO audit_logs VALUES('zoom-class-cycle:synthetic-class','synthetic-admin','ZOOM_CLASS_RESTORE_CYCLE','CLASS','synthetic-class',$1)",[cycle.metadata]);
 const db={prepare(sql){let values=[];const execute=async()=>{const r=await pg.query(translateSqlForPostgres(sql),values);return{results:r.rows.map(normalizePostgresRow),meta:{changes:r.affectedRows??0}};};return{bind(...v){values=v;return this;},run:execute,all:execute,first:async()=>(await execute()).results[0]??null};},async batch(statements){await pg.exec("BEGIN;SET LOCAL search_path TO brightpath,public;");try{const r=[];for(const statement of statements)r.push(await statement.run());await pg.exec('COMMIT');return r;}catch(e){await pg.exec('ROLLBACK');throw e;}}};
 const service=compile(sync,{getDb:()=>db},'return commitZoomClassRestore;');
 const classRow=await db.prepare('SELECT * FROM classes').first();
 const items=[1,2].map(n=>({rule:{class_slot_id:`slot-${n}`,weekly_day:0,start_date:'2026-10-04',start_time:n===1?'10:00':'12:00',end_time:n===1?'11:00':'13:00'},existing:{class_slot_id:`slot-${n}`,provider_account_key:`ZOOM_ACCOUNT_${n}`,zoom_meeting_id:String(100+n),zoom_host_id:`host-${n}`},identity:{providerAccountKey:`ZOOM_ACCOUNT_${n}`,zoomMeetingId:String(1000+n),zoomHostId:`host-${n}`,joinUrl:`https://zoom.us/j/${1000+n}`},topic:'Synthetic Class · Synthetic Subject'}));
 return{pg,db,commit:()=>service('synthetic-class','synthetic-admin',{classRow,cycle,items}),state:async()=>({classes:(await pg.query('SELECT * FROM classes')).rows,mappings:(await pg.query('SELECT * FROM zoom_class_mappings ORDER BY provider_account_key,zoom_meeting_id')).rows,slots:(await pg.query('SELECT * FROM class_slot_provider_mappings ORDER BY id')).rows,audit:(await pg.query('SELECT * FROM audit_logs ORDER BY id')).rows})};
}
test('PostgreSQL translated SQL publishes every slot, cycle and Class atomically',async t=>{
 const h=await fixture(t);await h.commit();const s=await h.state();assert.equal(s.classes[0].status,'ACTIVE');assert.deepEqual(s.slots.map(row=>row.external_resource_id),['1001','1002']);assert.equal(s.mappings.filter(row=>row.disposition==='LINKED').length,2);assert.equal(s.mappings.filter(row=>row.disposition==='IGNORED').length,2);assert.equal(JSON.parse(s.audit.find(row=>row.action==='ZOOM_CLASS_RESTORE_CYCLE').metadata).phase,'RESTORED');
});
test('PostgreSQL final-save failure rolls back all slot mappings and Class; retry reuses prepared identities',async t=>{
 const h=await fixture(t),before=await h.state();await h.pg.exec("CREATE FUNCTION synthetic_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='ACTIVE' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END; $$; CREATE TRIGGER fail_publication BEFORE UPDATE OF status ON classes FOR EACH ROW EXECUTE FUNCTION synthetic_fail();");
 await assert.rejects(h.commit(),/synthetic failure/);assert.deepEqual(await h.state(),before);await h.pg.exec('DROP TRIGGER fail_publication ON classes');await h.commit();assert.deepEqual((await h.state()).slots.map(row=>row.external_resource_id),['1001','1002']);
});
test('PostgreSQL NOT NULL guard rejects changed slot mapping before any publication',async t=>{
 const h=await fixture(t);await h.pg.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1' WHERE slot_id='slot-2'");const before=await h.state();await assert.rejects(h.commit(),/not-null/);assert.deepEqual(await h.state(),before);
});
