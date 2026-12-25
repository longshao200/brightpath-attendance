import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { compile, database } from './support/route-runtime.mjs';
import { calendarHarness } from './support/calendar-lifecycle-runtime.mjs';
import { futureRegularDates, deterministicRegularLessonId } from '../lib/regular-lesson-dates.mjs';
import { verifyCalendarMigrationState } from '../scripts/migrate-postgres-staging.mjs';
import { verifyStagingCalendarSchema } from '../scripts/verify-staging-calendar-schema.mjs';
const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

test('schedule edits away and back restore only audited retirements with stable identity; user cancel, Replacement and CLOSED remain protected', async t => {
  const h = calendarHarness(t);
  h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='source'; DELETE FROM lesson_instances WHERE id='replacement';");
  await h.materialize(h.db, 'class', '2026-10-09', 8);
  const original = h.row('source');
  h.sqlite.exec("UPDATE class_weekly_slots SET start_date='2026-12-06' WHERE id='slot'");
  await h.materialize(h.db, 'class', '2026-10-09', 8);
  assert.equal(h.row('source').status, 'CANCELLED');
  h.sqlite.exec("UPDATE class_weekly_slots SET start_date='2026-10-11' WHERE id='slot'");
  await h.materialize(h.db, 'class', '2026-10-09', 8);
  assert.equal(h.row('source').status, 'ACTIVE'); assert.equal(h.row('source').id, original.id);
  assert.equal(h.row('sibling').status, 'ACTIVE');
  h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED',reason='Teacher cancelled' WHERE id='source'; INSERT INTO attendance_sessions(id,class_id,lesson_instance_id,teacher_id,status,qr_token_hash,qr_access_code,expires_at) VALUES('closed','class','sibling','alice','CLOSED','closed-hash','closed-token','2099-01-01')");
  const closed = h.row('sibling');
  await h.materialize(h.db, 'class', '2026-10-09', 8);
  assert.equal(h.row('source').status, 'CANCELLED'); assert.deepEqual(h.row('sibling'), closed);
  const before = h.sqlite.prepare('SELECT id FROM lesson_instances ORDER BY id').all();
  await h.materialize(h.db, 'class', '2026-10-09', 8);
  assert.deepEqual(h.sqlite.prepare('SELECT id FROM lesson_instances ORDER BY id').all(), before);
});

test('unaudited legacy cancellation with schedule-like text is never silently restored', async () => {
  const {sqlite,db} = database();
  try {
    sqlite.exec("ALTER TABLE lesson_instances ADD COLUMN qr_revision INTEGER DEFAULT 0; ALTER TABLE lesson_instances ADD COLUMN original_occurrence_date TEXT; CREATE TABLE lesson_qr_credentials(lesson_instance_id TEXT, active_lesson_instance_id TEXT, revoked INTEGER, revision INTEGER); CREATE TABLE audit_logs(id TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata TEXT); INSERT INTO lesson_instances(id,class_id,class_slot_id,type,status,lesson_date,reason)VALUES('cancel','class','slot','REGULAR','CANCELLED','2026-10-15','Class schedule changed')");
    const materialize = compile(strip(await read('lib/regular-lesson-materialization.ts')), {futureRegularDates,deterministicRegularLessonId}, 'return materializeFutureRegularLessons;');
    await materialize(db,'class','2026-10-09',8);
    assert.equal(sqlite.prepare("SELECT status FROM lesson_instances WHERE id='cancel'").get().status,'CANCELLED');
  } finally {sqlite.close();}
});

test('Archive/Restore with Class Calendar OFF still restores independently enabled Extra to its responsible teacher, with idempotent retry', async t => {
  const h = calendarHarness(t);
  h.sqlite.exec("UPDATE classes SET calendar_sync_enabled=0; UPDATE lesson_instances SET calendar_sync_enabled=0; INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('extra','class','alice','EXTRA','ACTIVE','2026-10-12','12:00','13:00',1)");
  await h.sync.syncLessonToGoogle('extra'); assert.equal(h.live().length,1);
  assert.equal((await h.call({action:'remove_class',classId:'class'})).status,200);
  assert.equal(h.live().length,0);
  assert.equal((await h.call({action:'restore_class',classId:'class'})).status,200);await h.drain();
  assert.equal(h.live().length,1); assert.equal(h.link('extra').teacher_id,'alice');
  assert.equal(h.live()[0].extendedProperties.private.brightpath_lesson_instance_id,'extra');
  await h.call({action:'restore_class',classId:'class'});await h.drain();assert.equal(h.live().length,1);
});

