import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { calendarHarness, routeSource } from './support/calendar-lifecycle-runtime.mjs';
import { calendarLifecycleNotice } from '../lib/calendar-lifecycle-feedback.mjs';
const remove = {action:'cancel_lesson',classId:'class',occurrenceId:'replacement',lessonDate:'2026-10-12'};
const retry = {action:'retry_calendar_sync',classId:'class',occurrenceId:'source'};

for(const connected of [true,false]) test(`Remove Replacement restores only its precise Regular; connected=${connected}`,async t=>{
  const h=calendarHarness(t,{connected});const sibling=h.row('sibling');
  const result=await h.call(remove);assert.equal(result.status,200);assert.equal(h.row('source').status,'ACTIVE');assert.equal(h.row('replacement').status,'CANCELLED');
  assert.deepEqual(h.row('sibling'),sibling);assert.equal(result.body.calendarSync,connected?'PENDING':'NOT_CONNECTED');
  await h.drain();assert.equal(h.live().length,connected?1:0);assert.equal(h.requests.length,connected?1:0);
  if(connected)assert.equal(h.live()[0].extendedProperties.private.brightpath_lesson_instance_id,'source');
  else assert.match(calendarLifecycleNotice(remove.action,result.body),/Regular lesson restored\.[\s\S]*not connected[\s\S]*Auto Sync On does not connect/);
});
test('Remove retry restores the missing source event after failure without touching a same-date Slot',async t=>{
  const h=calendarHarness(t);const sibling=h.row('sibling');h.fail();
  await h.call(remove);await h.drain();assert.equal(h.link('source').sync_status,'FAILED');assert.equal(h.row('source').status,'ACTIVE');
  h.recover();const repeated=await h.call(remove);assert.equal(repeated.body.unchanged,true);await h.drain();
  assert.equal(h.link('source').sync_status,'SYNCED');assert.deepEqual(h.row('sibling'),sibling);assert.equal(h.live().length,1);
  const id=h.link('source').google_event_id;await h.call(remove);await h.drain();assert.equal(h.link('source').google_event_id,id);assert.equal(h.live().length,1);
});
test('an old deleted source mapping rotates only its Google generation',async t=>{
  const h=calendarHarness(t);h.events.set('old-source',{id:'old-source',status:'cancelled'});
  h.sqlite.exec("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id,sync_status) VALUES('old-generation','source','alice','primary','old-source','SYNCED')");
  await h.call(remove);await h.drain();assert.equal(h.row('source').id,'source');assert.notEqual(h.link('source').id,'old-generation');
  assert.deepEqual(h.requests.map(r=>r.method),['PATCH','POST']);assert.equal(h.live().length,1);
  const id=h.link('source').google_event_id;await h.call(retry);assert.equal(h.link('source').google_event_id,id);assert.equal(h.live().length,1);
});
test('repeated Remove cannot reactivate a source cancelled independently after the first removal',async t=>{
  const h=calendarHarness(t);await h.call(remove);await h.drain();h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='source'");
  const count=h.requests.length;await h.call(remove);await h.drain();assert.equal(h.row('source').status,'CANCELLED');assert.equal(h.requests.length,count);
});
for(const connected of [true,false]) test(`Archive/Restore retains materialized identity and connection truth; connected=${connected}`,async t=>{
  const h=calendarHarness(t,{connected});h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='source'; UPDATE lesson_instances SET status='CANCELLED' WHERE id='replacement'");
  if(connected){await h.sync.syncLessonToGoogle('source');await h.sync.syncLessonToGoogle('sibling');}
  assert.equal((await h.call({action:'remove_class',classId:'class'})).status,200);assert.equal(h.sqlite.prepare('SELECT status FROM classes').get().status,'ARCHIVED');assert.equal(h.live().length,0);
  const restored=await h.call({action:'restore_class',classId:'class'});assert.equal(restored.status,200);assert.equal(restored.body.calendarSync,connected?'PENDING':'NOT_CONNECTED');await h.drain();
  const lessons=h.sqlite.prepare("SELECT id,calendar_sync_enabled FROM lesson_instances WHERE type='REGULAR' AND status='ACTIVE' ORDER BY id").all();
  assert.equal(lessons.length,16);assert.ok(lessons.every(l=>l.calendar_sync_enabled===1));assert.equal(h.row('source').id,'source');assert.equal(h.row('replacement').status,'CANCELLED');assert.equal(h.live().length,connected?16:0);
  const ids=lessons.map(l=>l.id);await h.call({action:'restore_class',classId:'class'});await h.drain();assert.deepEqual(h.sqlite.prepare("SELECT id FROM lesson_instances WHERE type='REGULAR' AND status='ACTIVE' ORDER BY id").all().map(l=>l.id),ids);assert.equal(h.live().length,connected?16:0);
  if(!connected){assert.equal(h.requests.length,0);h.connect();await h.call({action:'retry_calendar_sync',classId:'class'});assert.equal(h.live().length,16);}
});
test('Restore failure is persisted and Calendar-only retry recovers without duplicate live events',async t=>{
  const h=calendarHarness(t);h.sqlite.exec("UPDATE classes SET status='ARCHIVED'; UPDATE lesson_instances SET status='ACTIVE' WHERE id='source'; UPDATE lesson_instances SET status='CANCELLED' WHERE id='replacement'");
  h.fail(403,'insufficientPermissions');const restored=await h.call({action:'restore_class',classId:'class'});assert.equal(restored.body.restored,true);await h.drain();
  assert.equal(h.link('source').sync_status,'FAILED');const failed=await h.call({action:'retry_calendar_sync',classId:'class'});assert.equal(failed.body.calendarSync,'FAILED');assert.equal(failed.body.calendarReconnectRequired,true);
  assert.match(calendarLifecycleNotice('retry_calendar_sync',failed.body),/Reconnect Google Calendar/);
  h.recover();const recovered=await h.call({action:'retry_calendar_sync',classId:'class'});assert.equal(recovered.body.calendarSync,'SYNCED');assert.equal(h.live().length,16);
  const mappings=h.sqlite.prepare('SELECT lesson_instance_id,google_event_id FROM lesson_calendar_links ORDER BY lesson_instance_id').all();
  await h.call({action:'retry_calendar_sync',classId:'class'});assert.equal(h.live().length,16);assert.deepEqual(h.sqlite.prepare('SELECT lesson_instance_id,google_event_id FROM lesson_calendar_links ORDER BY lesson_instance_id').all(),mappings);
});
test('creation before failed mapping persistence retries the same event via POST conflict/PATCH',async t=>{
  const h=calendarHarness(t);h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='source'; CREATE TRIGGER fail_mapping BEFORE UPDATE OF google_event_id ON lesson_calendar_links WHEN NEW.sync_status='SYNCED' BEGIN SELECT RAISE(ABORT,'fixture mapping write'); END");
  const first=await h.call(retry);assert.equal(first.body.calendarSync,'FAILED');assert.equal(h.live().length,1);assert.equal(h.link('source').sync_status,'FAILED');
  h.sqlite.exec('DROP TRIGGER fail_mapping');const next=await h.call(retry);assert.equal(next.body.calendarSync,'SYNCED');assert.equal(h.live().length,1);assert.deepEqual(h.requests.map(r=>r.method),['POST','POST','PATCH']);
});
test('exact retry respects connection, per-lesson and Class opt-out, and no account default overrides them',async t=>{
  const h=calendarHarness(t,{connected:false});h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='source'");
  assert.equal((await h.call(retry)).body.calendarSync,'NOT_CONNECTED');assert.equal(h.requests.length,0);h.connect();
  h.sqlite.exec("UPDATE classes SET calendar_sync_enabled=0");assert.equal((await h.call(retry)).body.calendarSync,'SKIPPED');
  h.sqlite.exec("UPDATE classes SET calendar_sync_enabled=1; UPDATE lesson_instances SET calendar_sync_enabled=0 WHERE id='source'");assert.equal((await h.call(retry)).body.calendarSync,'SKIPPED');assert.equal(h.requests.length,0);
});
test('retry excludes completed, cancelled, replaced, past and foreign/sibling identities and denies outsiders',async t=>{
  const h=calendarHarness(t);for(const status of ['REPLACED','CANCELLED','COMPLETED']){h.sqlite.prepare("UPDATE lesson_instances SET status=? WHERE id='source'").run(status);assert.equal((await h.call(retry)).status,409);}
  h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE',lesson_date='2026-10-01' WHERE id='source'");assert.equal((await h.call(retry)).status,409);
  h.actor({id:'outsider',role:'TEACHER',teacherId:'outsider'});assert.equal((await h.call(retry)).status,403);assert.equal(h.requests.length,0);
});
test('lifecycle failures are visible in the existing authoritative Class status SQL',async t=>{
  const h=calendarHarness(t);h.fail();await h.call(remove);await h.drain();
  const expression=routeSource.match(/CASE WHEN c.calendar_sync_enabled=0 THEN 'CALENDAR_OFF'[\s\S]*?END AS calendar_status/)[0].replaceAll('CURRENT_DATE',"'2026-10-09'");
  const state=()=>h.sqlite.prepare(`SELECT ${expression} FROM classes c`).get().calendar_status;
  assert.equal(state(),'SYNC_FAILED');h.sqlite.exec('DELETE FROM teacher_calendar_connections');assert.equal(state(),'NOT_CONNECTED');h.sqlite.exec('UPDATE classes SET calendar_sync_enabled=0');assert.equal(state(),'CALENDAR_OFF');
});
test('UI exposes Calendar-only Class and precise lesson retry and separates preference from connection',async()=>{
  const page=await readFile(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
  assert.match(page,/Retry Calendar sync/);assert.match(page,/LessonCalendarIndicator/);assert.match(page,/occurrenceId \? \{ occurrenceId \}/);
  assert.match(calendarLifecycleNotice('restore_class',{calendarSync:'NOT_CONNECTED',calendarNotConnected:true}),/Class restored\.[\s\S]*Auto Sync On does not connect/);
  const retrySource=routeSource.slice(routeSource.indexOf('case "retry_calendar_sync"'),routeSource.indexOf('case "permanent_delete_class"'));
  assert.doesNotMatch(retrySource,/reconcileZoom|ZoomClass|materializeFutureRegularLessons|UPDATE lesson_instances/);
});

test('connected account with expired unusable tokens reports lifecycle failure and reconnect, not Not Connected',async t=>{
  const h=calendarHarness(t);h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='source'; UPDATE teacher_calendar_connections SET token_expires_at='2000-01-01',refresh_token=NULL");
  const result=await h.call(retry);assert.equal(result.body.calendarSync,'FAILED');assert.equal(result.body.calendarNotConnected,false);assert.equal(result.body.calendarReconnectRequired,true);
  assert.equal(h.link('source').last_error_code,'TOKEN_UNAVAILABLE');assert.equal(h.requests.length,0);
});
test('exact Calendar retry cannot target another Class or sync the same-date sibling',async t=>{
  const h=calendarHarness(t);h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='source'; INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time) VALUES('other','Other','Math','alice',0,'2026-10-11','10:00','11:00')");
  assert.equal((await h.call({...retry,classId:'other'})).status,409);assert.equal(h.requests.length,0);
  await h.call(retry);assert.equal(h.live().length,1);assert.equal(h.link('sibling'),undefined);
});
