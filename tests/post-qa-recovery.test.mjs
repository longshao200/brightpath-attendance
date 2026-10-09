import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const pdf = await readFile(new URL("../app/api/reports/pdf/route.ts", import.meta.url), "utf8");
const renderer = await readFile(new URL("../lib/report-pdf-renderer.mjs", import.meta.url), "utf8");
const report = await readFile(new URL("../lib/teacher-report-model.ts", import.meta.url), "utf8");

test("Student phone remains controlled and edit hydrates persisted phone", () => {
  assert.match(page, /type="tel" inputMode="tel"/);
  assert.match(page, /value=\{value\} onChange=\{\(event\) => setValue\(event\.target\.value\)\}/);
  assert.match(page, /<PhoneField \/>/);
  assert.match(page, /PhoneField defaultValue=\{String\(student\.phone \?\? ""\)\}/);
  assert.match(page, /guardian_contact: payload\.guardianContact/);
});

test("Students expose contextual bulk actions and safe archival", () => {
  assert.match(page, /Selected Student actions/);
  assert.match(page, /Enrol to Class/);
  assert.match(page, /Remove from Class/);
  assert.match(page, /Archive Student/);
  const toolbar = page.slice(page.indexOf('aria-label="Selected Student actions"'), page.indexOf("</div>}\n", page.indexOf('aria-label="Selected Student actions"')));
  assert.doesNotMatch(toolbar, /Permanent Delete/);
  assert.match(api, /case "bulk_students"/);
  assert.match(api, /ON CONFLICT\(class_id,student_id\) DO UPDATE SET status='ACTIVE'/);
});

test("Classes, History and monthly reports use the compact pilot UX", () => {
  assert.match(page, /Archived Classes \(\{data\.removedClasses\.length\}\)/);
  assert.match(page, /AttendanceHistoryControls/);
  assert.doesNotMatch(page, /historyFilterOpen|historyDateOpen/);
  assert.match(page, /classReportView/);
  assert.match(page, /P = Present · A = Absent · L = Leave/);
  assert.match(page, /!\['CANCELLED','REPLACED'\]\.includes/);
});

test("screen and PDF share Teacher report semantics", () => {
  assert.match(page, /buildTeacherReport\(/);
  assert.match(pdf, /buildTeacherReport\(/);
  assert.match(report, /lessons: occurrences\.length/);
  assert.match(report, /row\.status !== "CANCELLED" && row\.status !== "REPLACED"/);
});

test("PDF renders whole strings and identifies Export All Student rows", () => {
  assert.match(renderer, /0 Tc 0 Tw 1 0 0 1/);
  assert.match(renderer, /utf16Hex\(part\)/);
  assert.match(renderer, /safe\(part\)/);
  assert.match(renderer, /getTextWidth\(part\)/);
  assert.match(pdf, /makeReportPdf\(/);
  assert.match(pdf, /headers:\["Student","Date","Class","Status"\]/);
  assert.ok(pdf.indexOf('heading:"ATTENDANCE SUMMARY"') < pdf.indexOf('heading:"DETAILED ATTENDANCE"'));
});

test("mutations reconcile targeted state and instrument critical paths", () => {
  assert.match(page, /const targetedActions = new Set\(\["add_student", "edit_student", "archive_student", "bulk_students"/);
  assert.match(page, /Latest data could not be refreshed yet/);
  assert.match(api, /brightpath_operation_timing/);
  assert.match(api, /"edit_student"/);
  assert.doesNotMatch(page, /setInterval\(\(\) => void load/);
});
