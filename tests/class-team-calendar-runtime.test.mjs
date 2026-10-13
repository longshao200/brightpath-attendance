import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarHarness } from './support/calendar-lifecycle-runtime.mjs';
import { lessonCalendarState, lessonCalendarStatusLabel } from '../lib/lesson-calendar-state.mjs';
function team(t){const h=calendarHarness(t);h.sqlite.exec(`INSERT INTO teachers(id,english_name,email,status) VALUES('bob','Bob','bob@example.test','ACTIVE');
 INSERT INTO class_teachers(class_id,teacher_id) VALUES('class','bob');
 INSERT INTO teacher_calendar_connections(id,teacher_id,calendar_id,access_token,token_expires_at,calendar_sync_default_enabled) VALUES('bob-connection','bob','bob-calendar','fake-bob','2099-01-01',1);
 UPDATE lesson_instances SET status='ACTIVE',teacher_id=NULL WHERE id='source';UPDATE class_weekly_slots SET assignment_mode='TEAM' WHERE id='slot';`);return h;}
const links=h=>h.sqlite.prepare("SELECT * FROM lesson_calendar_links WHERE lesson_instance_id='source' ORDER BY teacher_id").all();
test('TEAM Regular creates distinct per-Teacher/calendar identities and retry never duplicates',async t=>{
 const h=team(t);const result=await h.sync.syncLessonToGoogle('source');assert.equal(result.status,'SYNCED');assert.equal(result.recipients.length,2);assert.equal(h.live().length,2);
 const saved=links(h);assert.deepEqual(saved.map(row=>row.teacher_id),['alice','bob']);assert.notEqual(saved[0].google_event_id,saved[1].google_event_id);
 await h.sync.syncLessonToGoogle('source');assert.deepEqual(links(h).map(row=>row.google_event_id),saved.map(row=>row.google_event_id));assert.equal(h.live().length,2);
});
test('TEAM ON/OFF/not-connected are individual; ON never proves synced',async t=>{
 const h=team(t);h.sqlite.exec("UPDATE teacher_calendar_connections SET calendar_sync_default_enabled=0 WHERE teacher_id='bob'");
 let result=await h.sync.syncLessonToGoogle('source');assert.equal(h.live().length,1);assert.equal(result.recipients.find(row=>row.teacherId==='bob').status,'OFF');
 h.sqlite.exec("DELETE FROM teacher_calendar_connections WHERE teacher_id='bob'");result=await h.sync.syncLessonToGoogle('source');assert.equal(result.recipients.find(row=>row.teacherId==='bob').status,'NOT_CONNECTED');assert.equal(h.live().length,1);
 const pending=lessonCalendarState({id:'source',class_id:'class',type:'REGULAR',teacher_id:null,calendar_sync_enabled:1},{calendar_sync_enabled:1},{assignment_mode:'TEAM'},[{class_id:'class',teacher_id:'bob',teacher_status:'ACTIVE'}],[{teacher_id:'bob',calendar_sync_default_enabled:1}],[]);
 assert.equal(pending.calendar_sync_status,'PENDING');assert.equal(lessonCalendarStatusLabel(pending.calendar_sync_status),'Calendar pending');
});
test('TEAM partial failure persists independently; retry preserves successful identity',async t=>{
 const h=team(t);h.failTeacher('bob');const result=await h.sync.syncLessonToGoogle('source');assert.equal(result.status,'FAILED');assert.equal(result.errorCode,'PARTIAL_FAILURE');assert.deepEqual(links(h).map(row=>row.sync_status),['SYNCED','FAILED']);
 const alice=links(h)[0].google_event_id;h.recover();await h.sync.syncLessonToGoogle('source');assert.equal(links(h)[0].google_event_id,alice);assert.equal(h.live().length,2);
});
test('FIXED and explicitly selected Extra target responsible B, even when A retries',async t=>{
 const h=team(t);h.sqlite.exec("UPDATE lesson_instances SET teacher_id='bob',type='EXTRA' WHERE id='source'");h.actor({id:'alice',teacherId:'alice',role:'TEACHER'});
 const result=await h.call({action:'retry_calendar_sync',classId:'class',occurrenceId:'source'});assert.equal(result.status,200);assert.equal(h.live().length,1);assert.deepEqual(links(h).map(row=>row.teacher_id),['bob']);
 assert.equal(h.requests[0].calendarId,'bob-calendar');
});
test('future legacy Substitute transitions by owned mapping cleanup without changing old fields/history',async t=>{
 const h=team(t);h.sqlite.exec("UPDATE lesson_instances SET teacher_id='alice',substitute_teacher_id='bob',substitute_reason='legacy evidence' WHERE id='source';UPDATE class_weekly_slots SET assignment_mode='FIXED' WHERE id='slot'");
 h.events.set('legacy-bob',{id:'legacy-bob',status:'confirmed',extendedProperties:{private:{brightpath_teacher_id:'bob'}}});h.sqlite.exec("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id,sync_status) VALUES('legacy','source','bob','bob-calendar','legacy-bob','SYNCED')");
 const before=h.row('source');await h.sync.syncLessonToGoogle('source');assert.deepEqual(h.row('source'),before);assert.equal(h.events.get('legacy-bob').status,'cancelled');assert.deepEqual(links(h).map(row=>row.teacher_id),['alice']);assert.equal(h.live().length,1);
});
test('team changes and cancel clean only captured owned events; failed cleanup retains evidence',async t=>{
 const h=team(t);await h.sync.syncLessonToGoogle('source');h.sqlite.exec("DELETE FROM class_teachers WHERE teacher_id='bob'");h.failTeacher('bob');
 assert.equal((await h.sync.syncLessonToGoogle('source')).status,'FAILED');assert.equal(links(h).find(row=>row.teacher_id==='bob').sync_status,'FAILED');h.recover();await h.sync.syncLessonToGoogle('source');assert.deepEqual(links(h).map(row=>row.teacher_id),['alice']);
 h.events.set('unowned',{id:'unowned',status:'confirmed'});await h.sync.deleteOwnedFutureGoogleEvent('source','2026-10-09');assert.equal(links(h).length,0);assert.equal(h.events.get('unowned').status,'confirmed');
});

