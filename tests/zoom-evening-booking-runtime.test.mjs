import { zoomCalendarFixture } from "./support/zoom-calendar-fixture.mjs";
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fixture } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import * as lifecycle from '../lib/zoom-class-lifecycle.mjs';
import * as scheduling from '../lib/zoom-scheduling.mjs';
import * as permissions from '../lib/zoom-schedule-permissions.mjs';
import * as replacement from '../lib/zoom-replacement-booking.mjs';
import * as occupancy from '../lib/zoom-account-occupancy.mjs';
import * as formatters from '../lib/zoom-schedule-formatters.mjs';
import * as board from '../lib/zoom-schedule-board.mjs';
import * as zoomAccounts from '../lib/zoom-provider-accounts.mjs';
import { ZoomTokenCache } from '../lib/zoom-token-cache.mjs';
import { attendanceSessionForOccurrence } from '../lib/attendance-occurrence.mjs';
import { zoomAttendanceState } from '../lib/zoom-schedule-projection.mjs';
import { clearZoomReplacementSource } from '../lib/zoom-replacement-context.mjs';
import { zoomRescheduleSubmissionFields } from '../lib/zoom-reschedule-draft.mjs';
const read = async path => (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const [apiSource, providerSource, zoomSource, uiSource] = await Promise.all([
  read('../app/api/zoom-schedule/route.ts'), read('../lib/zoom-one-off-booking.ts'), read('../lib/zoom-api.ts'), read('../components/zoom-schedule.tsx'),
]);
const awaitSyncSource=await read('../lib/zoom-class-sync.ts');
const date = '2026-10-11'; // Fixture date, not an assertion about the unprovided staging date.
const interval = { date, start: '18:00', end: '19:00' };

function harness(t, account = 'ZOOM_ACCOUNT_2', existing = ['17:00:00', '18:00:00'], failure = false) {
  const h = fixture(t);
  h.sqlite.exec(`DELETE FROM attendance_records; DELETE FROM attendance_sessions; DELETE FROM lesson_instances;
    ALTER TABLE teachers ADD COLUMN zoom_scheduling_enabled INTEGER DEFAULT 1;
    ALTER TABLE accounts ADD COLUMN teacher_id TEXT;
    ALTER TABLE accounts ADD COLUMN status TEXT DEFAULT 'ACTIVE';
    ALTER TABLE accounts ADD COLUMN session_version INTEGER DEFAULT 0;
    ALTER TABLE audit_logs ADD COLUMN created_at TEXT DEFAULT '';
    DROP TABLE zoom_booking_requests; DROP TABLE zoom_class_mappings;
    CREATE TABLE zoom_booking_requests(id TEXT PRIMARY KEY,original_platform_type TEXT,team_assignment INTEGER NOT NULL DEFAULT 0,class_id TEXT,teacher_id TEXT,lesson_type TEXT,lesson_date TEXT,start_time TEXT,end_time TEXT,
      original_occurrence_date TEXT,original_lesson_id TEXT,notes TEXT,status TEXT,provider_status TEXT,provider_account_key TEXT,provider_meeting_id TEXT,provider_meeting_kind TEXT,approved_lesson_id TEXT,
      reviewed_by_account_id TEXT,reviewed_at TEXT,updated_at TEXT);
    CREATE TABLE zoom_class_mappings(class_id TEXT,class_slot_id TEXT,provider_account_key TEXT,zoom_meeting_id TEXT,zoom_host_id TEXT,disposition TEXT,reconciliation_state TEXT);
    UPDATE class_weekly_slots SET platform_type='ZOOM',weekday=0,start_time='20:00',end_time='21:00';
    INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)
      VALUES('completed-regular','qa-class','qa-slot','alice','REGULAR','COMPLETED','2026-10-04','17:00','18:00');
    INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status)
      VALUES('closed-regular','qa-class','alice','completed-regular','CLOSED');
  `);
  h.sqlite.prepare("UPDATE class_weekly_slots SET start_time=?,end_time=? WHERE id='qa-slot'").run(...existing);
  h.sqlite.prepare("INSERT INTO class_slot_provider_mappings(id,slot_id,provider,status,provider_account_key) VALUES ('evening','qa-slot','ZOOM','ACTIVE',?)").run(account);
  h.sqlite.exec("UPDATE class_slot_provider_mappings SET external_resource_id='9202' WHERE id='evening'");
  h.sqlite.prepare("INSERT INTO zoom_class_mappings VALUES ('qa-class','qa-slot',?,'9202','licensed-fixture-host','LINKED','MATCHED')").run(account);
  const calendarDeps = zoomCalendarFixture(h);
  // The API's upcoming-original check uses Malaysia's current date. Keep it
  // on the fixture day, preserving native Date parsing and timezone logic.
  // A hard-coded lesson with the real clock becomes ineligible after this day.
  let now = Date.parse(`${date}T00:00:00+08:00`);
  class FixtureDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  let auth = h.admin;
  const calls = [], meetings = new Map();
  meetings.set(9202,{join_url:'https://zoom.us/j/9202?pwd=unchanged',topic:'QA Regular',timezone:'Asia/Kuala_Lumpur',recurrence:{type:2},id:9202,host_id:'licensed-fixture-host',type:8,duration:60,occurrences:['2026-10-04','2026-10-11','2026-10-18'].map(day=>({occurrence_id:day,start_time:`${day}T09:00:00Z`,duration:60}))});
  const fakeFetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, method: init.method ?? 'GET', body: init.body ? String(init.body) : null });
    if (path === '/oauth/token') {
      const accountId = new URLSearchParams(init.body).get('account_id');
      return Response.json({ access_token: `fake-${accountId}`, expires_in: 3600 });
    }
    if (path === '/v2/users') return Response.json({ users: [{ id: 'licensed-fixture-host', type: 2, email: account === 'ZOOM_ACCOUNT_1' ? 'onlinezoomtuition@gmail.com' : 'onlinezoomtuition02@gmail.com' }] });
    if (path === '/v2/users/licensed-fixture-host/meetings' && init.method==='POST') {
      if (failure) return Response.json({ code: 300, message: 'mock provider rejection' }, { status: 400 });
      const input=JSON.parse(init.body);
      const meeting = { id: 6202, host_id:'licensed-fixture-host', topic:input.topic, agenda:input.agenda,join_url:'https://zoom.us/j/6202', start_time: `${date}T10:00:00Z`, duration: 60, timezone: 'Asia/Kuala_Lumpur', type: 2 };
      meetings.set(meeting.id, meeting); return Response.json(meeting, { status: 201 });
    }
    if(path==='/v2/meetings/9202'){if(init.method==='PATCH'){if(failure)return Response.json({code:300,message:'mock PATCH rejection'},{status:400});const id=new URL(url).searchParams.get('occurrence_id');assert.ok(id);const row=meetings.get(9202).occurrences.find(row=>row.occurrence_id===id);assert.ok(row);const input=JSON.parse(init.body);/* Like real Zoom: start_time is wall-clock time in the meeting's timezone. */Object.assign(row,input,{start_time:String(input.start_time).replace(/\.\d+/,'').replace(/([Zz]|[+-]\d\d:\d\d)$/,'')+'+08:00'});delete row.timezone;return new Response(null,{status:204});}if(init.method==='DELETE'){const id=new URL(url).searchParams.get('occurrence_id');assert.ok(id,'must delete only an occurrence');meetings.get(9202).occurrences=meetings.get(9202).occurrences.filter(row=>row.occurrence_id!==id);return new Response(null,{status:204});}return Response.json(meetings.get(9202));}
    if(path==='/v2/users/licensed-fixture-host/meetings'&&init.method!=='POST')return Response.json({meetings:[...meetings.values()]});
    if (path === '/v2/meetings/6202') return Response.json(meetings.get(6202));
    throw new Error(`Unexpected mocked provider request: ${path}`);
  };
  const zoom = compile(zoomSource, { env: {
    ZOOM_ACCOUNT_1_HOST_EMAIL: 'onlinezoomtuition@gmail.com',
    ZOOM_ACCOUNT_ID: 'account-1', ZOOM_CLIENT_ID: 'fake-client-1', ZOOM_CLIENT_SECRET: 'fake-secret-1',
    ZOOM_ACCOUNT_2_ACCOUNT_ID: 'account-2', ZOOM_ACCOUNT_2_CLIENT_ID: 'fake-client-2', ZOOM_ACCOUNT_2_CLIENT_SECRET: 'fake-secret-2',
  }, ZoomTokenCache, fetch: fakeFetch }, 'return {getZoomAccessToken,resolveZoomMeetingHost,listZoomUsers,createZoomMeeting,getZoomMeeting,listZoomMeetings,deleteZoomMeeting,deleteZoomMeetingOccurrence,ZoomApiError,zoomLifecycleV3Enabled,patchZoomMeetingOccurrence};');
  const provider = compile(providerSource, { ...zoom, getDb: () => h.db }, 'return {createOrVerifyZoomBookingMeeting};');
  const followed=[],sync={...compile(awaitSyncSource,{...h.deps,...zoom,...lifecycle},'return {removeZoomClassOccurrence};'),syncUpperLessons:async classId=>{followed.push(classId);return !failure;}};
  const api = compile(apiSource, {
    ...h.deps, ...calendarDeps, ...zoom, ...provider, ...sync, ...scheduling, ...permissions, ...replacement, ...occupancy,
    ...zoomAccounts, attendanceSessionForOccurrence, zoomAttendanceState, notifyApprovedZoomBooking:async()=>{}, env: {}, requireUser: async () => auth, Date: FixtureDate,
  }, 'return {POST,GET};');
  async function post(body) { return api.POST(new Request('https://local.test/api/zoom-schedule', { method: 'POST', body: JSON.stringify(body) })); }
  return {
    ...h, calls, meetings, followed, account, post,
    setTime(value) { now = Date.parse(value); },
    user(value) { auth = value; },
    submit(body = {}) { return post({ action: 'submit', teacherId:'alice', bookingId: crypto.randomUUID(), classId: 'qa-class', classSlotId:'qa-slot', type: 'EXTRA', lessonDate: date, startTime: '18:00', endTime: '19:00', providerAccountKey: account, ...body }); },
    async items() { const response = await api.GET(new Request(`https://local.test/api/zoom-schedule?weekStart=${date}`)); assert.equal(response.status, 200); return (await response.json()).items; },
  };
}
// An Extra gets the Class meeting's link at once, and Zoom is asked to follow the timetable (what is then sent
// to Zoom is covered in zoom-slot-reconciliation). No Regular occurrence is moved and no meeting is created.
function followsTimetable(h) {
  assert.ok(h.calls.every(call => call.method !== 'PATCH' && (call.method !== 'POST' || call.path === '/oauth/token')));
  assert.deepEqual(h.followed, ['qa-class']);
  const booking = h.sqlite.prepare("SELECT b.*,li.lesson_date day,li.start_time began,li.end_time ended FROM zoom_booking_requests b JOIN lesson_instances li ON li.id=b.approved_lesson_id").get();
  assert.deepEqual([booking.provider_status, booking.provider_meeting_id, booking.day], ['BOOKED', '9202', date]);
  assert.deepEqual([booking.began.slice(0, 5), booking.ended.slice(0, 5)], ['18:00', '19:00']);
}
function uiBooking(h, items) {
  const form = { classId: 'qa-class', teacherId: 'alice', type: 'EXTRA' };
  let drawer = false; const notifications = [];
  const common = { ...zoomAccounts, ...formatters, ...board, ...occupancy, START_HOUR: board.ZOOM_SCHEDULE_START_HOUR, END_HOUR: board.ZOOM_SCHEDULE_END_HOUR,
    timeValue: total => `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`,
    // FocusScope behavior is exercised by the real Chromium dialog regression.
    releaseModalOrigin() {}, drawerOrigin:{current:null},
    clearZoomReplacementSource, clearContext() {}, activeItems: items, initialContext: null, activeRescheduleDraft: null, normalizeZoomRescheduleDraft: () => null,
    form, TEAM_TEACHER_CHOICE: '__team', bookableClasses: [{ id: 'qa-class', teacher_id: 'alice' }], setActiveRescheduleDraft() {}, setSelected() {},
    setForm: update => Object.assign(form, update(form)), setDrawer: value => { drawer = value; },
  };
  const open = compile(uiSource.slice(uiSource.indexOf('  function openSlot('), uiSource.indexOf('  function inspect(')), common, 'return openSlot;');
  open(date, 18 * 60, h.account);
  const selectedAccountKey = occupancy.zoomAccountAvailability(items, interval).states.find(state => state.key === h.account && !state.busy)?.key ?? '';
  const submit = compile(uiSource.slice(uiSource.indexOf('  async function submit('), uiSource.indexOf('  async function review(')), {
    ...common, rescheduleDraft:null,recoveryVerified:true, selectedAccountKey, mutationInFlight: { current: false }, setBusy() {}, zoomRescheduleSubmissionFields,
    request: async (url, init) => { assert.equal(url, '/api/zoom-schedule'); const response = await h.post(JSON.parse(init.body)); const body = await response.json(); if (!response.ok) throw new Error(body.error); return body; },
    signalMutation() {}, clearContext() {}, canApprove: true, notify: (...args) => notifications.push(args), load: async () => {},
  }, 'return submit;');
  return { form, notifications, drawer: () => drawer, submit: () => submit({ preventDefault() {} }) };
}

