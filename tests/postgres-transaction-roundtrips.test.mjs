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
  on(){}
  async connect(){}
  async end(){ends++;}
  async query(query,positional){
   const {text:sql=query,values=positional}=query;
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
  calls.length=0;failure=phase;await assert.rejects(db.batch([db.prepare('INSERT INTO probe VALUES (?)').bind(9)]),new RegExp(phase));
  assert.equal(calls.length,2,'a write never follows a BEGIN that was not acknowledged');assert.equal(calls.at(-1),'ROLLBACK');
  calls.length=0;await assert.rejects(db.prepare('SELECT 1').all(),new RegExp(phase));assert.equal(calls.at(-1),'ROLLBACK');
  failure=null;assert.equal((await db.prepare("SELECT current_schema() AS schema").first()).schema,'brightpath');
 }
 assert.equal(ends,9,'every connected client closes after success or failure');
});

test('request-scoped telemetry observes the actual adapter phases and rollback without changing its wire calls',async()=>{
 const {withDatabaseTimings}=await import('../lib/database-operation-timing.ts');
 const calls=[];let failed=false;
 class Client{
  on(){}
  async connect(){calls.push('connect');}
  async end(){calls.push('close');}
  async query(query){const sql=query.text??query;calls.push(sql);if(sql==='SELECT private_value'&&failed)throw new Error('synthetic query failure');return{rows:sql==='SELECT private_value'?[{n:1}]:[],rowCount:1};}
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

// Hold every reply until the test releases it, so what is on the wire is visible.
function heldClient(){
 const sent=[],waiting=[],options=[];
 class Client{
  constructor(config){options.push(config);}
  on(){}
  async connect(){}
  async end(){}
  query(query){const sql=query.text??query;sent.push(sql);return new Promise((resolve,reject)=>waiting.push({sql,timeout:query.query_timeout,resolve:()=>resolve({rows:[{sql}],rowCount:1}),reject}));}
 }
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 return{Client,sent,options,waiting,async release(failing){for(const reply of waiting.splice(0)){if(failing===reply.sql)reply.reject(new Error(`failed ${reply.sql}`));else reply.resolve();}await settle();},settle};
}
const adapter=held=>new (compile(source,{Client:held.Client,types:{setTypeParser(){}}},'return {PostgresD1Database};').PostgresD1Database)('test-only');

test('reads travel in one round trip: BEGIN, every SELECT and COMMIT are sent before any reply',async()=>{
 const held=heldClient(),db=adapter(held);
 const single=db.prepare('SELECT 1').first();await held.settle();
 assert.equal(held.sent.length,3);assert.match(held.sent[0],/^BEGIN;/);assert.deepEqual(held.sent.slice(1),['SELECT 1','COMMIT']);
 assert.equal(held.options[0].pipeline,true);await held.release();assert.deepEqual(await single,{sql:'SELECT 1'});
 held.sent.length=0;const many=db.batch([db.prepare('SELECT 1'),db.prepare(' select 2'),db.prepare('SELECT 3')]);await held.settle();
 assert.equal(held.sent.length,5);
 assert.deepEqual(held.waiting.slice(1).map(reply=>reply.timeout),[30_000,60_000,90_000,120_000],'a later reply allows for the statements ahead of it');
 await held.release();assert.deepEqual((await many).map(row=>row.results[0].sql),['SELECT 1',' select 2','SELECT 3'],'results keep statement order');
});

test('a write batch waits for BEGIN, pipelines its statements and commits only after all succeed',async()=>{
 const held=heldClient(),db=adapter(held),writes=()=>db.batch([db.prepare('UPDATE a'),db.prepare('SELECT 1'),db.prepare('UPDATE b')]);
 const saved=writes();await held.settle();assert.equal(held.sent.length,1);
 await held.release();assert.deepEqual(held.sent.slice(1),['UPDATE a','SELECT 1','UPDATE b']);
 await held.release();assert.equal(held.sent.at(-1),'COMMIT');await held.release();assert.equal((await saved).length,3);
 held.sent.length=0;const failed=assert.rejects(writes(),/failed UPDATE a/);await held.settle();await held.release();await held.release('UPDATE a');
 assert.equal(held.sent.at(-1),'ROLLBACK');assert.ok(!held.sent.includes('COMMIT'));await held.release();await failed;
});

test('data-changing WITH queries take the guarded path and large batches are sent in bounded windows',async()=>{
 const held=heldClient(),db=adapter(held);
 const cte=db.prepare('WITH x AS (UPDATE a RETURNING id) SELECT * FROM x').all();await held.settle();assert.equal(held.sent.length,1);
 for(let i=0;i<3;i++)await held.release();await cte;
 held.sent.length=0;const large=db.batch(Array.from({length:70},(_,i)=>db.prepare(`UPDATE t${i}`)));await held.settle();await held.release();
 assert.equal(held.sent.length,1+32);for(let i=0;i<4;i++)await held.release();assert.equal((await large).length,70);
});
