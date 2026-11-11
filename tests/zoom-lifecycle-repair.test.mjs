import { zoomCalendarFixture } from "./support/zoom-calendar-fixture.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fixture, action } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { weekdayFromCalendarDate } from '../lib/calendar-date.mjs';
import * as lifecycle from '../lib/zoom-class-lifecycle.mjs';
import * as permissions from '../lib/zoom-schedule-permissions.mjs';
import * as scheduling from '../lib/zoom-scheduling.mjs';
import * as replacement from '../lib/zoom-replacement-booking.mjs';
import { withZoomAccountLabel } from '../lib/zoom-account-occupancy.mjs';
import { ZOOM_PROVIDER_ACCOUNTS } from '../lib/zoom-provider-accounts.mjs';
import { attendanceSessionForOccurrence } from '../lib/attendance-occurrence.mjs';
import { zoomAttendanceState } from '../lib/zoom-schedule-projection.mjs';

const bookingSource = await readFile(new URL('../app/api/zoom-schedule/route.ts', import.meta.url), 'utf8');
const restoreProviderSource=(await readFile(new URL('../lib/zoom-restore-provider.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const syncSource = await readFile(new URL('../lib/zoom-class-sync.ts', import.meta.url), 'utf8');
class ZoomApiError extends Error { constructor(status) { super('QA provider error'); this.status = status; } }
const occurrence = (id = 'qa-target', start_time = '2099-10-08T12:00:00Z') => ({ occurrence_id: id, start_time });
const absent = new ZoomApiError(404);

function qa(t) {
  const h = fixture(t);
  h.sqlite.exec(`
    DELETE FROM attendance_records; DELETE FROM attendance_sessions;
    ALTER TABLE teachers ADD COLUMN zoom_scheduling_enabled INTEGER DEFAULT 1;
    ALTER TABLE audit_logs ADD COLUMN created_at TEXT DEFAULT '';
    DROP TABLE zoom_booking_requests; DROP TABLE zoom_class_mappings;
    CREATE TABLE zoom_booking_requests(id TEXT PRIMARY KEY,original_platform_type TEXT,class_id TEXT,teacher_id TEXT,lesson_type TEXT,lesson_date TEXT,start_time TEXT,end_time TEXT,
      original_occurrence_date TEXT,original_lesson_id TEXT,notes TEXT,status TEXT,provider_status TEXT,provider_account_key TEXT,provider_meeting_id TEXT,provider_meeting_kind TEXT,approved_lesson_id TEXT,
      reviewed_by_account_id TEXT,reviewed_at TEXT,updated_at TEXT);
    CREATE TABLE zoom_class_mappings(class_id TEXT,class_slot_id TEXT,provider_account_key TEXT,zoom_meeting_id TEXT,zoom_host_id TEXT,disposition TEXT,reconciliation_state TEXT,updated_at TEXT);
    UPDATE class_weekly_slots SET platform_type='ZOOM';
    UPDATE lesson_instances SET lesson_date='2099-10-08';
    INSERT INTO teachers(id,english_name,status,zoom_scheduling_enabled) VALUES ('slot-teacher','QA Slot Teacher','ACTIVE',1);
    INSERT INTO accounts VALUES ('slot-teacher','TEACHER');
    INSERT INTO class_slot_teachers(slot_id,teacher_id) VALUES ('qa-slot','slot-teacher');
    INSERT INTO class_slot_provider_mappings(id,slot_id,provider,status,provider_account_key) VALUES
      ('qa-pm','qa-slot','ZOOM','ACTIVE','ZOOM_ACCOUNT_2'),('qa-pm-sibling','qa-sibling-slot','ZOOM','ACTIVE','ZOOM_ACCOUNT_1');
    INSERT INTO zoom_class_mappings VALUES
      ('qa-class','qa-slot','ZOOM_ACCOUNT_2','202','qa-host','LINKED','MATCHED',NULL),
      ('qa-class','qa-sibling-slot','ZOOM_ACCOUNT_1','101','qa-host','LINKED','MATCHED',NULL);
  `);
  h.sqlite.exec("ALTER TABLE accounts ADD COLUMN teacher_id TEXT;ALTER TABLE accounts ADD COLUMN status TEXT DEFAULT 'ACTIVE';ALTER TABLE accounts ADD COLUMN session_version INTEGER DEFAULT 0");
  const calendarDeps = zoomCalendarFixture(h);
  h.providerCalls = [];
  h.auth = h.teacher('bob');
  const deps = { ...h.deps, ...calendarDeps, ...permissions, ...scheduling, ...replacement, withZoomAccountLabel, ZOOM_PROVIDER_ACCOUNTS,
    attendanceSessionForOccurrence, zoomAttendanceState, env: {}, requireUser: async () => h.auth, ZoomApiError,
    createOrVerifyZoomBookingMeeting: async booking => {
      h.providerCalls.push({ account: booking.provider_account_key, bookingId: booking.id });
      await h.db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id='qa-meeting',provider_status='BOOKED' WHERE id=?").bind(booking.id).run();
    },
  };
  Object.assign(deps, bookingProvider(h));
  h.booking = compile(bookingSource.replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), deps,
    'return {GET,POST,eligibleOriginalLesson,approvalOriginalLesson,replacementSourceRows,bookingTeacherAuthorized};');
  h.submit = body => h.booking.POST(new Request('https://qa.invalid/api/zoom-schedule', { method: 'POST', body: JSON.stringify({
    action: 'submit', teacherId:'bob', classId: 'qa-class', type: 'EXTRA', lessonDate: '2099-10-09', startTime: '14:00', endTime: '15:00', providerAccountKey: 'ZOOM_ACCOUNT_2', ...body,
  }) }));
  h.sync = (overrides={}) => {
    const meetings=new Map();let next=9000;
    const sdk={ZoomApiError,getZoomAccessToken:async account=>{h.providerCalls.push({token:account});return 'qa-token';},listZoomUsers:async()=>({data:{users:[{id:'qa-host',type:2}]}}),
      createZoomMeeting:async(account,token,host,input)=>{const meeting={id:++next,host_id:host,type:2,start_time:new Date(input.startTime+'+08:00').toISOString(),duration:input.duration,agenda:input.agenda,join_url:`https://zoom.us/j/${next}`};meetings.set(`${account}:${next}`,meeting);h.providerCalls.push({created:true,account,id:next});return{status:201,data:meeting};},
      getZoomMeeting:async(account,token,id)=>{const meeting=meetings.get(`${account}:${id}`);if(meeting){await overrides.getZoomMeeting?.(account,token,id);return{status:200,data:overrides.verifyMeeting?overrides.verifyMeeting(structuredClone(meeting)):structuredClone(meeting)};}return overrides.getZoomMeeting?overrides.getZoomMeeting(account,token,id):{status:200,data:{occurrences:[occurrence()]}};},
      listZoomMeetings:async account=>({data:{meetings:[...meetings.entries()].filter(([key])=>key.startsWith(account+':')).map(([,value])=>value)}}),deleteZoomMeeting:async(account,token,id)=>{meetings.delete(`${account}:${id}`);return{status:204};},
      ...Object.fromEntries(Object.entries(overrides).filter(([key])=>key!=='getZoomMeeting')),
    };
    const helpers=compile(restoreProviderSource,{...h.deps,...sdk},'return {createFreshZoomRestoreMeeting,cancelRestoredZoomProvider,archiveRestoredZoomClassOccurrences,restoreArchivedZoomClassOverrides,restoredZoomLessonProjection};');
    const sync=compile(syncSource.replace(/^import .*;\n/gm,'').replace(/^export /gm,''),{...h.deps,...lifecycle,...sdk,...helpers},'return {restoreZoomClassOccurrence,removeZoomClassOccurrence,removeZoomClassMeeting};');
    return {...sdk,...helpers,...sync};
  };
  h.run = (name, next, overrides) => compile(`async function run(user,body) { ${action(name, next)} }`, { ...h.deps,
    canManageUnclaimedTeamOccurrence: async () => false, lessonCancellationConflict: async () => null, malaysiaNow: () => ({ date: '2099-10-01' }),
    weekdayFromCalendarDate, malaysiaLessonTiming: () => ({ ended: false }), lifecycleCalendarFeedback: async () => ({ calendarSync: "SKIPPED", calendarNotConnected: false }), deferLifecycleCalendarSync: () => {},
    deleteOwnedFutureGoogleEvent: async () => ({ status: 'SKIPPED' }), calendarCleanupFeedback: () => ({}),
    waitUntil: work => { void work; },
    ...overrides,
  }, 'return run;');
  return h;
}

// Older authorization fixtures also execute the real durable booking lifecycle.
function bookingProvider(h){
 const meetings=new Map([['ZOOM_ACCOUNT_2:202',{id:202,host_id:'qa-host',type:8,duration:60,occurrences:[{...occurrence(),duration:60}]}]]);let next=8000;
 const sdk={ZoomApiError,getZoomAccessToken:async()=> 'qa-token',listZoomUsers:async()=>({data:{users:[{id:'qa-host',type:2}]}}),
 createZoomMeeting:async(account,token,host,input)=>{const id=++next,meeting={id,host_id:host,type:2,topic:input.topic,agenda:input.agenda,start_time:new Date(input.startTime+'+08:00').toISOString(),duration:input.duration,join_url:`https://zoom.us/j/${id}`};meetings.set(`${account}:${id}`,meeting);h.providerCalls.push({created:true,account,id});return{status:201,data:meeting};},
 getZoomMeeting:async(account,token,id)=>({status:200,data:structuredClone(meetings.get(`${account}:${id}`))}),
 listZoomMeetings:async()=>({data:{meetings:[...meetings.values()]}}),
 deleteZoomMeetingOccurrence:async(account,token,id,occurrenceId)=>{const meeting=meetings.get(`${account}:${id}`);meeting.occurrences=meeting.occurrences.filter(row=>row.occurrence_id!==occurrenceId);h.providerCalls.push({deletedOccurrence:occurrenceId,account,id});return{status:204};}};
 const sync=compile(syncSource.replace(/^import .*;\n/gm,'').replace(/^export /gm,''),{...h.deps,...lifecycle,...sdk},'return {removeZoomClassOccurrence};');
 return {...sdk,...sync};
}

function recordTarget(h,account='ZOOM_ACCOUNT_2') {
 h.sqlite.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata) VALUES('original-target','ZOOM_OCCURRENCE_CANCEL_TARGET','ZOOM_OCCURRENCE','qa-class:qa-slot:2099-10-08:20:00',?)")
  .run(JSON.stringify({providerAccountKey:account,zoomMeetingId:'202',occurrenceId:'qa-target'}));
}

test('Zoom Extra still requires manual booking and never calls Restore provider',async t=>{
 const h=qa(t);const run=h.run('restore_lesson','start_session',{restoreZoomClassOccurrence:async()=>assert.fail('no provider restore')});
 for(const type of ['EXTRA']){h.sqlite.prepare("UPDATE lesson_instances SET type=?,status='CANCELLED' WHERE id='qa-occurrence'").run(type);const response=await run(h.admin,{classId:'qa-class',occurrenceId:'qa-occurrence'});assert.equal(response.status,409);assert.equal((await response.json()).code,'MANUAL_ZOOM_BOOKING_REQUIRED');}
 assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,'CANCELLED');assert.deepEqual(h.providerCalls,[]);
});

