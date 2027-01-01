import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {systemPerformanceFixture} from './support/system-performance-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import {strip} from './support/cross-account-runtime.mjs';
import {reportMonthWindow} from '../lib/report-month.mjs';
import {zoomMeetingJoinUrl} from '../lib/zoom-schedule-projection.mjs';

const metadataKind=sql=>sql.startsWith('SELECT s.*,')&&sql.includes('FROM class_weekly_slots s JOIN classes c')?'slots'
 : sql.includes('SELECT l.lesson_instance_id,l.teacher_id,l.google_calendar_id')?'links'
 : sql.startsWith('SELECT teacher_id,calendar_id,calendar_sync_default_enabled')?'connections':null;

for(const postgres of [false,true])for(const actor of ['qa-admin','ngck'])test(`${postgres?'Postgres':'SQLite'} ${actor}: Calendar reads overlap relationships after protected Teacher maintenance`,async t=>{
 const h=await systemPerformanceFixture(t,{postgres,seed:false}),expected=await h.get(actor);
 assert.equal(expected.status,200);
 const originalBatch=h.db.batch.bind(h.db),prepare=h.db.prepare.bind(h.db),started=new Set();let maintenanceComplete=false,release,timedOut=false;
 h.db.batch=async statements=>{const result=await originalBatch(statements);maintenanceComplete=true;return result;};
 const gate=new Promise(resolve=>{release=resolve;}),timer=setTimeout(()=>{timedOut=true;release();},500);t.after(()=>clearTimeout(timer));
 h.db.prepare=sql=>{
  const statement=prepare(sql),kind=metadataKind(sql);
  if(actor==='ngck'&&sql.startsWith('SELECT COUNT(*) AS count FROM students'))assert.equal(maintenanceComplete,true);
  if(kind){const all=statement.all.bind(statement);statement.all=async()=>{started.add(kind);if(started.size===3)release();await gate;return all();};}
  return statement;
 };
 const actual=await h.get(actor);clearTimeout(timer);
 assert.equal(timedOut,false,'all three reads must start before the gate is released');
 assert.deepEqual([...started].sort(),['connections','links','slots']);
 assert.deepEqual(actual,expected,'the full authorized payload is unchanged');
 if(actor==='ngck')assert.deepEqual(actual.body.classes.map(row=>row.id).sort(),['qa-fixed','qa-team']);
 assert.equal(h.providerCalls(),0);
});

for(const kind of ['slots','links','connections'])test(`failed ${kind} read returns an error without partial dashboard data`,async t=>{
 const h=await systemPerformanceFixture(t,{seed:false}),prepare=h.db.prepare.bind(h.db);
 h.db.prepare=sql=>{const statement=prepare(sql);if(metadataKind(sql)===kind)statement.all=async()=>{throw new Error('Synthetic unavailable metadata');};return statement;};
 const result=await h.get('qa-admin');assert.equal(result.status,500);assert.equal(result.body.classes,undefined);assert.equal(result.body.user,undefined);assert.equal(h.providerCalls(),0);
});

test('unauthenticated shared GET never starts relationship or receipt reads',async t=>{
 const h=await systemPerformanceFixture(t,{seed:false}),prepare=h.db.prepare.bind(h.db);let reads=0;
 h.db.prepare=sql=>{if(metadataKind(sql)||sql.includes("action='ZOOM_RESTORE_PROVIDER'"))reads++;return prepare(sql);};
 const response=await h.callRequest(h.request('unknown','/api/app'));assert.equal(response.status,401);assert.equal(reads,0);
});