for (const account of ['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2']) test(`6–7 pm UI → API → mocked Zoom: seconds-formatted adjacent Regular lesson on ${account}`, async t => {
  const h = harness(t, account), items = await h.items();
  assert.equal(occupancy.zoomAccountAvailability(items, interval).states.find(row => row.key === account).busy, false);
  const ui = uiBooking(h, items); assert.equal(ui.drawer(), true); assert.equal(ui.form.startTime, '18:00'); assert.equal(ui.form.endTime, '19:00');
  assert.equal(ui.form.teacherId,''); ui.form.teacherId='alice';
  await ui.submit(); assert.equal(ui.drawer(), false, JSON.stringify(ui.notifications)); assert.deepEqual(ui.notifications, [['Zoom lesson scheduled.']]);
  followsTimetable(h);
  assert.equal(new URLSearchParams(h.calls[0].body).get('account_id'), account === 'ZOOM_ACCOUNT_1' ? 'account-1' : 'account-2');
  const saved = h.sqlite.prepare('SELECT * FROM zoom_booking_requests').get(); assert.equal(saved.status, 'BOOKED'); assert.equal(saved.provider_account_key, account); assert.equal(saved.provider_meeting_id, '9202');
  const lesson = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE type='EXTRA'").get(); assert.equal(lesson.start_time, '18:00'); assert.equal(lesson.end_time, '19:00'); assert.equal(lesson.calendar_sync_enabled, 0);
});
for (const [start, end, expected] of [
  ['17:00', '18:00', 201], ['17:00:00', '18:00:00', 201], ['19:00', '20:00', 201], ['19:00:00', '20:00:00', 201],
  ['18:00:00', '19:00:00', 409], ['17:30:00', '18:30:00', 409], ['18:30:00', '19:30:00', 409], ['17:00:00', '18:00:01', 409],
]) test(`6–7 pm vs ${start}–${end}: ${expected === 201 ? 'adjacent allowed' : 'strict conflict retained'}`, async t => {
  const h = harness(t, 'ZOOM_ACCOUNT_2', [start, end]); const response = await h.submit(); assert.equal(response.status, expected);
  if (expected === 409) { assert.equal((await response.json()).code, 'ZOOM_ACCOUNT_BUSY'); assert.equal(h.calls.length, 0); assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM zoom_booking_requests').get().n, 0); }
});
test('6–7 pm overlap stays blocked when a different provider account is supplied for the Extra', async t => {
  const h = harness(t, 'ZOOM_ACCOUNT_2', ['18:00:00', '19:00:00']);
  assert.equal((await h.submit()).status, 409); assert.equal((await h.submit({ providerAccountKey: 'ZOOM_ACCOUNT_1' })).status, 409);
  assert.deepEqual(h.calls,[]);
});
test('Teacher 6–7 pm request reserves the account; approval rechecks seconds-formatted adjacency, excluding only that request', async t => {
  const h = harness(t); h.user(h.teacher('bob'));
  const response = await h.submit(); assert.equal(response.status, 201); const request = await response.json(); assert.equal(request.status, 'PENDING'); assert.equal(h.calls.length, 0);
  assert.equal((await h.submit({ startTime: '18:30', endTime: '19:30' })).status, 409);
  h.user(h.admin); assert.equal((await h.post({ action: 'approve', bookingId: request.id, providerAccountKey: h.account })).status, 200);
  followsTimetable(h);
});
test('6–7 pm Replacement on a day the class already teaches uses that lesson\'s link: no second occurrence on Zoom', async t => {
  const h = harness(t);
  h.sqlite.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES ('original','qa-class','qa-slot','alice','REGULAR','ACTIVE','2026-10-18','17:00:00','18:00:00')");
  const submitted=await h.submit({ type: 'REPLACEMENT', originalLessonId: 'original' });
  assert.equal(submitted.status, 201, JSON.stringify(await submitted.clone().json()));
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='original'").get().status, 'REPLACED');
  const lesson = h.sqlite.prepare("SELECT * FROM lesson_instances WHERE type='REPLACEMENT'").get(); assert.equal(lesson.replaces_lesson_id, 'original'); assert.equal(lesson.class_slot_id, 'qa-slot');
  // Zoom keeps one occurrence a day, at the earliest lesson. The timetable is saved and Zoom is asked to follow it.
  const body=await submitted.json();assert.equal(body.providerMeetingId,'9202');assert.equal(body.zoomPending,true);assert.deepEqual(h.followed,['qa-class']);
  assert.equal(h.calls.filter(c=>c.method==='PATCH').length,0);assert.equal(h.calls.filter(c=>c.method==='POST'&&c.path.endsWith('/meetings')).length,0);
});
test('6–7 pm Zoom rejection keeps the approved Extra and its Class link, and says Zoom is not updated yet', async t => {
  const h = harness(t, 'ZOOM_ACCOUNT_2', ['17:00', '18:00'], true);
  const response = await h.submit(); assert.equal(response.status, 201);
  const result = await response.json(); assert.equal(result.awaitingOccurrence, false); assert.match(result.zoomWarning, /Zoom is not updated yet/);
  followsTimetable(h);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM lesson_instances WHERE type='EXTRA'").get().n, 1);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='ZOOM_UPPER_PENDING'").get().n, 1, 'the worker goes on from here');
});
test('Malaysia labels and board geometry identify the evening slot without timezone or AM/PM shifts', () => {
  assert.match(formatters.displayTime('18:00'), /6:00\s*pm/i); assert.match(formatters.displayTime('19:00'), /7:00\s*pm/i);
  assert.equal(formatters.malaysiaToday(new Date('2026-10-10T16:01:00Z')), date);
  assert.deepEqual(board.zoomScheduleGeometry(18 * 60, 19 * 60), { top: 528, height: 42 });
});
test('half-open overlap is representation-independent and preserves genuine seconds/fractional overlap', () => {
  for (const end of ['18:00', '18:00:00', '18:00:00.000000']) {
    assert.equal(scheduling.intervalsOverlap('17:00:00', end, '18:00', '19:00'), false);
    assert.equal(scheduling.intervalsOverlap('18:00', '19:00', '17:00:00', end), false);
  }
  assert.equal(scheduling.intervalsOverlap('17:00:00', '18:00:00.000001', '18:00', '19:00'), true);
  assert.equal(scheduling.intervalsOverlap('18:59:59', '20:00:00', '18:00', '19:00'), true);
  assert.throws(() => scheduling.intervalsOverlap('invalid', '18:00', '18:00', '19:00'), /Invalid Zoom schedule time/);
});
test('approval allows 6–7 pm with seconds-formatted request times next to a minute-formatted 7–8 pm lesson', async t => {
  const h = harness(t, 'ZOOM_ACCOUNT_2', ['19:00', '20:00']); h.user(h.teacher('bob'));
  const submitted = await h.submit(); assert.equal(submitted.status, 201); const booking = await submitted.json();
  h.sqlite.prepare('UPDATE zoom_booking_requests SET start_time=?,end_time=? WHERE id=?').run('18:00:00', '19:00:00', booking.id);
  h.user(h.admin);
  assert.equal((await h.post({ action: 'approve', bookingId: booking.id, providerAccountKey: h.account })).status, 200);
  followsTimetable(h);
});