test('single Cancel succeeds and timeout-after-delete reconciles only the target; siblings survive', async () => {
  for (const timeout of [false, true]) {
    let rows = [occurrence(), occurrence('qa-sibling', '2099-10-08T10:00:00Z')];
    const ids = [];
    const result = await lifecycle.removeExactZoomOccurrence({ lessonDate: '2099-10-08', startTime: '20:00',
      getMeeting: async () => ({ occurrences: rows }), isAbsent: lifecycle.isZoomResourceAbsent,
      deleteOccurrence: async id => { ids.push(id); rows = rows.filter(row => row.occurrence_id !== id); if (timeout) throw new Error('QA timeout'); },
    });
    assert.equal(result, timeout ? 'ALREADY_ABSENT' : 'REMOVED');
    assert.deepEqual(ids, ['qa-target']);
    assert.deepEqual(rows.map(row => row.occurrence_id), ['qa-sibling']);
    assert.equal(await lifecycle.removeExactZoomOccurrence({ lessonDate: '2099-10-08', startTime: '20:00', getMeeting: async () => ({ occurrences: rows }), isAbsent: lifecycle.isZoomResourceAbsent, deleteOccurrence: async () => assert.fail('already gone') }), 'ALREADY_ABSENT');
  }
});

test('Cancel failure and ambiguous 404 cannot cancel a target still present; initial 404 needs reread', async () => {
  for (const error of [absent, new ZoomApiError(403), new Error('QA timeout')]) {
    const operation = lifecycle.removeExactZoomOccurrence({ lessonDate: '2099-10-08', startTime: '20:00', getMeeting: async () => ({ occurrences: [occurrence()] }), deleteOccurrence: async () => { throw error; }, isAbsent: lifecycle.isZoomResourceAbsent });
    if (error.status === 404) assert.equal(await operation, 'FAILED');
    else await assert.rejects(operation, value => value === error);
  }
  let reads = 0;
  assert.equal(await lifecycle.removeExactZoomOccurrence({ lessonDate: '2099-10-08', startTime: '20:00', getMeeting: async () => { reads++; throw absent; }, deleteOccurrence: async () => assert.fail(), isAbsent: lifecycle.isZoomResourceAbsent }), 'ALREADY_ABSENT');
  assert.equal(reads, 2);
});

