import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {makeReportPdf} from '../lib/report-pdf-renderer.mjs';

import {sample} from './support/pdf-stabilization-fixture.mjs';

test('Class PDF compact heading includes every Regular schedule and month; same-day marks preserve identity/order/blanks',()=>{
 const {report,sections}=sample();
 assert.equal(sections[0].heading,'Multi-slot Mathematics | Regular: Mon, 09:00–10:00; Thu, 14:00–15:00 | Oct 2026');
 assert.deepEqual(sections[0].headers,['Student Name',...Array.from({length:31},(_,i)=>String(i+1))]);
 assert.equal(report.groups[0].matrix.rows.length,3);
 assert.equal(sections[0].rows[0][1],'P\nA\nP\nA');assert.equal(sections[0].rows[1][1],'A\nP\nA');
 assert.equal(sections[0].rows[0][2],'');assert.equal(sections[0].rows[0][31],'P');
 assert.equal(sections.flatMap(s=>s.meta??[]).length,1);
 assert.deepEqual(sample('TEACHER').sections,sections);
});

test('calendar PDF places every mark inside its day column and student row, including pagination',async()=>{
 const {sections}=sample('TEACHER',45),bytes=makeReportPdf('Class Attendance Report',[],sections,{landscape:true,compactHeader:true});
 const task=getDocument({data:bytes,useSystemFonts:true});
 try{
  const pdf=await task.promise;assert.ok(pdf.numPages>1);let marks=0;
  for(let n=1;n<=pdf.numPages;n++){
   const page=await pdf.getPage(n),items=(await page.getTextContent({disableCombineTextItems:true})).items.filter(i=>i.str?.trim());
   const day1=items.find(i=>i.str==='1'),day31=items.find(i=>i.str==='31');assert.ok(day1&&day31);assert.equal(day1.transform[5],day31.transform[5]);
   const w=(758-190)/31;
   const rows=items.filter(i=>/^Same Name$|^Student \d+$/.test(i.str));
   for(const item of items){
    assert.ok(item.transform[4]>=42&&item.transform[4]+item.width<=801,`out of page: ${item.str}`);
    if(!/^[PA]$/.test(item.str))continue;
    marks++;
    const x=item.transform[4],y=item.transform[5];
    const column=Math.floor((x-232)/w);assert.ok(column===0||column===30);
    assert.ok(x>=232+column*w&&x+item.width<=232+(column+1)*w);
    assert.ok(rows.some(row=>y<=row.transform[5]+0.1&&y>=row.transform[5]-36.1),'mark must remain within its student row');
   }
  }
  assert.equal(marks,45*5-1);
 }finally{await task.destroy();}
});

test('shared timetable PDF removes metadata and moves full grid up without changing capture or orientation',()=>{
 const source=readFileSync(new URL('../lib/timetable-pdf-export.ts',import.meta.url),'utf8');
 assert.match(source,/const imageTop = 24/);assert.match(source,/orientation: "landscape"/);assert.match(source,/source.cloneNode\(true\)/);
 assert.doesNotMatch(source,/pdf.text\(`(?:Teacher:|Week:|Dates:)|pdf.text\(`\$\{index \+ 1\}/);
});

for(const role of ['MAIN_ADMIN','TEACHER'])test(`${role} Student PDF uses the existing calendar, one row per Class and one Student/month header`,()=>{
 const {report,sections}=sample(role,3,'student');
 assert.equal(sections.length,3);assert.equal(sections[0].heading,'Same Name | Oct 2026');
 assert.deepEqual(sections[0].headers,['Class Name',...Array.from({length:31},(_,i)=>String(i+1))]);
 assert.equal(sections[0].rows.length,2);assert.equal(sections[0].rows[0][1],'P\nA\nP\nA');
 assert.equal(sections[0].rows[1][15],'P');assert.equal(sections[0].rows[1][1],'');
 assert.ok(sections.every(s=>!s.heading.includes('Lesson Times')));
 assert.ok(report.groups[0].matrix.days.length<31,'interactive lesson matrix stays unchanged');
 assert.equal(sections.flatMap(s=>s.meta??[]).length,1);
});

test('long multi-slot header wraps within margins and an oversized calendar row repeats its identity without losing marks',async()=>{
 const {sections}=sample();
 sections[0].heading='Long Class 名称 | Regular: '+Array.from({length:12},(_,i)=>`Mon, ${String(i+8).padStart(2,'0')}:00–${String(i+9).padStart(2,'0')}:00`).join('; ')+' | Oct 2026';
 sections[0].rows=[['Long Student Name',...Array.from({length:31},(_,i)=>i===30?Array.from({length:70},()=> 'P').join('\n'):'')]];
 const task=getDocument({data:makeReportPdf('Class Attendance Report',[],sections,{landscape:true,compactHeader:true}),useSystemFonts:true});
 try{const pdf=await task.promise;assert.ok(pdf.numPages>1);let marks=0;
  for(let n=1;n<=pdf.numPages;n++){
   const page=await pdf.getPage(n),items=(await page.getTextContent()).items.filter(i=>i.str?.trim());
   assert.ok(items.some(i=>i.str==='Long Student Name'));
   assert.ok(items.every(i=>i.transform[4]>=42&&i.transform[4]+i.width<=801&&i.transform[5]>=20));
   marks+=items.filter(i=>i.str==='P').length;
   assert.ok(!items.some(i=>i.str==='Class Attendance Report'));
  }
  assert.equal(marks,70);
 }finally{await task.destroy();}
});
