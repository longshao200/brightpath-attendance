import assert from 'node:assert/strict';import test from 'node:test';
import {fixture} from './support/attendance-integrity-runtime.mjs';
import {reportDeps} from './support/report-runtime.mjs';
test('both owner and saved team share the current Class roster; unrelated Teacher cannot export it',async t=>{
 const h=fixture(t);for(const teacher of ['alice','bob'])assert.equal((await reportDeps.classRosterReport(h.db,h.teacher(teacher),'all'))[0].students.length,3);
 await assert.rejects(reportDeps.classRosterReport(h.db,h.teacher('outsider'),'qa-class'),e=>e instanceof Response&&e.status===403);
});
test('Live rejects Leave but legacy Leave continues as Absent without changing raw QR provenance',async t=>{
 const h=fixture(t);h.sqlite.exec("UPDATE attendance_records SET status='LEAVE' WHERE id='qa-record'");
 assert.equal((await h.mark(h.teacher('bob'),{sessionId:'qa-session',studentId:'qa-student',status:'LEAVE'})).status,400);
 const row=h.sqlite.prepare("SELECT status,method,check_in_time FROM attendance_records WHERE id='qa-record'").get();assert.equal(row.status,'LEAVE');assert.equal(reportDeps.attendanceStatus(row.status),'ABSENT');assert.equal(row.method,'QR');assert.equal(row.check_in_time,'2026-10-08T12:01:00Z');
});
