import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {compile} from './support/route-runtime.mjs';
import {zoomMeetingJoinUrl} from '../lib/zoom-schedule-projection.mjs';
const strip=source=>source.replace(/^import[\s\S]*?;\n/gm,'').replace(/^export /gm,'');
const source=strip(await readFile(new URL('../lib/zoom-restore-provider.ts',import.meta.url),'utf8'));
const adapter=strip(await readFile(new URL('../lib/postgres-d1-adapter.ts',import.meta.url),'utf8'));
const {translateSqlForPostgres}=compile(adapter,{types:{setTypeParser(){}}},'return {translateSqlForPostgres};');
test('PostgreSQL restore ledger survives response loss/recreated service and CAS prevents duplicate meeting creation',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());await pg.exec('CREATE TABLE audit_logs(id text PRIMARY KEY,account_id text,action text,entity_type text,entity_id text,metadata text);');
 const db={prepare(sql){let values=[];const query=async()=>{const r=await pg.query(translateSqlForPostgres(sql),values);return{results:r.rows,meta:{changes:r.affectedRows??0}};};return{bind(...v){values=v;return this;},first:async()=> (await query()).results[0]??null,all:query,run:query};}};
 const meetings=new Map();let posts=0,lost=true;
 const deps={getDb:()=>db,zoomMeetingJoinUrl,getZoomAccessToken:async()=> 'synthetic',listZoomUsers:async()=>({data:{users:[{id:'synthetic-host',type:2}]}}),
  createZoomMeeting:async(account,token,host,input)=>{posts++;const meeting={id:1001,host_id:host,agenda:input.agenda,type:2,duration:60,start_time:'2099-10-18T02:00:00Z',join_url:'https://zoom.us/j/1001'};meetings.set(1001,meeting);if(lost){lost=false;throw new Error('Synthetic lost response');}return{data:meeting};},
  listZoomMeetings:async()=>({data:{meetings:[...meetings.values()]}}),getZoomMeeting:async(account,token,id)=>({data:meetings.get(id)}),ZoomApiError:class extends Error{},
 };
 const options={key:'synthetic-operation',entityId:'synthetic-lesson',entityType:'LESSON_INSTANCE',classId:'synthetic-class',actorId:'synthetic-admin',providerAccountKey:'ZOOM_ACCOUNT_1',oldMeetingId:'101',input:{topic:'Synthetic restore',startTime:'2099-10-18T10:00:00',timezone:'Asia/Kuala_Lumpur',duration:60},guard:async()=>true};
 const service=()=>compile(source,deps,'return {createFreshZoomRestoreMeeting};');
 await assert.rejects(service().createFreshZoomRestoreMeeting(options),/lost response/);assert.equal(posts,1);
 const results=await Promise.allSettled([service().createFreshZoomRestoreMeeting(options),service().createFreshZoomRestoreMeeting(options)]);assert.ok(results.some(r=>r.status==='fulfilled'));
 assert.equal((await service().createFreshZoomRestoreMeeting(options)).zoomMeetingId,'1001');assert.equal(posts,1);
 const row=await db.prepare('SELECT metadata FROM audit_logs WHERE id=?').bind(options.key).first();assert.equal(JSON.parse(row.metadata).phase,'VERIFIED');
});

test('PostgreSQL Replacement cancellation receipt confirms lost DELETE and survives recreated service without another DELETE',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());await pg.exec(`CREATE TABLE audit_logs(id text PRIMARY KEY,account_id text,action text,entity_type text,entity_id text,metadata text);
 CREATE TABLE classes(id text,status text);CREATE TABLE lesson_instances(id text,class_id text,type text,status text,replaces_lesson_id text);CREATE TABLE attendance_sessions(lesson_instance_id text,status text);
 CREATE TABLE zoom_booking_requests(id text,class_id text,approved_lesson_id text,provider_account_key text,provider_meeting_id text,provider_status text,updated_at text);
 INSERT INTO classes VALUES('synthetic-class','ACTIVE');INSERT INTO lesson_instances VALUES('synthetic-replacement','synthetic-class','REPLACEMENT','ACTIVE','synthetic-original');
 INSERT INTO zoom_booking_requests VALUES('synthetic-booking','synthetic-class','synthetic-replacement','ZOOM_ACCOUNT_2','202','BOOKED',NULL);`);
 const db={prepare(sql){let values=[];const query=async()=>{const r=await pg.query(translateSqlForPostgres(sql),values);return{results:r.rows,meta:{changes:r.affectedRows??0}};};return{bind(...v){values=v;return this;},first:async()=> (await query()).results[0]??null,all:query,run:query};}};
 let deletes=0,absent=false;class FakeError extends Error{constructor(){super('Synthetic absent');this.zoomCode=3001;}}
 const helper=strip(await readFile(new URL('../lib/zoom-replacement-cancellation.ts',import.meta.url),'utf8'));
 const service=()=>compile(helper,{getDb:()=>db,ZoomApiError:FakeError,getZoomAccessToken:async()=> 'synthetic',deleteZoomMeeting:async()=>{deletes++;absent=true;throw new Error('Synthetic lost DELETE response');},getZoomMeeting:async()=>{if(absent)throw new FakeError();return{data:{id:202}};}},'return confirmZoomReplacementCancellation;');
 const replacement=await db.prepare('SELECT * FROM lesson_instances WHERE id=?').bind('synthetic-replacement').first();const first=await service()(replacement,'synthetic-admin');
 await pg.exec("UPDATE lesson_instances SET status='CANCELLED'");const cancelled={...replacement,status:'CANCELLED'};const retry=await service()(cancelled,'synthetic-admin');assert.equal(retry.operationId,first.operationId);assert.equal(retry.cancellationStatus,'CONFIRMED');assert.equal(deletes,1);
});