for(const layout of ['monthly','weekly'])test(`Class ${layout} PDF starts both scoped metadata reads together and retains denied access`,async t=>{
 const h=await systemPerformanceFixture(t,{seed:false}),prepare=h.db.prepare.bind(h.db),month=reportMonthWindow(h.today.slice(0,7));
 const start=layout==='monthly'?month.start:h.deps.addDays(h.today,-((new Date(`${h.today}T00:00:00Z`).getUTCDay()+6)%7)),end=layout==='monthly'?month.end:h.deps.addDays(start,6);
 const path=`/api/reports/pdf?type=class&id=qa-fixed&start=${start}&end=${end}&layout=${layout}`;
 let released=false,timedOut=false,release;const started=new Set(),gate=new Promise(resolve=>{release=resolve;});
 const timer=setTimeout(()=>{timedOut=true;release();},500);t.after(()=>clearTimeout(timer));
 h.db.prepare=sql=>{
  const statement=prepare(sql),kind=sql.startsWith('SELECT c.id,c.name FROM classes')?'classes':sql.startsWith('SELECT s.id,s.status,s.class_id,s.lesson_note')?'lessons':null;
  if(kind){const all=statement.all.bind(statement);statement.all=async()=>{started.add(kind);if(started.size===2){released=true;release();}await gate;return all();};}
  return statement;
 };
 const denied=await h.pdf(h.request('qa-outsider',path));assert.equal(denied.status,403);assert.equal(started.size,0);
 const response=await h.pdf(h.request('ngck',path));clearTimeout(timer);
 assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'application/pdf');assert.ok((await response.arrayBuffer()).byteLength>1000);assert.equal(released,true);assert.equal(timedOut,false);assert.deepEqual([...started].sort(),['classes','lessons']);
});

for(const failed of ['classes','lessons'])test(`failed Class PDF ${failed} read cannot produce a partial PDF`,async t=>{
 const h=await systemPerformanceFixture(t,{seed:false}),prepare=h.db.prepare.bind(h.db),month=reportMonthWindow(h.today.slice(0,7));
 h.db.prepare=sql=>{const statement=prepare(sql);if((failed==='classes'&&sql.startsWith('SELECT c.id,c.name FROM classes'))||(failed==='lessons'&&sql.startsWith('SELECT s.id,s.status,s.class_id,s.lesson_note')))statement.all=async()=>{throw new Error('Synthetic report read failure');};return statement;};
 const response=await h.pdf(h.request('ngck',`/api/reports/pdf?type=class&id=qa-fixed&start=${month.start}&end=${month.end}&layout=monthly`));assert.equal(response.status,500);assert.equal(response.headers.get('content-type'),'application/json');
});

const restoreSource=strip(await readFile(new URL('../lib/zoom-restore-provider.ts',import.meta.url),'utf8'));
for(const length of [0,1,64,65,192,193,257])test(`restore projection preserves order and 64-item queries with at most three concurrent reads (${length} rows)`,async()=>{
 const rows=Array.from({length},(_,i)=>({id:`lesson-${i}`,class_id:'class',lesson_date:'2026-10-20',start_time:'09:00',end_time:'10:00',provider_account_key:'ZOOM_ACCOUNT_1',zoom_meeting_id:'old',status:'ACTIVE'}));
 const batches=[],pointerBatches=[];let active=0,peak=0;
 const project=compile(restoreSource,{zoomMeetingJoinUrl,getDb:()=>({prepare(sql){if(sql.includes("action='ZOOM_LIFECYCLE_V3'"))return{bind(...ids){pointerBatches.push(ids);return this;},async all(){return{results:[]};}};assert.match(sql,/action='ZOOM_RESTORE_PROVIDER'/);let ids;return{bind(...values){ids=values;return this;},async all(){batches.push(ids);peak=Math.max(peak,++active);await new Promise(resolve=>setImmediate(resolve));active--;return{results:ids.map(id=>({entity_id:id,metadata:JSON.stringify({classId:'class',phase:'VERIFIED',providerAccountKey:Number(id.split('-')[1])%2?'ZOOM_ACCOUNT_2':'ZOOM_ACCOUNT_1',hostId:'host',meetingId:'new-'+id,joinUrl:'https://zoom.us/j/9000',input:{startTime:'2026-10-20T09:00:00',duration:60}})}))};}};}})},'return restoredZoomLessonProjection;');
 const result=await project(rows);
 assert.deepEqual(result.map(row=>row.id),rows.map(row=>row.id));assert.equal(batches.length,Math.ceil(length/64));assert.deepEqual(batches.flat(),rows.map(row=>row.id));assert.ok(batches.every(ids=>ids.length<=64));assert.equal(peak,Math.min(3,Math.ceil(length/64)));assert.ok(result.every(row=>row.zoom_restore_state==='VERIFIED'&&row.zoom_meeting_id==='new-'+row.id));
 assert.equal(pointerBatches.length,Math.ceil(length/64));assert.ok(pointerBatches.every(ids=>ids.length<=64));
 if(length>1)assert.equal(result[1].provider_account_key,'ZOOM_ACCOUNT_2');
});

