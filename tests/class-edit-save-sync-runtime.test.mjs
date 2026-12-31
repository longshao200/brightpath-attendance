import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { fixture, route, between } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { weekdayFromCalendarDate } from '../lib/calendar-date.mjs';
import { deterministicRegularLessonId, futureRegularDates } from '../lib/regular-lesson-dates.mjs';
import { ZOOM_PROVIDER_ACCOUNTS } from '../lib/zoom-provider-accounts.mjs';
import { completeSavedClassZoomSync, classSaveNotice, reconcileSavedClassRefresh } from '../lib/class-save-feedback.mjs';
const materializerSource = await readFile(new URL('../lib/regular-lesson-materialization.ts', import.meta.url), 'utf8');
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const body = { action: 'edit_class', classId: 'qa-class', name: '2026 S1/2/3 高中数学', subject: 'Math', startDate: '2026-10-11', teacherIds: ['alice'], calendarSyncEnabled: true,
  weeklySlots: [{ id: 'qa-slot', weekday: 0, startDate: '2026-10-11', startTime: '10:00', endTime: '11:00', assignmentMode: 'FIXED', teacherIds: ['alice'], platformType: 'ZOOM', providerAccountKey: 'ZOOM_ACCOUNT_2' }] };
function harness(t, zoomStatus = 'MATCHED', calendarStatus = 'SYNCED', connected = true, cleanup = async () => ({status: 'SKIPPED'})) {
  const h = fixture(t); const tasks = []; let zoomCalls = 0; let actor = h.admin;
  h.sqlite.exec(`CREATE TABLE teacher_calendar_connections(teacher_id TEXT,provider TEXT,calendar_sync_default_enabled INTEGER);
    INSERT INTO class_slot_provider_mappings VALUES ('mapping','qa-slot','ZOOM','ZOOM_ACCOUNT_2','12345','ACTIVE',NULL,NULL);
    INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id)
    VALUES ('replacement','qa-class','qa-slot','alice','REPLACEMENT','ACTIVE','2026-10-12','10:00','11:00','2026-10-08','qa-occurrence');`);
  if (connected) h.sqlite.exec("INSERT INTO teacher_calendar_connections VALUES ('alice','GOOGLE',1)");
  const deps = { ...h.deps, requireUser: async () => actor, env: {}, weekdayFromCalendarDate, ZOOM_PROVIDER_ACCOUNTS,
    waitUntil: task => tasks.push(task), deterministicRegularLessonId, futureRegularDates,
    deleteFutureRegularGoogleEvent: cleanup,
    syncLessonToGoogle: async lessonId => {
      await h.db.prepare("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,provider,sync_status) VALUES (?,?,?,'GOOGLE',?)").bind(`calendar:${lessonId}`, lessonId, 'alice', calendarStatus).run();
      return {status: calendarStatus};
    },
    reconcileZoomClassSlots: async (classId, _user, changedIds) => {
      zoomCalls++; assert.equal(classId, 'qa-class'); assert.deepEqual(changedIds, ['qa-slot']);
      assert.equal(h.sqlite.prepare('SELECT start_date FROM classes WHERE id=?').get(classId).start_date, '2026-10-11');
      return {status: zoomStatus, meetingId: '12345'};
    }, safeReconcileZoomClassMeeting: async () => assert.fail('V2 must use its slot mapping') };
  Object.assign(deps, compile(strip(materializerSource), deps, 'return {materializeFutureRegularLessons,syncRegularLessons};'));
  // Use the actual POST and all its validation/relationship SQL and catch boundary.
  const post = compile(strip(route), deps, 'return POST;');
  const request = async payload => post(new Request('https://example.test/api/app', {method:'POST', body:JSON.stringify(payload)}));
  return {...h, tasks, request, zoomCalls:()=>zoomCalls, setActor:user=>{actor=user;}};
}
for (const zoomStatus of ['MATCHED','FAILED']) test(`Sunday V2 save commits before independent Zoom ${zoomStatus}`, async t => {
  const h = harness(t, zoomStatus, 'FAILED');
  const identity = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='replacement'").get();
  const response = await h.request(body); const saved = await response.json();
  assert.equal(response.status, 200); assert.equal(saved.classSaved, true); assert.equal(saved.zoomSync, 'PENDING'); assert.equal(h.zoomCalls(), 0);
  assert.match(classSaveNotice(saved), /^Class saved\. Zoom syncing\. Google Calendar sync pending/);
  const slot = h.sqlite.prepare("SELECT * FROM class_weekly_slots WHERE id='qa-slot'").get();
  assert.equal(slot.weekday, 0); assert.equal(slot.start_date, '2026-10-11'); assert.equal(slot.start_time, '10:00'); assert.equal(slot.end_time, '11:00');
  assert.equal(h.sqlite.prepare("SELECT external_resource_id FROM class_slot_provider_mappings WHERE id='mapping'").get().external_resource_id, '12345');
  assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='replacement'").get(), identity);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM lesson_instances WHERE class_slot_id='qa-slot' AND type='REGULAR' AND lesson_date>='2026-10-11'").get().n, 8);
  const completed = await completeSavedClassZoomSync(saved, async payload => {
    const projection = await h.request(payload); const result = await projection.json();
    assert.equal(projection.status, zoomStatus === 'FAILED' ? 502 : 200);
    if (!projection.ok) throw new Error('provider 502');
    return result;
  });
  assert.equal(completed.classSaved, true); assert.equal(completed.zoomSync, zoomStatus); assert.equal(h.zoomCalls(), 1);
  if (zoomStatus === 'FAILED') assert.match(classSaveNotice(completed), /Class saved\. Zoom sync failed\. Retry Zoom setup/);
  await Promise.all(h.tasks);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM lesson_calendar_links WHERE sync_status='FAILED'").get().n, 8);
  assert.doesNotMatch(classSaveNotice({...completed, calendarSync: {failed: 8}}), /Calendar/);
});
test('unconnected Calendar is explicit beside a successful saved Class', async t => {
  const h = harness(t, 'FAILED', 'SKIPPED', false); const saved = await (await h.request(body)).json();
  assert.equal(saved.calendarSync, 'NOT_CONNECTED'); assert.match(classSaveNotice(saved), /Class saved\.[\s\S]*Google Calendar not connected\. Connect in Settings/);
});
test('failed relationship transaction rolls back Class and Slot and runs no providers', async t => {
  const h = harness(t); h.sqlite.exec("CREATE TRIGGER reject_slot BEFORE UPDATE ON class_weekly_slots BEGIN SELECT RAISE(ABORT, 'fixture constraint failed'); END;");
  const response = await h.request(body); const result = await response.json();
  assert.equal(response.status, 400); assert.ok(result.error); assert.equal(result.classSaved, undefined);
  assert.equal(h.sqlite.prepare("SELECT start_date FROM classes WHERE id='qa-class'").get().start_date, '2026-10-01');
  assert.equal(h.sqlite.prepare("SELECT start_date FROM class_weekly_slots WHERE id='qa-slot'").get().start_date, '2026-10-01');
  assert.equal(h.zoomCalls(), 0); assert.equal(h.tasks.length, 0);
});
test('empty gateway 502, network rejection, and both provider failures retain saved truth', async () => {
  for (const error of [new Error('502'), new TypeError('fetch failed')]) {
    let calls = 0; const saved = {classSaved:true,classId:'qa-class',zoomSync:'PENDING',calendarSync:'FAILED'};
    const result = await completeSavedClassZoomSync(saved, async payload => {calls++; assert.equal(payload.action,'sync_saved_class_zoom'); throw error;});
    assert.equal(calls, 1); assert.equal(result.classSaved,true); assert.equal(classSaveNotice(result), 'Class saved. Zoom sync failed. Retry Zoom setup from Class details.');
  }
  let calls = 0; await completeSavedClassZoomSync({error:'save failed'}, async()=>{calls++;}); assert.equal(calls,0);
});
test('Class Edit does not perform Zoom I/O; import save workflow remains independent', () => {
  const edit = between(route, 'case "edit_class"', 'case "sync_saved_class_zoom"');
  assert.doesNotMatch(edit, /await (reconcileZoomClassSlots|safeReconcileZoomClassMeeting)/);
  assert.match(edit, /classSaved: true/);
});

