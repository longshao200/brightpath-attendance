// Local database/provider fixtures only. These are not staging latency claims.
// node scripts/measure-zoom-schedule-performance.mjs --root=/absolute/main/worktree
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {constructZoomClassPrefill} from '../lib/zoom-import-prefill.mjs';
const root=resolve(process.argv.find(a=>a.startsWith('--root='))?.slice(7)??'.');
const {zoomRepairFixture}=await import(pathToFileURL(`${root}/tests/support/zoom-repair-runtime.mjs`));
function counter(h){let queries=0,batches=0,batched=0;const prepare=h.db.prepare.bind(h.db),batch=h.db.batch.bind(h.db);h.db.prepare=sql=>{queries++;return prepare(sql);};h.db.batch=entries=>{batches++;batched+=entries.length;return batch(entries);};return()=>{const result={sql_statements:queries,database_scopes:queries-batched+batches};queries=batches=batched=0;return result;};}
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
for(const actor of ['qa-admin','ngck'])test(`Schedule ${actor}`,async t=>{
 const h=await zoomRepairFixture(t);
 for(let n=1;n<=28;n++)await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES(?,'qa-fixed','qa-fixed-slot','qa-junwei','REGULAR','ACTIVE',?,'09:00','10:00')",['source-'+n,h.deps.addDays(h.date,n)]);
 const count=counter(h),samples=[];
 for(let n=0;n<3;n++){count();const started=performance.now(),r=await h.call(actor,'zoom-schedule');assert.equal(r.status,200);samples.push({...count(),ms:Math.round(performance.now()-started),sources:r.body.replacementSourceLessons.length});}
 assert.equal(h.calls.length,0);console.log(JSON.stringify({root,flow:'Schedule',actor,samples,median_ms:median(samples.map(s=>s.ms)),provider_requests:0}));
});
test('Approve imported Extra',async t=>{
 const h=await zoomRepairFixture(t),day=h.date;
 h.meetings.set('ZOOM_ACCOUNT_1:9191',{id:9191,host_id:'qa-host',topic:'Imported Math',type:8,timezone:'Asia/Kuala_Lumpur',start_time:`${day}T18:00:00+08:00`,duration:60,join_url:'https://zoom.us/j/9191',recurrence:{type:2,repeat_interval:1,weekly_days:String(new Date(day+'T00:00:00Z').getUTCDay()+1),end_times:50},occurrences:[]});
 const draft=constructZoomClassPrefill({providerAccountKey:'ZOOM_ACCOUNT_1',meetingId:'9191',hostId:'qa-host',topic:'Imported Math',weeklySchedules:[{startDate:day,startTime:'18:00',endTime:'19:00'}]},()=>crypto.randomUUID());draft.teacherIds=['qa-ngck'];draft.weeklySlots.forEach(s=>s.teacherIds=['qa-ngck']);
 const imported=await h.call('ngck','app',{action:'add_class',...draft,subject:'Math',startDate:day,calendarSyncEnabled:false});assert.equal(imported.status,201);
 const count=counter(h),samples=[];
 for(let n=0;n<3;n++){
  const bookingId=crypto.randomUUID(),date=h.deps.addDays(day,n);
  assert.equal((await h.call('ngck','zoom-schedule',{action:'submit',bookingId,classId:imported.body.id,teacherId:'qa-ngck',type:'EXTRA',lessonDate:date,startTime:'20:00',endTime:'21:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false})).status,201);
  await h.drain();count();h.calls.length=0;const started=performance.now();const r=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId,providerAccountKey:'ZOOM_ACCOUNT_1'});assert.equal(r.status,200,JSON.stringify(r));
  samples.push({...count(),ms:Math.round(performance.now()-started),provider_requests:h.calls.length,provider_methods:h.calls.map(c=>c.method)});await h.drain();
 }
 console.log(JSON.stringify({root,flow:'Imported Extra Approve',actor:'qa-admin',samples,median_ms:median(samples.map(s=>s.ms))}));
});
