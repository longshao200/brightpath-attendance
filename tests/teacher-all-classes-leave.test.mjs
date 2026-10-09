import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const pdf = await readFile(new URL("../app/api/reports/pdf/route.ts", import.meta.url), "utf8");

test("Teacher Class reports default to an all-owned-Classes summary and retain particular views", () => {
  assert.match(page, /useState\("all"\)/);
  assert.match(page, /data\.user\.role==="TEACHER"\?"All My Classes":"All Classes"/);
  assert.match(page, /data\.classes\.reduce/);
  assert.match(page, /selectedId==="all"\?<ReportTable/);
  assert.match(page, /classReportView==="summary"/);
  assert.match(page, /classReportView==="monthly"/);
});

test("Teacher and effective Teacher View report data is scoped authoritatively", () => {
  assert.match(api, /const teacherFilter = user\.role === "TEACHER"/);
  assert.match(api, /class_teachers ct_access/);
  assert.match(pdf, /class_teachers report_team WHERE report_team\.class_id=c\.id AND report_team\.teacher_id=\?/);
  assert.doesNotMatch(pdf, /conditions\.push\("s\.teacher_id=\?"\)/);
});

test("manual and selected-row attendance corrections support Leave without regressing Present or Absent", () => {
  const live = page.match(/function LiveSession[\s\S]*?function HistoryDetail/)?.[0] ?? "";
  for (const status of ["PRESENT", "ABSENT", "LEAVE"]) {
    assert.match(live, new RegExp(`mark\\("${status}"`));
  }
  assert.match(live, /mark\("LEAVE", \[String\(row\.id\)\]\)/);
  assert.match(live, /mark\("LEAVE"\)\}>Leave/);
  assert.match(api, /\["PRESENT", "ABSENT", "LEAVE", "LATE", "PENDING"\]/);
  assert.match(api, /studentIds\.map\(String\)/);
});

test("Leave remains a distinct count in History, Class and Student reports, and PDF", () => {
  assert.match(api, /ar\.status='LEAVE'/);
  assert.match(page, /row\.status === "LEAVE"/);
  assert.match(page, /Present","Absent","Leave/);
  assert.match(pdf, /row\.status==="LEAVE"/);
  assert.match(pdf, /headers:\["Student","Present","Absent","Leave"\]/);
});