test('successful save and successful provider response remain successful', async t => {
  const h = harness(t); const saved = await (await h.request(body)).json();
  const complete = await completeSavedClassZoomSync(saved, async payload => (await h.request(payload)).json());
  await Promise.all(h.tasks);
  assert.equal(complete.classSaved, true); assert.equal(complete.zoomSync, 'MATCHED');
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM lesson_calendar_links WHERE sync_status='SYNCED'").get().n, 8);
  assert.doesNotMatch(classSaveNotice(complete), /failed/);
});

test('separate Zoom projection still requires Class access', async t => {
  const h = harness(t); h.setActor(h.teacher('outsider'));
  const response = await h.request({action:'sync_saved_class_zoom',classId:'qa-class',changedZoomSlotIds:['qa-slot']});
  assert.equal(response.status,403); assert.equal(h.zoomCalls(),0);
});

test('authoritative refresh retains failed Calendar status in Class Detail and save notice', () => {
  const saved = {classSaved:true,zoomSync:'MATCHED',calendarSync:'PENDING',class:{id:'qa-class'}};
  const row = {id:'qa-class',calendar_status:'SYNC_FAILED'};
  const refreshed = reconcileSavedClassRefresh(saved, row);
  assert.equal(refreshed.class, row); assert.equal(refreshed.calendarSync,'FAILED');
  assert.equal(classSaveNotice(refreshed), 'Class saved.');
  assert.equal(reconcileSavedClassRefresh(saved, undefined), saved);
});

