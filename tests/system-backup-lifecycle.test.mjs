import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {PGlite} from '@electric-sql/pglite';
import ts from 'typescript';
import vm from 'node:vm';
import {compile} from './support/route-runtime.mjs';
const core=readFileSync('lib/system-recovery.ts','utf8');
const adapterSource=readFileSync('lib/postgres-d1-adapter.ts','utf8').replace(/^import[\s\S]*?from "[^"]+";\n/gm,'').replace(/^export /gm,'');
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
async function fixture(t,pg){
 let now=Date.now();class Clock extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
 const logs=[];const context={exports:{},require:()=>({assertTestRestore(){throw Error('Restore not exercised');}}),crypto,TextEncoder,Date:Clock,console:{error:(...a)=>logs.push(a)}};
 vm.runInNewContext(ts.transpileModule(core,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,context);
 const recovery=context.exports,sqlDb=pg?new PGlite():new DatabaseSync(':memory:');t.after(()=>sqlDb.close());
 if(pg)await sqlDb.exec('CREATE SCHEMA brightpath; SET search_path TO brightpath,public;');else sqlDb.exec('PRAGMA foreign_keys=ON');
 for(const spec of recovery.PROTECTED_TABLES)await sqlDb.exec(`CREATE TABLE ${spec.name} (${spec.columns.map(c=>`"${c}" text${c==='id'?' PRIMARY KEY':''}`).join(',')})`);
 let ddl=readFileSync('drizzle-postgres/0009_system_recovery.sql','utf8');
 if(!pg)ddl=ddl.replaceAll('"brightpath".','').replaceAll('timestamp with time zone','text').replaceAll('now()','CURRENT_TIMESTAMP').replaceAll('USING btree','').replaceAll('::jsonb','').replaceAll('jsonb','text');
 await sqlDb.exec(ddl);
 let failure=null,queue=Promise.resolve(),open=0;
 function lock(){let release;const previous=queue;queue=new Promise(r=>release=r);return previous.then(()=>release);}
 async function query(sql,values=[]){if(failure?.(sql,values))throw Error('Injected database failure');
  if(pg){if(sql.includes(';')){const r=await sqlDb.exec(sql);return{rows:r.at(-1)?.rows??[],rowCount:r.at(-1)?.affectedRows??0};}const r=await sqlDb.query(sql,values);return{rows:r.rows,rowCount:r.affectedRows??r.rows.length};}
  const q=sqlDb.prepare(sql);return q.columns().length?{rows:q.all(...values),rowCount:0}:{rows:[],rowCount:Number(q.run(...values).changes)};
 }
 let db;
 if(pg){class Client{async connect(){this.release=await lock();}async end(){this.release();}async query(sql,values){if(sql.startsWith('BEGIN;')){open++;return query(sql,values);}if(sql==='COMMIT'||sql==='ROLLBACK')open--;return query(sql,values);}}
  const Adapter=compile(adapterSource,{Client,types:{setTypeParser(){}},timeDatabaseOperation:(_name,fn)=>fn()},'return PostgresD1Database;');db=new Adapter('synthetic-only');
 }else{
  const raw=async(sql,values)=>{const r=await query(sql,values);return{results:r.rows,meta:{changes:r.rowCount},success:true};};
  db={prepare(sql){let values=[];const statement={bind(...v){values=v;return statement;},async all(){const release=await lock();try{return await raw(sql,values);}finally{release();}},async first(){return(await statement.all()).results[0]??null;},run(){return statement.all();},execute:()=>raw(sql,values)};return statement;},async batch(statements){const release=await lock();try{sqlDb.exec('BEGIN');open++;try{const r=[];for(const s of statements)r.push(await s.execute());sqlDb.exec('COMMIT');return r;}catch(e){sqlDb.exec('ROLLBACK');throw e;}finally{open--;}}finally{release();}}};
 }
 const objects=new Map();let beforePut=async()=>{},putError=false,corrupt=false;
 const bucket={async put(key,value){assert.equal(open,0,'R2 must not hold a database transaction');await beforePut();if(putError)throw Error('Injected R2 failure');objects.set(key,value);return{etag:'synthetic'};},async get(key){const value=objects.get(key);return value?{text:async()=>corrupt?'{}':value}:null;}};
 const options={environment:'staging',applicationVersion:'synthetic'};
 return{db,recovery,objects,logs,run:()=>recovery.createSystemRecoveryPoint(db,bucket,options),advance:ms=>now+=ms,fail:fn=>failure=fn,putError:v=>putError=v,corrupt:v=>corrupt=v,beforePut:fn=>beforePut=fn,rows:async table=>(await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results};
}
for(const pg of [false,true]){
 const label=pg?'Postgres adapter/PGlite':'SQLite';
 test(`${label}: acquisition links job atomically and success validates independent object before completion`,async t=>{
  const h=await fixture(t,pg);h.beforePut(async()=>{const [j]=await h.rows('system_recovery_jobs');const [p]=await h.rows('system_recovery_points');assert.equal(j.status,'RUNNING');assert.equal(j.recovery_point_id,p.id);assert.equal(p.status,'CREATING');});
  const r=await h.run();assert.equal(r.status,'HEALTHY');assert.ok(r.manifest);assert.equal(h.objects.size,1);
  assert.equal((await h.rows('system_recovery_jobs'))[0].status,'COMPLETED');assert.equal((await h.rows('system_recovery_points'))[0].validation_status,'PASS');
 });
 test(`${label}: point insertion failure rolls back claim; arbitrary database failure is not skipped`,async t=>{
  const h=await fixture(t,pg);h.fail(sql=>sql.startsWith('INSERT INTO system_recovery_points'));
  await assert.rejects(h.run(),/Injected database failure/);h.fail(null);
  assert.equal((await h.rows('system_recovery_jobs')).length,0);assert.equal((await h.rows('system_recovery_points')).length,0);assert.equal(h.objects.size,0);
  assert.equal((await h.run()).status,'HEALTHY');
 });
 test(`${label}: snapshot, R2 write and integrity failures become FAILED and release the mutex`,async t=>{
  const h=await fixture(t,pg);
  h.fail(sql=>sql.startsWith('SELECT id,english_name'));assert.equal((await h.run()).status,'FAILED');h.fail(null);
  h.putError(true);assert.equal((await h.run()).status,'FAILED');h.putError(false);
  h.corrupt(true);assert.equal((await h.run()).status,'FAILED');h.corrupt(false);
  assert.ok((await h.rows('system_recovery_jobs')).every(j=>j.status==='FAILED'));assert.ok((await h.rows('system_recovery_points')).every(p=>p.status==='FAILED'&&p.validation_status==='FAIL'));
  assert.equal((await h.run()).status,'HEALTHY');
 });
 test(`${label}: legacy October orphan expires safely without touching an earlier healthy point`,async t=>{
  const h=await fixture(t,pg);
  await h.db.prepare("INSERT INTO system_recovery_jobs(id,status,started_at)VALUES('legacy','RUNNING','2026-10-23 06:00:04.031587+00:00')").run();
  for(const [id,status,time]of[['orphan','CREATING','2026-10-23 06:00:05.916211+00:00'],['healthy','HEALTHY','2026-10-23 05:30:00+00:00']])await h.db.prepare("INSERT INTO system_recovery_points(id,status,created_at,schema_version,application_version,source_environment,storage_key,retention_tier)VALUES(?,?,?,'v','v','staging',?,'HALF_HOURLY')").bind(id,status,time,id).run();
  assert.equal((await h.run()).status,'HEALTHY');
  const jobs=await h.rows('system_recovery_jobs');assert.equal(jobs.find(j=>j.id==='legacy').status,'FAILED');assert.equal(jobs.find(j=>j.id==='legacy').recovery_point_id,'orphan');
  const points=await h.rows('system_recovery_points');assert.equal(points.find(p=>p.id==='orphan').status,'FAILED');assert.equal(points.find(p=>p.id==='healthy').status,'HEALTHY');
 });
 test(`${label}: racing initial claims remain mutually exclusive and rollback the losing point`,async t=>{
  const h=await fixture(t,pg);const results=await Promise.all([h.run(),h.run()]);
  assert.deepEqual(results.map(r=>r.status).sort(),['HEALTHY','SKIPPED']);
  assert.equal((await h.rows('system_recovery_jobs')).length,1);assert.equal((await h.rows('system_recovery_points')).length,1);assert.equal(h.objects.size,1);
 });
 test(`${label}: recent owner excludes concurrent backup; expired late owner cannot publish healthy`,async t=>{
  const h=await fixture(t,pg),entered=defer(),release=defer();let first=true;
  h.beforePut(async()=>{if(first){first=false;entered.resolve();await release.promise;}});
  const old=h.run();await entered.promise;assert.equal((await h.run()).status,'SKIPPED');
  h.advance(h.recovery.SYSTEM_BACKUP_LEASE_MS+1);assert.equal((await h.run()).status,'HEALTHY');
  release.resolve();assert.equal((await old).status,'FAILED');
  const jobs=await h.rows('system_recovery_jobs');assert.equal(jobs.filter(j=>j.status==='COMPLETED').length,1);assert.equal(jobs.filter(j=>j.status==='FAILED').length,1);
  const points=await h.rows('system_recovery_points');assert.equal(points.filter(p=>p.status==='HEALTHY').length,1);assert.equal(points.filter(p=>p.status==='FAILED').length,1);
 });
 test(`${label}: completion rollback and failure-state outage cannot leave an immortal lock`,async t=>{
  const h=await fixture(t,pg);let once=true;h.fail(sql=>{if(once&&sql.includes("SET status='COMPLETED'")){once=false;return true;}return false;});
  assert.equal((await h.run()).status,'FAILED');h.fail(null);assert.ok((await h.rows('system_recovery_points')).every(p=>p.status==='FAILED'));
  h.putError(true);h.fail(sql=>sql.includes("SET status='FAILED'"));assert.equal((await h.run()).status,'FAILED');h.fail(null);h.putError(false);
  assert.ok(h.logs.some(l=>l[0]==='system_backup_failure_state_failed'));h.advance(h.recovery.SYSTEM_BACKUP_LEASE_MS+1);
  assert.equal((await h.run()).status,'HEALTHY');assert.equal((await h.rows('system_recovery_jobs')).filter(j=>j.status==='RUNNING').length,0);
 });
 test(`${label}: retention outage never downgrades a committed healthy backup`,async t=>{
  const h=await fixture(t,pg);h.fail(sql=>sql.startsWith('SELECT id,created_at FROM system_recovery_points'));
  assert.equal((await h.run()).status,'HEALTHY');assert.equal((await h.rows('system_recovery_jobs'))[0].status,'COMPLETED');assert.equal((await h.rows('system_recovery_points'))[0].status,'HEALTHY');
 });
}
