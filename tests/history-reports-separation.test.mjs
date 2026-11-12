import {fixture} from './support/attendance-integrity-runtime.mjs';
import {pdfRoute} from './support/report-runtime.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");

test("Attendance History remains Session-oriented and filterable", () => {
  assert.match(api, /WHERE s\.status='CLOSED'/);
  assert.match(page, /Detailed Attendance Sessions/);
  assert.match(page, /historyStartDate/);
  assert.match(page, /historyTeacherFilter/);
  assert.match(page, /AttendanceHistoryControls/);
  assert.doesNotMatch(page, /history(Student|Status|Type)Filter/);
  assert.match(page, /View Attendance/);
});
test('PDF is a structured report using authoritative finalized records',async t=>{const h=fixture(t);await h.finalize(h.teacher('bob'),{sessionId:'qa-session',lessonNote:'Completed'});const response=await pdfRoute(h,h.admin)(new Request('https://qa.local?type=student&id=all&start=2026-10-07&end=2026-10-10'));assert.equal(response.status,200);const pdf=new TextDecoder().decode(await response.arrayBuffer());assert.equal((pdf.match(/\/Type \/Page\b/g)??[]).length,3);assert.match(pdf,/QA Student snapshot/);assert.match(pdf,/QA Untouched snapshot/);assert.match(pdf,/QA Pending/);assert.doesNotMatch(pdf,/LEAVE|PENDING|qa-student/);});
