import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {fixture} from './support/attendance-integrity-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import {reportMonthWindow,slotOccursInReportMonth} from '../lib/report-month.mjs';
import {buildStudentAttendanceSummary,formatAttendanceRate} from '../lib/attendance-report-summary.ts';
import {reportSlug} from '../lib/report-pdf-renderer.mjs';
const source=readFileSync(new URL('../app/api/reports/pdf/route.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
for(const type of ['class','class_students','student'])test(`shared ${type} PDF scopes saved team while preserving historical attribution and roster`,async t=>{
 const h=fixture(t);h.sqlite.exec("UPDATE attendance_sessions SET status='CLOSED';UPDATE lesson_instances SET teacher_id='alice',substitute_teacher_id='outsider' WHERE id='qa-occurrence'");let actor=h.teacher('bob');const pdfs=[];
 const get=compile(source,{...h.deps,requireUser:async()=>actor,reportMonthWindow,slotOccursInReportMonth,buildStudentAttendanceSummary,formatAttendanceRate,reportSlug,makeReportPdf:(...args)=>{pdfs.push(args);return new Uint8Array([37,80,68,70]);}},'return GET;');
 const url=`https://fake.test/api/reports/pdf?type=${type}&id=${type==='student'?'qa-student':'qa-class'}&month=2026-10&start=2026-10-01&end=2026-10-31`;
 const response=await get(new Request(url));assert.equal(response.status,200);const serialized=JSON.stringify(pdfs.at(-1));assert.match(serialized,/QA Student/);
 if(type==='class'){assert.match(serialized,/QA Bob/);assert.doesNotMatch(serialized,/QA Alice|QA Outsider/);}if(type==='class_students'){assert.match(serialized,/Class Student List · Oct 2026/);assert.match(response.headers.get('Content-Disposition'),/qa-class-2026-10\.pdf/);}
 actor=h.teacher('outsider');const denied=await get(new Request(url));if(type==='student'){assert.equal(denied.status,200);assert.doesNotMatch(JSON.stringify(pdfs.at(-1)),/QA Student snapshot|QA Class/);}else assert.equal(denied.status,403);
 assert.equal(h.sqlite.prepare("SELECT teacher_id FROM attendance_sessions").get().teacher_id,'bob');assert.equal(h.sqlite.prepare("SELECT substitute_teacher_id FROM lesson_instances WHERE id='qa-occurrence'").get().substitute_teacher_id,'outsider');
});
