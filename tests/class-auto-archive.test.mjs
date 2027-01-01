import { appRouteSource, homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile, readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {compile} from './support/route-runtime.mjs';
import {archiveExpiredClasses, processAutoArchiveEffects, retireAutoArchiveStatement} from '../lib/class-auto-archive.ts';
const read = p => readFile(new URL(`../${p}`,import.meta.url),'utf8');
const adapter = (await read('lib/postgres-d1-adapter.ts')).replace(/^import[\s\S]*?;\n/gm,'').replace(/^export /gm,'');
const {translateSqlForPostgres} = compile(adapter,{types:{setTypeParser(){}}},'return {translateSqlForPostgres};');
const migrations = await Promise.all((await readdir(new URL('../drizzle/',import.meta.url))).filter(p=>p.endsWith('.sql')).sort().map(p=>read(`drizzle/${p}`)));

async function fixture(t, postgres = false) {
  const engine = postgres ? new PGlite() : new DatabaseSync(':memory:');
  t.after(()=>engine.close());
  if (postgres) await engine.exec(`
    CREATE TABLE classes(id text PRIMARY KEY,name text,subject text,status text DEFAULT 'ACTIVE',start_date date DEFAULT '2026-01-01',updated_at timestamptz);
    CREATE TABLE class_weekly_slots(id text PRIMARY KEY,class_id text REFERENCES classes(id),status text DEFAULT 'ACTIVE',weekday integer DEFAULT 4,start_date date DEFAULT '2026-01-01',end_date date,start_time time DEFAULT '20:00',end_time time DEFAULT '21:00');
    CREATE TABLE lesson_instances(id text PRIMARY KEY,class_id text REFERENCES classes(id),class_slot_id text REFERENCES class_weekly_slots(id),type text,status text DEFAULT 'ACTIVE',lesson_date date,start_time time DEFAULT '20:00',end_time time DEFAULT '21:00',reason text,replaces_lesson_id text,updated_at timestamptz);
    CREATE TABLE attendance_sessions(id text PRIMARY KEY,class_id text,lesson_instance_id text,status text,lesson_note text);
    CREATE TABLE audit_logs(id text PRIMARY KEY,action text NOT NULL,entity_type text,entity_id text,metadata text,created_at timestamptz DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE lesson_calendar_links(id text PRIMARY KEY,lesson_instance_id text,provider text,google_event_id text);
  `);
  else for(const migration of migrations) engine.exec(migration);
  const h = {at:'2026-12-04T00:05:00',failAt:null,queries:[]};
  const db = {
    prepare(sql) {
      let values=[];
      const execute=async()=>{
        if(h.failAt && sql.includes(h.failAt)) throw Error('injected rollback');
        let query=sql.replace(/'now'/g,`'${h.at}+08:00'`);
        h.queries.push(sql);
        if(postgres) {
          query=translateSqlForPostgres(sql).replaceAll('clock_timestamp()',`TIMESTAMPTZ '${h.at}+08:00'`);
          const r=await engine.query(query,values);
          return {results:r.rows,meta:{changes:r.affectedRows??0}};
        }
        const stmt=engine.prepare(query);
        if(stmt.columns().length) return {results:stmt.all(...values),meta:{changes:0}};
        return {results:[],meta:{changes:Number(stmt.run(...values).changes)}};
      };
      return {bind(...v){values=v;return this;},all:execute,run:execute,first:async()=>(await execute()).results[0]??null};
    },
    async batch(statements) {
      await engine.exec('BEGIN');
      try {const r=[];for(const s of statements)r.push(await s.run());await engine.exec('COMMIT');return r;}
      catch(e){await engine.exec('ROLLBACK');throw e;}
    },
  };
  const exec = sql => engine.exec(sql);
  if(!postgres) await exec(`INSERT INTO classes(id,name,subject,weekly_day,start_date,start_time,end_time) VALUES('c','Synthetic','Test',4,'2026-01-01','20:00','21:00');`);
  else await exec("INSERT INTO classes(id,name,subject) VALUES('c','Synthetic','Test');");
  await exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,end_date) VALUES('slot','c',4,'2026-01-01','20:00','21:00','2026-12-03');");
  const row = (table,id='c')=> db.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(id).first();
  const lesson=async(id,date='2026-12-05',type='REGULAR',extra='')=>exec(`INSERT INTO lesson_instances(id,class_id,class_slot_id,type,lesson_date,start_time,end_time${extra?',status':''}) VALUES('${id}','c','slot','${type}','${date}','20:00','21:00'${extra?`, '${extra}'`:''});`);
  return Object.assign(h,{db,exec,row,lesson,archive:()=>archiveExpiredClasses(db),effects:(effects,now=1000)=>processAutoArchiveEffects(db,effects,now)});
}

