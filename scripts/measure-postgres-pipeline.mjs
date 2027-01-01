// Measure the real PostgreSQL adapter and the real `pg` client behind a TCP
// proxy that adds a fixed one-way delay. Local and throwaway databases only.
//   PIPELINE_DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres node scripts/measure-postgres-pipeline.mjs [adapter.ts]
import {readFileSync} from 'node:fs';
import net from 'node:net';
import assert from 'node:assert/strict';
import pg from 'pg';
import {compile} from '../tests/support/route-runtime.mjs';
import {timeDatabaseOperation} from '../lib/database-operation-timing.ts';

const target=new URL(process.env.PIPELINE_DATABASE_URL??'');
assert.ok(['127.0.0.1','localhost'].includes(target.hostname),'refusing a database that is not local');
const oneWayMs=Number(process.env.PIPELINE_ONE_WAY_MS??10),samples=Number(process.env.PIPELINE_SAMPLES??15);
// A fixed delay per chunk keeps order and, unlike a throttle, lets bytes overlap.
const delayed=(from,to)=>{from.on('data',chunk=>setTimeout(()=>to.writable&&to.write(chunk),oneWayMs));from.on('end',()=>setTimeout(()=>to.end(),oneWayMs));from.on('error',()=>to.destroy());};
const proxy=net.createServer(client=>{client.setNoDelay(true);const server=net.connect(Number(target.port||5432),target.hostname);server.setNoDelay(true);delayed(client,server);delayed(server,client);});
await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));

const source=readFileSync(process.argv[2]??'lib/postgres-d1-adapter.ts','utf8').replace(/^import[\s\S]*?from ["'][^"']+["'];\n/gm,'').replace(/^export /gm,'');
const {PostgresD1Database}=compile(source,{Client:pg.Client,types:pg.types,timeDatabaseOperation},'return {PostgresD1Database};');
const through=new URL(target);through.hostname='127.0.0.1';through.port=String(proxy.address().port);
const db=new PostgresD1Database(through.href);

const admin=new pg.Client({connectionString:target.href});await admin.connect();
await admin.query('CREATE SCHEMA IF NOT EXISTS brightpath;DROP TABLE IF EXISTS brightpath.pipeline_probe;CREATE TABLE brightpath.pipeline_probe(id int PRIMARY KEY,note text)');
const insert=(id,note='x')=>db.prepare('INSERT INTO pipeline_probe VALUES (?,?)').bind(id,note);
const count=async()=>(await admin.query('SELECT count(*)::int AS n FROM brightpath.pipeline_probe')).rows[0].n;
const median=async run=>{const times=[];for(let i=0;i<samples;i++){const start=performance.now();await run(i);times.push(performance.now()-start);}times.sort((a,b)=>a-b);return Number(times[Math.floor(times.length/2)].toFixed(1));};
try{
  const results={oneWayMs,samples,
    singleRead:await median(()=>db.prepare('SELECT count(*) AS n FROM pipeline_probe').first()),
    readBatch10:await median(()=>db.batch(Array.from({length:10},(_,i)=>db.prepare('SELECT ? + 0 AS n').bind(i)))),
    singleWrite:await median(i=>insert(10_000+i).run()),
    writeBatch10:await median(i=>db.batch(Array.from({length:10},(_,n)=>insert(20_000+i*10+n)))),
  };
  // Behaviour on a real server, not only speed.
  assert.deepEqual(await db.prepare("SELECT current_schema() AS schema,current_setting('TimeZone') AS zone").first(),{schema:'brightpath',zone:'UTC'});
  assert.deepEqual((await db.batch([db.prepare('SELECT 1 AS n'),db.prepare('SELECT 2 AS n')])).map(row=>row.results[0].n),[1,2]);
  const before=await count();
  await assert.rejects(db.batch([insert(1),insert(2),insert(1),insert(3)]),/UNIQUE constraint failed/);
  assert.equal(await count(),before,'a failed batch writes nothing');
  await assert.rejects(db.batch([insert(1),insert({toPostgres(){throw new Error('unsendable value');}}),insert(3)]),/unsendable value/);
  assert.equal(await count(),before,'a statement that cannot be sent also rolls back the batch');
  await assert.rejects(db.batch([db.prepare('SELECT 1 AS n'),db.prepare('SELECT * FROM missing_table'),db.prepare('SELECT 2 AS n')]),/missing_table/);
  const large=await db.batch(Array.from({length:100},(_,i)=>insert(50_000+i,'y'.repeat(50_000))));
  assert.equal(large.length,100);assert.ok(large.every(row=>row.meta.changes===1));assert.equal(await count(),before+100);
  assert.equal((await db.prepare("SELECT note FROM pipeline_probe WHERE id>=50000").all()).results.length,100);
  await new Promise(resolve=>setTimeout(resolve,oneWayMs*4+50));
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")).rows[0].n,0,'no connection is left open');
  console.log(JSON.stringify(results,null,1));
}finally{await admin.query('DROP TABLE brightpath.pipeline_probe');await admin.end();proxy.close();}