test('Archive partial success persists Account 1 receipt, blocks Class archive and retries Account 2 alone', async t => {
  const h = qa(t);h.sqlite.exec("UPDATE class_slot_provider_mappings SET external_resource_id='202' WHERE slot_id='qa-slot'"); let fail = true; const deleted = [];
  const sync = h.sync({ getZoomMeeting: async (account,token,id) => ({ status: 200, data: { id,host_id:'qa-host',type: 8, occurrences: [occurrence()] } }), removeFutureZoomOccurrences: async ({ deleteOccurrence }) => deleteOccurrence('qa-target'), deleteZoomMeetingOccurrence: async (account, token, id) => {
    deleted.push({ account, id }); if (account === 'ZOOM_ACCOUNT_2' && fail) throw new ZoomApiError(403); return { status: 204 };
  } });
  const run = h.run('remove_class', 'restore_class', { ...sync, deleteOwnedGoogleEventMapping: async () => ({}), runBoundedCalendarCleanup: async () => ({ status: 'NOT_REQUIRED' }) });
  const first = await run(h.admin, { classId: 'qa-class' });
  assert.equal(first.status, 502); assert.match((await first.json()).error, /Zoom Account 2.*retry Archive/);
  assert.equal(h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status, 'ACTIVE');
  fail = false;
  const retry = await run(h.admin, { classId: 'qa-class' });
  assert.equal(retry.status, 200);
  assert.equal(h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status, 'ARCHIVED');
  assert.equal(deleted.filter(call => call.account === 'ZOOM_ACCOUNT_1').length, 1);
  assert.equal(deleted.filter(call => call.account === 'ZOOM_ACCOUNT_2').length, 2);
});

