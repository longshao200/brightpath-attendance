import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const api=await readFile(new URL("../app/api/app/route.ts",import.meta.url),"utf8");
const page=await readFile(new URL("../components/workspace/brightpath-workspace.tsx",import.meta.url),"utf8");
const pdf=await readFile(new URL("../app/api/reports/pdf/route.ts",import.meta.url),"utf8");
const pdfRenderer=await readFile(new URL("../lib/report-pdf-renderer.mjs",import.meta.url),"utf8");
const reportDates=await readFile(new URL("../components/report-date-filter.tsx",import.meta.url),"utf8");

test("shared Students are role-neutral for archive, restore, edit and permanent removal",()=>{for(const action of ["archive_student","permanent_delete_student","edit_student"]) {const block=api.match(new RegExp(`case "${action}"[\\s\\S]*?case `))?.[0]??"";assert.doesNotMatch(block,/Admin access required/)}assert.match(api,/WHERE s\.id=\? LIMIT 1/)});
test("Class archive and permanent removal retain OPEN and historical dependencies",()=>{
  const archive=api.match(/case "remove_class"[\s\S]*?case "restore_class"/)?.[0]??"";
  const remove=api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0]??"";
  assert.doesNotMatch(archive,/open Attendance Session/);
  assert.doesNotMatch(remove,/DELETE FROM (attendance_records|attendance_sessions|lesson_instances|classes)\b/);
  assert.match(remove,/DELETE FROM enrolments WHERE class_id=\?/);
  assert.match(remove,/UPDATE classes SET status='ARCHIVED'.*WHERE id=\?/);
  assert.match(remove,/UPDATE recovery_snapshots SET restore_status='AVAILABLE'/);
});
test("month-first controls, shared student actions, and polished OPEN state are rendered",()=>{assert.match(page,/AttendanceHistoryControls/);assert.match(reportDates,/"History month"/);assert.match(reportDates,/"Report month"/);assert.match(reportDates,/type="month"/);assert.match(page,/Permanently Remove Student/);assert.match(page,/min-h-7 items-center rounded-lg border/);});
test("bulk Student membership patches from the authoritative mutation response",()=>{assert.match(page,/payload\.action === "bulk_students" && result\.classId/);assert.match(page,/active_enrolment_count: next\.length/);assert.match(api,/studentBulkOperation\(db, user, body/);});
test("PDF path reuses one authorized database adapter and emits real PDF bytes",()=>{assert.match(pdf,/const user=await requireUser\(request\); const db=getDb\(\)/);assert.match(pdfRenderer,/%PDF-1\.4/);assert.match(pdf,/"Content-Type":"application\/pdf"/);assert.doesNotMatch(pdf,/getDb\(\)\.prepare/);});
