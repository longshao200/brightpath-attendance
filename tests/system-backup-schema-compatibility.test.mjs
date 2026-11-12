import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import vm from 'node:vm';
import ts from 'typescript';
import {compile} from './support/route-runtime.mjs';

// An independent schema source: checked-in PostgreSQL DDL, never PROTECTED_TABLES.
// All DDL and backup/restore calls below target this disposable in-process engine.
async function fixture(t,post0032=false){
 const pg=new PGlite();t.after(()=>pg.close());
 await pg.exec('CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;');
 const prefix=readdirSync('drizzle-postgres').filter(f=>f.endsWith('.sql')&&Number(f.slice(0,4))<=31).sort();
 assert.equal(prefix.length,32);
 for(const file of prefix)await pg.exec(readFileSync(`drizzle-postgres/${file}`,'utf8'));
 await pg.exec('SET search_path TO brightpath,public');
 const upgrade=async()=>{
  await pg.exec(readFileSync('drizzle-postgres/0032_lesson_platform_override.sql','utf8'));
  const constraints=(await pg.query("SELECT convalidated FROM pg_constraint WHERE conname IN ('lesson_instances_platform_check','zoom_booking_requests_original_platform_check') AND connamespace='brightpath'::regnamespace")).rows;
  assert.equal(constraints.length,2);assert.ok(constraints.every(c=>c.convalidated));
 };
 if(post0032)await upgrade();
 await pg.exec(`INSERT INTO teachers(id,english_name,email,status)VALUES('teacher','Schema Teacher','schema@example.test','ACTIVE');
 INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role)VALUES('admin','Schema Admin','SCHEMA ADMIN','synthetic-hash','synthetic-salt','MAIN_ADMIN');
 INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type)VALUES('class','Schema Class','Math','teacher',1,'2026-10-19','18:00','19:00','GOOGLE_MEET');
 INSERT INTO students(id,english_full_name,normalized_english_name,created_by_account_id)VALUES('student','Schema Student','schema student','admin');
 INSERT INTO enrolments(id,class_id,student_id)VALUES('enrol','class','student');
 INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time)VALUES('inherit','class','teacher','REGULAR','2026-10-19','18:00','19:00'),('extra','class','teacher','EXTRA','2026-10-20','18:00','19:00');
 INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at,closed_at)VALUES('session','extra','class','teacher','synthetic-qr-hash','synthetic-qr-code','CLOSED','Preserve this note','2026-10-20T11:00:00Z','2026-10-20T11:00:00Z');
 INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES('mark','session','student','class','Schema Student','PRESENT','QR');`);
 let queue=Promise.resolve();
 class Client{
  async connect(){const previous=queue;queue=new Promise(r=>this.release=r);await previous;}
  async end(){this.release();}
  async query(sql,values){if(sql.includes(';')){const rows=await pg.exec(sql);return{rows:rows.at(-1)?.rows??[],rowCount:rows.at(-1)?.affectedRows??0};}const r=await pg.query(sql,values);return{rows:r.rows,rowCount:r.affectedRows??r.rows.length};}
 }
 const adapterSource=readFileSync('lib/postgres-d1-adapter.ts','utf8').replace(/^import[\s\S]*?from "[^"]+";\n/gm,'').replace(/^export /gm,'');
 const Adapter=compile(adapterSource,{Client,types:{setTypeParser(){}},timeDatabaseOperation:(_phase,fn)=>fn()},'return PostgresD1Database;');
 const db=new Adapter('synthetic-only');
 const context={exports:{},require:()=>({assertTestRestore(){throw Error('Test-environment restore boundary must not be bypassed');}}),Error,crypto,TextEncoder,Date,console:{error(){}}};
 vm.runInNewContext(ts.transpileModule(readFileSync('lib/system-recovery.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 const recovery=context.exports,objects=new Map();
 const bucket={put:async(k,v)=>{objects.set(k,v);return{etag:'synthetic'};},get:async k=>objects.has(k)?{text:async()=>objects.get(k)}:null};
 const options={environment:'staging',applicationVersion:'schema-regression'};
 const backup=()=>recovery.createSystemRecoveryPoint(db,bucket,options);
 return{pg,db,recovery,objects,bucket,options,backup,upgrade,prefix};
}

test('actual pre-0032 PostgreSQL schema reproduces undefined platform column after stale-job recovery, with no R2 publication',async t=>{
 const h=await fixture(t);
 assert.ok(h.prefix.at(-1).startsWith('0031_'));
 const columns=(await h.pg.query("SELECT column_name FROM information_schema.columns WHERE table_schema='brightpath' AND table_name='lesson_instances'")).rows.map(r=>r.column_name);
 assert.equal(columns.includes('platform_type'),false);assert.equal(columns.includes('platform_other_name'),false);
 const spec=h.recovery.PROTECTED_TABLES.find(s=>s.name==='lesson_instances');
 await assert.rejects(h.pg.query(`SELECT ${spec.columns.join(',')} FROM lesson_instances`),e=>e.code==='42703'&&/platform_type/.test(e.message));
 await h.pg.exec("INSERT INTO system_recovery_jobs(id,status,started_at)VALUES('abandoned','RUNNING','2026-10-23T06:00:04.031587Z')");
 const result=await h.backup();assert.equal(result.status,'FAILED');assert.match(result.reason,/platform_type.*does not exist/);
 assert.equal(h.objects.size,0);
 const jobs=(await h.pg.query('SELECT id,status FROM system_recovery_jobs')).rows;assert.equal(jobs.length,2);assert.ok(jobs.every(j=>j.status==='FAILED'));
 const points=(await h.pg.query('SELECT status,validation_status FROM system_recovery_points')).rows;assert.equal(points.length,1);assert.equal(points[0].status,'FAILED');assert.equal(points[0].validation_status,'FAIL');
});

test('isolated transition from actual pre-0032 to post-0032 recovers PostgreSQL snapshot without dropping protected fields',async t=>{
 const h=await fixture(t);assert.equal((await h.backup()).status,'FAILED');assert.equal(h.objects.size,0);
 await h.upgrade(); // Existing DDL only, on the disposable fixture; no live migration command.
 const result=await h.backup();assert.equal(result.status,'HEALTHY');assert.equal(h.objects.size,1);
 const object=await h.recovery.loadRecoveryObject(h.bucket,result.manifest.storageKey);
 assert.equal(object.payload.tables.lesson_instances.rows.length,2);
 assert.ok(object.payload.tables.lesson_instances.columns.includes('platform_type'));
 assert.ok(object.payload.tables.lesson_instances.columns.includes('platform_other_name'));
 assert.ok(object.payload.tables.lesson_instances.rows.every(r=>r.platform_type===null&&r.platform_other_name===null),'pre-existing lessons retain inheritance');
 assert.equal(object.payload.tables.classes.rows[0].platform_type,'GOOGLE_MEET');
 const point=await h.db.prepare('SELECT * FROM system_recovery_points WHERE id=?').bind(result.id).first();
 assert.equal(point.status,'HEALTHY');assert.equal(point.validation_status,'PASS');
});

for(const full of [false,true])test(`actual post-0032 PostgreSQL snapshot and ${full?'full':'selective'} restore retain explicit Platform override, inherited NULLs and Attendance`,async t=>{
 const h=await fixture(t,true);
 await h.pg.exec("UPDATE lesson_instances SET platform_type='OTHER',platform_other_name='Annex Room' WHERE id='extra'");
 const result=await h.backup();assert.equal(result.status,'HEALTHY');
 const object=await h.recovery.loadRecoveryObject(h.bucket,result.manifest.storageKey);
 assert.deepEqual(Array.from(object.payload.tables.lesson_instances.columns),Array.from(h.recovery.PROTECTED_TABLES.find(s=>s.name==='lesson_instances').columns));
 const extra=object.payload.tables.lesson_instances.rows.find(r=>r.id==='extra');assert.equal(extra.platform_type,'OTHER');assert.equal(extra.platform_other_name,'Annex Room');
 await h.pg.exec("UPDATE lesson_instances SET platform_type='ZOOM',platform_other_name=NULL;UPDATE attendance_sessions SET lesson_note='Changed later';UPDATE attendance_records SET status='ABSENT';INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,platform_type,platform_other_name)VALUES('newer','class','teacher','EXTRA','2026-10-21','18:00','19:00','OTHER','Newer Room')");
 const point=await h.db.prepare('SELECT * FROM system_recovery_points WHERE id=?').bind(result.id).first();
 const restored=await h.recovery.restoreSystemRecoveryPoint(h.db,h.bucket,point,'admin',Array.from(h.recovery.RECOVERY_DOMAINS),full?'RESTORE':null,full,h.options);
 assert.equal(restored.phase,'COMPLETED');assert.ok(restored.safetySnapshotId);
 const rows=(await h.pg.query('SELECT id,platform_type,platform_other_name FROM lesson_instances')).rows;
 assert.deepEqual(rows.find(r=>r.id==='extra'),{id:'extra',platform_type:'OTHER',platform_other_name:'Annex Room'});
 assert.deepEqual(rows.find(r=>r.id==='inherit'),{id:'inherit',platform_type:null,platform_other_name:null});
 if(full)assert.equal(rows.find(r=>r.id==='newer'),undefined,'full restore removes later rows after its safety snapshot');else assert.equal(rows.find(r=>r.id==='newer').platform_other_name,'Newer Room');
 assert.equal((await h.pg.query("SELECT lesson_note FROM attendance_sessions WHERE id='session'")).rows[0].lesson_note,'Preserve this note');
 assert.equal((await h.pg.query("SELECT status FROM attendance_records WHERE id='mark'")).rows[0].status,'PRESENT');
 assert.equal((await h.pg.query('SELECT result FROM system_recovery_audit')).rows[0].result,'PASS');
 assert.equal((await h.pg.query('SELECT count(*) AS n FROM system_recovery_points WHERE status=\'HEALTHY\'')).rows[0].n,2);
});