test('Archive missing meeting only succeeds after exact account/meeting reread confirms Zoom absence', async t => {
  const h = qa(t); let absentOnRead = false; const reads = [];
  const sync = h.sync({ getZoomMeeting: async (account, token, id) => {
    reads.push({ account, id }); if (absentOnRead) { const error = new ZoomApiError(400); error.zoomCode = 3001; throw error; } return { status: 200, data: {} };
  } });
  assert.equal((await sync.removeZoomClassMeeting('qa-class', 'archive')).status, 'FAILED');
  absentOnRead = true;
  assert.equal((await sync.removeZoomClassMeeting('qa-class', 'archive')).status, 'REMOVED');
  assert.deepEqual(new Set(reads.map(row => `${row.account}:${row.id}`)), new Set(['ZOOM_ACCOUNT_2:202','ZOOM_ACCOUNT_1:101']));
});

for (const teacherId of ['alice','bob','slot-teacher','outsider']) test(`booking authorization for QA ${teacherId}`, async t => {
  const h = qa(t); h.auth = h.teacher(teacherId);
  const response = await h.submit({ bookingId: crypto.randomUUID() });
  assert.equal(response.status, ['outsider','slot-teacher'].includes(teacherId) ? 403 : 201, JSON.stringify(await response.clone().json()));
  assert.deepEqual(h.providerCalls, []); // Teacher request does not mutate provider meetings.
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM zoom_booking_requests').get().count, ['outsider','slot-teacher'].includes(teacherId) ? 0 : 1);
});

test('retired/non-Zoom slot and another Class relationship cannot grant booking permission', async t => {
  const h = qa(t); h.auth = h.teacher('slot-teacher');
  h.sqlite.exec("UPDATE class_weekly_slots SET status='ARCHIVED' WHERE id='qa-slot'");
  assert.equal((await h.submit({})).status, 403);
  h.sqlite.exec("UPDATE class_weekly_slots SET status='ACTIVE',platform_type='OTHER' WHERE id='qa-slot'");
  assert.equal((await h.submit({})).status, 403);
});

test('V2 cross-account Replacement persists exact source, slot and account, preserving same-day sibling', async t => {
  const h = qa(t), bookingId = crypto.randomUUID();
  const response = await h.submit({ bookingId, type: 'REPLACEMENT', originalLessonId: 'qa-occurrence', providerAccountKey:'ZOOM_ACCOUNT_1' });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  const booking = h.sqlite.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').get(bookingId);
  const original = await h.booking.approvalOriginalLesson(booking);
  assert.equal(original.id, 'qa-occurrence'); assert.equal(original.class_slot_id, 'qa-slot'); assert.equal(original.original_provider_account_key, 'ZOOM_ACCOUNT_2');
  h.auth = h.admin;
  const approved = await h.booking.POST(new Request('https://qa.invalid', { method: 'POST', body: JSON.stringify({ action: 'approve', bookingId }) }));
  assert.equal(approved.status, 200, JSON.stringify(await approved.clone().json()));
  const replacement = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE type='REPLACEMENT'").get();
  assert.equal(replacement.replaces_lesson_id, 'qa-occurrence'); assert.equal(replacement.class_slot_id, 'qa-slot');
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-sibling'").get().status, 'ACTIVE');
});

