import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { timetableIntervalGeometry, timetableVisibleRange } from "../lib/timetable-geometry.mjs";
import { authoritativeSubject, buildPdfDays, composePdfGrid, lessonOperationalStatus, paginatePdfDays, PDF_GRID, pdfVisibleRange, renderTimetablePdf } from "../lib/timetable-pdf-layout.mjs";

const week="2026-09-21";
const lesson=(key,date,startTime,endTime,extra={})=>({key,classId:key,className:key,subject:"Mathematics",date,startTime,endTime,type:"REGULAR",status:"ACTIVE",teacherId:"t1",platform:"Zoom",...extra});
const inside=(block,row)=>block.y>=row.bottom&&block.y+block.height<=row.top&&block.x>=PDF_GRID.margin+PDF_GRID.dayColumnWidth&&block.x+block.width<=PDF_GRID.pageWidth-PDF_GRID.margin+0.001;

test("fixed model always produces all seven ordered school-day rows",()=>{
  const days=buildPdfDays([],week,480,1080,82,740);
  assert.equal(days.length,7); assert.deepEqual(days.map((day)=>day.name),["MONDAY","TUESDAY","WEDNESDAY","THURSDAY","FRIDAY","SATURDAY","SUNDAY"]);
});

test("empty, normal, and dense days use compact, standard, and expanded heights",()=>{
  const rows=[lesson("Tue","2026-09-22","18:00","19:00"),lesson("Thu-a","2026-09-24","18:00","20:00"),lesson("Thu-b","2026-09-24","18:30","20:30")];
  const days=buildPdfDays(rows,week,18*60,21*60,82,740);
  assert.equal(days[0].height,PDF_GRID.emptyRowHeight); assert.equal(days[1].height,PDF_GRID.laneHeight+PDF_GRID.rowPadding*2); assert.equal(days[3].height,PDF_GRID.laneHeight*2+PDF_GRID.rowPadding*2);
});

test("authoritative subject and every browser schedule field survive PDF layout",()=>{
  const source=lesson("S2C",week,"19:00","20:30",{subject:"华文",type:"REPLACEMENT",status:"CANCELLED",platform:"Google Meet",isSubstitute:true,substituteTeacherName:"Ms Tan"});
  const block=buildPdfDays([source],week,19*60,21*60,82,740)[0].blocks[0];
  for(const field of ["className","subject","startTime","endTime","platform","type","status","isSubstitute","substituteTeacherName"]) assert.equal(block[field],source[field]);
  for(const value of [undefined,null,"","??","UNKNOWN"]) assert.equal(authoritativeSubject(value),"Subject not set");
});

test("authoritative Unicode subjects are encoded rather than replaced with question marks",()=>{
  const source=lesson("数学班",week,"19:00","20:30",{subject:"数学"});
  const pdfSource=new TextDecoder().decode(renderTimetablePdf("陈老师",week,"2026-09-27",[source]));
  const utf16Subject=Buffer.from(source.subject,"utf16le").swap16().toString("hex");
  assert.match(pdfSource,new RegExp(utf16Subject));
  assert.doesNotMatch(pdfSource,/\(\?\?\)|003f003f/i);
});

test("minute positioning is exact at :00, :30, and :45 without width inflation",()=>{
  const rows=[lesson("a",week,"20:00","21:00"),lesson("b",week,"20:30","21:00"),lesson("c",week,"21:45","22:00")];
  const blocks=buildPdfDays(rows,week,20*60,22*60,100,600)[0].blocks;
  assert.deepEqual(blocks.map((block)=>block.x),[100,250,625]); assert.deepEqual(blocks.map((block)=>block.width),[300,150,75]);
});

test("Sunday fixture has two deterministic lanes fully contained in Sunday and the page",()=>{
  const rows=[lesson("QA-PERF-20260927-MATH","2026-09-27","14:00","17:00"),lesson("S2C","2026-09-27","15:50","17:20")];
  const layout=composePdfGrid(rows,week),sunday=layout.pages[0].rows.find((row)=>row.index===6);
  assert.deepEqual(layout.range,{start:13*60,end:19*60}); assert.equal(sunday.laneCount,2); assert.deepEqual(sunday.blocks.map((block)=>block.lane),[0,1]);
  assert.ok(sunday.blocks.every((block)=>inside(block,sunday))); assert.ok(sunday.blocks[0].y!==sunday.blocks[1].y);
});

test("dense Thursday uses four concurrent lanes with aligned lane geometry and no cross-day overflow",()=>{
  const specs=[["S1C","17:20","20:50"],["S3C","21:33","23:03"],["S4C","21:56","23:26"],["S5C","22:10","23:40"],["S6C","22:36","23:59"]];
  const rows=specs.map(([key,startTime,endTime])=>lesson(key,"2026-09-24",startTime,endTime));
  const layout=composePdfGrid(rows,week),thursday=layout.pages[0].rows.find((row)=>row.index===3);
  assert.deepEqual(layout.range,{start:16*60,end:24*60}); assert.equal(thursday.laneCount,4); assert.deepEqual(thursday.blocks.map((block)=>block.lane),[0,0,1,2,3]);
  assert.ok(thursday.blocks.every((block)=>inside(block,thursday))); assert.equal(new Set(thursday.blocks.filter((block)=>block.lane===0).map((block)=>block.y)).size,1);
  assert.equal(layout.pages.length,1);
});

