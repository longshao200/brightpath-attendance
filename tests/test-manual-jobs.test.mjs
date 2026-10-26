import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { executeTestManualJob } from '../lib/test-manual-jobs.mjs';
const admin={id:'synthetic-admin',role:'MAIN_ADMIN',actorRole:'MAIN_ADMIN',viewingAsTeacher:null};
function fixture(){
  const sql=new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE audit_logs(id TEXT PRIMARY KEY,account_id TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata TEXT)');
  const db={prepare(source){let values=[];return {bind(...args){values=args;return this;},async all(){return {results:sql.prepare(source).all(...values)};},async run(){return {meta:{changes:Number(sql.prepare(source).run(...values).changes)}};}};},
    async batch(statements){sql.exec('BEGIN');try{const rows=[];for(const statement of statements)rows.push(await statement.run());sql.exec('COMMIT');return rows;}catch(error){sql.exec('ROLLBACK');throw error;}}};
  return {db,sql};
}
test('manual Test jobs deny effective Teacher View and invalid names before any claim',async()=>{
  const f=fixture();try{
    for(const actor of [{...admin,role:'TEACHER'},{...admin,viewingAsTeacher:{id:'teacher'}},{...admin,actorRole:'TEACHER'}])
      await assert.rejects(executeTestManualJob(f.db,actor,{name:'database-readiness',key:'test:synthetic-01'},async()=>{}),/ACTOR_OR_NAME_REJECTED/);
    await assert.rejects(executeTestManualJob(f.db,admin,{name:'bulk-email',key:'test:synthetic-01'},async()=>{}),/ACTOR_OR_NAME_REJECTED/);
    assert.equal(f.sql.prepare('SELECT count(*) AS count FROM audit_logs').get().count,0);
  }finally{f.sql.close();}
});
test('durable claims reject duplicate keys and concurrent jobs across adapter instances',async()=>{
  const f=fixture();try{
    let release;const barrier=new Promise(resolve=>{release=resolve;});let runs=0;
    const active=executeTestManualJob(f.db,admin,{name:'database-readiness',key:'test:synthetic-01'},async()=>{runs++;await barrier;return {reachable:true};});
    await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(executeTestManualJob(f.db,admin,{name:'database-readiness',key:'test:synthetic-02'},async()=>{runs++;}),/ALREADY_CLAIMED/);
    release();assert.equal((await active).status,'COMPLETED');
    await assert.rejects(executeTestManualJob(f.db,admin,{name:'database-readiness',key:'test:synthetic-01'},async()=>{runs++;}),/ALREADY_CLAIMED/);
    assert.equal(runs,1);
  }finally{f.sql.close();}
});
test('unknown job outcome retains its lock and sanitized durable receipt',async()=>{
  const f=fixture();try{
    await assert.rejects(executeTestManualJob(f.db,admin,{name:'attendance-finalize',key:'test:uncertain-01'},async()=>{throw new Error('provider secret details');}),/^Error: TEST_JOB_UNCONFIRMED_RECONCILE_BEFORE_RETRY$/);
    assert.equal(f.sql.prepare("SELECT action FROM audit_logs WHERE id='test-job:test:uncertain-01'").get().action,'TEST_JOB_UNCONFIRMED');
    await assert.rejects(executeTestManualJob(f.db,admin,{name:'attendance-finalize',key:'test:uncertain-02'},async()=>{}),/ALREADY_CLAIMED/);
    assert.ok(!JSON.stringify(f.sql.prepare('SELECT * FROM audit_logs').all()).includes('secret details'));
  }finally{f.sql.close();}
});
