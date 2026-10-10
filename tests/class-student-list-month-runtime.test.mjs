import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { compile, database, teacher } from './support/route-runtime.mjs';
import { reportMonthWindow, slotOccursInReportMonth } from '../lib/report-month.mjs';
import { reportSlug, makeReportPdf } from '../lib/report-pdf-renderer.mjs';
const source=(await readFile(new URL('../app/api/reports/pdf/route.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replaceAll('export ','');
function harness(user=teacher('alice'),realPdf=false) {
  const {sqlite,db}=database();
  sqlite.exec("ALTER TABLE classes ADD COLUMN subject TEXT DEFAULT 'Math'; ALTER TABLE class_weekly_slots ADD COLUMN platform_type TEXT DEFAULT 'OTHER'; ALTER TABLE class_weekly_slots ADD COLUMN platform_other_name TEXT DEFAULT 'Classroom'; CREATE TABLE enrolments(class_id TEXT,student_id TEXT,status TEXT); CREATE TABLE students(id TEXT,english_full_name TEXT,status TEXT); INSERT INTO students VALUES('student','中文 Student','ACTIVE'); INSERT INTO enrolments VALUES('class','student','ACTIVE'); INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode) VALUES('future','class',4,'2026-11-01','12:00','13:00','FIXED')");
  let rendered;
  const get=compile(source,{requireUser:async()=>user,getDb:()=>db,Response,reportMonthWindow,slotOccursInReportMonth,reportSlug,makeReportPdf:(title,meta,sections)=>{rendered={title,meta,sections};return realPdf?makeReportPdf(title,meta,sections):new Uint8Array();}},'return GET;');
  return {sqlite,get,rendered:()=>rendered};
}
test('selected PDF month bounds schedules, labels TEAM and preserves current CJK roster and renderer',async()=>{
  const h=harness();const response=await h.get(new Request('https://example.test/api/reports/pdf?type=class_students&id=class&month=2026-10'));
  assert.equal(response.status,200);assert.match(response.headers.get('Content-Disposition'),/2026-10\.pdf/);
  const pdf=h.rendered();assert.match(pdf.title,/Oct 2026/);assert.match(pdf.meta.join(' '),/Current roster/);
  assert.match(pdf.sections[0].meta.join(' '),/20:00-21:00 · Teaching Team/);assert.doesNotMatch(pdf.sections[0].meta.join(' '),/12:00-13:00/);
  assert.equal(pdf.sections[0].rows.length,1);assert.equal(pdf.sections[0].rows[0][2],'中文 Student');h.sqlite.close();
});
test('PDF month rejects malformed input and unauthorized Class access',async()=>{
  const h=harness();assert.equal((await h.get(new Request('https://example.test?type=class_students&id=class&month=2026-13'))).status,400);h.sqlite.close();
  const outsider=harness(teacher('outsider'));assert.equal((await outsider.get(new Request('https://example.test?type=class_students&id=class&month=2026-10'))).status,403);outsider.sqlite.close();
});

test('changing the schedule month updates PDF title and filename while keeping the same current roster', async () => {
  const h = harness();
  try {
    const october = await h.get(new Request('https://example.test/api/reports/pdf?type=class_students&id=class&month=2026-10'));
    const octoberReport = h.rendered();
    const november = await h.get(new Request('https://example.test/api/reports/pdf?type=class_students&id=class&month=2026-11'));
    const novemberReport = h.rendered();
    assert.equal(octoberReport.title, 'Class Student List · Oct 2026');
    assert.equal(novemberReport.title, 'Class Student List · Nov 2026');
    assert.equal(october.headers.get('Content-Disposition'), 'attachment; filename="brightpath-class-student-list-class-2026-10.pdf"');
    assert.equal(november.headers.get('Content-Disposition'), 'attachment; filename="brightpath-class-student-list-class-2026-11.pdf"');
    assert.deepEqual(novemberReport.sections[0].rows, octoberReport.sections[0].rows);
    assert.match(novemberReport.meta.join(' '), /Schedule month: Nov 2026 · Current roster/);
    assert.match(novemberReport.sections[0].meta.join(' '), /12:00-13:00/);
    assert.doesNotMatch(octoberReport.sections[0].meta.join(' '), /12:00-13:00/);
  } finally { h.sqlite.close(); }
});

for(const user of [{role:'MAIN_ADMIN'},teacher('bob')])test(`real ${user.role} All Classes PDF includes current/empty rosters, authorized scope and multi-page continuation`,async()=>{
 const h=harness(user,true);try{
 h.sqlite.exec("INSERT INTO classes(id,name,teacher_id,status)VALUES('empty','Empty Class','alice','ACTIVE'),('private','Private Class','outsider','ACTIVE'); INSERT INTO class_teachers VALUES('empty','bob'); INSERT INTO enrolments VALUES('class','student','ACTIVE')");
 for(let i=0;i<65;i++)h.sqlite.exec(`INSERT INTO students VALUES('s${i}','Student ${i} long full name','ACTIVE'); INSERT INTO enrolments VALUES('class','s${i}','ACTIVE')`);
 const response=await h.get(new Request('https://fake.test?type=class_students&id=all&month=2026-10'));assert.equal(response.status,200);
 const sections=h.rendered().sections;assert.equal(sections[0].rows.length,66);assert.ok(sections.find(row=>row.heading==='Empty Class').rows.flat().includes('No enrolled students'));
 assert.equal(sections.some(row=>row.heading==='Private Class'),user.role==='MAIN_ADMIN');
 const bytes=new Uint8Array(await response.arrayBuffer());const raw=new TextDecoder().decode(bytes);assert.match(raw,/^%PDF-/);assert.ok((raw.match(/\/Type \/Page\b/g)??[]).length>=3);assert.ok((raw.match(/Full Name/g)??[]).length>=3);assert.match(response.headers.get('content-disposition'),/2026-10.pdf/);
 await mkdir(new URL('../work/system-bug-4/pdf/',import.meta.url),{recursive:true});await writeFile(new URL(`../work/system-bug-4/pdf/${user.role.toLowerCase()}-class-student-list.pdf`,import.meta.url),bytes);
 }finally{h.sqlite.close();}
});