test('changed provider mapping invalidates a pending exact Replacement before any provider creation', async t => {
  const h = qa(t), bookingId = crypto.randomUUID();
  assert.equal((await h.submit({ bookingId, type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 201);
  h.sqlite.exec("UPDATE zoom_class_mappings SET zoom_meeting_id='999' WHERE class_slot_id='qa-slot'");
  h.auth = h.admin;
  const response = await h.booking.POST(new Request('https://qa.invalid', { method: 'POST', body: JSON.stringify({ action: 'approve', bookingId }) }));
  assert.equal(response.status, 409); assert.deepEqual(h.providerCalls, []);
});

test('legacy Replacement resolves only its exact legacy mapping; old V2 date-only booking is rejected', async t => {
  const h = qa(t);
  h.sqlite.exec("UPDATE class_weekly_slots SET status='ARCHIVED'; UPDATE classes SET platform_type='ZOOM'; UPDATE lesson_instances SET class_slot_id=NULL WHERE id='qa-occurrence'; INSERT INTO zoom_class_mappings VALUES ('qa-class',NULL,'ZOOM_ACCOUNT_1','303','qa-host','LINKED','MATCHED',NULL)");
  assert.equal((await h.booking.eligibleOriginalLesson('qa-class','qa-occurrence')).original_zoom_meeting_id, '303');
  assert.equal((await h.booking.approvalOriginalLesson({ id: 'qa-old', class_id: 'qa-class', original_occurrence_date: '2099-10-08' })).id, 'qa-occurrence');
  h.sqlite.exec("UPDATE lesson_instances SET class_slot_id='qa-slot' WHERE id='qa-occurrence'; UPDATE class_weekly_slots SET status='ACTIVE'");
  assert.equal(await h.booking.approvalOriginalLesson({ id: 'qa-old', class_id: 'qa-class', original_occurrence_date: '2099-10-08' }), null);
});

test('Remove Zoom Replacement restores original with fresh provider identity, retains audit relationship and leaves sibling unchanged', async t => {
  const h = qa(t);
  h.sqlite.exec(`UPDATE lesson_instances SET status='REPLACED',reason='Rescheduled from booking qa-internal-uuid' WHERE id='qa-occurrence';
    INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason)
      VALUES ('qa-replacement','qa-class','qa-slot','bob','REPLACEMENT','ACTIVE','2099-10-09','14:00','15:00','2099-10-08','qa-occurrence','QA reschedule audit');`);
  h.sqlite.exec("INSERT INTO zoom_booking_requests(id,class_id,status,provider_account_key,provider_meeting_id,approved_lesson_id) VALUES ('qa-replacement-booking','qa-class','BOOKED','ZOOM_ACCOUNT_2','909','qa-replacement')");
  const before = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get();
  const run = h.run('cancel_lesson','restore_lesson', h.sync());
  const response = await run(h.admin, { classId: 'qa-class', occurrenceId: 'qa-replacement', lessonDate: '2099-10-09' });
  assert.equal(response.status, 200);
  const original = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-occurrence'").get();
  assert.equal(original.status, 'ACTIVE'); assert.equal(original.reason,null);
  const cancelled = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-replacement'").get();
  assert.equal(cancelled.status, 'CANCELLED'); assert.equal(cancelled.replaces_lesson_id, 'qa-occurrence'); assert.equal(cancelled.original_occurrence_date, '2099-10-08');
  assert.notEqual((await response.json()).reactivatedOccurrence.zoom_meeting_id,'202');
  assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(), before);
});

test('Soft Cancel verification failure preserves active state; retry never deletes the Zoom occurrence', async t => {
  const h = qa(t);h.sqlite.exec("UPDATE class_slot_provider_mappings SET external_resource_id='202' WHERE slot_id='qa-slot'"); let fail = true; let rows = [occurrence(), occurrence('qa-sibling', '2099-10-08T10:00:00Z')]; const deleted = [];
  const sync = h.sync({ getZoomMeeting: async () => {if(fail)throw new ZoomApiError(403);return{status:200,data:{id:202,host_id:'qa-host',type:8,join_url:'https://zoom.us/j/202',occurrences:rows.map(row=>({...row,duration:60}))}};},
    deleteZoomMeetingOccurrence: async (account, token, meetingId, occurrenceId) => {
      deleted.push({ account, meetingId, occurrenceId }); if (fail) throw new ZoomApiError(403);
      rows = rows.filter(row => row.occurrence_id !== occurrenceId); return { status: 204 };
    } });
  const run = h.run('cancel_lesson', 'restore_lesson', sync), body = { classId: 'qa-class', occurrenceId: 'qa-occurrence', lessonDate: '2099-10-08' };
  assert.equal((await run(h.admin, body)).status, 409);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'ACTIVE');
  fail = false;
  assert.equal((await run(h.admin, body)).status, 200);
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'CANCELLED');
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-sibling'").get().status, 'ACTIVE');
  assert.deepEqual(deleted, []);assert.equal(rows.length,2);
});

test('Replacement rejects non-Regular, cancelled, finalized and foreign Class source IDs', async t => {
  const h = qa(t);
  for (const body of [{ originalLessonId: 'qa-nonexistent' }, { classId: 'qa-foreign', originalLessonId: 'qa-occurrence' }]) {
    assert.ok([403,409].includes((await h.submit({ type: 'REPLACEMENT', ...body })).status));
  }
  h.sqlite.exec("UPDATE lesson_instances SET type='EXTRA' WHERE id='qa-occurrence'");
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 409);
  h.sqlite.exec("UPDATE lesson_instances SET type='REGULAR',status='CANCELLED' WHERE id='qa-occurrence'");
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 409);
  h.sqlite.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='qa-occurrence'; INSERT INTO attendance_sessions(id,lesson_instance_id,status) VALUES ('qa-finalized','qa-occurrence','CLOSED')");
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 409);
  assert.deepEqual(h.providerCalls, []);
});

