import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildTeacherReport } from "../lib/teacher-report-model.ts";
const page=await readFile(new URL("../components/workspace/brightpath-workspace.tsx",import.meta.url),"utf8");
const pdf=await readFile(new URL("../app/api/reports/pdf/route.ts",import.meta.url),"utf8");
const renderer=await readFile(new URL("../lib/report-pdf-renderer.mjs",import.meta.url),"utf8");
test("Student Phone is a stable controlled tel field",()=>{assert.match(page,/function PhoneField/);assert.match(page,/type="tel" inputMode="tel"/);assert.match(page,/value=\{value\} onChange=/);assert.match(page,/PhoneField defaultValue=\{String\(student\.phone/)});
test("OPEN attendance has one primary continuation action and QR stays live",()=>{const card=page.slice(page.indexOf('view === "attendance"'),page.indexOf('view === "history"'));assert.match(card,/Continue Attendance/);assert.doesNotMatch(card,/Open QR/);assert.match(page,/Enlarge QR/);assert.match(page,/selected\.length > 0/)});
// Superseded report/source assertion: verified by monthly-reports-runtime and report-date-filter-runtime.

test("teacher completion model includes incomplete and zero-completed Classes",()=>{const rows=buildTeacherReport([{id:"c",name:"Math",teacherId:"t",teacherName:"Teacher",startDate:"2026-09-01",weeklyDay:2,startTime:"19:00",endTime:"21:00"}],[],[],"2026-09-01","2026-09-30","2026-09-30","23:00");assert.deepEqual(rows,[{teacherId:"t",teacherName:"Teacher",classId:"c",className:"Math",lessons:5,completed:0,notCompleted:5}])});
test("PDF emits measured mixed-font runs with normal character spacing",()=>{assert.match(renderer,/0 Tc/);assert.match(renderer,/WinAnsiEncoding/);assert.match(renderer,/getTextWidth\(part\)/);assert.match(pdf,/buildTeacherReport/);assert.match(pdf,/Teacher reports are available to Main Admin only/)});
