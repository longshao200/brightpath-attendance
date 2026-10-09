import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { loadMigrationPlan } from '../scripts/migrate-postgres-staging.mjs';
const read=path=>readFile(new URL(`../${path}`,import.meta.url),'utf8');
test('SQLite additive assignment migration preserves rows, defaults LEGACY and constrains insert/update',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE class_weekly_slots(id TEXT PRIMARY KEY); INSERT INTO class_weekly_slots VALUES('old')");
  db.exec(await read('drizzle/0014_weekly_slot_assignment_mode.sql'));
  assert.equal(db.prepare("SELECT assignment_mode FROM class_weekly_slots WHERE id='old'").get().assignment_mode,'LEGACY');
  db.exec("INSERT INTO class_weekly_slots(id,assignment_mode) VALUES('fixed','FIXED'),('team','TEAM')");
  assert.throws(()=>db.exec("INSERT INTO class_weekly_slots(id,assignment_mode) VALUES('bad','OTHER')"),/invalid/);
  assert.throws(()=>db.exec("UPDATE class_weekly_slots SET assignment_mode='OTHER' WHERE id='old'"),/invalid/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM class_weekly_slots').get().count,3);db.close();
});
test('fresh SQLite database replays all migration files and PostgreSQL plan discovers the new migration',async()=>{
  const db=new DatabaseSync(':memory:');const files=(await readdir(new URL('../drizzle/',import.meta.url))).filter(name=>name.endsWith('.sql')).sort();
  for(const file of files) db.exec(await read(`drizzle/${file}`));
  assert.ok(db.prepare('PRAGMA table_info(class_weekly_slots)').all().some(column=>column.name==='assignment_mode'));db.close();
  const plan=await loadMigrationPlan();assert.equal(plan.find(item=>item.tag==='0018_weekly_slot_assignment_mode').tag,'0018_weekly_slot_assignment_mode');assert.equal(plan.find(item=>item.tag==='0018_weekly_slot_assignment_mode').statements.length,2);
  assert.match(plan.find(item=>item.tag==='0018_weekly_slot_assignment_mode').statements[0],/DEFAULT 'LEGACY'/);assert.match(plan.find(item=>item.tag==='0018_weekly_slot_assignment_mode').statements[1],/'LEGACY', 'FIXED', 'TEAM'/);
});