test('missing booking Calendar column fails visibly before mock Zoom provider I/O; retry after local schema repair retains Calendar preference',async t=>{
 const h=harness(t);h.sqlite.exec('ALTER TABLE zoom_booking_requests DROP COLUMN calendar_sync_enabled');
 const response=await h.submit({calendarSyncEnabled:true});assert.equal(response.status,503);assert.equal((await response.json()).code,'SCHEMA_NOT_READY');assert.equal(h.calls.length,0);
 h.sqlite.exec('ALTER TABLE zoom_booking_requests ADD COLUMN calendar_sync_enabled INTEGER NOT NULL DEFAULT 0');
 assert.equal((await h.submit({calendarSyncEnabled:true})).status,201);assert.equal(h.sqlite.prepare('SELECT calendar_sync_enabled FROM zoom_booking_requests').get().calendar_sync_enabled,1);
});

for (const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2']) for (const type of ['EXTRA','REPLACEMENT']) test(`${account}/${type}: missing lesson Calendar column rejects submission and existing approval before all provider I/O`,async t=>{
 const h=harness(t,account);h.user(h.teacher('alice'));
 if(type==='REPLACEMENT')h.sqlite.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('original','qa-class','qa-slot','alice','REGULAR','ACTIVE','2026-10-11','17:00','18:00')");
 const input={type,originalLessonId:type==='REPLACEMENT'?'original':undefined,calendarSyncEnabled:true};
 const pending=await h.submit(input);assert.equal(pending.status,201,JSON.stringify(await pending.clone().json()));const booking=await pending.json();
 assert.equal(booking.status,'PENDING');assert.equal(booking.providerStatus,'DISABLED');assert.deepEqual(h.calls,[]);
 const original=type==='REPLACEMENT'?h.sqlite.prepare("SELECT * FROM lesson_instances WHERE id='original'").get():null;
 const stored=h.sqlite.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').get(booking.id);
 const auditCount=h.sqlite.prepare('SELECT COUNT(*) n FROM audit_logs').get().n;
 h.sqlite.exec('ALTER TABLE lesson_instances DROP COLUMN calendar_sync_enabled');
 for(const role of [h.teacher('alice'),h.admin]){
  h.user(role);const rejected=await h.submit(input);const error=await rejected.json();assert.equal(rejected.status,503,JSON.stringify(error));assert.equal(error.code,'SCHEMA_NOT_READY');
  assert.equal(error.requiredMigration,'0019_calendar_recipients');assert.deepEqual(h.calls,[]);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM zoom_booking_requests').get().n,1);
 }
 h.user(h.admin);const rejected=await h.post({action:'approve',bookingId:booking.id,providerAccountKey:account});
 const error=await rejected.json();assert.equal(rejected.status,503,JSON.stringify(error));assert.equal(error.code,'SCHEMA_NOT_READY');assert.equal(error.requiredMigration,'0019_calendar_recipients');assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.sqlite.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').get(booking.id),stored);
 assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM audit_logs').get().n,auditCount);
 assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM lesson_instances WHERE type IN ('EXTRA','REPLACEMENT')").get().n,0);
 if(original)assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='original'").get().status,original.status);
 h.sqlite.exec('ALTER TABLE lesson_instances ADD COLUMN calendar_sync_enabled INTEGER NOT NULL DEFAULT 0');
 const approved=await h.post({action:'approve',bookingId:booking.id,providerAccountKey:account});assert.equal(approved.status,200,JSON.stringify(await approved.clone().json()));
 const confirmed=await approved.json();assert.equal(h.sqlite.prepare('SELECT calendar_sync_enabled FROM lesson_instances WHERE id=?').get(confirmed.lessonId).calendar_sync_enabled,1);
 assert.equal(h.sqlite.prepare('SELECT teacher_id FROM lesson_instances WHERE id=?').get(confirmed.lessonId).teacher_id,'alice');
 assert.equal(h.calls.filter(call=>call.method==='POST'&&call.path.endsWith('/meetings')).length,0);
 if(original){const lesson=h.sqlite.prepare('SELECT * FROM lesson_instances WHERE id=?').get(confirmed.lessonId);assert.equal(lesson.replaces_lesson_id,original.id);assert.equal(lesson.class_slot_id,original.class_slot_id);assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='original'").get().status,'REPLACED');}
});

