// Owner decisions 2026-12-22:
// R1  a cancelled Zoom Replacement whose original Regular stayed REPLACED is restored automatically by the worker.
// R2  a PENDING Replacement whose approval stopped part way can be Soft Cancelled (BrightPath only, Zoom untouched),
//     but only while the original Zoom lesson is still untouched.
// E1  cancelling a Zoom lesson (or withdrawing a pending Zoom request) emails the Class Teachers and the Main Admins.
import { sourceOf } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {compile} from './support/route-runtime.mjs';
import {zoomRestoreFixture,FakeZoomError} from './support/zoom-restore-runtime.mjs';

const strip=s=>s.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const read=p=>readFile(new URL(`../${p}`,import.meta.url),'utf8').then(strip);
const [recoverySource,cancellationSource,bookingSource,emailSource]=await Promise.all(['lib/zoom-replacement-source-recovery.ts','lib/zoom-replacement-cancellation.ts','lib/zoom-replacement-booking-lifecycle.ts','lib/zoom-approval-email.ts'].map(read));

function sqliteDb(t,schema){
  const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec(schema);
  const db={sqlite,prepare(sql){let bindings=[];return{
    bind(...values){bindings=values.map(v=>v===undefined?null:v);return this;},
    async first(){return sqlite.prepare(sql).get(...bindings)??null;},
    async all(){return{results:sqlite.prepare(sql).all(...bindings)};},
    async run(){return{meta:{changes:Number(sqlite.prepare(sql).run(...bindings).changes)}};},
  };},
    async batch(statements){sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
  return db;
}

// ---------- R1: automatic original-Regular recovery ----------
function recoveryWorker(h){
  const getDb=h.deps.getDb;
  const identity=compile(cancellationSource,{getDb},'return replacementCancellationIdentity;');
  return compile(recoverySource,{...h.deps,getDb,replacementCancellationIdentity:identity,restoreZoomClassOccurrence:h.sync.restoreZoomClassOccurrence,
    malaysiaLessonTiming:()=>({ended:false}),weekdayFromCalendarDate:date=>new Date(date+'T00:00:00Z').getUTCDay()},'return retryBlockedReplacementSources;');
}
const lesson=(h,id)=>h.sqlite.prepare('SELECT * FROM lesson_instances WHERE id=?').get(id);

test('R1 worker restores the original Regular after a blocked Replacement cancel, once, with no extra Zoom delete',async t=>{
  const h=zoomRestoreFixture(t);h.replacement();
  h.fail=c=>c.method==='CREATE'?new FakeZoomError(403,200):null;
  const first=await h.cancel('synthetic-replacement');
  assert.equal(first.body.cancellationStatus,'CANCELLED');assert.equal(lesson(h,'synthetic-regular').status,'REPLACED','reproduces the stuck original');
  h.fail=null;
  const retry=recoveryWorker(h),restored=[];
  const deletesBefore=h.calls.filter(c=>c.method==='DELETE').length;
  const results=await retry(h.db,{attendanceConflict:async()=>null,onRestored:id=>restored.push(id)},Date.now());
  assert.deepEqual(results.map(r=>[r.replacementId,r.classId,r.status]),[['synthetic-replacement','qa-class','RESTORED']]);
  assert.equal(lesson(h,'synthetic-regular').status,'ACTIVE');assert.deepEqual(restored,['synthetic-regular']);
  assert.equal(lesson(h,'synthetic-replacement').status,'CANCELLED','the Replacement stays cancelled');
  assert.equal(h.calls.filter(c=>c.method==='DELETE').length,deletesBefore,'recovery never deletes again');
  assert.deepEqual(await retry(h.db,{attendanceConflict:async()=>null,onRestored:()=>{}},Date.now()+3_600_000),[],'nothing left to retry');
});

test('R1 worker waits between attempts and never restores over protected Attendance',async t=>{
  const h=zoomRestoreFixture(t);h.replacement();
  h.fail=c=>c.method==='CREATE'?new FakeZoomError(403,200):null;
  await h.cancel('synthetic-replacement');h.fail=null;
  const retry=recoveryWorker(h),now=Date.now(),protectedAttendance=async()=>({error:'Synthetic protected Attendance'});
  const one=await retry(h.db,{attendanceConflict:protectedAttendance,onRestored:()=>assert.fail('must not restore')},now);
  assert.equal(one.length,1);assert.notEqual(one[0].status,'RESTORED');assert.equal(lesson(h,'synthetic-regular').status,'REPLACED');
  assert.deepEqual(await retry(h.db,{attendanceConflict:protectedAttendance,onRestored:()=>{}},now+60_000),[],'no second attempt within the gap');
  const state=JSON.parse(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE id='replacement-source-auto-retry:synthetic-replacement'").get().metadata);
  assert.deepEqual(state,{attempts:1,lastAt:now});
  const two=await retry(h.db,{attendanceConflict:async()=>null,onRestored:()=>{}},now+5*60_000);
  assert.equal(two[0].status,'RESTORED');assert.equal(lesson(h,'synthetic-regular').status,'ACTIVE');
});

// ---------- R2: soft cancel of a stuck PENDING Replacement ----------
const bookingSchema=`CREATE TABLE zoom_booking_requests(id TEXT PRIMARY KEY,lesson_type TEXT,status TEXT,provider_status TEXT,provider_account_key TEXT,provider_meeting_id TEXT,updated_at TEXT);
  CREATE TABLE audit_logs(id TEXT PRIMARY KEY,account_id TEXT,action TEXT NOT NULL,entity_type TEXT,entity_id TEXT,metadata TEXT);`;
function softCancelFixture(t,receipts){
  const db=sqliteDb(t,bookingSchema);
  db.sqlite.exec("INSERT INTO zoom_booking_requests VALUES('b1','REPLACEMENT','PENDING','FAILED','ZOOM_ACCOUNT_2','9001',NULL)");
  for(const [id,action,metadata] of receipts)db.sqlite.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata) VALUES(?,?,?,?,?)').run(id,action,'X','b1',JSON.stringify(metadata));
  return {db,softCancel:compile(bookingSource,{getDb:()=>db},'return softCancelPendingZoomReplacement;')};
}
const bookingStatus=db=>db.sqlite.prepare("SELECT status FROM zoom_booking_requests WHERE id='b1'").get().status;
const lockOwner=(db,id)=>JSON.parse(db.sqlite.prepare('SELECT metadata FROM audit_logs WHERE id=?').get(id).metadata).owner;

test('R2 soft cancel keeps the created Zoom meeting on record and frees only this booking\'s series lock',async t=>{
  const {db,softCancel}=softCancelFixture(t,[
    ['zoom-replacement-booking:b1','ZOOM_REPLACEMENT_BOOKING',{phase:'MEETING_VERIFIED'}],
    ['zoom-v3-lock:ZOOM_ACCOUNT_1:101','ZOOM_LIFECYCLE_V3',{owner:'zoom-v3-cross:b1'}],
    ['zoom-v3-lock:ZOOM_ACCOUNT_1:202','ZOOM_LIFECYCLE_V3',{owner:'zoom-v3-cross:other'}],
  ]);
  assert.deepEqual(await softCancel('b1','admin'),{ok:true,retainedZoomMeetingId:'9001'});
  assert.equal(bookingStatus(db),'CANCELLED');
  assert.equal(lockOwner(db,'zoom-v3-lock:ZOOM_ACCOUNT_1:101'),null);
  assert.equal(lockOwner(db,'zoom-v3-lock:ZOOM_ACCOUNT_1:202'),'zoom-v3-cross:other','another operation keeps its lock');
  const audit=JSON.parse(db.sqlite.prepare("SELECT metadata FROM audit_logs WHERE id='zoom-booking-soft-cancel:b1'").get().metadata);
  assert.equal(audit.retainedZoomMeetingId,'9001');
  assert.equal((await softCancel('b1','admin')).ok,false,'a second cancel changes nothing');
});

for(const [label,receipt] of [
  ['legacy original removal started',['zoom-replacement-booking:b1','ZOOM_REPLACEMENT_BOOKING',{phase:'CANCELLING_SOURCE'}]],
  ['legacy original removal confirmed',['zoom-replacement-booking:b1','ZOOM_REPLACEMENT_BOOKING',{phase:'SOURCE_CONFIRMED'}]],
  ['V3 occurrence move claimed',['zoom-v3:booking-b1','ZOOM_LIFECYCLE_V3',{phase:'MUTATING'}]],
])test(`R2 soft cancel is refused once the original Zoom lesson was touched: ${label}`,async t=>{
  const {db,softCancel}=softCancelFixture(t,[receipt]);
  const result=await softCancel('b1','admin');
  assert.equal(result.ok,false);assert.match(result.error,/Retry Approve/);assert.equal(bookingStatus(db),'PENDING');
});

test('R2 soft cancel waits when the new meeting\'s creation answer was lost (unknown meeting), but not once it is known',async t=>{
  const lost=softCancelFixture(t,[['zoom-replacement-provider:b1','ZOOM_RESTORE_PROVIDER',{phase:'CREATING'}]]);
  const refused=await lost.softCancel('b1','admin');
  assert.equal(refused.code,'ZOOM_PROVIDER_RECONCILIATION_REQUIRED');assert.equal(bookingStatus(lost.db),'PENDING');
  const known=softCancelFixture(t,[['zoom-replacement-provider:b1','ZOOM_RESTORE_PROVIDER',{phase:'VERIFIED',meetingId:'9001'}]]);
  assert.equal((await known.softCancel('b1','admin')).ok,true);assert.equal(bookingStatus(known.db),'CANCELLED');
});

test('R2 soft cancel is allowed while a V3 receipt is only PREPARED',async t=>{
  const {db,softCancel}=softCancelFixture(t,[['zoom-v3:booking-b1','ZOOM_LIFECYCLE_V3',{phase:'PREPARED'}],['zoom-v3-lock:ZOOM_ACCOUNT_2:7','ZOOM_LIFECYCLE_V3',{owner:'zoom-v3:booking-b1'}]]);
  assert.equal((await softCancel('b1','admin')).ok,true);assert.equal(bookingStatus(db),'CANCELLED');assert.equal(lockOwner(db,'zoom-v3-lock:ZOOM_ACCOUNT_2:7'),null);
});

test('R2 route sends every Replacement cancel through the guarded soft cancel',async()=>{
  const route=await readFile(new URL('../app/api/zoom-schedule/route.ts',import.meta.url),'utf8');
  const cancel=route.slice(route.indexOf('if (body.action === "cancel")'));
  assert.ok(cancel.indexOf('softCancelPendingZoomReplacement')<cancel.indexOf('provider resources'),'Replacements are handled before the old refusal');
});

// ---------- E1: cancellation emails ----------
const emailSchema=`CREATE TABLE classes(id TEXT PRIMARY KEY,name TEXT,teacher_id TEXT,platform_type TEXT);
  CREATE TABLE class_weekly_slots(id TEXT PRIMARY KEY,class_id TEXT,platform_type TEXT);
  CREATE TABLE class_teachers(class_id TEXT,teacher_id TEXT);
  CREATE TABLE teachers(id TEXT PRIMARY KEY,english_name TEXT,email TEXT,status TEXT);
  CREATE TABLE accounts(id TEXT PRIMARY KEY,role TEXT,status TEXT,teacher_id TEXT,recovery_email TEXT);
  CREATE TABLE lesson_instances(id TEXT PRIMARY KEY,class_id TEXT,class_slot_id TEXT,teacher_id TEXT,type TEXT,status TEXT,lesson_date TEXT,start_time TEXT,end_time TEXT,reason TEXT,platform_type TEXT,updated_at TEXT,team_assignment INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE zoom_booking_requests(id TEXT PRIMARY KEY,class_id TEXT,teacher_id TEXT,lesson_type TEXT,lesson_date TEXT,start_time TEXT,end_time TEXT,status TEXT,approved_lesson_id TEXT,updated_at TEXT,team_assignment INTEGER NOT NULL DEFAULT 0);
  INSERT INTO classes VALUES('zc','Zoom Maths','t1','ZOOM'),('rc','Room Maths','t1','CLASSROOM');
  INSERT INTO class_teachers VALUES('zc','t2');
  INSERT INTO teachers VALUES('t1','Alice','alice@example.test','ACTIVE'),('t2','Bob','bob@example.test','ACTIVE');
  INSERT INTO accounts VALUES('a-t1','TEACHER','ACTIVE','t1',NULL),('a-t2','TEACHER','ACTIVE','t2',NULL),('a-admin','MAIN_ADMIN','ACTIVE',NULL,'admin@example.test'),('a-admin2','MAIN_ADMIN','ACTIVE',NULL,NULL);`;
function emailFixture(t){
  const db=sqliteDb(t,emailSchema),sent=[];
  const service=compile(emailSource,{lessonPlatformTypeSql:(li='li',ws='ws',c='c')=>`COALESCE(${li}.platform_type,${ws}.platform_type,${c}.platform_type)`,
    zoomMeetingJoinUrl:()=>null,usableNotificationEmail:v=>typeof v==='string'&&v.includes('@')?v:null,
    deliverZoomNotification:async(_db,_runtime,event,requestId,accountId,recipient,message,variant)=>{sent.push({event,requestId,accountId,recipient,variant,subject:message.subject,text:message.text});}},
    'return {notifyCancelledZoomLesson,notifyCancelledZoomBooking};');
  return {db,sent,...service};
}

test('E1 a cancelled Zoom lesson emails the Class Teachers and the Main Admins, keyed to this cancellation',async t=>{
  const {db,sent,notifyCancelledZoomLesson}=emailFixture(t);
  db.sqlite.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,reason,platform_type,updated_at) VALUES('l1','zc',NULL,'t1','REGULAR','CANCELLED','2026-12-30','09:00:00','10:00:00','Cancelled by Teacher',NULL,'2026-12-22 10:00:00')");
  await notifyCancelledZoomLesson(db,{},'l1');
  assert.deepEqual(sent.map(s=>s.recipient).sort(),['admin@example.test','alice@example.test','bob@example.test'],'an admin without an email is skipped');
  assert.ok(sent.every(s=>s.event==='approved'&&s.requestId==='l1'&&s.variant==='cancelled-20261222100000'));
  assert.match(sent[0].text,/Zoom Maths[\s\S]*Date: 2026-12-30[\s\S]*09:00–10:00[\s\S]*Reason: Cancelled by Teacher[\s\S]*Status: Cancelled/);
  db.sqlite.exec("UPDATE lesson_instances SET updated_at='2026-12-23 08:00:00' WHERE id='l1'");sent.length=0;
  await notifyCancelledZoomLesson(db,{},'l1');
  assert.ok(sent.every(s=>s.variant==='cancelled-20261223080000'),'a later cancel after a Restore gets its own key');
});

test('E1 no email for a lesson that is not cancelled or not on Zoom',async t=>{
  const {db,sent,notifyCancelledZoomLesson}=emailFixture(t);
  db.sqlite.exec(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,reason,platform_type,updated_at) VALUES('active','zc',NULL,'t1','REGULAR','ACTIVE','2026-12-30','09:00','10:00',NULL,NULL,'x'),
    ('room','rc',NULL,'t1','REGULAR','CANCELLED','2026-12-30','09:00','10:00',NULL,NULL,'x'),
    ('meet','zc',NULL,'t1','EXTRA','CANCELLED','2026-12-30','09:00','10:00',NULL,'GOOGLE_MEET','x')`);
  for(const id of ['active','room','meet','missing'])await notifyCancelledZoomLesson(db,{},id);
  assert.deepEqual(sent,[]);
});

test('E1 a withdrawn pending Zoom request emails both sides; an approved booking does not use this notice',async t=>{
  const {db,sent,notifyCancelledZoomBooking}=emailFixture(t);
  db.sqlite.exec(`INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,status,approved_lesson_id,updated_at) VALUES('p1','zc','t2','REPLACEMENT','2026-12-31','20:00','21:00','CANCELLED',NULL,'2026-12-22 11:00:00'),
    ('done','zc','t2','EXTRA','2026-12-31','20:00','21:00','CANCELLED','lesson-x','2026-12-22 11:00:00'),
    ('open','zc','t2','EXTRA','2026-12-31','20:00','21:00','PENDING',NULL,'2026-12-22 11:00:00')`);
  for(const id of ['p1','done','open'])await notifyCancelledZoomBooking(db,{},id);
  assert.deepEqual(sent.map(s=>s.requestId+':'+s.recipient).sort(),['p1:admin@example.test','p1:alice@example.test','p1:bob@example.test']);
  assert.match(sent[0].text,/pending Replacement class request[\s\S]*cancelled before approval/);
});

test('E1 cancel email is wired to every cancel path',async()=>{
  const [app,schedule]=await Promise.all(['app/api/app/route.ts','app/api/zoom-schedule/route.ts'].map(sourceOf));
  const post=app.slice(app.indexOf('export async function POST'),app.indexOf('async function handleAppPost'));
  assert.match(post,/handleAppPost\(request, seen\)/);assert.match(post,/cancel_lesson[\s\S]*deferCancelledLessonEmail/);
  assert.doesNotMatch(post,/request\.clone\(\)\.json/,'the body is parsed once');
  const cancel=schedule.slice(schedule.indexOf('if (body.action === "cancel")'),schedule.indexOf('Unsupported Zoom booking action'));
  assert.equal(cancel.match(/deferCancellationEmail\(db, bookingId\)/g).length,2);
});
