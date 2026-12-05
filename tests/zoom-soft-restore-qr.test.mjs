import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { strip } from './support/cross-account-runtime.mjs';
import * as dates from '../lib/regular-lesson-dates.mjs';

const id = 'qa-zoom-source';
const writes = h => h.calls.filter(call => ['POST', 'PATCH', 'DELETE'].includes(call.method));
const one = async (h, sql, values = []) => (await h.exec(sql, values)).results[0];

// mode: 'weekly' and 'one-class' are imported Zoom Regulars; 'meet-regular' and 'meet-extra' are non-Zoom lessons that
// use the generic Cancel/Restore path. The QR lifecycle is identical for all of them.
async function setup(t, postgres, mode) {
  const h = await zoomRepairFixture(t, postgres, false);
  const legacy = mode === 'one-class';
  if (mode.startsWith('meet')) {
    await h.exec("UPDATE classes SET platform_type='GOOGLE_MEET' WHERE id='qa-fixed'");
    await h.exec("UPDATE class_weekly_slots SET platform_type='GOOGLE_MEET' WHERE class_id='qa-fixed'");
    await h.exec("UPDATE lesson_instances SET platform_type=NULL WHERE class_id='qa-fixed'");
    await h.exec("DELETE FROM zoom_class_mappings WHERE class_id='qa-fixed'");
    await h.exec("DELETE FROM class_slot_provider_mappings WHERE slot_id IN ('qa-fixed-slot','qa-zoom-sibling-slot')");
    if (mode === 'meet-extra') await h.exec("UPDATE lesson_instances SET type='EXTRA',class_slot_id=NULL,original_occurrence_date=NULL WHERE id='qa-zoom-source'");
  }
  if (legacy) {
    // Imported single-schedule (One-Class) Zoom Class: no active Weekly Slot, mapping on the Class itself.
    await h.exec("UPDATE classes SET platform_type='ZOOM' WHERE id='qa-fixed'");
    await h.exec("UPDATE zoom_class_mappings SET class_slot_id=NULL WHERE class_id='qa-fixed' AND provider_account_key='ZOOM_ACCOUNT_1'");
    await h.exec("DELETE FROM zoom_class_mappings WHERE class_id='qa-fixed' AND provider_account_key='ZOOM_ACCOUNT_2'");
    await h.exec("UPDATE lesson_instances SET class_slot_id=NULL WHERE class_id='qa-fixed'");
    await h.exec("DELETE FROM class_slot_provider_mappings WHERE slot_id IN ('qa-fixed-slot','qa-zoom-sibling-slot')");
    await h.exec("UPDATE class_weekly_slots SET status='DISABLED' WHERE class_id='qa-fixed'");
  }
  const source = await one(h, 'SELECT * FROM lesson_instances WHERE id=?', [id]);
  const { getDb, malaysiaLessonWindow, randomToken, sha256 } = h.deps;
  const window = compile(strip(await readFile(new URL('../lib/lesson-qr-window.ts', import.meta.url), 'utf8')), { __qrLinked: true, malaysiaLessonWindow }, 'return qrWindow;');
  const qr = compile(strip(await readFile(new URL('../lib/lesson-qr.ts', import.meta.url), 'utf8')), { __qrLinked: true, getDb, randomToken, sha256, qrWindow: window }, 'return {qrLessonSql,qrLessonEligible,issueLessonQr,prepareLessonQrIssuance};');
  const up = compile(strip(await readFile(new URL('../lib/qr-upcoming-lessons.ts', import.meta.url), 'utf8')), { ...h.deps, ...qr, qrWindow: window, ...dates, __qrLinked: true }, 'return {upcomingQrLessons,resolveDownloadQrLessons};');
  const admin = { role: 'MAIN_ADMIN', teacherId: null };
  const route = compile(strip(await readFile(new URL('../app/api/qr-download/route.ts', import.meta.url), 'utf8')).replace(/^import \{ upcomingQrLessons.*\n/m, '').replace(/^import \{ startDownloadQr.*\n/m, ''),
    { ...h.deps, ...qr, ...up, qrWindow: window, startDownloadQr: null, requireUser: async () => admin, __qrLinked: true }, 'return {GET,POST};');
  const listed = async () => (await up.upcomingQrLessons(admin, source.class_id)).some(row => row.id === id);
  const download = async () => (await (await route.POST(new Request('https://qa.local/api/qr-download', { method: 'POST', body: JSON.stringify({ classId: source.class_id, occurrenceIds: [id] }) }))).json()).exports?.[0]?.url;
  const cancel = () => h.call('qa-admin', 'app', { action: 'cancel_lesson', classId: source.class_id, occurrenceId: id, lessonDate: h.date, reason: 'QR test' });
  const restore = () => h.call('qa-admin', 'app', { action: 'restore_lesson', classId: source.class_id, occurrenceId: id });
  return { h, source, qr, admin, listed, download, cancel, restore };
}

for (const postgres of [false, true]) for (const mode of ['weekly', 'one-class', 'meet-regular', 'meet-extra']) test(`Soft Cancel and Restore keep the QR credential and the lesson stays in Download QR (${postgres ? 'PostgreSQL' : 'SQLite'}, ${mode})`, async t => {
  const { h, qr, admin, listed, download, cancel, restore } = await setup(t, postgres, mode);
  const printed = await download();
  assert.ok(printed);
  const credential = () => one(h, 'SELECT * FROM lesson_qr_credentials WHERE lesson_instance_id=?', [id]);
  const lesson = () => one(h, 'SELECT * FROM lesson_instances WHERE id=?', [id]);
  const before = { credential: await credential(), lesson: await lesson() };
  const lessonCount = Number((await one(h, 'SELECT COUNT(*) count FROM lesson_instances')).count);
  const meetings = structuredClone([...h.meetings.entries()]);
  assert.ok(await listed());

  assert.equal((await cancel()).status, 200);
  assert.equal((await lesson()).status, 'CANCELLED');
  assert.equal(await listed(), false);
  assert.equal(qr.qrLessonEligible({ ...await lesson(), qr_identity_id: id, class_status: 'ACTIVE' }), false);
  await assert.rejects(() => qr.issueLessonQr(admin, id));

  const restored = await restore();
  assert.equal(restored.status, 200, JSON.stringify(restored));
  const after = await lesson();
  assert.equal(after.status, 'ACTIVE');
  assert.equal(after.id, id);
  assert.equal(String(after.qr_revision), String(before.lesson.qr_revision));
  assert.deepEqual(await credential(), before.credential);
  assert.equal(String((await credential()).revision), String(after.qr_revision), 'credential and lesson revision still match, so check-in is valid');
  assert.ok(await listed());
  assert.equal(await download(), printed);
  assert.deepEqual(await credential(), before.credential);

  // a second round trip stays stable too
  assert.equal((await cancel()).status, 200);
  assert.equal((await restore()).status, 200);
  assert.equal(String((await lesson()).qr_revision), String(before.lesson.qr_revision));
  assert.equal(await download(), printed);

  assert.equal(Number((await one(h, 'SELECT COUNT(*) count FROM lesson_instances')).count), lessonCount);
  assert.deepEqual(writes(h), []);
  assert.deepEqual([...h.meetings.entries()], meetings);
});

test('a QR reset between Cancel and Restore is never undone by Restore', async t => {
  const { h, cancel, restore } = await setup(t, false, 'weekly');
  assert.equal((await cancel()).status, 200);
  await h.exec('UPDATE lesson_instances SET qr_revision=qr_revision+5 WHERE id=?', [id]);
  const bumped = Number((await one(h, 'SELECT qr_revision FROM lesson_instances WHERE id=?', [id])).qr_revision);
  assert.equal((await restore()).status, 200);
  // Restore's own status change advances the revision by one; the guard only reverts that exact step.
  assert.equal(Number((await one(h, 'SELECT qr_revision FROM lesson_instances WHERE id=?', [id])).qr_revision), bumped);
});
