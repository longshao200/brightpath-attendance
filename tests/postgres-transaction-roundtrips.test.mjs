import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {compile} from './support/route-runtime.mjs';

const source=readFileSync('lib/postgres-d1-adapter.ts','utf8').replace(/^import[\s\S]*?from "[^"]+";\n/gm,'').replace(/^export /gm,'');
test('coalesced transaction initialization keeps real PostgreSQL LOCAL settings, atomic batches and rollback with two fewer wire calls',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());
 await pg.exec("CREATE SCHEMA brightpath;CREATE TABLE brightpath.probe(id int PRIMARY KEY);SET search_path TO public;SET TIME ZONE 'Asia/Kuala_Lumpur'");
 const calls=[];let failure=null,ends=0;
 class Client{
  async connect(){}
  async end(){ends++;}
  async query(sql,values){
   calls.push(sql);
   if(sql.startsWith('BEGIN;')&&failure){await pg.exec('BEGIN');throw Object.assign(new Error(failure),{code:'XX000'});}
   if(values!==undefined){const result=await pg.query(sql,values);return{...result,rowCount:result.affectedRows??result.rows.length};}
   const result=(await pg.exec(sql)).at(-1);return{...result,rowCount:result.affectedRows??result.rows.length};
  }
 }
 const {PostgresD1Database}=compile(source,{Client,types:{setTypeParser(){}}},'return {PostgresD1Database};');
 const db=new PostgresD1Database('test-only');
 const settings=await db.prepare("SELECT current_schema() AS schema, current_setting('TimeZone') AS timezone").first();
 assert.deepEqual(settings,{schema:'brightpath',timezone:'UTC'});
 assert.equal(calls.length,3,'initialization, application query, COMMIT (previously five calls)');
 assert.equal((await pg.query("SELECT current_schema() AS schema,current_setting('TimeZone') AS timezone")).rows[0].timezone,'Asia/Kuala_Lumpur');
 calls.length=0;
 await db.batch([db.prepare('INSERT INTO probe VALUES (?)').bind(1),db.prepare('INSERT INTO probe VALUES (?)').bind(2)]);
 assert.equal(calls.length,4,'N+2 calls per batch (previously N+4)');
 calls.length=0;
 await assert.rejects(db.batch([db.prepare('INSERT INTO probe VALUES (?)').bind(3),db.prepare('INSERT INTO probe VALUES (?)').bind(1)]),/UNIQUE constraint/);
 assert.equal(calls.at(-1),'ROLLBACK');assert.equal((await pg.query('SELECT count(*) AS n FROM brightpath.probe')).rows[0].n,2);
 for(const phase of ['search_path failed','timezone failed']){
  calls.length=0;failure=phase;await assert.rejects(db.prepare('SELECT 1').all(),new RegExp(phase));
  assert.equal(calls.length,2);assert.equal(calls.at(-1),'ROLLBACK');
  failure=null;assert.equal((await db.prepare("SELECT current_schema() AS schema").first()).schema,'brightpath');
 }
 assert.equal(ends,7,'every connected client closes after success or failure');
});

test('request-scoped telemetry observes the actual adapter phases and rollback without changing its wire calls',async()=>{
 const {withDatabaseTimings}=await import('../lib/database-operation-timing.ts');
 const calls=[];let failed=false;
 class Client{
  async connect(){calls.push('connect');}
  async end(){calls.push('close');}
  async query(sql){calls.push(sql);if(sql==='SELECT private_value'&&failed)throw new Error('synthetic query failure');return{rows:sql==='SELECT private_value'?[{n:1}]:[],rowCount:1};}
 }
 const {PostgresD1Database}=compile(source,{Client,types:{setTypeParser(){}}},'return {PostgresD1Database};');
 const db=new PostgresD1Database('private-connection');
 const response=await withDatabaseTimings(async()=>{await db.prepare('SELECT private_value').first();return Response.json({ok:true});});
 const header=response.headers.get('Server-Timing');for(const phase of ['connect','begin','query','commit','close'])assert.match(header,new RegExp(`db_${phase};dur=[0-9.]+;desc="1 calls"`));
 assert.doesNotMatch(header,/private/);assert.equal(calls.length,5);
 failed=true;calls.length=0;
 const rollback=await withDatabaseTimings(async()=>{await assert.rejects(db.prepare('SELECT private_value').first());return Response.json({ok:false});});
 assert.match(rollback.headers.get('Server-Timing'),/db_rollback/);assert.deepEqual(calls.slice(-2),['ROLLBACK','close']);
});
