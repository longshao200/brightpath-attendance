import { homePageSource } from './support/app-source.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { compile } from './support/route-runtime.mjs';
import { fixture, route } from './support/attendance-integrity-runtime.mjs';
import { deterministicRegularLessonId, futureRegularDates, currentMalaysiaDate, addIsoDays } from '../lib/regular-lesson-dates.mjs';
import { weekdayFromCalendarDate } from '../lib/calendar-date.mjs';
import { ZOOM_PROVIDER_ACCOUNTS } from '../lib/zoom-provider-accounts.mjs';
import { completeSavedClassZoomSync } from '../lib/class-save-feedback.mjs';
import { applyZoomExpiryEndDates, expiryForSlot, formatExpiryDate, zoomExpiryNotice } from '../lib/zoom-expiry-end-date.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const materializerSource = await read('lib/regular-lesson-materialization.ts');

const draft = (extra = {}) => ({ id: 'mon', weekday: 1, startDate: '2026-11-02', endDate: '', startTime: '20:00', endTime: '21:00', platformType: 'ZOOM', platformOtherName: '',
  providerAccountKey: 'ZOOM_ACCOUNT_1', status: 'ACTIVE', assignmentMode: 'FIXED', teacherIds: ['alice'], ...extra });
const reliable = (expiryDate, extra = {}) => ({ status: 'RELIABLE', expiryDate, providerAccountKey: 'ZOOM_ACCOUNT_1', futureLessonsAfterExpiry: 0, ...extra });

// ---------------------------------------------------------------------------
// Draft auto-fill rules (pure)
// ---------------------------------------------------------------------------
test('an empty End Date is filled from a RELIABLE expiry and marked as derived; identity is unchanged', () => {
  const slots = [draft()];
  const [filled] = applyZoomExpiryEndDates(slots, { mon: reliable('2026-11-30') }, slots);
  assert.equal(filled.endDate, '2026-11-30');
  assert.equal(filled.endDateFromZoom, true);
  assert.deepEqual({ ...filled, endDate: '', endDateFromZoom: undefined }, { ...slots[0], endDateFromZoom: undefined }, 'Slot ID, Teacher, Platform and Zoom Account are carried over unchanged');
});

test('a manually configured End Date is never overwritten (earlier or later than Zoom)', () => {
  for (const endDate of ['2026-11-16', '2026-12-28']) {
    const slots = [draft({ endDate })];
    assert.equal(applyZoomExpiryEndDates(slots, { mon: reliable('2026-11-30') }, slots), slots);
  }
});

test('multiple Weekly Slots are handled independently with their own expiry dates', () => {
  const slots = [draft(), draft({ id: 'wed', weekday: 3, startDate: '2026-11-04' }), draft({ id: 'fri', weekday: 5, startDate: '2026-11-06', endDate: '2026-12-25' }),
    draft({ id: 'room', weekday: 2, startDate: '2026-11-03', platformType: 'OTHER', providerAccountKey: '' })];
  const next = applyZoomExpiryEndDates(slots, { mon: reliable('2026-11-30'), wed: reliable('2026-12-30'), fri: reliable('2026-11-27'), room: reliable('2026-11-24') }, slots);
  assert.deepEqual(next.map(slot => [slot.id, slot.endDate, Boolean(slot.endDateFromZoom)]),
    [['mon', '2026-11-30', true], ['wed', '2026-12-30', true], ['fri', '2026-12-25', false], ['room', '', false]]);
});

test('UNKNOWN, UNAVAILABLE, MEETING_MISSING, NOT_RECURRING and NOT_LINKED never change End Date', () => {
  const slots = [draft()];
  for (const status of ['UNKNOWN', 'UNAVAILABLE', 'MEETING_MISSING', 'NOT_RECURRING', 'NOT_LINKED']) {
    assert.equal(applyZoomExpiryEndDates(slots, { mon: { status, expiryDate: status === 'UNKNOWN' ? '2026-11-30' : null, providerAccountKey: 'ZOOM_ACCOUNT_1' } }, slots), slots, status);
  }
  assert.equal(applyZoomExpiryEndDates(slots, {}, slots), slots);
  assert.equal(applyZoomExpiryEndDates(slots, { mon: reliable('not-a-date') }, slots), slots);
});

