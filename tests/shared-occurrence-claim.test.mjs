import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile, database, required, teacher } from './support/route-runtime.mjs';
import { deterministicRegularLessonId, futureRegularDates } from '../lib/regular-lesson-dates.mjs';
const route = await readFile(new URL('../app/api/app/route.ts', import.meta.url), 'utf8');
const claimBody = route.slice(route.indexOf('case "claim_shared_occurrence": {') + 'case "claim_shared_occurrence": {'.length, route.indexOf('case "cancel_lesson":')).trim().slice(0,-1);
function harness(ended = false) {
  const { sqlite, db } = database();
  let synced = 0;
  const claim = compile(`async function claim(user,body) { ${claimBody} }`, {
    db, required, Response, deterministicRegularLessonId,
    malaysiaLessonTiming: () => ({ ended }),
    syncLessonToGoogle: async () => { synced++; return { status: 'SKIPPED' }; },
    calendarSyncFeedback: () => ({}),
  }, 'return claim;');
  const body = { classId: 'class', classSlotId: 'slot', lessonDate: '2026-10-08' };
  return { sqlite, db, claim: (who, override) => claim(who, { ...body, ...override }), synced: () => synced };
}

test('two team members race for one exact occurrence; one wins and retries do not sync again', async () => {
  const h = harness();
  const responses = await Promise.all([h.claim(teacher('alice')),h.claim(teacher('bob'))]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200,409]);
  const row = h.sqlite.prepare('SELECT * FROM lesson_instances').get();
  assert.equal(row.id, deterministicRegularLessonId('class','2026-10-08','slot'));
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM lesson_instances').get().count, 1);
  assert.equal((await h.claim(teacher(row.teacher_id))).status, 200);
  assert.equal(h.synced(), 1);
  h.sqlite.close();
});

test('claim rejects outsiders, inactive classes, fixed slots, ended and invalid dates before writing', async () => {
  for (const change of [h => h.claim(teacher('outsider')),h => h.claim({role:'MAIN_ADMIN'}),h => h.claim(teacher('alice'),{lessonDate:'2026-02-30'}),h => h.claim(teacher('alice'),{lessonDate:'2026-10-09'}),h => {h.sqlite.exec("UPDATE classes SET status='REMOVED'");return h.claim(teacher('alice'));},h => {h.sqlite.exec("UPDATE class_weekly_slots SET assignment_mode='FIXED'");return h.claim(teacher('alice'));}]) {
    const h = harness(); assert.equal((await change(h)).status,403); assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM lesson_instances').get().count,0); h.sqlite.close();
  }
  const h = harness(true); assert.equal((await h.claim(teacher('alice'))).status,409); assert.equal(h.synced(),0); h.sqlite.close();
});

test('attendance, substitutes and cancelled/replaced/completed lessons cannot be claimed', async () => {
  for (const status of ['CANCELLED','REPLACED','COMPLETED','ACTIVE']) {
    const h = harness();
    h.sqlite.prepare("INSERT INTO lesson_instances(id,class_id,class_slot_id,type,status,lesson_date,start_time,end_time) VALUES('existing','class','slot','REGULAR',?,'2026-10-08','20:00','21:00')").run(status);
    if(status === 'ACTIVE') h.sqlite.exec("INSERT INTO attendance_sessions VALUES('session','existing','OPEN')");
    assert.equal((await h.claim(teacher('alice'))).status,409); assert.equal(h.synced(),0); h.sqlite.close();
  }
  const h = harness();h.sqlite.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,type,lesson_date,substitute_teacher_id) VALUES('existing','class','slot','REGULAR','2026-10-08','bob')");assert.equal((await h.claim(teacher('alice'))).status,409);h.sqlite.close();
});

test('materialization retains the claimed teacher and fixed/legacy assignments', async () => {
  const h = harness();await h.claim(teacher('bob'));
  h.sqlite.exec("INSERT INTO class_weekly_slots VALUES('fixed','class',4,'2026-10-01','18:00','19:00','FIXED','ACTIVE',NULL),('legacy','class',4,'2026-10-01','16:00','17:00','LEGACY','ACTIVE',NULL); INSERT INTO class_slot_teachers VALUES('fixed','bob',NULL)");
  const source = (await readFile(new URL('../lib/regular-lesson-materialization.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replaceAll('export ','');
  const materialize = compile(source,{deterministicRegularLessonId,futureRegularDates,syncLessonToGoogle:async()=>({status:'SKIPPED'})},'return materializeFutureRegularLessons;');
  await materialize(h.db,'class','2026-10-08',2);await materialize(h.db,'class','2026-10-08',2);
  const rows = h.sqlite.prepare('SELECT class_slot_id,lesson_date,teacher_id FROM lesson_instances ORDER BY class_slot_id,lesson_date').all();
  assert.equal(rows.length,6);
  assert.equal(rows.find(row=>row.class_slot_id==='slot'&&row.lesson_date==='2026-10-08').teacher_id,'bob');
  assert.equal(rows.find(row=>row.class_slot_id==='slot'&&row.lesson_date==='2026-10-15').teacher_id,null);
  assert.ok(rows.filter(row=>row.class_slot_id==='fixed').every(row=>row.teacher_id==='bob'));
  assert.ok(rows.filter(row=>row.class_slot_id==='legacy').every(row=>row.teacher_id==='alice'));
  h.sqlite.close();
});

test('occurrence operations authorize the assigned teacher and substitute, not other team members',async()=>{
  const {sqlite,db}=database();sqlite.exec("ALTER TABLE classes ADD COLUMN subject TEXT; INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,substitute_teacher_id,type,lesson_date) VALUES('claimed','class','slot','bob',NULL,'REGULAR','2026-10-08')");
  const source=route.slice(route.indexOf('async function ensureLessonAttendanceAccess'),route.indexOf('async function ensureClassLifecycleAccess'));
  const access=compile(source,{getDb:()=>db,Response},'return ensureLessonAttendanceAccess;');
  await assert.rejects(access(teacher('alice'),'claimed'),error=>error instanceof Response&&error.status===403);
  assert.equal((await access(teacher('bob'),'claimed')).teacher_id,'bob');
  sqlite.exec("UPDATE lesson_instances SET substitute_teacher_id='alice'");assert.equal((await access(teacher('alice'),'claimed')).teacher_id,'bob');sqlite.close();
});