// SQLite accepts any text as a date, so the cleanup's start date is checked by PostgreSQL, as on staging.
for (const calendarSyncEnabled of [true, false]) test(`Edit Class with Calendar sync ${calendarSyncEnabled ? 'on' : 'off'} cleans up old Google events using a date PostgreSQL accepts`, async t => {
  const pg = new PGlite(); t.after(() => pg.close());
  const cleaned = [];
  const h = harness(t, 'MATCHED', 'SYNCED', true, async (lessonId, fromDate) => {
    const {rows} = await pg.query("SELECT DATE '2026-10-08' >= $1::date AS included", [fromDate]);
    assert.equal(rows[0].included, true); cleaned.push(lessonId);
    return {status: 'SYNCED'};
  });
  // A future lesson on the old weekday (Thursday), which this save takes off the schedule.
  const day = new Date(Date.now() + 7 * 86400000); day.setUTCDate(day.getUTCDate() + (11 - day.getUTCDay()) % 7);
  h.sqlite.exec(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)
    VALUES ('old-weekday','qa-class','qa-slot','alice','REGULAR','ACTIVE','${day.toISOString().slice(0, 10)}','10:00','11:00')`);
  const response = await h.request({...body, calendarSyncEnabled}); assert.equal(response.status, 200);
  await Promise.all(h.tasks);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='old-weekday'").get().status, 'CANCELLED');
  const synced = h.sqlite.prepare("SELECT count(*) AS n FROM lesson_calendar_links WHERE sync_status='SYNCED'").get().n;
  if (calendarSyncEnabled) { assert.ok(cleaned.includes('old-weekday')); assert.equal(synced, 8); }
  else {
    const current = h.sqlite.prepare("SELECT id FROM lesson_instances WHERE class_slot_id='qa-slot' AND type='REGULAR' AND status='ACTIVE' AND lesson_date>=?").all(body.startDate);
    assert.equal(current.length, 8);
    assert.deepEqual([...cleaned].sort(), ['old-weekday', ...current.map(row => row.id)].sort());
    assert.equal(synced, 0);
  }
});