for(const postgres of [false,true]) {
  const name=postgres?'Postgres':'SQLite';
  test(`${name}: all active slots must have strictly expired End Dates`,async t=>{
    const h=await fixture(t,postgres);
    for(const end of [null,'2026-12-04','2026-12-05']) {
      await h.exec(`UPDATE class_weekly_slots SET end_date=${end?`'${end}'`:'NULL'};`);
      assert.equal((await h.archive()).archived,0);
      assert.equal((await h.row('classes')).status,'ACTIVE');
    }
    await h.exec("UPDATE class_weekly_slots SET end_date='2026-12-03'; INSERT INTO class_weekly_slots(id,class_id,weekday,start_time,end_time,status) VALUES('disabled','c',2,'10:00','11:00','DISABLED');");
    assert.equal((await h.archive()).archived,1);
    assert.equal((await h.archive()).archived,0);
    assert.equal((await h.db.prepare("SELECT * FROM audit_logs WHERE action='CLASS_AUTO_ARCHIVED'").all()).results.length,1);
  });
  test(`${name}: no active slots and an open-ended sibling keep the Class active`,async t=>{
    const h=await fixture(t,postgres);
    await h.exec("UPDATE class_weekly_slots SET status='DISABLED';");assert.equal((await h.archive()).archived,0);
    await h.exec("UPDATE class_weekly_slots SET status='ACTIVE'; INSERT INTO class_weekly_slots(id,class_id,weekday,start_time,end_time) VALUES('sibling','c',2,'10:00','11:00');");
    assert.equal((await h.archive()).archived,0);
  });
  test(`${name}: Malaysia midnight and overnight teaching are protected`,async t=>{
    const h=await fixture(t,postgres);
    h.at='2026-12-03T23:59:59';assert.equal((await h.archive()).archived,0);
    h.at='2026-12-04T00:05:00';
    await h.exec("UPDATE class_weekly_slots SET start_time='23:00',end_time='01:00';");
    assert.equal((await h.archive()).archived,0); // yesterday's real Thursday slot
    h.at='2026-12-04T01:00:00';assert.equal((await h.archive()).archived,1);
  });
  test(`${name}: ongoing Extra defers archiving, including after midnight`,async t=>{
    const h=await fixture(t,postgres);
    await h.lesson('ongoing','2026-12-03','EXTRA');
    await h.exec("UPDATE lesson_instances SET start_time='23:00',end_time='01:00';");
    assert.equal((await h.archive()).archived,0);
    h.at='2026-12-04T01:00:00';assert.equal((await h.archive()).archived,1);
    assert.equal((await h.row('lesson_instances','ongoing')).status,'ACTIVE');
  });
  test(`${name}: future Regular, Extra and Replacement cancel without restoring the source`,async t=>{
    const h=await fixture(t,postgres);
    await h.lesson('regular');await h.lesson('extra','2026-12-06','EXTRA');
    await h.lesson('source','2026-12-07','REGULAR','REPLACED');await h.lesson('replacement','2026-12-08','REPLACEMENT');
    await h.exec("UPDATE lesson_instances SET replaces_lesson_id='source' WHERE id='replacement';");
    await h.lesson('historical','2026-12-02');await h.lesson('completed','2026-12-09','REGULAR','COMPLETED');
    assert.equal((await h.archive()).archived,1);
    for(const id of ['regular','extra','source','replacement'])assert.equal((await h.row('lesson_instances',id)).status,'CANCELLED');
    assert.equal((await h.row('lesson_instances','replacement')).replaces_lesson_id,'source');
    assert.equal((await h.row('lesson_instances','historical')).status,'ACTIVE');
    assert.equal((await h.row('lesson_instances','completed')).status,'COMPLETED');
    assert.equal((await h.row('class_weekly_slots','slot')).status,'ACTIVE');
  });
  test(`${name}: archive and cancellation roll back together on a database failure`,async t=>{
    const h=await fixture(t,postgres);await h.lesson('regular');
    h.failAt="UPDATE lesson_instances SET status='CANCELLED'";
    await assert.rejects(h.archive(),/injected rollback/);
    assert.equal((await h.row('classes')).status,'ACTIVE');
    assert.equal((await h.row('lesson_instances','regular')).status,'ACTIVE');
    assert.equal((await h.db.prepare('SELECT * FROM audit_logs').all()).results.length,0);
    h.failAt=null;assert.equal((await h.archive()).archived,1);
  });
}

