import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './support/attendance-integrity-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import {reportDeps} from './support/report-runtime.mjs';
import {readFileSync} from 'node:fs';
import {reportMonthWindow} from '../lib/report-month.mjs';
import {makeReportPdf,reportSlug} from '../lib/report-pdf-renderer.mjs';
const source=readFileSync(new URL('../app/api/reports/pdf/route.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
test('real current roster PDF exposes only class names and student names, without legacy metadata, including an empty class',async t=>{
 const h=fixture(t);h.sqlite.exec("INSERT INTO classes(id,name,teacher_id,status)VALUES('empty','Empty Class','alice','ACTIVE')");let sections;
 const get=compile(source,{...h.deps,...reportDeps,requireUser:async()=>h.admin,reportMonthWindow,reportSlug,makeReportPdf:(title,meta,rows)=>{sections=rows;return makeReportPdf(title,meta,rows);}},'return GET;');
 const response=await get(new Request('https://qa.local?type=class_students&id=all&month=2026-10'));assert.equal(response.status,200);assert.equal(sections.length,2);assert.ok(sections.every(s=>s.headers.length===1&&s.headers[0]==='Student'));assert.equal(sections[1].newPage,true);assert.doesNotMatch(JSON.stringify(sections),/F4|F3|Teaching Team|Subject|schedule|Student Number|qa-student/);
 const raw=new TextDecoder().decode(await response.arrayBuffer());assert.equal((raw.match(/Current roster/g)??[]).length,1);assert.match(raw,/UniGB-UCS2-H/);assert.match(response.headers.get('content-disposition'),/brightpath-class-student-list-all-classes-2026-10.pdf/);
});
