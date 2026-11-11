import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fixture, action } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const [cleanupSource, providerSource, timeSource] = await Promise.all(['../lib/zoom-booking-archive.ts','../lib/zoom-one-off-booking.ts','../lib/lesson-time.ts'].map(async path => strip(await readFile(new URL(path, import.meta.url), 'utf8'))));
const time = compile(timeSource, {}, 'return {malaysiaLessonWindow};');
class ZoomApiError extends Error { constructor(status, code = null) { super('mock provider failure'); this.status = status; this.zoomCode = code; } }
const now = Date.parse('2026-10-09T10:00:00Z'); // 18:00 Malaysia.
function harness(t) {
  const h = fixture(t), calls = [], seriesCalls = [], calendarCalls = [];
  h.sqlite.exec(`DROP TABLE zoom_booking_requests;
    CREATE TABLE zoom_booking_requests(id TEXT PRIMARY KEY,original_platform_type TEXT,class_id TEXT,lesson_type TEXT,lesson_date TEXT,start_time TEXT,end_time TEXT,
      status TEXT,provider_status TEXT,provider_account_key TEXT,provider_meeting_id TEXT,approved_lesson_id TEXT,updated_at TEXT);
  `);
  let failure = null;
  const provider = compile(providerSource, { ...h.deps, ZoomApiError,
    getZoomAccessToken: async account => `fake-${account}`,
    deleteZoomMeeting: async (account, token, id) => { assert.equal(token, `fake-${account}`); calls.push({account,id}); const error = failure?.(account,id); if (error) throw error; },
  }, 'return {removeZoomBookingMeeting};');
  const cleanup = compile(cleanupSource, { ...h.deps, ...time, ...provider, ZoomApiError }, 'return removeFutureZoomClassBookings;');
  const run = compile(`async function run(user,body){${action('remove_class','restore_class')}}`, { ...h.deps,
    removeFutureZoomClassBookings: classId => cleanup(classId, now),
    removeZoomClassMeeting: async (...args) => { seriesCalls.push(args); return {status:'REMOVED'}; },
    malaysiaNow: () => ({date:'2026-10-09'}), runBoundedCalendarCleanup: async ids => {calendarCalls.push(ids);return {status:'NOT_REQUIRED',failed:0};},
    deleteOwnedFutureGoogleEvent: async () => assert.fail('No Calendar provider calls in this fixture'),
  }, 'return run;');
  return { ...h, calls, seriesCalls, calendarCalls, run: () => run(h.admin,{classId:'qa-class'}),
    fail: fn => { failure = fn; },
    insert(id, overrides = {}) { const row = {class_id:'qa-class',lesson_type:'EXTRA',lesson_date:'2026-10-10',start_time:'18:00',end_time:'19:00',status:'BOOKED',provider_status:'BOOKED',provider_account_key:'ZOOM_ACCOUNT_1',provider_meeting_id:'101',approved_lesson_id:'qa-occurrence',...overrides}; h.sqlite.prepare(`INSERT INTO zoom_booking_requests(id,${Object.keys(row).join(',')}) VALUES (${Array(Object.keys(row).length+1).fill('?').join(',')})`).run(id,...Object.values(row)); },
    row: id => h.sqlite.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').get(id),
    state: () => h.sqlite.prepare("SELECT status FROM classes WHERE id='qa-class'").get().status,
  };
}
test('Archive removes future BOOKED Extra/Replacement by exact account/meeting and retains history, links and recurring behavior', async t => {
  const h = harness(t), original = h.sqlite.prepare('SELECT * FROM lesson_instances ORDER BY id').all();
  h.insert('extra'); h.insert('replacement',{lesson_type:'REPLACEMENT',provider_account_key:'ZOOM_ACCOUNT_2',provider_meeting_id:'101',approved_lesson_id:'qa-sibling'});
  h.insert('past',{lesson_date:'2026-10-08',provider_meeting_id:'201'});
  h.insert('ongoing',{lesson_date:'2026-10-09',start_time:'17:00:00',end_time:'19:00:00',provider_meeting_id:'202'});
  h.insert('pending',{status:'PENDING',provider_status:'DISABLED',provider_meeting_id:null});
  h.insert('cancelled',{status:'CANCELLED',provider_meeting_id:'203'});
  h.insert('other',{class_id:'other-class',provider_meeting_id:'204'});
  h.insert('regular',{lesson_type:'REGULAR',provider_meeting_id:'205'});
  const response = await h.run(); assert.equal(response.status,200); assert.equal(h.state(),'ARCHIVED');
  assert.deepEqual(h.calls,[{account:'ZOOM_ACCOUNT_1',id:101},{account:'ZOOM_ACCOUNT_2',id:101}]);
  assert.deepEqual(h.seriesCalls,[['qa-class','archive']]);
  for (const id of ['extra','replacement']) { assert.equal(h.row(id).status,'BOOKED');assert.equal(h.row(id).provider_status,'CANCELLED');assert.equal(h.row(id).provider_meeting_id,'101'); }
  for (const id of ['past','ongoing','other','regular']) assert.equal(h.row(id).provider_status,'BOOKED');
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM lesson_instances ORDER BY id').all(), original);
  assert.equal(h.row('replacement').approved_lesson_id,'qa-sibling');
});
test('partial cleanup leaves Class ACTIVE, reports the failed exact identity and retries only that booking', async t => {
  const h = harness(t); h.insert('extra'); h.insert('replacement',{lesson_type:'REPLACEMENT',provider_account_key:'ZOOM_ACCOUNT_2',provider_meeting_id:'102'});
  h.fail(account => account === 'ZOOM_ACCOUNT_2' ? new ZoomApiError(403,200) : null);
  const response = await h.run(); assert.equal(response.status,502); const body=await response.json();
  assert.equal(body.ok,undefined); assert.equal(body.code,'ZOOM_ARCHIVE_INCOMPLETE'); assert.equal(h.state(),'ACTIVE'); assert.equal(h.calendarCalls.length,0);
  assert.deepEqual(body.zoomBookingCleanup.failures,[{bookingId:'replacement',providerAccountKey:'ZOOM_ACCOUNT_2',providerMeetingId:'102',providerStatus:403,providerCode:200}]);
  assert.equal(h.row('extra').provider_status,'CANCELLED'); assert.equal(h.row('replacement').provider_status,'BOOKED');
  h.calls.length=0;h.fail(null);assert.equal((await h.run()).status,200); assert.equal(h.state(),'ARCHIVED'); assert.deepEqual(h.calls,[{account:'ZOOM_ACCOUNT_2',id:102}]);
  h.calls.length=0;assert.equal((await h.run()).status,200);assert.equal(h.calls.length,0);
});
for (const [status,code] of [[404,null],[400,3001]]) test(`already absent one-off (${status}/${code}) receives a retry receipt and Archive succeeds`, async t => {
  const h = harness(t); h.insert('missing');h.fail(() => new ZoomApiError(status,code)); assert.equal((await h.run()).status,200);assert.equal(h.row('missing').provider_status,'CANCELLED');assert.equal(h.row('missing').provider_meeting_id,'101');
});
test('future one-off cleanup uses the Malaysia start boundary including HH:mm:ss and preserves already-started meetings', async t => {
  const h=harness(t);h.insert('boundary',{lesson_date:'2026-10-09',start_time:'18:00:00',end_time:'19:00:00'});h.insert('later',{lesson_date:'2026-10-09',start_time:'18:30',end_time:'19:30',provider_meeting_id:'102'});h.insert('started',{lesson_date:'2026-10-09',start_time:'17:30',end_time:'18:30',provider_meeting_id:'103'});
  assert.equal((await h.run()).status,200);assert.deepEqual(h.calls.map(call=>call.id),[101,102]);assert.equal(h.row('started').provider_status,'BOOKED');
});
for (const missing of ['provider_account_key','provider_meeting_id']) test(`future BOOKED booking missing ${missing} fails closed and remains retryable`, async t => {
  const h=harness(t);h.insert('invalid',{[missing]:null});const response=await h.run();assert.equal(response.status,502);assert.equal(h.state(),'ACTIVE');assert.equal(h.calls.length,0);
  assert.equal((await response.json()).zoomBookingCleanup.failed,1);assert.equal(h.row('invalid').provider_status,'BOOKED');
});
