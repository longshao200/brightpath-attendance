import {fixture} from './support/attendance-integrity-runtime.mjs';
import {pdfRoute} from './support/report-runtime.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const pdf=await readFile(new URL("../app/api/reports/pdf/route.ts",import.meta.url),"utf8");
const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const bulk = await readFile(new URL("../components/student-bulk-list.tsx", import.meta.url), "utf8");
const bulkApi = await readFile(new URL("../lib/student-bulk-operations.ts", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const report = await readFile(new URL("../lib/teacher-report-model.ts", import.meta.url), "utf8");

test("Student phone remains controlled and edit hydrates persisted phone", () => {
  assert.match(page, /type="tel" inputMode="tel"/);
  assert.match(page, /value=\{value\} onChange=\{\(event\) => setValue\(event\.target\.value\)\}/);
  assert.match(page, /<PhoneField \/>/);
  assert.match(page, /PhoneField defaultValue=\{String\(student\.phone \?\? ""\)\}/);
  assert.match(page, /guardian_contact: payload\.guardianContact/);
});

test("Students expose contextual bulk actions and safe archival", () => {
  assert.match(bulk, /Selected Student actions/);
  assert.match(bulk, /Enrol to Class/);
  assert.match(bulk, /Remove from Class/);
  assert.match(page, /Archive Student/);
  const toolbar = bulk;
  assert.doesNotMatch(toolbar, /Permanent Delete/);
  assert.match(api, /case "bulk_students"/);
  assert.match(bulkApi, /ON CONFLICT\(class_id,student_id\) DO UPDATE SET status='ACTIVE'/);
});
// Superseded report/source assertion: verified by monthly-reports-runtime and report-date-filter-runtime.


test("V2 screen and PDF share the same server snapshot; legacy Teacher PDF stays compatible", async () => {
  const ui=await readFile(new URL('../components/reports-v2.tsx',import.meta.url),'utf8');
  const data=await readFile(new URL('../app/api/reports/route.ts',import.meta.url),'utf8');
  assert.match(ui,/snapshot=await read<ReportSnapshot>/);
  assert.match(ui,/setReport\(snapshot\)/);
  assert.match(data,/reportSnapshot\(db,user,reportConfig\(p\)\)/);
  assert.match(pdf,/reportSnapshot\(db,user,config\)/);
  assert.match(pdf,/buildTeacherReport\(/);
  assert.match(report,/lessons: occurrences\.length/);
});
test('PDF renders whole strings and scopes custom single-Student rows',async t=>{const h=fixture(t);await h.finalize(h.teacher('bob'),{sessionId:'qa-session',lessonNote:'Completed'});const response=await pdfRoute(h,h.teacher('bob'))(new Request('https://qa.local?type=student&id=qa-student&start=2026-10-07&end=2026-10-10'));assert.equal(response.status,200);const pdf=new TextDecoder().decode(await response.arrayBuffer());assert.match(pdf,/QA Student snapshot/);assert.match(pdf,/100.0%/);assert.doesNotMatch(pdf,/QA Untouched|QA Pending/);assert.equal((pdf.match(/\/Type \/Page\b/g)??[]).length,1);});


test("mutations reconcile targeted state and instrument critical paths", () => {
  assert.match(page, /const targetedActions = new Set\(\["add_student", "edit_student", "archive_student", "bulk_students"/);
  assert.match(page, /Latest data could not be refreshed yet/);
  assert.match(api, /brightpath_operation_timing/);
  assert.match(api, /"edit_student"/);
  assert.doesNotMatch(page, /setInterval\(\(\) => void load/);
});
