import assert from 'node:assert/strict';import test from 'node:test';import {readFileSync} from 'node:fs';import ExcelJS from 'exceljs';
import {crossAccountFixture,strip} from './support/cross-account-runtime.mjs';import {compile} from './support/route-runtime.mjs';import {reportDeps} from './support/report-runtime.mjs';import {makeReportPdf,reportSlug} from '../lib/report-pdf-renderer.mjs';import {reportMonthWindow} from '../lib/report-month.mjs';import {buildStudentAttendanceSummary,formatAttendanceRate} from '../lib/attendance-report-summary.ts';
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const classRosterXlsx=compile(strip(read('../lib/class-roster-xlsx.ts')),{ExcelJS},'return classRosterXlsx;');
for(const postgres of [false,true])test(`${postgres?'PostgreSQL':'SQLite'}: authenticated Admin/A/B FIXED/TEAM PDFs/Excel deny outsiders, preserve withdrawn/archived snapshots and reflect History corrections`,async t=>{
 const h=await crossAccountFixture(t,postgres);const month=h.today.slice(0,7),window=reportMonthWindow(month);
 for(const classId of ['qa-fixed','qa-team']){
  const started=await h.call('junwei',{action:'start_session',classId,occurrenceId:`${classId}-occ`,lessonDate:h.today});assert.equal(started.status,201);const sessionId=started.body.session.id;
  assert.equal((await h.call('ngck',{action:'set_attendance',sessionId,studentIds:['qa-student-1'],status:'PRESENT'})).status,200);
  assert.equal((await h.call('junwei',{action:'close_session',sessionId,lessonNote:'QA authorized note'})).status,200);
  await h.exec("UPDATE attendance_records SET status='LEAVE' WHERE attendance_session_id=? AND student_id='qa-student-2'",[sessionId]);
 }
 await h.exec("UPDATE students SET status='ARCHIVED' WHERE id='qa-student-2'");await h.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='qa-student-2'");
 const capture=[];const deps={...h.deps,...reportDeps,requireUser:h.auth.requireUser,reportMonthWindow,reportSlug,classRosterXlsx,buildStudentAttendanceSummary,formatAttendanceRate,makeReportPdf:(...args)=>{capture.push(args);return makeReportPdf(...args);}};
 const pdf=compile(strip(read('../app/api/reports/pdf/route.ts')),deps,'return GET;'),excel=compile(strip(read('../app/api/reports/excel/route.ts')),deps,'return GET;');
 const url=(type,id='all')=>`/api/reports/${type==='class_students'?'excel':'pdf'}?type=${type}&id=${id}&month=${month}&start=${window.start}&end=${window.end}&layout=monthly`;
 for(const actor of ['qa-admin','junwei','ngck']){
  assert.equal((await pdf(h.request(actor,url('class')))).status,200);assert.equal(capture.at(-1)[2].filter(s=>s.headers[0]==='Student').length,2);assert.match(JSON.stringify(capture.at(-1)),/QA Student 2/);assert.ok(capture.at(-1)[2].some(s=>s.rows.some(r=>r.some(cell=>/^#\d+ A$/.test(cell)))));
  assert.equal((await pdf(h.request(actor,url('student','qa-student-2')))).status,200);assert.equal(capture.at(-1)[2][0].rows.length,2);
  const response=await excel(h.request(actor,url('class_students')));assert.equal(response.status,200);const book=new ExcelJS.Workbook();await book.xlsx.load(await response.arrayBuffer());assert.equal(book.worksheets.length,2);assert.ok(book.worksheets.every(sheet=>!Array.from({length:sheet.rowCount},(_,i)=>sheet.getCell(`A${i+1}`).value).includes('QA Student 2')));
 }
 assert.equal((await pdf(h.request('qa-outsider',url('student','qa-student-2')))).status,403);
 assert.equal((await pdf(h.request('qa-outsider',url('class','qa-fixed')))).status,403);
 assert.equal((await excel(h.request('qa-outsider',url('class_students','qa-team')))).status,403);
 assert.equal((await excel(new Request('http://qa.local'+url('class_students')))).status,401);
 const session=(await h.get('junwei')).body.history.find(r=>r.class_id==='qa-fixed');
 assert.equal((await h.call('ngck',{action:'edit_closed_attendance',sessionId:session.id,lessonNote:'Corrected across accounts',records:[{studentId:'qa-student-1',status:'ABSENT'}]})).status,200);
 const refreshed=(await h.get('junwei')).body;assert.equal(refreshed.history.find(r=>r.id===session.id).absent_count,2);assert.equal(refreshed.historyRecords.find(r=>r.session_id===session.id&&r.student_id==='qa-student-2').status,'ABSENT');assert.equal(refreshed.historyRecords.find(r=>r.session_id===session.id&&r.student_id==='qa-student-2').raw_status,'LEAVE');
 assert.equal((await pdf(h.request('junwei',url('class','qa-fixed')))).status,200);assert.match(JSON.stringify(capture.at(-1)),/Corrected across accounts/);
 // Legacy/inconsistent CLOSED lifecycle still belongs to History but is blank in reports,
 // including Notes. Exercise the page projection and PDF against the same actual API data.
 await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='qa-fixed-occ'");
 const data=(await h.get('junwei')).body;
 const pageGroups=reportDeps.monthlyAttendance(data.historyRecords,'class',month,h.today,data.classes.map(c=>({id:c.id,name:c.name})),data.history);
 assert.equal(pageGroups.find(g=>g.id==='qa-fixed').rows.length,0);assert.equal(pageGroups.find(g=>g.id==='qa-fixed').notes.length,0);
 await pdf(h.request('junwei',url('class','qa-fixed')));assert.equal(capture.at(-1)[2][0].rows.length,0);assert.doesNotMatch(JSON.stringify(capture.at(-1)),/Corrected across accounts/);
 await h.drain();
});