test('booking retry cannot switch original occurrence or account identity', async t => {
  const h = qa(t), bookingId = crypto.randomUUID();
  const body = { bookingId, type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' };
  assert.equal((await h.submit(body)).status, 201);
  assert.equal((await h.submit(body)).status, 200);
  assert.equal((await h.submit({ ...body, originalLessonId: 'qa-sibling' })).status, 409);
  assert.equal((await h.submit({ ...body, providerAccountKey: 'ZOOM_ACCOUNT_1' })).status, 409);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM zoom_booking_requests').get().count, 1);
});

test('Cancel receipt preserves provider occurrence identity through timeout', async t => {
  const h = qa(t); let rows = [occurrence()];
  const sync = h.sync({ getZoomMeeting: async () => ({ status: 200, data: { occurrences: rows } }), deleteZoomMeetingOccurrence: async () => { rows = []; throw new Error('QA timeout after delete'); } });
  assert.equal((await sync.removeZoomClassOccurrence('qa-class','2099-10-08','20:00','qa-slot')).status, 'SKIPPED');
  const receipt = JSON.parse(h.sqlite.prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_OCCURRENCE_CANCEL_TARGET'").get().metadata);
  assert.deepEqual(receipt, { providerAccountKey: 'ZOOM_ACCOUNT_2', zoomMeetingId: '202', occurrenceId: 'qa-target' });
});
test('only saved team can request an exact Replacement; slot-only relation cannot grant Class access', async t => {
  const h = qa(t);
  h.auth = h.teacher('outsider');
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 403);
  h.auth = h.teacher('slot-teacher');
  assert.equal((await h.submit({ type: 'REPLACEMENT', originalLessonId: 'qa-occurrence' })).status, 403);
  h.auth=h.teacher('alice');
  assert.equal((await h.submit({ type: 'REPLACEMENT', teacherId:'bob',originalLessonId: 'qa-occurrence' })).status, 201);
  assert.equal(h.sqlite.prepare('SELECT teacher_id FROM zoom_booking_requests').get().teacher_id, 'bob');
  assert.deepEqual(h.providerCalls, []);
});

for(const mode of ['FIXED','TEAM'])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])test(`${mode}/${account}: teammate restores exact verified Regular, repeats/concurrent Restore preserve siblings and mapping`,async t=>{
 const h=qa(t);recordTarget(h,account);h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");h.sqlite.prepare("UPDATE class_weekly_slots SET assignment_mode=? WHERE id='qa-slot'").run(mode);
 h.sqlite.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=? WHERE slot_id='qa-slot'").run(account);h.sqlite.prepare("UPDATE zoom_class_mappings SET provider_account_key=? WHERE class_slot_id='qa-slot'").run(account);
 const before=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(),mapping=h.sqlite.prepare('SELECT * FROM zoom_class_mappings').all();
 const sync=h.sync({getZoomMeeting:async(a,token,id)=>{assert.equal(a,account);assert.notEqual(id,202);h.providerCalls.push({a,id});return{status:200,data:{id:202,host_id:'qa-host',type:8,occurrences:[{...occurrence(),duration:60}]}};}});
 const run=h.run('restore_lesson','start_session',sync),body={classId:'qa-class',occurrenceId:'qa-occurrence'};
 // A single local SQLite connection serializes transactions; provider reads remain concurrent.
 const batch=h.db.batch.bind(h.db);let writes=Promise.resolve();h.db.batch=statements=>writes=writes.then(()=>batch(statements));
 const results=await Promise.all([run(h.teacher('alice'),body),run(h.teacher('bob'),body)]);assert.ok(results.some(r=>r.status===200));for(const r of results)assert.ok([200,502].includes(r.status));
 assert.equal((await run(h.teacher('alice'),body)).status,200);assert.equal(h.sqlite.prepare("SELECT status,teacher_id FROM lesson_instances WHERE id='qa-occurrence'").get().status,'ACTIVE');
 assert.equal(h.sqlite.prepare("SELECT teacher_id FROM lesson_instances WHERE id='qa-occurrence'").get().teacher_id,'bob');assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(),before);assert.deepEqual(h.sqlite.prepare('SELECT * FROM zoom_class_mappings').all(),mapping);
});
for(const failure of ['deleted','duration','identity','host','link','http'])test(`Regular Restore new meeting ${failure} fails closed then verification retry succeeds without another creation`,async t=>{
 const h=qa(t);h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");let failing=true;
 const sync=h.sync({getZoomMeeting:async()=>{if(failing&&failure==='http')throw new ZoomApiError(403);return{data:{}};},verifyMeeting:meeting=>!failing?meeting:{...meeting,...({deleted:{status:'deleted'},duration:{duration:30},identity:{id:202},host:{host_id:'wrong'},link:{join_url:'https://attacker.invalid/j/1'}}[failure]??{})}});
 const run=h.run('restore_lesson','start_session',sync),body={classId:'qa-class',occurrenceId:'qa-occurrence'};
 const rejected=await run(h.teacher('alice'),body);assert.equal(rejected.status,502);assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,'CANCELLED');
 failing=false;assert.equal((await run(h.teacher('alice'),body)).status,200);assert.equal(h.providerCalls.filter(c=>c.created).length,1);
});
test('Restore rejects other Class/slot, non-team, retired/moved schedule, replacement relationship and CLOSED history before provider verification',async t=>{
 const h=qa(t);h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");const run=h.run('restore_lesson','start_session',{restoreZoomClassOccurrence:()=>assert.fail('unsafe provider call')}),body={classId:'qa-class',occurrenceId:'qa-occurrence'};
 await assert.rejects(run(h.teacher('outsider'),body),e=>e instanceof Response&&e.status===403);
 await assert.rejects(run(h.teacher('alice'),{...body,occurrenceId:'missing'}),e=>e instanceof Response&&e.status===403);
 h.sqlite.exec("INSERT INTO classes(id,name,teacher_id,status) VALUES('other-class','Other','alice','ACTIVE');INSERT INTO class_weekly_slots(id,class_id,platform_type,status) VALUES('foreign-slot','other-class','ZOOM','ACTIVE');UPDATE lesson_instances SET class_slot_id='foreign-slot' WHERE id='qa-occurrence'");
 const foreign=await run(h.admin,body);assert.equal(foreign.status,409);assert.equal((await foreign.json()).code,'LESSON_SLOT_MISMATCH');
 h.sqlite.exec("UPDATE lesson_instances SET class_slot_id='qa-slot' WHERE id='qa-occurrence'");
 h.sqlite.exec("UPDATE class_weekly_slots SET start_time='21:00' WHERE id='qa-slot'");assert.equal((await run(h.admin,body)).status,409);
 h.sqlite.exec("UPDATE class_weekly_slots SET start_time='20:00',status='ARCHIVED' WHERE id='qa-slot'");assert.equal((await run(h.admin,body)).status,409);
 h.sqlite.exec("UPDATE class_weekly_slots SET status='ACTIVE';INSERT INTO lesson_instances(id,class_id,type,status,replaces_lesson_id)VALUES('replacement','qa-class','REPLACEMENT','ACTIVE','qa-occurrence')");assert.equal((await run(h.admin,body)).status,409);
 h.sqlite.exec("DELETE FROM lesson_instances WHERE id='replacement';UPDATE lesson_instances SET status='COMPLETED' WHERE id='qa-occurrence'");assert.equal((await run(h.admin,body)).status,409);
});