test('no auto-fill when the draft no longer matches the inspected exact identity or the date is impossible', () => {
  const stored = [draft()];
  // Zoom Account changed in the draft: the expiry belongs to another account.
  assert.equal(applyZoomExpiryEndDates([draft({ providerAccountKey: 'ZOOM_ACCOUNT_2' })], { mon: reliable('2026-11-30') }, stored)[0].endDate, '');
  assert.equal(expiryForSlot(draft({ providerAccountKey: 'ZOOM_ACCOUNT_2' }), { mon: reliable('2026-11-30') }), undefined);
  // Weekday changed in the draft: the inspected per-weekday expiry no longer applies.
  assert.equal(applyZoomExpiryEndDates([draft({ weekday: 2, startDate: '2026-11-03' })], { mon: reliable('2026-11-30') }, stored)[0].endDate, '');
  // A new, never-inspected slot.
  assert.equal(applyZoomExpiryEndDates([draft({ id: 'new' })], { new: reliable('2026-11-30') }, stored)[0].endDate, '');
  // Expiry before the slot Start Date would be invalid; it is reported, not applied.
  assert.equal(applyZoomExpiryEndDates([draft({ startDate: '2026-12-07' })], { mon: reliable('2026-11-30') }, stored)[0].endDate, '');
  assert.match(zoomExpiryNotice({ expiry: reliable('2026-11-30'), endDate: '', startDate: '2026-12-07' }).text, /before this schedule's Start Date\. End Date was not set automatically/);
});

// ---------------------------------------------------------------------------
// Admin-facing wording
// ---------------------------------------------------------------------------
test('derived End Date message, cancellation count and manual-conflict warning', () => {
  assert.equal(formatExpiryDate('2026-11-29'), '29/11/2026');
  const derived = zoomExpiryNotice({ expiry: reliable('2026-11-29', { futureLessonsAfterExpiry: 3 }), endDate: '2026-11-29', startDate: '2026-11-01', derived: true });
  assert.equal(derived.tone, 'warning');
  assert.match(derived.text, /^End Date automatically set to match the Zoom recurring meeting expiry: 29\/11\/2026\./);
  assert.match(derived.text, /Saving will cancel 3 future Regular Lessons of this Weekly Slot after 29\/11\/2026\./);
  // Saving an import may schedule the meeting again, so the message makes no promise about Zoom.
  assert.doesNotMatch(derived.text, /will not create or change/);
  assert.match(zoomExpiryNotice({ expiry: reliable('2026-11-29', { futureLessonsAfterExpiry: 1 }), endDate: '2026-11-29', derived: true }).text, /cancel 1 future Regular Lesson of/);
  const none = zoomExpiryNotice({ expiry: reliable('2026-11-29', { futureLessonsAfterExpiry: 0 }), endDate: '2026-11-29', derived: true });
  assert.equal(none.tone, 'info');
  assert.match(none.text, /none will be cancelled/);

  const manual = zoomExpiryNotice({ expiry: reliable('2026-11-29'), endDate: '2026-12-31', derived: false });
  assert.equal(manual.tone, 'warning');
  assert.equal(manual.text, "Zoom recurring meeting ends on 29/11/2026, before this schedule's End Date (31/12/2026). Your End Date is kept. BrightPath will not create or change any Zoom meeting. Keep this End Date, or change it manually.");
  assert.match(zoomExpiryNotice({ expiry: reliable('2026-11-29'), endDate: '2026-11-15' }).text, /continues to 29\/11\/2026, after this schedule's End Date \(15\/11\/2026\)\. Your End Date is kept\./);
  // After a reload the saved date equals Zoom but is no longer "automatically set".
  assert.match(zoomExpiryNotice({ expiry: reliable('2026-11-29'), endDate: '2026-11-29', derived: false }).text, /^End Date matches the Zoom recurring meeting expiry \(29\/11\/2026\)\.$/);
  assert.match(zoomExpiryNotice({ expiry: { status: 'MEETING_MISSING', expiryDate: null } }).text, /missing meeting, not an expired recurrence/);
  assert.match(zoomExpiryNotice({ expiry: { status: 'UNKNOWN', expiryDate: null } }).text, /End Date was not changed/);
  assert.match(zoomExpiryNotice({ expiry: { status: 'UNAVAILABLE', expiryDate: null } }).text, /End Date was not changed/);
  for (const text of [derived.text, manual.text, none.text]) assert.doesNotMatch(text, /no End Date/);
});

test('Edit Class wires auto-fill into the draft only; the old "(no End Date)" warning is gone', async () => {
  const page = await homePageSource();
  assert.doesNotMatch(page, /before this schedule&apos;s End Date \(\{endDate \|\| "no End Date"\}\)/);
  const dialog = page.slice(page.indexOf('function ClassEditDialog'), page.indexOf('function RemoveClassDialog'));
  // Auto-fill happens only in the inspection callback (explicit Main Admin edit flow), never via a save/post.
  assert.match(dialog, /setSlots\(\(current\) => applyZoomExpiryEndDates\(current, expiry, initialSlots\)\)/);
  assert.match(dialog, /data\.user\.role === "MAIN_ADMIN" && initialSlots\.some\(\(slot\) => slot\.platformType === "ZOOM"\)/);
  assert.equal((dialog.match(/action: "edit_class"/g) ?? []).length, 1, 'persisted only by the normal Save');
  // Manual edits drop the derived marker.
  assert.match(page, /update\(index, \{ endDate: event\.target\.value, endDateFromZoom: false, endDateAuto: false \}\)/);
});

// ---------------------------------------------------------------------------
// Inspection preview + normal Class Save through the real POST handler
// ---------------------------------------------------------------------------
const zoomSlot = { id: 'qa-slot', weekday: 4, startDate: '2026-10-01', startTime: '20:00', endTime: '21:00', assignmentMode: 'TEAM', teacherIds: [], platformType: 'ZOOM', providerAccountKey: 'ZOOM_ACCOUNT_1', status: 'ACTIVE' };
const siblingSlot = { id: 'qa-sibling-slot', weekday: 4, startDate: '2026-10-01', startTime: '18:00', endTime: '19:00', assignmentMode: 'TEAM', teacherIds: [], platformType: 'OTHER', platformOtherName: 'QA Room', status: 'ACTIVE' };
const editBody = slots => ({ action: 'edit_class', classId: 'qa-class', name: 'QA Class', subject: 'QA Subject', startDate: '2026-10-01', teacherIds: ['alice', 'bob'], weeklySlots: slots });
const today = currentMalaysiaDate();
// The schedule materializes from today inclusive, so on a Thursday today's lesson is the
// first one. Skipping it (`|| 7`) moved the expiry a week late and the test failed every Thursday.
const firstThursday = addIsoDays(today, (4 - weekdayFromCalendarDate(today) + 7) % 7);
const expiryDate = addIsoDays(firstThursday, 14); // third materialized Thursday, inclusive

function harness(t, expiry = [{ classSlotId: 'qa-slot', providerAccountKey: 'ZOOM_ACCOUNT_1', meetingId: '987654321', status: 'RELIABLE', expiryDate, source: 'END_DATE_TIME', reason: null }]) {
  const h = fixture(t);
  h.sqlite.exec(`CREATE TABLE teacher_calendar_connections(teacher_id TEXT,provider TEXT,calendar_sync_default_enabled INTEGER);
    UPDATE class_weekly_slots SET platform_type='ZOOM',platform_other_name=NULL WHERE id='qa-slot';
    INSERT INTO class_slot_provider_mappings VALUES ('mapping','qa-slot','ZOOM','ZOOM_ACCOUNT_1','987654321','ACTIVE',NULL,NULL);`);
  let actor = { id: 'admin', role: 'MAIN_ADMIN', actorRole: 'MAIN_ADMIN', teacherId: null };
  const zoomWrites = []; const inspections = [];
  const providerWrite = name => async (...args) => { zoomWrites.push([name, ...args]); return { status: 'MATCHED', meetingId: '987654321' }; };
  const deps = { ...h.deps, requireUser: async () => actor, env: {}, weekdayFromCalendarDate, ZOOM_PROVIDER_ACCOUNTS,
    waitUntil: () => undefined, deterministicRegularLessonId, futureRegularDates,
    deleteFutureRegularGoogleEvent: async () => ({ status: 'SKIPPED' }), syncLessonToGoogle: async () => ({ status: 'SKIPPED' }),
    reconcileZoomClassSlots: providerWrite('reconcileZoomClassSlots'), safeReconcileZoomClassMeeting: providerWrite('safeReconcileZoomClassMeeting'),
    syncZoomClassMeetingNames: providerWrite('syncZoomClassMeetingNames'), removeZoomClassOccurrence: providerWrite('removeZoomClassOccurrence'),
    restoreZoomClassOccurrence: providerWrite('restoreZoomClassOccurrence'),
    inspectZoomSlotSeriesExpiry: async classId => { inspections.push(classId); return expiry; } };
  Object.assign(deps, compile(strip(materializerSource), deps, 'return {materializeFutureRegularLessons,syncRegularLessons};'));
  const post = compile(strip(route), deps, 'return POST;');
  const request = async payload => { const response = await post(new Request('https://example.test/api/app', { method: 'POST', body: JSON.stringify(payload) })); return { status: response.status, body: await response.json() }; };
  const syncRequests = [];
  const complete = saved => completeSavedClassZoomSync(saved, async payload => { syncRequests.push(payload); return (await request(payload)).body; });
  const lessons = slot => h.sqlite.prepare("SELECT id,type,lesson_date,status,reason FROM lesson_instances WHERE class_slot_id IS ? AND lesson_date>=? ORDER BY lesson_date,id").all(slot, today).map(row => ({ ...row }));
  const history = () => ['attendance_sessions', 'attendance_records'].map(table => h.sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all().map(row => ({ ...row })));
  return { ...h, request, complete, zoomWrites, inspections, syncRequests, lessons, history, setActor: user => { actor = user; } };
}

test('Main Admin sees how many future Regular Lessons the derived End Date will cancel; Save retires exactly those and syncs only that slot with Zoom', async t => {
  const h = harness(t);
  // Materialize the open-ended schedule (8 future Thursdays per slot).
  const initial = await h.request(editBody([zoomSlot, siblingSlot]));
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  const before = h.lessons('qa-slot');
  assert.equal(before.length, 8);
  const siblingBefore = h.lessons('qa-sibling-slot');
  const after = before.filter(row => row.lesson_date > expiryDate);
  assert.equal(after.length, 5);
  // A future lesson after the expiry that already has CLOSED Attendance + Lesson Note stays protected.
  const protectedLesson = after[0].id;
  h.sqlite.exec(`INSERT INTO attendance_sessions (id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,closed_at) VALUES ('future-closed','${protectedLesson}','qa-class','bob','h2','t2','CLOSED','Future note','2026-01-01T00:00:00Z');`);
  // Replacement and Extra lessons after the expiry are never touched.
  h.sqlite.exec(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id) VALUES
    ('extra-after','qa-class','qa-slot','bob','EXTRA','ACTIVE','${addIsoDays(expiryDate, 2)}','20:00','21:00',NULL),
    ('replacement-after','qa-class','qa-slot','bob','REPLACEMENT','ACTIVE','${addIsoDays(expiryDate, 3)}','20:00','21:00','${after[1].id}');
    UPDATE lesson_instances SET status='REPLACED',reason='Replacement scheduled' WHERE id='${after[1].id}';`);
  const historyBefore = h.history();

  // Teacher cannot inspect; nothing is read from Zoom.
  h.setActor({ id: 'alice', role: 'TEACHER', actorRole: 'TEACHER', teacherId: 'alice' });
  assert.equal((await h.request({ action: 'inspect_zoom_slot_expiry', classId: 'qa-class' })).status, 403);
  assert.deepEqual(h.inspections, []);
  h.setActor({ id: 'admin', role: 'MAIN_ADMIN', actorRole: 'MAIN_ADMIN', teacherId: null });

  const lessonSnapshot = h.sqlite.prepare('SELECT * FROM lesson_instances ORDER BY id').all();
  const inspected = await h.request({ action: 'inspect_zoom_slot_expiry', classId: 'qa-class' });
  assert.equal(inspected.status, 200);
  assert.deepEqual(inspected.body.slots, [{ classSlotId: 'qa-slot', providerAccountKey: 'ZOOM_ACCOUNT_1', meetingIdSuffix: '4321', status: 'RELIABLE', expiryDate, source: 'END_DATE_TIME', reason: null, futureLessonsAfterExpiry: 3 }]);
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM lesson_instances ORDER BY id').all(), lessonSnapshot, 'inspection writes nothing');

  // The dialog fills the empty End Date in the draft, then the normal Save persists it.
  const expiryBySlot = Object.fromEntries(inspected.body.slots.map(row => [row.classSlotId, row]));
  const slots = applyZoomExpiryEndDates([zoomSlot, siblingSlot], expiryBySlot, [zoomSlot, siblingSlot]);
  assert.equal(slots[0].endDate, expiryDate);
  assert.equal(slots[1].endDate, undefined);
  const saved = await h.request(editBody(slots));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  // Method 1: every Zoom row follows its End Date on Zoom, so the End Date is a
  // Zoom change of that slot alone (the same meeting; Zoom already ends there).
  assert.equal(saved.body.zoomUnchanged, undefined);
  assert.deepEqual(saved.body.changedZoomSlotIds, ['qa-slot']);
  await h.complete(saved.body);
  assert.equal(h.syncRequests.length, 1);
  assert.deepEqual(h.zoomWrites.map(write => [write[0], write[1], write[3]]), [['reconcileZoomClassSlots', 'qa-class', ['qa-slot']]]);

  const retired = h.lessons('qa-slot').filter(row => row.type === 'REGULAR' && row.status === 'CANCELLED');
  assert.equal(retired.length, 3, 'exactly the previewed count');
  assert.ok(retired.every(row => row.lesson_date > expiryDate && row.reason === 'Class schedule changed'));
  const kept = Object.fromEntries(h.lessons('qa-slot').map(row => [row.id, row.status]));
  assert.equal(kept[deterministicRegularLessonId('qa-class', expiryDate, 'qa-slot')], 'ACTIVE', 'the inclusive expiry date itself is kept');
  for (const row of before.filter(row => row.lesson_date <= expiryDate)) assert.equal(kept[row.id], 'ACTIVE');
  assert.equal(kept[protectedLesson], 'ACTIVE');
  assert.equal(kept[after[1].id], 'REPLACED');
  assert.equal(kept['extra-after'], 'ACTIVE');
  assert.equal(kept['replacement-after'], 'ACTIVE');
  assert.deepEqual(h.lessons('qa-sibling-slot'), siblingBefore, 'sibling Weekly Slot untouched');
  assert.deepEqual(h.history(), historyBefore, 'Attendance and Lesson Notes untouched');
  assert.equal(h.sqlite.prepare("SELECT status FROM lesson_instances WHERE id='qa-occurrence'").get().status, 'ACTIVE');
  assert.deepEqual(h.sqlite.prepare("SELECT id,end_date FROM class_weekly_slots ORDER BY id").all().map(row => ({ ...row })),
    [{ id: 'qa-sibling-slot', end_date: null }, { id: 'qa-slot', end_date: expiryDate }]);
  assert.deepEqual({ ...h.sqlite.prepare("SELECT slot_id,provider_account_key,external_resource_id,status FROM class_slot_provider_mappings").get() },
    // Same meeting; the changed slot waits for Zoom's read-back (the sync is stubbed here).
    { slot_id: 'qa-slot', provider_account_key: 'ZOOM_ACCOUNT_1', external_resource_id: '987654321', status: 'DISABLED' });

  // Reload: the saved date is now a configured End Date and is never re-derived or overwritten.
  const reloaded = [{ ...zoomSlot, endDate: expiryDate }, siblingSlot];
  assert.equal(applyZoomExpiryEndDates(reloaded, { 'qa-slot': { ...expiryBySlot['qa-slot'], expiryDate: addIsoDays(expiryDate, 7) } }, reloaded), reloaded);
  const writesBefore = h.zoomWrites.length;
  const again = await h.request(editBody(reloaded));
  assert.equal(again.status, 200);
  // (An unchanged re-save keeps its existing Zoom sync semantics; the client was not asked to complete it here.)
  assert.equal(h.lessons('qa-slot').filter(row => row.status === 'CANCELLED').length, 3, 'idempotent');
  assert.equal(h.zoomWrites.length, writesBefore);
});

test('non-RELIABLE inspection results report no cancellation preview', async t => {
  const h = harness(t, [
    { classSlotId: 'qa-slot', providerAccountKey: 'ZOOM_ACCOUNT_1', meetingId: '987654321', status: 'UNKNOWN', expiryDate: null, source: null, reason: null },
  ]);
  const inspected = await h.request({ action: 'inspect_zoom_slot_expiry', classId: 'qa-class' });
  assert.equal(inspected.status, 200);
  assert.equal(inspected.body.slots[0].futureLessonsAfterExpiry, null);
  const slots = applyZoomExpiryEndDates([zoomSlot], { 'qa-slot': inspected.body.slots[0] }, [zoomSlot]);
  assert.equal(slots[0].endDate, undefined);
});
