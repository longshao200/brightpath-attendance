import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness} from './support/qr-workflow-runtime.mjs';

// Real /api/app route + real auto-finalize job, on SQLite and PostgreSQL (PGlite).
for (const pg of [false, true]) {
  const label = pg ? 'PostgreSQL' : 'SQLite';
  const sessions = async h => (await h.exec("SELECT id,status FROM attendance_sessions WHERE lesson_instance_id='lesson'")).results;
  const admin = {id: 'admin-account', role: 'MAIN_ADMIN', actorRole: 'MAIN_ADMIN', teacherId: null};

  test(`${label}: Main Admin removes a finalized QR Attendance; it stays removed, can be recorded again, and then cannot be restored over`, async t => {
    const h = await qrHarness(t, {pg});
    await h.exec("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status)VALUES('admin-account','Admin','ADMIN','hash','salt','MAIN_ADMIN','ACTIVE')");
    await h.settings(5);
    const qr = await h.issue();
    assert.equal((await h.post({token: qr.access_code, englishFullName: 'Other Person'})).status, 201);
    h.clock('2026-10-19T10:05:00Z');
    assert.deepEqual(await h.auto(), {finalized: 1});
    const [finalized] = await sessions(h);
    assert.equal(finalized.status, 'CLOSED');

    // Teachers keep Edit but cannot Remove.
    const denied = await h.app({action: 'remove_attendance', sessionIds: [finalized.id]});
    assert.equal(denied.status, 403);
    assert.equal((await sessions(h)).length, 1);

    h.actor(admin);
    const removed = await h.app({action: 'remove_attendance', sessionIds: [finalized.id]});
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.deepEqual(removed.body.done, [finalized.id]);
    assert.deepEqual(await sessions(h), []);
    assert.equal((await h.exec('SELECT COUNT(*) AS n FROM attendance_records')).results[0].n, 0);
    assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='lesson'")).results[0].status, 'ACTIVE');
    const audit = (await h.exec("SELECT entity_id,metadata FROM audit_logs WHERE action='ATTENDANCE_REMOVED'")).results;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].entity_id, 'lesson');

    // The old QR credential is still stored, but the lesson status changes moved the QR revision on,
    // so the auto-finalize job cannot bring the removed Attendance back.
    assert.notEqual((await h.exec("SELECT qr_revision FROM lesson_instances WHERE id='lesson'")).results[0].qr_revision, (await h.exec('SELECT revision FROM lesson_qr_credentials')).results[0].revision);
    h.clock('2026-10-19T11:00:00Z');
    assert.deepEqual(await h.auto(), {finalized: 0});
    assert.deepEqual(await sessions(h), []);

    // The lesson is recorded again with Manual Attendance.
    const started = await h.app({action: 'start_session', classId: 'class', occurrenceId: 'lesson', lessonDate: '2026-10-19', attendanceMode: 'MANUAL'});
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.notEqual(started.body.session.id, finalized.id);
    assert.equal(started.body.existing, undefined);

    const restore = await h.app({action: 'restore_attendance', sessionIds: [finalized.id]});
    assert.equal(restore.status, 409);
    assert.match(restore.body.failed[0].error, /recorded again/);
    assert.deepEqual((await sessions(h)).map(row => row.id), [started.body.session.id]);
  });

  test(`${label}: Main Admin restores a removed Attendance exactly, and Teachers cannot restore`, async t => {
    const h = await qrHarness(t, {pg});
    await h.exec("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status)VALUES('admin-account','Admin','ADMIN','hash','salt','MAIN_ADMIN','ACTIVE')");
    await h.settings(5);
    const qr = await h.issue();
    assert.equal((await h.post({token: qr.access_code, englishFullName: 'Other Person'})).status, 201);
    h.clock('2026-10-19T10:05:00Z');
    await h.auto();
    const before = {
      session: (await h.exec('SELECT * FROM attendance_sessions')).results,
      records: (await h.exec('SELECT * FROM attendance_records ORDER BY id')).results,
    };
    h.actor(admin);
    assert.equal((await h.app({action: 'remove_attendance', sessionIds: [before.session[0].id]})).status, 200);

    h.actor({id: 'teacher-a-account', role: 'TEACHER', actorRole: 'TEACHER', teacherId: 'alice'});
    assert.equal((await h.app({action: 'restore_attendance', sessionIds: [before.session[0].id]})).status, 403);

    h.actor(admin);
    const restored = await h.app({action: 'restore_attendance', sessionIds: [before.session[0].id]});
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.deepEqual((await h.exec('SELECT * FROM attendance_sessions')).results, before.session);
    assert.deepEqual((await h.exec('SELECT * FROM attendance_records ORDER BY id')).results, before.records);
    assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='lesson'")).results[0].status, 'COMPLETED');
    // Same-name Students keep their own rows.
    const same = (await h.exec("SELECT student_id,status FROM attendance_records WHERE student_name_snapshot='Same Name' ORDER BY student_id")).results;
    assert.deepEqual(same.map(row => row.student_id), ['a', 'b']);
  });
}
