import assert from "node:assert/strict";
import test from "node:test";
import { authoritativeSubject, buildPdfDays, paginatePdfDays, pdfVisibleRange, PDF_LAYOUT } from "../lib/timetable-pdf-layout.mjs";

const left=80, width=740, week="2026-09-21";
const lesson=(key,date,startTime,endTime,extra={})=>({key,classId:key,className:key,subject:"Add Math",date,startTime,endTime,type:"REGULAR",status:"ACTIVE",teacherId:"t1",platform:"Zoom",...extra});

test("authoritative subjects are preserved and missing or corrupt values get a neutral fallback",()=>{
  assert.equal(authoritativeSubject("华文"),"华文");
  assert.equal(authoritativeSubject("Add Math"),"Add Math");
  for(const value of [undefined,null,"","??","UNKNOWN"]) assert.equal(authoritativeSubject(value),"Subject not set");
});

test("PDF layout preserves the browser TimetableLesson schedule fields",()=>{
  const source=lesson("S2C","2026-09-21","19:00","20:30",{subject:"华文",type:"REPLACEMENT",status:"CANCELLED",platform:"Google Meet",isSubstitute:true,substituteTeacherName:"Ms Tan"});
  const block=buildPdfDays([source],week,19*60,21*60,left,width)[0].blocks[0];
  for(const field of ["className","subject","startTime","endTime","platform","type","status","isSubstitute","substituteTeacherName"]) assert.equal(block[field],source[field]);
});

test("Sunday overlap fixture uses true lanes and remains within its day and time bounds",()=>{
  const rows=[lesson("S2C-a","2026-09-27","19:00","22:30"),lesson("S2C-b","2026-09-27","20:30","22:12")];
  const range=pdfVisibleRange(rows), sunday=buildPdfDays(rows,week,range.start,range.end,left,width)[6];
  assert.deepEqual(range,{start:19*60,end:23*60});
  assert.equal(sunday.laneCount,2); assert.equal(sunday.blocks[0].lane,0); assert.equal(sunday.blocks[1].lane,1);
  for(const block of sunday.blocks){assert.ok(block.left>=left);assert.ok(block.left+block.width<=left+width+0.001);}
  assert.equal(sunday.height,2*PDF_LAYOUT.laneHeight+2*PDF_LAYOUT.rowPadding);
});

test("dense Thursday expands cleanly but its known fixture still fits one page",()=>{
  const specs=[["S1C","17:20","20:50"],["S3C","21:33","23:03"],["S4C","21:56","23:26"],["S5C","22:10","23:40"],["S6C","22:36","23:59"]];
  const rows=specs.map(([key,startTime,endTime])=>lesson(key,"2026-09-24",startTime,endTime));
  const range=pdfVisibleRange(rows),days=buildPdfDays(rows,week,range.start,range.end,left,width),thursday=days[3];
  assert.deepEqual(range,{start:17*60,end:24*60}); assert.equal(thursday.laneCount,4);
  assert.ok(thursday.height>days[0].height); assert.equal(days[0].height,PDF_LAYOUT.emptyRowHeight);
  assert.equal(paginatePdfDays(days,PDF_LAYOUT.contentTop-PDF_LAYOUT.contentBottom).length,1);
});

test("pagination stays day-based, uses one page normally, and balances a dense two-page week",()=>{
  const normal=Array.from({length:7},(_,index)=>({index,height:PDF_LAYOUT.baseRowHeight,blocks:[]}));
  assert.equal(paginatePdfDays(normal,450).length,1);
  const dense=[170,49,49,170,49,49,49].map((height,index)=>({index,height,blocks:[]}));
  const pages=paginatePdfDays(dense,450);
  assert.equal(pages.length,2); assert.deepEqual(pages.flat().map(day=>day.index),[0,1,2,3,4,5,6]);
  assert.ok(pages.every(page=>page.length>1));
});

test("half-hour starts retain proportional horizontal positions without minimum-width distortion",()=>{
  const rows=[lesson("seven","2026-09-21","19:00","20:00"),lesson("eight-thirty","2026-09-21","20:30","21:00")];
  const day=buildPdfDays(rows,week,19*60,22*60,left,600)[0];
  assert.equal(day.blocks[0].left,left); assert.equal(day.blocks[1].left,left+300);
  assert.equal(day.blocks[0].width,200); assert.equal(day.blocks[1].width,100);
});