for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2']) test(`${account}: Replacement eligibility follows the Malaysia day; stale approval is rejected before provider I/O`,async t=>{
 const h=harness(t,account);h.user(h.teacher('alice'));
 h.sqlite.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('original','qa-class','qa-slot','alice','REGULAR','ACTIVE','2026-10-11','17:00','18:00')");
 // Reproduce the reported preparation failure with complete schema: it is a
 // stale-original 409, not SCHEMA_NOT_READY, and creates no pending request.
 h.setTime('2026-10-11T16:00:00Z');
 const stale=await h.submit({type:'REPLACEMENT',originalLessonId:'original'});const staleError=await stale.json();
 assert.equal(stale.status,409,JSON.stringify(staleError));assert.equal(staleError.error,'Select an eligible upcoming Regular lesson to replace.');assert.notEqual(staleError.code,'SCHEMA_NOT_READY');
 assert.deepEqual(h.calls,[]);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM zoom_booking_requests').get().n,0);
 // UTC is still 10 Oct, but Malaysia is already 11 Oct: source remains eligible.
 h.setTime('2026-10-10T16:00:00Z');
 const pending=await h.submit({type:'REPLACEMENT',originalLessonId:'original'});const booking=await pending.json();assert.equal(pending.status,201,JSON.stringify(booking));assert.equal(booking.status,'PENDING');assert.deepEqual(h.calls,[]);
 const stored=h.sqlite.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').get(booking.id);
 // Next Malaysia day: a real eligibility 409, distinct from schema readiness 503.
 h.setTime('2026-10-11T16:00:00Z');h.user(h.admin);
 const response=await h.post({action:'approve',bookingId:booking.id,providerAccountKey:account});const error=await response.json();
 assert.equal(response.status,409,JSON.stringify(error));assert.equal(error.error,'The original lesson is no longer eligible for replacement.');assert.notEqual(error.code,'SCHEMA_NOT_READY');assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.sqlite.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').get(booking.id),stored);
 assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='original'").get().status,'ACTIVE');
});