for(const failure of ['database','corrupt receipt'])test(`restore projection rejects ${failure} without publishing a partial projection`,async()=>{
 const rows=Array.from({length:130},(_,i)=>({id:`lesson-${i}`}));
 const project=compile(restoreSource,{getDb:()=>({prepare(){let ids;return{bind(...values){ids=values;return this;},async all(){if(ids.includes('lesson-64')){if(failure==='database')throw new Error('Synthetic receipt read failed');return{results:[{entity_id:'lesson-64',metadata:'invalid JSON'}]};}return{results:[]};}};}})},'return restoredZoomLessonProjection;');
 await assert.rejects(()=>project(rows));
});

test('restore projection reads receipts and occurrence pointers together and skips lessons without a saved identity',async()=>{
 const queries=[];let release;const gate=new Promise(resolve=>{release=resolve;});
 const project=compile(restoreSource,{zoomMeetingJoinUrl,getDb:()=>({prepare(sql){let ids;return{bind(...values){ids=values;return this;},async all(){queries.push({kind:sql.includes("'ZOOM_LIFECYCLE_V3'")?'pointer':'receipt',ids});if(queries.length===4)release();await gate;return{results:[]};}};}})},'return restoredZoomLessonProjection;');
 const saved=Array.from({length:65},(_,i)=>({occurrence_id:`lesson-${i}`})),generated={occurrence_id:null,occurrence_key:'regular:class:slot:2026-10-20'};
 const rows=[generated,...saved,generated];
 let timedOut=false;const timer=setTimeout(()=>{timedOut=true;release();},500);const projected=await project(rows);clearTimeout(timer);
 assert.equal(timedOut,false,'both kinds must start before either is answered');assert.deepEqual(projected,rows);
 assert.deepEqual(queries.map(query=>query.kind).sort(),['pointer','pointer','receipt','receipt']);
 assert.ok(queries.every(query=>query.ids.every(id=>/lesson-\d+$/.test(id))));
});

test('removed Attendance is read for a Main Admin only, together with the relationship reads',async t=>{
 for(const [actor,expected] of [['qa-admin',1],['ngck',0]]){
  const h=await systemPerformanceFixture(t,{seed:false}),prepare=h.db.prepare.bind(h.db);let reads=0,release,timedOut=false;
  const gate=new Promise(resolve=>{release=resolve;}),timer=setTimeout(()=>{timedOut=true;release();},500);
  if(!expected)release();
  h.db.prepare=sql=>{const statement=prepare(sql),removed=sql.includes('FROM removed_attendance');if(removed||metadataKind(sql)==='connections'){const all=statement.all.bind(statement);statement.all=async()=>{if(removed){reads++;release();}await gate;return all();};}return statement;};
  const result=await h.get(actor);clearTimeout(timer);assert.equal(result.status,200);assert.equal(timedOut,false);assert.equal(reads,expected);assert.deepEqual(result.body.removedAttendance,[]);
 }
});