test("browser and PDF share the exact 6 PM to midnight geometry for the supplied Sunday fixture",()=>{
  const fixtureWeek="2026-09-28";
  const rows=[
    lesson("s2c-first","2026-10-04","19:00","22:30",{classId:"s2c",className:"S2C",subject:"数学",type:"REGULAR",status:"ACTIVE",attendanceState:"UPCOMING"}),
    lesson("s2c-second","2026-10-04","20:30","22:12",{classId:"s2c",className:"S2C",subject:"数学",type:"REGULAR",status:"ACTIVE",attendanceState:"UPCOMING"}),
  ];
  const browserRange=timetableVisibleRange(rows);
  assert.deepEqual(browserRange,{start:18*60,end:24*60});
  assert.deepEqual(pdfVisibleRange(rows),browserRange);
  assert.deepEqual(timetableIntervalGeometry("19:00","22:30",browserRange.start,browserRange.end),{offset:1/6,span:3.5/6});
  assert.deepEqual(timetableIntervalGeometry("20:30","22:12",browserRange.start,browserRange.end),{offset:2.5/6,span:102/360});
  const layout=composePdfGrid(rows,fixtureWeek),sunday=layout.pages[0].rows.find((row)=>row.index===6);
  assert.equal(sunday.laneCount,2);
  assert.equal(sunday.height,PDF_GRID.laneHeight*2+PDF_GRID.rowPadding*2);
  assert.deepEqual(sunday.blocks.map((block)=>block.lane),[0,1]);
  assert.ok(sunday.blocks.every((block)=>inside(block,sunday)));
  assert.ok(Math.abs(sunday.blocks[0].x-(layout.timelineLeft+layout.timelineWidth/6))<1e-9);
  assert.ok(Math.abs(sunday.blocks[1].x-(layout.timelineLeft+layout.timelineWidth*2.5/6))<1e-9);
  assert.ok(Math.abs(sunday.blocks[1].width-layout.timelineWidth*102/360)<1e-9);
  for(const block of sunday.blocks){
    assert.equal(block.className,"S2C"); assert.equal(block.subject,"数学");
    assert.equal(block.type,"REGULAR"); assert.equal(lessonOperationalStatus(block),"UPCOMING");
  }
});

test("normal week stays one page and complete-day dense pagination balances into two pages",()=>{
  const normal=Array.from({length:7},(_,index)=>({index,height:50})); assert.equal(paginatePdfDays(normal,450).length,1);
  const dense=[182,50,50,182,50,50,50].map((height,index)=>({index,height})); const pages=paginatePdfDays(dense,450);
  assert.equal(pages.length,2); assert.deepEqual(pages.flat().map((day)=>day.index),[0,1,2,3,4,5,6]); assert.ok(pages.every((page)=>page.length>1));
});

test("composed pages contain complete days, contained cards, and non-overlapping lane rectangles",()=>{
  const rows=[]; for(const day of ["2026-09-21","2026-09-24"]) for(let lane=0;lane<4;lane++) rows.push(lesson(`${day}-${lane}`,day,`18:0${lane}`,"20:30"));
  const layout=composePdfGrid(rows,week); assert.ok(layout.pages.length>=1);
  for(const page of layout.pages){assert.ok(page.gridBottom>=PDF_GRID.gridBottom);for(const row of page.rows){for(const block of row.blocks)assert.ok(inside(block,row));for(let a=0;a<row.blocks.length;a++)for(let b=a+1;b<row.blocks.length;b++){const first=row.blocks[a],second=row.blocks[b];if(first.lane!==second.lane)assert.ok(first.y+first.height<=second.y||second.y+second.height<=first.y);}}}
});

test("renderer emits a valid A4 landscape school grid with Unicode subjects",async()=>{
  const rows=[lesson("中文班",week,"18:00","20:00",{subject:"华文"})]; const pdf=renderTimetablePdf("HO CHI WEN",week,"2026-09-27",rows);
  assert.equal(new TextDecoder().decode(pdf.slice(0,8)),"%PDF-1.4"); const source=new TextDecoder().decode(pdf); assert.match(source,/MediaBox \[0 0 842 595\]/); assert.match(source,/UniGB-UCS2-H/); assert.match(source,/\/FontDescriptor 6 0 R/); assert.doesNotMatch(source,/\(\?\?\)/);
  await writeFile("/tmp/brightpath-timetable-grid.pdf",pdf);
});

test("PDF declarations cover the layout API without explicit any",async()=>{
  const declarations=await readFile(new URL("../lib/timetable-pdf-layout.d.ts",import.meta.url),"utf8");
  for(const exportedName of ["TimetablePdfVisibleRange","TimetablePdfDay","TimetablePdfLessonBlock","TimetablePdfDayRow","TimetablePdfComposedPage","TimetablePdfPagination","TimetablePdfLayout"]) assert.match(declarations,new RegExp(`export type ${exportedName}`));
  assert.doesNotMatch(declarations,/\bany(?:\[\])?\b/);
  assert.match(declarations,/buildPdfDays\([\s\S]*lessons: readonly TimetableLesson\[\]/);
  assert.match(declarations,/composePdfGrid\([\s\S]*lessons: readonly TimetableLesson\[\]/);
});
