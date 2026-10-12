import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFile,readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrationPlan, runMigrationPlan } from '../scripts/migrate-postgres-staging.mjs';
const read=path=>readFile(new URL(`../${path}`,import.meta.url),'utf8');
const sqliteFiles=(await readdir(new URL('../drizzle/',import.meta.url))).filter(name=>name.endsWith('.sql')).sort();
test('SQLite additive migration preserves legacy event identity and accepts multiple recipient/calendar mappings',async()=>{
 const db=new DatabaseSync(':memory:');try{
  for(const name of sqliteFiles.filter(name=>name!=='0015_calendar_recipients.sql'))db.exec(await read(`drizzle/${name}`));
  db.exec(`INSERT INTO teachers(id,english_name,email)VALUES('alice','Alice','a@fake.test'),('bob','Bob','b@fake.test');
  INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,location)VALUES('class','Class','Math','alice',0,'2026-10-11','10:00','11:00','Room');
  INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time)VALUES('lesson','class','alice','REGULAR','2026-10-11','10:00','11:00');
  INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id,sync_status)VALUES('old','lesson','alice','a-calendar','unchanged-event','SYNCED');`);
  const before=db.prepare('SELECT * FROM lesson_calendar_links').get();db.exec(await read('drizzle/0015_calendar_recipients.sql'));assert.deepEqual(db.prepare("SELECT * FROM lesson_calendar_links WHERE id='old'").get(),before);
  db.exec("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id)VALUES('bob','lesson','bob','b-calendar'),('alice-other','lesson','alice','another-calendar')");
  assert.throws(()=>db.exec("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id)VALUES('duplicate','lesson','bob','b-calendar')"),/UNIQUE/);assert.equal(db.prepare('SELECT COUNT(*) n FROM lesson_calendar_links').get().n,3);
  db.exec("INSERT INTO lesson_calendar_policy_transitions(lesson_instance_id,policy_version)VALUES('lesson',1)");assert.equal(db.prepare('SELECT policy_version FROM lesson_calendar_policy_transitions').get().policy_version,1);
 }finally{db.close();}
});
test('embedded PostgreSQL reconstructs the documented legacy baseline and executes journal migrations and validates recipient uniqueness/defaults without a live database',async()=>{
 const db=new PGlite();try{
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  const plan=(await loadMigrationPlan()).filter(migration=>migration.tag<='0019_calendar_recipients');assert.equal(plan.at(-1).tag,'0019_calendar_recipients');
  // Legacy-untracked artifacts represent already-baselined staging prerequisites.
  // Replay only in this empty in-memory fixture; never use this as a staging runner.
  const files=(await readdir(new URL('../drizzle-postgres/',import.meta.url))).filter(name=>name.endsWith('.sql')).sort();
  for(const name of files.filter(name=>name<'0019_calendar_recipients.sql'))await db.exec(await read(`drizzle-postgres/${name}`));
  await db.exec(`INSERT INTO brightpath.teachers(id,english_name,email,status)VALUES('alice','Alice','a@fake.test','ACTIVE'),('bob','Bob','b@fake.test','ACTIVE');
    INSERT INTO brightpath.classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,location)VALUES('class','Class','Math','alice',0,'2026-10-11','10:00','11:00','Room');
    INSERT INTO brightpath.lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time)VALUES('lesson','class','alice','REGULAR','2026-10-11','10:00','11:00');
    INSERT INTO brightpath.lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id,sync_status)VALUES('old','lesson','alice','a-calendar','unchanged-event','SYNCED');`);
  const before=(await db.query('SELECT * FROM brightpath.lesson_calendar_links')).rows;
  await db.exec('CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations(id SERIAL PRIMARY KEY,hash TEXT NOT NULL,created_at BIGINT)');
  for(const migration of plan.slice(0,-1))await db.query('INSERT INTO drizzle.__drizzle_migrations(hash,created_at)VALUES($1,$2)',[migration.hash,migration.createdAt]);
  const runner=await runMigrationPlan(db,plan,{log(){}});assert.equal(runner.applied,1);assert.equal(runner.remaining,0);
  assert.equal((await runMigrationPlan(db,plan,{log(){}})).applied,0);
  assert.deepEqual((await db.query('SELECT * FROM brightpath.lesson_calendar_links')).rows,before);
  await db.exec("INSERT INTO brightpath.lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id)VALUES('bob','lesson','bob','b-calendar'),('alice-other','lesson','alice','another-calendar')");
  await assert.rejects(db.exec("INSERT INTO brightpath.lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id)VALUES('duplicate','lesson','bob','b-calendar')"),/duplicate key/);
  const columns=await db.query("SELECT column_name,column_default FROM information_schema.columns WHERE table_schema='brightpath' AND table_name='zoom_booking_requests' AND column_name='calendar_sync_enabled'");assert.equal(columns.rows.length,1);assert.equal(columns.rows[0].column_default,'0');
  const indexes=await db.query("SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='brightpath' AND tablename='lesson_calendar_links'");assert.ok(indexes.rows.some(row=>row.indexname==='lesson_calendar_links_recipient_unique' && /lesson_instance_id, provider, teacher_id, google_calendar_id/.test(row.indexdef)));assert.ok(!indexes.rows.some(row=>row.indexname==='lesson_calendar_links_lesson_provider_unique'));
  assert.equal((await db.query("SELECT COUNT(*) n FROM brightpath.lesson_calendar_policy_transitions")).rows[0].n,0);
 }finally{await db.close();}
});
