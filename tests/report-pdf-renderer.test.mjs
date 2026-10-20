import assert from "node:assert/strict";
import test from "node:test";
import { makeReportPdf } from "../lib/report-pdf-renderer.mjs";

test("long mixed-language Class Student List stays within A4 and repeats table headers", () => {
  const students = Array.from({ length: 105 }, (_, index) => [
    String(index + 1),
    "-",
    `学生姓名很长用于排版检查 ${index + 1} English student name with a long description`,
  ]);
  const bytes = makeReportPdf(
    "Class Student List · Oct 2026 · 数学与自然科学超长班级名单导出标题检查",
    ["Schedule month: Oct 2026 · Current roster · Exported in Malaysia: 2026-10-07 12:34", "Teaching Team: 中文教师名字很长 and a deliberately long English teacher team metadata value"],
    [
      { heading: "空班级 Empty class with a long title 中文班级名称", meta: ["No active roster. Long metadata 中文内容需要按实际字体宽度换行。"], headers: ["No.", "Student Number", "Full Name"], rows: [["", "", "No enrolled students"]], widths: [42, 110, 359] },
      { heading: "第二个 Class 第二班", headers: ["No.", "Student Number", "Full Name"], rows: students, widths: [42, 110, 359], newPage: true },
      { heading: "第三个 Class 第三班", headers: ["No.", "Student Number", "Full Name"], rows: [["1", "-", "张三 Alex"]], widths: [42, 110, 359], newPage: true },
    ],
  );
  const pdf = Buffer.from(bytes).toString("latin1");
  const pageCount = (pdf.match(/\/Type \/Page\b/g) ?? []).length;
  const textPositions = Array.from(pdf.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm/g), (match) => [Number(match[1]), Number(match[2])]);

  assert.match(pdf,/Page 1 of/);
  assert.ok(pdf.startsWith("%PDF-1.4"));
  assert.ok(pageCount >= 4);
  assert.match(pdf, /\/F2 .* Tj ET\nBT \/F3/);
  assert.ok((pdf.match(/\(Student Number\) Tj ET/g) ?? []).length >= pageCount - 1);
  assert.equal((pdf.match(/2026-10-07 12:34/g) ?? []).length, 1);
  assert.ok(textPositions.filter(([,y])=>y!==20).every(([x, y]) => x >= 42 && x <= 553 && y >= 42 && y <= 806));
  assert.match(pdf, /\/MediaBox \[0 0 595 842\]/);
  assert.doesNotMatch(pdf, /FEFF[0-9A-F]{4}/);
});
test("calendar PDF keeps two-digit dates intact on one header row", () => {
  const days = Array.from({length:31}, (_,index) => String(index+1));
  const bytes = makeReportPdf("Class Attendance", [], [{
    heading:"Class A", headers:["Student Name", ...days],
    widths:[190, ...days.map(() => (758-190)/31)],
    rows:[["Student A", ...days.map(() => "")]],
  }], {landscape:true});
  const pdf = Buffer.from(bytes).toString("latin1");
  const positions = days.map(day => {
    const match = pdf.match(new RegExp(`1 0 0 1 [\\d.]+ ([\\d.]+) Tm \\(${day}\\) Tj`));
    assert.ok(match, `Date ${day} must not wrap into separate digits`);
    return match[1];
  });
  assert.equal(new Set(positions).size, 1);
});
