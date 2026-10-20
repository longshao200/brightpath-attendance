// Reports V2 replaces the old inline Week/Month tab interaction. Legacy date
// helpers and endpoints remain covered; the modal/result flow runs in Chromium.
import assert from 'node:assert/strict';
import test from 'node:test';
import {model} from './support/reports-v2-runtime.mjs';
import {reportMonthWindow} from '../lib/report-month.mjs';
import {effectiveAttendance} from '../lib/monthly-attendance.mjs';
test('report months retain leap/year boundaries and serialize all independent selectors',()=>{
 for(const [month,end] of [['2024-02','2024-02-29'],['2023-02','2023-02-28'],['2026-12','2026-12-31']]){assert.equal(reportMonthWindow(month).end,end);const c=model.reportConfig(new URLSearchParams({type:'student',month,classId:'class',studentId:'student'}));assert.deepEqual(model.reportConfig(model.reportParams(c)),c);}
});
test('MYT default uses Malaysia calendar month on both sides of New Year boundary',()=>{
 assert.equal(model.malaysiaReportMonth(new Date('2026-12-31T15:59:59Z')),'2026-12');assert.equal(model.malaysiaReportMonth(new Date('2026-12-31T16:00:00Z')),'2027-01');
});
test('legacy effective attendance still excludes future, open, cancelled and replaced records',()=>{
 const row={session_id:'session',student_id:'student',lesson_date:'2026-10-01',session_status:'CLOSED',lesson_status:'COMPLETED',type:'REGULAR',status:'LATE'};
 const rows=[row,{...row,session_id:'cancelled',lesson_status:'CANCELLED'},{...row,session_id:'replaced',lesson_status:'REPLACED'},{...row,session_id:'open',session_status:'OPEN'},{...row,session_id:'future',lesson_date:'2026-10-31'}];
 assert.deepEqual(effectiveAttendance(rows,'2026-10-01','2026-10-31','2026-10-20').map(r=>r.session_id),['session']);
});
