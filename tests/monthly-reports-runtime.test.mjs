import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ExcelJS from 'exceljs';
import {fixture} from './support/attendance-integrity-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import {reportDeps} from './support/report-runtime.mjs';
import {reportMonthWindow} from '../lib/report-month.mjs';
import {makeReportPdf,reportSlug} from '../lib/report-pdf-renderer.mjs';
import {buildStudentAttendanceSummary,formatAttendanceRate} from '../lib/attendance-report-summary.ts';
const load=path=>readFileSync(new URL(path,import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
export const classRosterXlsx=compile(load('../lib/class-roster-xlsx.ts'),{ExcelJS},'return classRosterXlsx;');
export function reportHandler(h,actor,format='pdf',renderer=makeReportPdf){return compile(load(`../app/api/reports/${format}/route.ts`),{...h.deps,...reportDeps,requireUser:async()=>actor,reportMonthWindow,reportSlug,makeReportPdf:renderer,classRosterXlsx,buildStudentAttendanceSummary,formatAttendanceRate},'return GET;');}
const request=(type,id='all',extra='')=>new Request(`https://qa.local?type=${type}&id=${id}&month=2026-10&start=2026-10-01&end=2026-10-31&layout=monthly${extra}`);
function completed(h){h.sqlite.exec("UPDATE attendance_sessions SET status='CLOSED';UPDATE lesson_instances SET status='COMPLETED' WHERE id='qa-occurrence';UPDATE attendance_records SET status='LEAVE' WHERE student_id='qa-untouched'");}
for(const actor of ['alice','bob','admin'])test(`${actor}: actual monthly PDF and roster Excel authorize All/Specific and preserve raw legacy snapshots`,async t=>{
 const h=fixture(t);completed(h);const user=actor==='admin'?{role:'MAIN_ADMIN'}:h.teacher(actor);let render;
 const get=reportHandler(h,user,'pdf',(...args)=>{render=args;return makeReportPdf(...args);});
 for(const type of ['class','student'])for(const id of ['all',type==='class'?'qa-class':'qa-student']){
  const response=await get(request(type,id));assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer()).toString();assert.match(bytes,/MediaBox \[0 0 1191 842\]/);assert.equal(render[2][0].headers.length,32);assert.ok(render[2].flatMap(section=>section.rows.flat()).some(cell=>/^#\d+ [PA]$/.test(cell)));assert.doesNotMatch(JSON.stringify(render[2]),/UUID|LEAVE|Regular|Replacement/);
 }
 const excel=reportHandler(h,user,'excel');for(const id of ['all','qa-class']){const response=await excel(request('class_students',id));assert.equal(response.status,200);const book=new ExcelJS.Workbook();await book.xlsx.load(await response.arrayBuffer());assert.equal(book.worksheets.length,1);assert.equal(book.worksheets[0].getCell('A2').value,'Student');assert.equal(book.worksheets[0].views[0].ySplit,2);}
 assert.equal(h.sqlite.prepare("SELECT status FROM attendance_records WHERE student_id='qa-untouched'").get().status,'LEAVE');
});
test('direct unauthorized Class/Student PDF and Excel reject; All is empty and exposes no unrelated records',async t=>{
 const h=fixture(t);completed(h);for(const format of ['pdf','excel']){let content;const get=reportHandler(h,h.teacher('outsider'),format,(...args)=>{content=args;return makeReportPdf(...args);});
 assert.equal((await get(request(format==='excel'?'class_students':'class','qa-class'))).status,403);
 if(format==='pdf'){assert.equal((await get(request('student','qa-student'))).status,403);assert.equal((await get(request('student'))).status,200);assert.doesNotMatch(JSON.stringify(content),/QA Student|QA Class/);}
 else {const book=new ExcelJS.Workbook();await book.xlsx.load(await(await get(request('class_students'))).arrayBuffer());assert.equal(book.worksheets[0].getCell('A3').value,'No active Classes');}
 }
});
test('roster workbook shares PDF identity/order: duplicates, homonyms, formulas, empty Classes and sheet collisions',async t=>{
 const h=fixture(t);h.sqlite.exec("INSERT INTO classes(id,name,teacher_id,status)VALUES('second','QA Class','alice','ACTIVE'),('empty','[]:*?/\\','alice','ACTIVE'); INSERT INTO students(id,english_full_name,status) VALUES('same','QA Student','ACTIVE'),('formula','=HYPERLINK(\"https://example.test\")','ACTIVE'); INSERT INTO enrolments(id,class_id,student_id,status)VALUES('same-e','qa-class','same','ACTIVE'),('formula-e','qa-class','formula','ACTIVE')");
 const classes=await reportDeps.classRosterReport(h.db,{role:'MAIN_ADMIN'},'all');const book=new ExcelJS.Workbook();await book.xlsx.load(await classRosterXlsx(classes,'Oct 2026'));
 assert.equal(book.worksheets.length,3);assert.equal(new Set(book.worksheets.map(s=>s.name.toLowerCase())).size,3);
 assert.ok(book.worksheets.every(s=>s.name.length<=31&&!/[\\/?:*\[\]]/.test(s.name)));
 const sheet=book.worksheets.find(s=>s.getCell('A1').value==='QA Class'&&s.rowCount>3);
 assert.equal(sheet.getCell('A3').type,ExcelJS.ValueType.String);assert.equal(sheet.getCell('A3').value,'=HYPERLINK("https://example.test")');
 assert.equal(sheet.getColumn(1).width,65);assert.equal(sheet.getCell('A3').alignment.wrapText,true);assert.equal(sheet.pageSetup.printTitlesRow,'1:2');assert.equal(sheet.pageSetup.printArea,`A1:A${sheet.rowCount}`);assert.equal(sheet.getCell('A3').border.bottom.style,'thin');
 assert.equal(classes.find(c=>c.id==='qa-class').students.filter(s=>s.name==='QA Student').length,2);
});
test('monthly projection handles all month lengths, stable same-time occurrence order, effective history, homonyms and no implicit absence',()=>{
 const base={class_id:'c',class_name:'Class',student_id:'s',student_name:'同名 Student',lesson_date:'2024-02-01',start_time:'10:00',end_time:'11:00',status:'PRESENT',session_status:'CLOSED',lesson_status:'COMPLETED'};
 const rows=[{...base,session_id:'2',status:'LEAVE'},{...base,session_id:'1'},{...base,session_id:'3',status:'PENDING'},{...base,session_id:'4',session_status:'OPEN'},{...base,session_id:'5',lesson_status:'CANCELLED'},{...base,session_id:'6',lesson_status:'REPLACED'},{...base,session_id:'7',lesson_date:'2027-02-01'},{...base,session_id:'1',student_id:'homonym'}];
 const groups=reportDeps.monthlyAttendance([...rows,rows[0]],'class','2024-02','2026-10-13');assert.equal(groups[0].days.length,29);assert.equal(groups[0].rows.length,2);assert.equal(groups[0].rows.find(r=>r.id==='s').cells[0].value,'P / A');assert.equal(groups[0].rows[0].cells[1].value,'');assert.match(groups[0].rows.find(r=>r.id==='s').cells[0].detail,/Lesson 1.*P\n.*Lesson 2.*A/);
 assert.deepEqual(reportDeps.monthlyAttendance(rows.toReversed(),'class','2024-02','2026-10-13'),groups);
 for(const [month,length] of [['2025-02',28],['2026-04',30],['2026-01',31]])assert.equal(reportDeps.monthlyAttendance([],'class',month,'2026-10-13',[{id:'c',name:'Class'}])[0].days.length,length);
});
test('legacy Leave summary counts Absent and lowers rate; unknown and Pending omitted',()=>{
 const rows=['PRESENT','LATE','LEAVE','ABSENT','PENDING','UNKNOWN'].map(status=>({student_id:'s',student_name:'Student',status}));const [result]=buildStudentAttendanceSummary(rows);assert.equal(result.present,2);assert.equal(result.absent,2);assert.equal(result.leave,0);assert.equal(result.totalLessons,4);assert.equal(result.attendanceRate,50);
});
test('API rejects new Leave/Late/Pending/unknown actions without changing provenance; Finalize uses roster and QR becomes closed',async t=>{
 const h=fixture(t);for(const status of ['LEAVE','LATE','PENDING','UNKNOWN'])assert.equal((await h.mark(h.teacher('bob'),{sessionId:'qa-session',studentId:'qa-student',status})).status,400);
 assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM audit_logs').get().n,0);const roster=(await h.deps.sessionRosterStatement(h.db,h.teacher('bob'),'qa-session').all()).results;assert.equal(h.deps.projectSessionRoster(roster).find(r=>r.id==='qa-pending').status,'PENDING');
 await h.finalize(h.teacher('bob'),{sessionId:'qa-session',lessonNote:'Finalized'});assert.equal(h.sqlite.prepare("SELECT status FROM attendance_records WHERE student_id='qa-pending'").get().status,'ABSENT');
 assert.equal((await h.mark(h.teacher('bob'),{sessionId:'qa-session',studentId:'qa-student',status:'ABSENT'})).status,404);
});
test('notes-only History save never converts legacy raw Leave, and corrected history updates PDF immediately',async t=>{
 const h=fixture(t);completed(h);await h.correct(h.teacher('bob'),{sessionId:'qa-session',lessonNote:'Changed Note',records:[]});assert.equal(h.sqlite.prepare("SELECT status FROM attendance_records WHERE student_id='qa-untouched'").get().status,'LEAVE');
 await h.correct(h.teacher('alice'),{sessionId:'qa-session',lessonNote:'Changed Note',records:[{studentId:'qa-student',status:'ABSENT'}]});let rendered;await reportHandler(h,h.teacher('bob'),'pdf',(...args)=>{rendered=args;return makeReportPdf(...args);})(request('class','qa-class'));assert.equal(rendered[2][0].rows[0][8],'#1 A');assert.match(JSON.stringify(rendered),/Changed Note/);
});
test('Teacher student-report scope never expands to that student\'s other Teacher\'s Class',async t=>{
 const h=fixture(t);completed(h);
 h.sqlite.exec("INSERT INTO classes(id,name,teacher_id,status)VALUES('private','Private other Teacher Class','outsider','ACTIVE');INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('private-occ','private','outsider','EXTRA','COMPLETED','2026-10-08','09:00','10:00');INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status,lesson_note)VALUES('private-session','private-occ','private','outsider','CLOSED','Private Note');INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES('private-record','private-session','qa-student','private','QA Student snapshot','ABSENT','MANUAL')");
 let rendered;
 for(const id of ['all','qa-student']){const response=await reportHandler(h,h.teacher('bob'),'pdf',(...args)=>{rendered=args;return makeReportPdf(...args);})(request('student',id));assert.equal(response.status,200);assert.doesNotMatch(JSON.stringify(rendered),/Private other Teacher Class|Private Note/);}
 await reportHandler(h,h.admin,'pdf',(...args)=>{rendered=args;return makeReportPdf(...args);})(request('student','qa-student'));assert.match(JSON.stringify(rendered),/Private other Teacher Class/);assert.equal(rendered[2][0].rows.length,2);
});