test('OPEN Attendance defers archiving and CLOSED Attendance/Notes/roster/Zoom identity remain unchanged',async t=>{
  const h=await fixture(t);
  await h.exec(`INSERT INTO teachers(id,english_name,email) VALUES('teacher','Synthetic Teacher','synthetic@example.test');
    INSERT INTO students(id,english_full_name,normalized_english_name) VALUES('student','Synthetic Student','synthetic student');
    INSERT INTO enrolments(id,class_id,student_id) VALUES('enrolment','c','student');`);
  await h.lesson('historical','2026-12-02');await h.lesson('future');
  await h.exec(`INSERT INTO attendance_sessions(id,class_id,lesson_instance_id,teacher_id,qr_token_hash,qr_access_code,status,expires_at,lesson_note)
    VALUES('session','c','historical','teacher','hash','token','OPEN','2026-12-02T15:00:00Z','Keep this note');
    INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status) VALUES('record','session','student','c','Snapshot','PRESENT');
    INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id) VALUES('zoom','slot','ZOOM','ZOOM_ACCOUNT_1','123456');`);
  assert.equal((await h.archive()).archived,0);
  await h.exec("UPDATE attendance_sessions SET status='CLOSED';");
  const tables=['attendance_sessions','attendance_records','enrolments','class_slot_provider_mappings','class_weekly_slots'];
  const before=await Promise.all(tables.map(table=>h.db.prepare(`SELECT * FROM ${table}`).all()));
  assert.equal((await h.archive()).archived,1);
  assert.deepEqual(await Promise.all(tables.map(table=>h.db.prepare(`SELECT * FROM ${table}`).all())),before);
});

test('effects retry failed Calendar deletion without repeating completed refresh or archive',async t=>{
  const h=await fixture(t,true);await h.lesson('regular');await h.archive();
  await h.exec("INSERT INTO lesson_calendar_links VALUES('mapping','regular','GOOGLE','owned-event');");
  let notifications=0,cleanups=0;
  const notify=async()=>{notifications++;};
  await h.effects({notify,cleanup:async()=>{cleanups++;return {status:'FAILED'};}});
  await h.effects({notify,cleanup:async()=>{cleanups++;await h.exec('DELETE FROM lesson_calendar_links;');return {status:'SYNCED'};}});
  await h.effects({notify,cleanup:async()=>{throw Error('must not repeat');}});
  assert.equal(notifications,1);assert.equal(cleanups,2);
  assert.equal((await h.archive()).archived,0);
});

test('CAS leases suppress overlapping effects and recover abandoned work after expiry',async t=>{
  const h=await fixture(t,true);await h.archive();
  const job=(await h.db.prepare('SELECT * FROM audit_logs').all()).results[0];
  const state=JSON.parse(job.metadata);state.leaseUntil=5000;
  await h.db.prepare('UPDATE audit_logs SET metadata=? WHERE id=?').bind(JSON.stringify(state),job.id).run();
  let calls=0;
  const effects={notify:async()=>{calls++;await h.effects({notify:async()=>{throw Error('overlap');},cleanup:async()=>({status:'SYNCED'})},6000);},cleanup:async()=>({status:'SYNCED'})};
  assert.equal((await h.effects(effects,1000)).processed,0);
  assert.equal((await h.effects(effects,6000)).processed,1);assert.equal(calls,1);
});

test('restore retires the label and pending cleanup, and later expiry creates a fresh archive receipt',async t=>{
  const h=await fixture(t);await h.archive();
  await h.db.batch([h.db.prepare("UPDATE classes SET status='ACTIVE' WHERE id='c'"),retireAutoArchiveStatement(h.db,'c')]);
  assert.equal((await h.effects({notify:async()=>{throw Error('retired');},cleanup:async()=>{throw Error('retired');}})).processed,0);
  assert.equal((await h.archive()).archived,1);
  assert.equal((await h.db.prepare("SELECT * FROM audit_logs WHERE action='CLASS_AUTO_ARCHIVED'").all()).results.length,1);
});

test('Cron cadence, Test exclusion, Archived label and all dependent refresh scopes are wired',async()=>{
  const worker=await read('worker/index.ts'),page=await homePageSource(),route=await appRouteSource();
  assert.ok(worker.indexOf('if (env.ENVIRONMENT === "test") return;')<worker.indexOf('await archiveExpiredClasses(db)'));
  assert.match(worker,/archiveMinute % 5 === 0/);assert.match(worker,/Asia\/Kuala_Lumpur/);
  assert.match(worker,/cleanup: deleteOwnedFutureGoogleEvent/);
  assert.match(page,/Boolean\(classRow.auto_archived\).*Auto Archived/);
  assert.match(route,/AS auto_archived/);
  const {updateScopes}=await import('../lib/teacher-update-scopes.mjs');
  assert.deepEqual(updateScopes('/api/app','remove_class'),['app','attendance','zoom']);
});