test('FIXED Regular uses the saved responsible Teacher rather than the Class owner or retrying member',async t=>{
 const h=team(t);h.sqlite.exec("UPDATE lesson_instances SET teacher_id='bob' WHERE id='source';UPDATE class_weekly_slots SET assignment_mode='FIXED' WHERE id='slot'");h.actor({id:'alice',role:'TEACHER',teacherId:'alice'});
 assert.equal((await h.call({action:'retry_calendar_sync',classId:'class',occurrenceId:'source'})).status,200);assert.deepEqual(links(h).map(row=>row.teacher_id),['bob']);assert.equal(h.live().length,1);
});
test('TEAM retry touches only failed recipients and preserves successful mapping/event identity',async t=>{
 const h=team(t);h.failTeacher('bob');await h.sync.syncLessonToGoogle('source');const alice=links(h)[0];h.recover();const count=h.requests.length;
 await h.sync.syncLessonToGoogle('source',{operation:'retry_calendar_sync'});const retry=h.requests.slice(count);assert.ok(retry.length>0);assert.ok(retry.every(row=>row.calendarId==='bob-calendar'));assert.deepEqual(links(h)[0],alice);assert.equal(h.live().length,2);
});
for(const setting of ['class','lesson','teacher'])test(`${setting} OFF cleans only owned events; cleanup failure remains visible and retryable while OFF`,async t=>{
 const h=team(t);await h.sync.syncLessonToGoogle('source');h.failTeacher('bob');h.sqlite.exec(setting==='class'?"UPDATE classes SET calendar_sync_enabled=0":setting==='lesson'?"UPDATE lesson_instances SET calendar_sync_enabled=0 WHERE id='source'":"UPDATE teacher_calendar_connections SET calendar_sync_default_enabled=0 WHERE teacher_id='bob'");
 const result=await h.sync.syncLessonToGoogle('source');assert.equal(result.status,'FAILED');assert.equal(links(h).find(row=>row.teacher_id==='bob').sync_status,'FAILED');
 const projected=lessonCalendarState(h.row('source'),h.sqlite.prepare('SELECT * FROM classes').get(),{assignment_mode:'TEAM'},[{class_id:'class',teacher_id:'alice',teacher_status:'ACTIVE'},{class_id:'class',teacher_id:'bob',teacher_status:'ACTIVE'}],h.sqlite.prepare('SELECT * FROM teacher_calendar_connections').all(),links(h));assert.match(projected.calendar_sync_status,/FAILED/);
 h.recover();await h.sync.syncLessonToGoogle('source',{operation:'retry_calendar_sync'});assert.equal(links(h).some(row=>row.teacher_id==='bob'),false);assert.equal(h.live().length,setting==='teacher'?1:0);
});
for(const lock of ['OPEN','CLOSED','past'])test(`${lock}: historical legacy assignment, teacher snapshot and owned mapping remain untouched`,async t=>{
 const h=team(t);h.sqlite.exec("UPDATE lesson_instances SET teacher_id='alice',substitute_teacher_id='bob',substitute_reason='historic evidence' WHERE id='source'");await h.sync.syncLessonToGoogle('source');
 if(lock==='past')h.sqlite.exec("UPDATE lesson_instances SET lesson_date='2026-09-01' WHERE id='source'");else h.sqlite.exec(`INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,expires_at)VALUES('historical','source','class','bob','old-token','historical-code','${lock}','2099-01-01')`);
 const before=links(h),lesson=h.row('source'),calls=h.requests.length;h.sqlite.exec("DELETE FROM class_teachers WHERE teacher_id='bob'");assert.equal((await h.sync.syncLessonToGoogle('source')).status,'SKIPPED');assert.deepEqual(links(h),before);assert.deepEqual(h.row('source'),lesson);assert.equal(h.requests.length,calls);
});
test('future legacy transition receipts advance through more assignments than one maintenance batch',async t=>{
 const h=team(t);for(let i=0;i<3;i++)h.sqlite.exec(`INSERT INTO lesson_instances(id,class_id,teacher_id,substitute_teacher_id,substitute_reason,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('legacy-${i}','class','alice','bob','retain evidence','EXTRA','ACTIVE','2026-10-25','10:00','11:00',1)`);
 for(let i=0;i<3;i++)await h.maintenance(h.db,'2026-10-09',1);
 const receipts=h.sqlite.prepare("SELECT lesson_instance_id FROM lesson_calendar_policy_transitions WHERE lesson_instance_id LIKE 'legacy-%'").all();assert.equal(receipts.length,3);assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM lesson_instances WHERE id LIKE 'legacy-%' AND substitute_teacher_id='bob' AND substitute_reason='retain evidence'").get().n,3);
});
test('recipient calendar change retires only old owned identity and retry never duplicates the new event',async t=>{
 const h=team(t);await h.sync.syncLessonToGoogle('source');const old=links(h).find(row=>row.teacher_id==='bob');h.sqlite.exec("UPDATE teacher_calendar_connections SET calendar_id='new-bob-calendar' WHERE teacher_id='bob'");await h.sync.syncLessonToGoogle('source');assert.equal(h.events.get(old.google_event_id).status,'cancelled');const current=links(h).find(row=>row.teacher_id==='bob');assert.equal(current.google_calendar_id,'new-bob-calendar');assert.notEqual(current.google_event_id,old.google_event_id);await h.sync.syncLessonToGoogle('source');assert.equal(links(h).find(row=>row.teacher_id==='bob').google_event_id,current.google_event_id);assert.equal(h.live().length,2);
});

test('restored Zoom Replacement sync never cancels or rewrites its original Regular calendar event',async t=>{
 const h=team(t);await h.sync.syncLessonToGoogle('source');const source=h.row('source'),sourceLinks=links(h);const eventIds=sourceLinks.map(row=>row.google_event_id);const before=eventIds.map(id=>structuredClone(h.events.get(id)));
 h.sqlite.exec("UPDATE lesson_instances SET calendar_sync_enabled=1 WHERE id='replacement';INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata)VALUES('synthetic-restore','ZOOM_RESTORE_PROVIDER','LESSON_INSTANCE','replacement','{}')");
 assert.equal((await h.sync.syncLessonToGoogle('replacement',{operation:'restore_lesson'})).status,'SYNCED');assert.deepEqual(h.row('source'),source);assert.deepEqual(links(h),sourceLinks);assert.deepEqual(eventIds.map(id=>h.events.get(id)),before);assert.equal(h.requests.some(row=>row.method==='DELETE'&&eventIds.includes(row.eventId)),false);
});