for (const changed of ['COMPLETED','OPEN','REPLACEMENT']) test(`Restore rechecks local lifecycle after provider verification: concurrent ${changed} cannot be overwritten`, async t => {
 const h=qa(t);recordTarget(h);h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");
 const sync=h.sync({getZoomMeeting:async()=>{
  if(changed==='COMPLETED')h.sqlite.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id='qa-occurrence'");
  if(changed==='OPEN')h.sqlite.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,opened_at) VALUES('concurrent','qa-class','bob','qa-occurrence','OPEN','2099-10-08T12:00:00Z')");
  if(changed==='REPLACEMENT')h.sqlite.exec("INSERT INTO lesson_instances(id,class_id,type,status,replaces_lesson_id) VALUES('concurrent-replacement','qa-class','REPLACEMENT','ACTIVE','qa-occurrence')");
  return{status:200,data:{id:202,host_id:'qa-host',type:8,occurrences:[{...occurrence(),duration:60}]}};
 }});
 const response=await h.run('restore_lesson','start_session',sync)(h.teacher('alice'),{classId:'qa-class',occurrenceId:'qa-occurrence'});
 assert.equal(response.status,409);assert.equal((await response.json()).code,'LESSON_RESTORE_CONFLICT');
 assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,changed==='COMPLETED'?'COMPLETED':'CANCELLED');
});