test('future CLOSED Attendance and Notes are protected from both cancellation and Calendar cleanup',async t=>{
  const h=await fixture(t,true);await h.lesson('future');await h.lesson('extra','2026-12-06','EXTRA');
  await h.exec("INSERT INTO attendance_sessions VALUES('closed','c','future','CLOSED','Protected future note'); INSERT INTO lesson_calendar_links VALUES('mapping','future','GOOGLE','owned-event');");
  assert.equal((await h.archive()).archived,1);
  assert.equal((await h.row('lesson_instances','future')).status,'ACTIVE');
  assert.equal((await h.row('lesson_instances','extra')).status,'CANCELLED');
  const note=await h.row('attendance_sessions','closed');
  await h.effects({notify:async()=>{},cleanup:async()=>{throw Error('protected mapping');}});
  assert.deepEqual(await h.row('attendance_sessions','closed'),note);
  assert.equal((await h.row('lesson_calendar_links','mapping')).google_event_id,'owned-event');
});

test('eligibility is rechecked inside the transaction after a stale candidate read',async t=>{
  const h=await fixture(t,true);
  const batch=h.db.batch.bind(h.db);
  let once=false;
  h.db.batch=async statements=>{
    if(!once){once=true;await h.exec("UPDATE class_weekly_slots SET end_date='2026-12-04';");}
    return batch(statements);
  };
  assert.equal((await h.archive()).archived,0);
  assert.equal((await h.row('classes')).status,'ACTIVE');
  assert.equal((await h.db.prepare('SELECT * FROM audit_logs').all()).results.length,0);
});

test('same-day ongoing lessons defer the Class while a later same-day lesson is cancellable',async t=>{
  const h=await fixture(t,true);h.at='2026-12-04T20:30:00';
  await h.lesson('current','2026-12-04','REPLACEMENT');await h.lesson('later','2026-12-04','EXTRA');
  await h.exec("UPDATE lesson_instances SET start_time='22:00',end_time='23:00' WHERE id='later';");
  assert.equal((await h.archive()).archived,0);
  h.at='2026-12-04T21:00:00';assert.equal((await h.archive()).archived,1);
  assert.equal((await h.row('lesson_instances','current')).status,'ACTIVE');
  assert.equal((await h.row('lesson_instances','later')).status,'CANCELLED');
});

test('failed refresh publication remains retryable without another archive or lost Calendar work',async t=>{
  const h=await fixture(t,true);await h.lesson('future');await h.archive();
  await h.exec("INSERT INTO lesson_calendar_links VALUES('mapping','future','GOOGLE','owned-event');");
  let calls=0,cleanupCalls=0;
  await h.effects({notify:async()=>{calls++;throw Error('temporary channel failure');},cleanup:async()=>{
    cleanupCalls++;await h.exec('DELETE FROM lesson_calendar_links;');return {status:'SYNCED'};
  }});
  assert.equal(cleanupCalls,1,'Calendar cleanup proceeds even while the refresh channel is unavailable');
  assert.equal((await h.archive()).archived,0);
  await h.effects({notify:async()=>{calls++;},cleanup:async()=>({status:'SYNCED'})});
  assert.equal(calls,2);
  assert.equal((await h.db.prepare("SELECT * FROM audit_logs WHERE action='CLASS_AUTO_ARCHIVED_DONE'").all()).results.length,1);
});

test('a competing archive after the candidate read produces one receipt and one cancellation',async t=>{
  const h=await fixture(t,true);await h.lesson('future');
  const batch=h.db.batch.bind(h.db);let once=false;
  h.db.batch=async statements=>{
    if(!once){once=true;assert.equal((await h.archive()).archived,1);}
    return batch(statements);
  };
  assert.equal((await h.archive()).archived,0);
  assert.equal((await h.db.prepare("SELECT * FROM audit_logs WHERE action='CLASS_AUTO_ARCHIVED'").all()).results.length,1);
  assert.equal((await h.row('lesson_instances','future')).status,'CANCELLED');
});

test('Calendar cleanup is bounded across jobs and resumes the remaining owned mappings',async t=>{
  const h=await fixture(t,true);
  for(let i=0;i<21;i++){
    await h.lesson(`lesson-${String(i).padStart(2,'0')}`);
    await h.exec(`INSERT INTO lesson_calendar_links VALUES('link-${i}','lesson-${String(i).padStart(2,'0')}','GOOGLE','event-${i}');`);
  }
  await h.archive();let calls=0,notifications=0;
  const effects={notify:async()=>{notifications++;},cleanup:async id=>{
    calls++;await h.db.prepare('DELETE FROM lesson_calendar_links WHERE lesson_instance_id=?').bind(id).run();return {status:'SYNCED'};
  }};
  await h.effects(effects);assert.equal(calls,20);
  await h.effects(effects);assert.equal(calls,21);assert.equal(notifications,1);
  await h.effects(effects);assert.equal(calls,21);
});