test('Calendar schema gate is read-only and rejects missing migration, hash drift or incomplete recipient schema', async () => {
  const plan = [{tag:'0019_calendar_recipients',hash:'expected'}];
  function client(recorded, column, complete=true) {const calls=[];return {calls,async query(sql){calls.push(sql);return {rows:sql.includes('SELECT hash')?recorded.map(hash=>({hash})):sql.includes('information_schema')?column?[{data_type:'integer',is_nullable:'NO',column_default:'0'}]:[]:sql.includes('to_regclass')?[{recipient_index:complete,old_index_removed:true,transitions:true}]:[]};}};}
  const pending=client([],false);await assert.rejects(verifyStagingCalendarSchema(pending,plan),/pending/);
  assert.equal(pending.calls.at(-1),'ROLLBACK');assert.ok(pending.calls.every(sql=>!/CREATE|ALTER|INSERT|UPDATE|DELETE/.test(sql)));
  await assert.rejects(verifyCalendarMigrationState(client(['expected'],false),plan,[{hash:'expected'}]),/drift/);
  await assert.rejects(verifyCalendarMigrationState(client([],true),plan,[]),/drift/);
  await assert.rejects(verifyCalendarMigrationState(client(['expected'],true,false),plan,[{hash:'expected'}]),/incomplete/);
  await verifyStagingCalendarSchema(client(['expected'],true),plan);
});

test('Class Calendar OFF Extra Restore failure remains visible; a team colleague retries the responsible teacher without duplicates', async t => {
  const h = calendarHarness(t);
  h.sqlite.exec("UPDATE classes SET status='ARCHIVED',calendar_sync_enabled=0; UPDATE lesson_instances SET calendar_sync_enabled=0; INSERT INTO teachers(id,english_name,email,status)VALUES('bob','Bob','bob@example.test','ACTIVE'); INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,teacher_id)VALUES('bob','bob','bob','fake','fake','TEACHER','bob'); INSERT INTO class_teachers(class_id,teacher_id)VALUES('class','bob'); INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('extra','class','alice','EXTRA','ACTIVE','2026-10-12','12:00','13:00',1)");
  h.fail();
  const restored = await h.call({action:'restore_class',classId:'class'});
  assert.equal(restored.body.restored,true); assert.equal(restored.body.calendarSync,'PENDING');
  await h.drain(); assert.equal(h.link('extra').sync_status,'FAILED'); assert.equal(h.live().length,0);
  h.actor({id:'bob',role:'TEACHER',actorRole:'TEACHER',teacherId:'bob'});
  const retry = {action:'retry_calendar_sync',classId:'class',occurrenceId:'extra'};
  assert.equal((await h.call(retry)).body.calendarSync,'FAILED');
  h.recover(); assert.equal((await h.call(retry)).body.calendarSync,'SYNCED');
  assert.equal(h.link('extra').teacher_id,'alice'); assert.equal(h.live().length,1);
  const eventId = h.link('extra').google_event_id;
  await h.call(retry); assert.equal(h.live().length,1); assert.equal(h.link('extra').google_event_id,eventId);
});

for(const platform of ['GOOGLE_MEET','MICROSOFT_TEAMS','OTHER'])test(`${platform}: cancelling and restoring non-Zoom Extra/Replacement keeps exact source and sibling identity`,async t=>{
 const h=calendarHarness(t,{connected:false});h.sqlite.prepare('UPDATE classes SET platform_type=?').run(platform);h.sqlite.prepare('UPDATE class_weekly_slots SET platform_type=?').run(platform);
 await h.call({action:'cancel_lesson',classId:'class',occurrenceId:'replacement',lessonDate:'2026-10-12'});
 assert.equal(h.row('source').status,'ACTIVE');const sibling=h.row('sibling');
 const restored=await h.call({action:'restore_lesson',classId:'class',occurrenceId:'replacement'});assert.equal(restored.status,200);assert.equal(h.row('source').status,'REPLACED');assert.equal(h.row('replacement').replaces_lesson_id,'source');assert.deepEqual(h.row('sibling'),sibling);
 h.sqlite.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('extra-restorable','class','alice','EXTRA','CANCELLED','2026-10-12','14:00','15:00')");
 assert.equal((await h.call({action:'restore_lesson',classId:'class',occurrenceId:'extra-restorable'})).status,200);assert.equal(h.row('extra-restorable').status,'ACTIVE');await h.drain();assert.equal(h.live().length,0);
});
