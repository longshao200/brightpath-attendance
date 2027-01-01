import { homePageSource } from './support/app-source.mjs';
import {displayTeam} from '../lib/class-teacher-order.ts';
import { buildTeacherDisplay, classTeacherStyle, classToneStyle, teacherLabelColorFromHex } from "../lib/teacher-label-colors.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness,read,compile} from './support/qr-workflow-runtime.mjs';
import {attendanceReportType,attendanceReportLabel,effectiveAttendanceLesson,effectiveAttendance,attendanceDateGrid,monthlyPdfSections} from '../lib/monthly-attendance.mjs';
import {buildTeacherReport} from '../lib/teacher-report-model.ts';
import {pdfRoute,reportDeps} from './support/report-runtime.mjs';
import {makeReportPdf,reportSlug} from '../lib/report-pdf-renderer.mjs';
import {component,hooks,primitives,elements,text} from './support/component-runtime.mjs';
import {attendanceMethodLabel} from '../lib/attendance-occurrence.mjs';
import {reportMonthWindow} from '../lib/report-month.mjs';
import {classRosterXlsx} from '../lib/class-roster-xlsx.ts';
import ExcelJS from 'exceljs';

const page=await homePageSource();
test('History shows Regular with actual Replacement schedule while Class Detail retains Replacement',async()=>{
 const session={id:'replacement-session',lesson_instance_id:'replacement',class_id:'class',class_name:'Math',type:'REPLACEMENT',lesson_date:'2026-10-18',start_time:'19:00',end_time:'20:00',lesson_note:'Preserved note',status:'CLOSED',total_count:1,present_count:1,absent_count:0};
 const before=structuredClone(session);const source=page.slice(page.indexOf('function HistoryDetail('),page.indexOf('function EditClosedAttendanceDialog('));
 const render=component(source,{...primitives(source),attendanceReportType,attendanceMethodLabel,formatMalaysiaDate:v=>v,formatMalaysiaDateTime:v=>v},'HistoryDetail');
 const tree=render({session,records:[],close(){},edit(){}});assert.equal(elements(tree).find(n=>n.type==='StatusPill').props.value,'REGULAR');assert.match(text(tree),/2026-10-18.*19:00.*20:00/);assert.match(text(tree),/Preserved note/);assert.deepEqual(session,before);
 assert.equal(attendanceReportLabel('REPLACEMENT'),'Regular');assert.equal(attendanceReportType('EXTRA'),'EXTRA');
 const classSource=page.slice(page.indexOf('function ClassDetail('),page.indexOf('function ReportsPanel(')>0?page.indexOf('function ReportsPanel('):page.indexOf('function Reports('));
 const state=hooks();
 const timing=compile(await read('lib/lesson-time.ts'),{},'return {malaysiaLessonWindow};');
 const window=compile(await read('lib/lesson-qr-window.ts'),timing,'return {qrWindow};');
 const attendance=compile(await read('lib/class-detail-attendance.ts'),{...state,...window},'return {classDetailAttendanceState,useClassDetailAttendanceClock};');
 const detail=component(classSource,{...primitives(classSource),displayTeam,teacherLabelColorFromHex,classTeacherStyle,classToneStyle,...state,...attendance,activeRosterForClass:()=>[],buildClassStudentsPreview:()=>({visible:[],preview:[],items:[],remaining:0,total:0}),getMalaysiaDefaults:()=>({date:'2026-10-17'}),isRetiredScheduleOccurrence:()=>false,classDetailLessonAccess:()=>({inMyLessons:true,canOperate:true}),linkedPlatformLabel:()=> 'Physical'},'ClassDetail');
 const actual={...session,occurrence_id:'replacement',occurrence_key:'instance:replacement',attendance_state:'UPCOMING',occurrence_status:'ACTIVE',original_occurrence_date:'2026-10-19'};
 const data={user:{role:'TEACHER',teacherId:'alice'},weeklySlots:[],slotProviderMappings:[],students:[],classTeachers:[],teachers:[],upcoming:[actual],attendanceLessons:[],history:[]};
 const detailTree=detail({teacherDisplay:buildTeacherDisplay(data,()=>teacherLabelColorFromHex(null)),teacherColor:teacherLabelColorFromHex('#E4DFEC'),classRow:{id:'class',name:'Math',subject:'Math',status:'ACTIVE',platform_type:'OTHER'},data});
 assert.equal(elements(detailTree).find(n=>n.type==='DialogHeader').props.style['--class-tint'],'#E4DFEC');
 assert.ok(elements(detailTree).some(n=>n.type==='StatusPill'&&n.props.value==='REPLACEMENT'));assert.match(text(detailTree),/19:00.*20:00/);assert.equal(actual.type,'REPLACEMENT');
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} Replacement reporting keeps IDs/Notes/records, actual date/time and one effective lesson across browser/PDF/Excel`,async t=>{
 const h=await qrHarness(t,{pg});const sourceQr=(await h.issue()).access_code;
 await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='lesson'");
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id,original_occurrence_date)VALUES('replacement','class','alice','REPLACEMENT','2026-10-18','19:00','20:00','lesson','2026-10-19')");
 h.clock('2026-10-18T11:00:00Z');await h.settings(20);const download=await h.download(['replacement']);assert.equal(download.status,200);assert.equal(download.body.exports[0].validityMinutes,20);assert.equal(download.body.exports[0].lessonDate,'2026-10-18');assert.ok(download.body.exports[0].url.endsWith(sourceQr));
 assert.equal((await h.post({token:sourceQr,englishFullName:'Other Person'})).status,201);
 await h.settings(5);assert.equal((await h.download(['replacement'])).body.exports[0].validityMinutes,20,'activated policy snapshot cannot promise a reset timer');
 const session=(await h.exec('SELECT * FROM attendance_sessions')).results[0];assert.equal((await h.app({action:'close_session',sessionId:session.id,lessonNote:'Replacement note remains here'})).status,200);
 // Legacy inconsistent source history must remain stored but never count as a
 // second effective lesson when its source is REPLACED.
 await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at)VALUES('old-source','lesson','class','alice','unique-old-source','old-source-code','CLOSED','Source note retained','2026-10-19T10:45:00Z')");
 await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES('old-record','old-source','other','class','Other Person','PRESENT','FINALIZED')");
 const records=(await h.exec(`SELECT s.id AS session_id,s.class_id,s.status AS session_status,s.lesson_note,ar.student_id,ar.student_name_snapshot AS student_name,ar.status,li.id AS occurrence_id,li.type,li.status AS lesson_status,li.lesson_date,li.start_time,li.end_time,c.name AS class_name FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id`)).results;
 const snapshot=async()=>Promise.all(['attendance_records','attendance_sessions','lesson_instances'].map(table=>h.exec(`SELECT * FROM ${table} ORDER BY id`).then(r=>r.results)));
 const before=await snapshot();const effective=effectiveAttendance(records,'2026-10-01','2026-10-31','2026-10-31');assert.equal(effective.length,3);assert.ok(effective.every(row=>row.occurrence_id==='replacement'&&row.type==='REPLACEMENT'));assert.equal(records.filter(effectiveAttendanceLesson).length,3);
 for(const kind of ['class','student']){
  const groups=attendanceDateGrid(records,kind,'2026-10-01','2026-10-31','2026-10-31');const sections=monthlyPdfSections(groups,kind);const serialized=JSON.stringify(sections);
  assert.match(serialized,/19:00.*20:00.*Regular/);assert.doesNotMatch(serialized,/2026-10-19|Source note retained/);if(kind==='class')assert.match(serialized,/Replacement note remains here/);
 }
 const teacher=buildTeacherReport([{id:'class',name:'Math',teacherId:'alice',teacherName:'Alice',startDate:'2026-10-19',weeklyDay:1,startTime:'18:00',endTime:'18:30'}],before[2].map(r=>({id:r.id,classId:r.class_id,type:r.type,date:r.lesson_date,status:r.status,originalDate:r.original_occurrence_date})),before[1].map(r=>({id:r.id,classId:r.class_id,lessonInstanceId:r.lesson_instance_id,type:r.lesson_instance_id==='replacement'?'REPLACEMENT':'REGULAR',date:r.lesson_instance_id==='replacement'?'2026-10-18':'2026-10-19',status:r.status})),'2026-10-18','2026-10-19','2026-10-31','23:59');
 assert.equal(teacher[0].lessons,1);assert.equal(teacher[0].completed,1);
 const captured=[];const pdf=pdfRoute(h,{role:'MAIN_ADMIN',teacherId:null},(...args)=>{captured.push(args);return makeReportPdf(...args);});
 let generated;
 for(const type of ['class','student'])for(const layout of ['monthly','weekly','custom']){
  const dates=layout==='weekly'?'start=2026-10-12&end=2026-10-18':layout==='custom'?'start=2026-10-18&end=2026-10-19':'start=2026-10-01&end=2026-10-31';
  const result=await pdf(new Request(`https://qa.test/api/reports/pdf?type=${type}&id=all&${dates}${layout==='custom'?'':`&layout=${layout}`}`));assert.equal(result.status,200,JSON.stringify(captured.at(-1)));
  const data=JSON.stringify(captured.at(-1)[2]);assert.match(data,/19:00.*20:00/);assert.match(data,/Regular/);assert.doesNotMatch(data,/\"Replacement\"|Source note retained/);generated=new Uint8Array(await result.arrayBuffer());
 }
 if(!pg){const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');const doc=getDocument({data:generated,cMapUrl:new URL('../public/pdf-cmaps/',import.meta.url).pathname,cMapPacked:true,useSystemFonts:true});try{const pdf=await doc.promise;const texts=[];for(let i=1;i<=pdf.numPages;i++)texts.push((await(await pdf.getPage(i)).getTextContent()).items.map(row=>row.str??'').join(' '));const content=texts.join(' ');assert.match(content,/Regular/);assert.doesNotMatch(content,/Source note retained/);assert.match(content,/19:00/);}finally{await doc.destroy();}}
 const excel=compile(await read('app/api/reports/excel/route.ts'),{...h.deps,...reportDeps,requireUser:async()=>({role:'MAIN_ADMIN'}),classRosterXlsx,reportMonthWindow,reportSlug},'return GET;');
 const xlsx=await excel(new Request('https://qa.test/api/reports/excel?type=class_students&id=class&month=2026-10'));assert.equal(xlsx.status,200);const book=new ExcelJS.Workbook();await book.xlsx.load(await xlsx.arrayBuffer());assert.equal(book.worksheets.length,1);const values=JSON.stringify(book.worksheets[0].getSheetValues());assert.match(values,/Other Person/);assert.doesNotMatch(values,/Replacement|REPLACEMENT|Source note|2026-10-18/);
 assert.deepEqual(await snapshot(),before);assert.equal((await h.exec("SELECT replaces_lesson_id,type FROM lesson_instances WHERE id='replacement'")).results[0].replaces_lesson_id,'lesson');
});