test('a publication rollback keeps the approval, and approval retry attaches the meeting once',async t=>{
 const h=harness(t);h.user(h.teacher('alice'));const pending=await h.submit();const booking=await pending.json();h.user(h.admin);
 const prepare=h.db.prepare.bind(h.db),batch=h.db.batch.bind(h.db);let fail=true;
 h.db.prepare=sql=>Object.assign(prepare(sql),{qaSql:sql});
 // The approval batch also creates the lesson; the rollback under test is the later publication batch.
 h.db.batch=async statements=>{if(fail&&statements.some(s=>s.qaSql?.startsWith('UPDATE zoom_booking_requests SET provider_meeting_id'))){fail=false;throw new Error('QA atomic commit failure');}return batch(statements);};
 const body={action:'approve',bookingId:booking.id,providerAccountKey:h.account};
 const first=await h.post(body);assert.equal(first.status,200);assert.equal((await first.json()).awaitingOccurrence,true);
 const retained=h.sqlite.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').get(booking.id);
 assert.equal(retained.status,'BOOKED');assert.equal(retained.provider_meeting_id,null);assert.equal(retained.provider_account_key,h.account);
 assert.equal((await h.post(body)).status,200);followsTimetable(h);
 assert.equal(h.calls.filter(c=>c.path.endsWith('/meetings')&&c.method==='POST').length,0);
 assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM lesson_instances WHERE type='EXTRA'").get().n,1);
});

for (const type of ['EXTRA','REPLACEMENT']) test(`reported 14 Oct 06:00–07:00 Account 1 ${type}: incomplete booking schema refuses before any local write or provider call`, async t => {
 const h=harness(t,'ZOOM_ACCOUNT_1');h.user(h.teacher('alice'));
 h.sqlite.exec('ALTER TABLE zoom_booking_requests DROP COLUMN calendar_sync_enabled');
 const response=await h.submit({type,lessonDate:'2026-10-14',startTime:'06:00',endTime:'07:00',calendarSyncEnabled:true});
 assert.equal(response.status,503);assert.equal((await response.json()).code,'SCHEMA_NOT_READY');
 assert.deepEqual(h.calls,[]);assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS count FROM zoom_booking_requests').get().count,0);
 assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS count FROM lesson_instances WHERE type IN ('EXTRA','REPLACEMENT')").get().count,0);
});
