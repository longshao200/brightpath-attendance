import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { reportMonthWindow, slotOccursInReportMonth } from "../lib/report-month.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

const reportDates=await readFile(new URL("../components/report-date-filter.tsx",import.meta.url),"utf8");

test("Reports exposes current Class Student List with a selected schedule month", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /\['class_students','Class Student List'\]/);
  assert.match(reportDates, /Choose schedule month/);
  assert.match(page, /monthOnly=\{reportType === "class_students"\}/);
  assert.match(page, /reportMonthLabel/);
  assert.match(page, /reportMonth, setReportMonth\] = useState\(today\.slice\(0, 7\)\)/);
  assert.match(page, /type=class_students&id=\$\{encodeURIComponent\(selectedId\)\}&month=\$\{encodeURIComponent\(reportMonth\)\}/);
  assert.match(page, /"Export PDF"/);
});

test("selected month bounds weekly schedules while roster remains current", () => {
  assert.deepEqual(reportMonthWindow("2026-10"), { start: "2026-10-01", end: "2026-10-31", label: "Oct 2026" });
  assert.equal(reportMonthWindow("2026-13"), null);
  assert.equal(slotOccursInReportMonth({ start_date: "2026-09-20", weekday: 1 }, "2026-10-01", "2026-10-31"), true);
  assert.equal(slotOccursInReportMonth({ start_date: "2026-10-30", weekday: 1 }, "2026-10-01", "2026-10-31"), false);
  assert.equal(slotOccursInReportMonth({ start_date: "2026-11-01", weekday: 1 }, "2026-10-01", "2026-10-31"), false);
});

test("Class Student List enforces owner and persisted Class relationship scope", async () => {
  const route = await read("app/api/reports/pdf/route.ts");
  const list = route.slice(route.indexOf('if(type==="class_students")'), route.indexOf('if(!start||!end'));
  assert.match(list, /c\.teacher_id=\?/);
  assert.match(list, /FROM class_teachers access_team/);
  assert.doesNotMatch(list, /class_slot_teachers access_slot_teacher/);
  assert.doesNotMatch(list, /substitute_teacher_id/);
  assert.match(list, /Class not found or access denied/);
  assert.match(list, /\{status:403\}/);
});

test("Class Student List exports active enrolment once per student and retains empty Classes", async () => {
  const route = await read("app/api/reports/pdf/route.ts");
  const list = route.slice(route.indexOf('if(type==="class_students")'), route.indexOf('if(!start||!end'));
  assert.match(list, /e\.status='ACTIVE' AND s\.status='ACTIVE'/);
  assert.match(list, /new Map\(enrolments\.results\.filter/);
  assert.match(list, /No enrolled students/);
  assert.match(list, /newPage:index>0/);
  assert.doesNotMatch(list, /s\.id[^\n]*Student Number/);
});

test("Class Student List contains Teaching Team, active slot and Malaysia export metadata", async () => {
  const route = await read("app/api/reports/pdf/route.ts");
  assert.match(route, /Teaching Team:/);
  assert.match(route, /Weekly Schedules \(/);
  assert.match(route, /ws\.status='ACTIVE'/);
  assert.match(route, /ws\.start_date<=\?/);
  assert.match(route, /Schedule month: .*Current roster/);
  assert.match(route, /class-student-list-\$\{reportSlug\(subject\)\}-\$\{month\}\.pdf/);
  assert.equal((route.match(/Exported in Malaysia:/g) ?? []).length, 1);
  assert.match(route, /teacher_name AS teacher_name|t\.english_name AS teacher_name/);
  assert.match(route, /Cache-Control":"private, no-store/);
});

test("shared PDF renderer preserves CJK text, page breaks, wrapping and repeated continuation headers", async () => {
  const renderer = await read("lib/report-pdf-renderer.mjs");
  assert.match(renderer, /UniGB-UCS2-H/);
  assert.match(renderer, /utf16Hex\(part\)/);
  assert.match(renderer, /getTextWidth\(part\)/);
  assert.match(renderer, /sectionHeading\(`\$\{section\.heading\} \(continued\)`\)/);
  assert.match(renderer, /tableHeader\(section\)/);
  assert.match(renderer, /wrap\(detail, TABLE_WIDTH, 8\)/);
});
