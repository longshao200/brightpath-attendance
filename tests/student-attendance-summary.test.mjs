import assert from 'node:assert/strict';import test from 'node:test';
import {buildStudentAttendanceSummary} from '../lib/attendance-report-summary.ts';
import {monthlyAttendance} from '../lib/monthly-attendance.mjs';
test('homonymous historical student identities remain separate; raw Leave is counted Absent with the same monthly markers',()=>{
 const base={class_id:'c',class_name:'Math',student_name:'陈同名 Alex',lesson_date:'2026-10-01',session_status:'CLOSED',lesson_status:'COMPLETED',start_time:'09:00',end_time:'10:00'};
 const rows=[{...base,student_id:'one',session_id:'s',status:'LEAVE'},{...base,student_id:'two',session_id:'s',status:'PRESENT'}];
 const summary=buildStudentAttendanceSummary(rows);assert.equal(summary.length,2);assert.equal(summary.find(r=>r.id==='one').absent,1);assert.equal(summary.find(r=>r.id==='one').attendanceRate,0);assert.equal(summary.find(r=>r.id==='two').attendanceRate,100);
 const monthly=monthlyAttendance(rows,'student','2026-10','2026-10-13');assert.equal(monthly.length,2);assert.equal(monthly.find(r=>r.id==='one').rows[0].cells[0].value,'A');assert.equal(monthly.find(r=>r.id==='two').rows[0].cells[0].value,'P');
});
