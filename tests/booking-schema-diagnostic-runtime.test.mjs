import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseBookingSchema, runBookingSchemaDiagnostic } from '../scripts/diagnose-staging-booking-schema.mjs';
import { loadMigrationPlan } from '../scripts/migrate-postgres-staging.mjs';
const plan=await loadMigrationPlan();
const tags=['0019_calendar_recipients'];
function client({columns=['classes','lesson_instances','zoom_booking_requests'],recorded=tags,relations={},badDefinition=false,fail=false}={}) {
 const calls=[];
 return{calls,connect:async()=>calls.push('CONNECT'),end:async()=>calls.push('END'),async query(sql){calls.push(sql);
  assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|COMMIT)\b/i);
  if(fail && sql.includes('information_schema'))throw new Error('postgres://secret-canary@private-host/database');
  if(sql.includes('to_regclass'))return{rows:[{journal_exists:true,recipient_index:true,old_index_removed:true,transitions:true,...relations}]};
  if(sql.includes('information_schema'))return{rows:columns.map(table_name=>({table_name,data_type:badDefinition?'text':'integer',is_nullable:'NO',column_default:table_name==='zoom_booking_requests'?'0':'1'}))};
  if(sql.includes('SELECT hash'))return{rows:recorded.map(tag=>({hash:plan.find(m=>m.tag===tag).hash}))};
  return{rows:[]};
 }};
}
for(const [name,options,condition] of [
 ['ready',{},'READY'],['legacy baseline missing',{columns:[],recorded:[],relations:{recipient_index:false,old_index_removed:false,transitions:false}},'LEGACY_BASELINE_INCOMPLETE'],
 ['0019 pending',{columns:['classes','lesson_instances'],recorded:[],relations:{recipient_index:false,old_index_removed:false,transitions:false}},'MIGRATION_PENDING'],
 ['recorded but booking column absent',{columns:['classes','lesson_instances']},'SCHEMA_JOURNAL_INCONSISTENT'],
 ['physical schema without journal',{recorded:[]},'SCHEMA_JOURNAL_INCONSISTENT'],['partial legacy baseline',{columns:['classes'],recorded:[],relations:{recipient_index:false,transitions:false}},'LEGACY_BASELINE_INCOMPLETE'],
 ['wrong legacy definition',{badDefinition:true},'LEGACY_BASELINE_INCOMPLETE'],['duplicate journal',{recorded:[...tags,tags[0]]},'SCHEMA_JOURNAL_INCONSISTENT'],
 ['recipient index absent',{relations:{recipient_index:false}},'SCHEMA_JOURNAL_INCONSISTENT'],['transition table absent',{relations:{transitions:false}},'SCHEMA_JOURNAL_INCONSISTENT']
])test(`read-only booking diagnostic: ${name}`,async()=>{
 const db=client(options),result=await diagnoseBookingSchema(db,plan);assert.equal(result.condition,condition);
 assert.equal(db.calls[0],'BEGIN TRANSACTION READ ONLY');assert.equal(db.calls.at(-1),'ROLLBACK');
 const output=JSON.stringify(result);for(const m of plan)assert.ok(!output.includes(m.hash));assert.doesNotMatch(output,/postgres:|secret|host|database/);
});
test('diagnostic rollback on query failure; no schema mutation or secret logging',async()=>{
 const db=client({fail:true});await assert.rejects(diagnoseBookingSchema(db,plan));assert.equal(db.calls.at(-1),'ROLLBACK');
});
test('missing DB credentials reports a blocker without identity/network/database calls',async()=>{
 const logs=[];const result=await runBookingSchemaDiagnostic({env:{},identityCheck:()=>assert.fail(),createClient:()=>assert.fail(),log:(...a)=>logs.push(a)});
 assert.equal(result.condition,'DATABASE_READ_CREDENTIALS_UNAVAILABLE');assert.doesNotMatch(JSON.stringify(logs),/secret|postgres:/);
});
for(const identity of [{checked:false,failureCondition:'CLOUDFLARE_READ_HTTP_FAILED',diagnostic:{hyperdriveHttpStatus:403}},
 {checked:true,deployedBindingMatchesConfig:false,migrationAndWorkerDatabaseMatch:true},
 {checked:true,deployedBindingMatchesConfig:true,migrationAndWorkerDatabaseMatch:false}])test('identity rejection prevents database connection',async()=>{
 const logs=[];await assert.rejects(runBookingSchemaDiagnostic({env:{STAGING_DATABASE_URL:'postgres://secret-canary@private-host/database'},identityCheck:async()=>identity,createClient:()=>assert.fail(),log:(...a)=>logs.push(a)}));assert.doesNotMatch(JSON.stringify(logs),/secret-canary|private-host/);
});
test('verified identity runs only read diagnostics, ends connection and returns actionable facts',async()=>{
 const db=client(),logs=[];const result=await runBookingSchemaDiagnostic({env:{STAGING_DATABASE_URL:'postgres://secret-canary@private-host/database'},identityCheck:async()=>({checked:true,deployedBindingMatchesConfig:true,migrationAndWorkerDatabaseMatch:true,diagnostic:{postgresSelected:true}}),createClient:()=>db,planLoader:async()=>plan,log:(...a)=>logs.push(a)});
 assert.equal(result.condition,'READY');assert.equal(db.calls.at(-1),'END');assert.doesNotMatch(JSON.stringify(logs),/secret-canary|private-host/);
});

test('matching Hyperdrive alone does not prove Worker actually uses Postgres',async()=>{
 assert.equal((await runBookingSchemaDiagnostic({env:{STAGING_DATABASE_URL:'postgres://reader:canary@private/db'},identityCheck:async()=>({checked:true,deployedBindingMatchesConfig:true,migrationAndWorkerDatabaseMatch:true,diagnostic:{postgresSelected:false}}),createClient:()=>assert.fail(),log(){}})).condition,'WORKER_DATABASE_ENGINE_NOT_CONFIRMED');
});

import { workerDatabaseIdentity } from '../scripts/inspect-staging-migration-state.mjs';
for(const mode of ['postgres','d1',undefined])test(`read actual Worker engine selector ${mode}, not just matching Hyperdrive`,async()=>{
 const identity=await workerDatabaseIdentity('postgres://reader:canary@private.invalid/db',{env:{CLOUDFLARE_ACCOUNT_ID:'fake',CLOUDFLARE_API_TOKEN:'fake'},config:{hyperdrive:[{binding:'HYPERDRIVE',id:'fake-binding'}]},fetchImpl:async url=>Response.json({success:true,result:url.endsWith('/bindings')?[{name:'HYPERDRIVE',id:'fake-binding'},...(mode?[{name:'BRIGHTPATH_DATABASE',type:'plain_text',text:mode}]:[])]:{origin:{host:'private.invalid',database:'db',user:'reader',port:5432}}})});
 assert.equal(identity.diagnostic.postgresSelected,mode==='postgres');assert.equal(identity.migrationAndWorkerDatabaseMatch,true);
});