for (const mode of ['FIXED','TEAM']) for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])
test(`${mode}/${account}: Replacement cancel recovers exact Regular; Replacement Restore is refused and preserves recovered source`,async t=>{
 const h=qa(t);h.sqlite.exec("UPDATE class_weekly_slots SET assignment_mode='"+mode+"' WHERE id='qa-slot'; UPDATE lesson_instances SET status='REPLACED',reason='Replacement scheduled' WHERE id='qa-occurrence'");
 h.sqlite.exec(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id)
 VALUES ('qa-replacement','qa-class','qa-slot','alice','REPLACEMENT','ACTIVE','2099-10-09','14:00','15:00','qa-occurrence');
 INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,provider_status,provider_account_key,provider_meeting_id,approved_lesson_id)
 VALUES ('booking','qa-class','alice','REPLACEMENT','BOOKED','BOOKED','${account}','909','qa-replacement');`);
 const source=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-occurrence'").get(),sibling=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get();let deleted=0;
 const sync=h.sync({getZoomMeeting:async(a,token,id)=>{assert.ok(['ZOOM_ACCOUNT_2',account].includes(a));assert.notEqual(id,202);assert.notEqual(id,909);return{data:{}};}});
 const cancel=h.run('cancel_lesson','restore_lesson',{...sync,removeZoomBookingMeeting:async booking=>{assert.equal(booking.provider_account_key,account);if(booking.provider_status!=='CANCELLED')deleted++;await h.db.prepare("UPDATE zoom_booking_requests SET provider_status='CANCELLED' WHERE id=?").bind(booking.id).run();}});
 const body={classId:'qa-class',occurrenceId:'qa-replacement',lessonDate:'2099-10-09'};
 await assert.rejects(cancel(h.teacher('outsider'),body),e=>e instanceof Response&&e.status===403);
 for(const teacher of ['bob','alice']){const r=await cancel(h.teacher(teacher),body);assert.equal(r.status,200);assert.equal((await r.json()).originalRestoreStatus,'RESTORED');const actual=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-occurrence'").get();assert.deepEqual({...actual},{...source,status:'ACTIVE',reason:null,updated_at:actual.updated_at,qr_revision:source.qr_revision+1});}
 assert.equal(deleted,0);
 const recoveredSource=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-occurrence'").get();
 const restore=h.run('restore_lesson','start_session',sync);for(const teacher of ['alice','bob']){const r=await restore(h.teacher(teacher),body);assert.equal(r.status,409);assert.equal((await r.json()).code,'MANUAL_ZOOM_BOOKING_REQUIRED');}
 assert.equal(h.providerCalls.filter(c=>c.created).length,1);assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-replacement'").get().status,'CANCELLED');assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-occurrence'").get(),recoveredSource);assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(),sibling);
});

for(const fault of ['host','meeting','ambiguous','slot-resource','moved-during-read','teacher-during-read','closed-during-read'])test(`Regular Restore ${fault} cannot activate or rewrite a sibling`,async t=>{
 const h=qa(t);recordTarget(h);h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");const sibling=h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get();
 if(fault==='ambiguous')h.sqlite.exec("INSERT INTO zoom_class_mappings VALUES('qa-class','qa-slot','ZOOM_ACCOUNT_2','303','qa-host','LINKED','MATCHED',NULL)");
 if(fault==='slot-resource')h.sqlite.exec("UPDATE class_slot_provider_mappings SET external_resource_id='999' WHERE slot_id='qa-slot'");
 const sync=h.sync({verifyMeeting:meeting=>({...meeting,...(fault==='host'?{host_id:'wrong-host'}:fault==='meeting'?{id:202}:{})}),getZoomMeeting:async()=>{
  if(fault==='moved-during-read')h.sqlite.exec("UPDATE class_weekly_slots SET start_time='22:00',end_time='23:00' WHERE id='qa-slot'");
  if(fault==='teacher-during-read')h.sqlite.exec("UPDATE lesson_instances SET teacher_id='alice' WHERE id='qa-occurrence'");
  if(fault==='closed-during-read')h.sqlite.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status) VALUES('concurrent-closed','qa-occurrence','qa-class','bob','CLOSED')");
  return{status:200,data:{id:fault==='meeting'?999:202,host_id:fault==='host'?'wrong-host':'qa-host',type:8,occurrences:[{...occurrence(),duration:60}]}};
 }});
 const response=await h.run('restore_lesson','start_session',sync)(h.teacher('alice'),{classId:'qa-class',occurrenceId:'qa-occurrence'});assert.ok([409,502].includes(response.status));
 assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status,'CANCELLED');assert.deepEqual(h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='qa-sibling'").get(),sibling);
});

test('actual Zoom Schedule GET excludes cancelled/replaced occurrences but keeps them in database; verified restored Regular reappears for A/B',async t=>{
 const h=qa(t);recordTarget(h);h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'; UPDATE lesson_instances SET status='REPLACED' WHERE id='qa-sibling'");
 for(const teacher of ['alice','bob']){h.auth=h.teacher(teacher);const response=await h.booking.GET(new Request('https://qa.invalid/api/zoom-schedule?weekStart=2099-10-05'));assert.equal(response.status,200);assert.equal((await response.json()).items.some(item=>['qa-occurrence','qa-sibling'].includes(item.occurrence_id)),false);}
 const sync=h.sync({getZoomMeeting:async()=>({status:200,data:{id:202,type:8,host_id:'qa-host',occurrences:[{...occurrence(),duration:60}]}})});
 assert.equal((await h.run('restore_lesson','start_session',sync)(h.teacher('alice'),{classId:'qa-class',occurrenceId:'qa-occurrence'})).status,200);
 for(const teacher of ['alice','bob']){h.auth=h.teacher(teacher);const response=await h.booking.GET(new Request('https://qa.invalid/api/zoom-schedule?weekStart=2099-10-05'));assert.equal(response.status,200);const rows=(await response.json()).items;assert.equal(rows.filter(item=>item.occurrence_id==='qa-occurrence'&&item.status==='ACTIVE').length,1);assert.equal(rows.some(item=>item.occurrence_id==='qa-sibling'),false);}
 assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS count FROM lesson_instances WHERE id IN ('qa-occurrence','qa-sibling')").get().count,2);
});

test('fresh Restore does not query or reuse a lookalike old occurrence when its cancellation receipt is absent',async t=>{
 const h=qa(t);h.sqlite.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-occurrence'");
 const sync=h.sync({getZoomMeeting:async(account,token,id)=>{assert.notEqual(id,202);return{data:{}};}});
 const response=await h.run('restore_lesson','start_session',sync)(h.teacher('alice'),{classId:'qa-class',occurrenceId:'qa-occurrence'});
 assert.equal(response.status,200);assert.notEqual((await response.json()).reactivatedOccurrence.zoom_meeting_id,'202');assert.equal(h.providerCalls.filter(c=>c.created).length,1);
});
