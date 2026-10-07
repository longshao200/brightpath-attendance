import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Reports exposes a distinct current Class Student List with an applicable schedule month", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /\['class_students','Class Student List'\]/);
  assert.match(page, /aria-label="Class Student List month"/);
  assert.match(page, /type=class_students&id=.*&month=/);
  assert.match(page, /not a historical enrolment snapshot/);
});

test("Class Student List enforces owner and persisted Class relationship scope", async () => {
  const route = await read("app/api/reports/pdf/route.ts");
  const list = route.slice(route.indexOf('if(type==="class_students")'), route.indexOf('if(!start||!end'));
  assert.match(list, /c\.teacher_id=\?/);
  assert.match(list, /FROM class_teachers access_team/);
  assert.match(list, /class_slot_teachers access_slot_teacher/);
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
  assert.match(route, /Weekly Schedules:/);
  assert.match(route, /ws\.status='ACTIVE'/);
  assert.match(route, /teacher_name AS teacher_name|t\.english_name AS teacher_name/);
  assert.match(route, /Exported in Malaysia:/);
  assert.match(route, /Cache-Control":"private, no-store/);
  assert.match(route, /Class Student List - \$\{monthLabel\}/);
  assert.match(route, /brightpath-class-student-list-\$\{slug\(subject\)\}-\$\{month\}\.pdf/);
});

test("shared PDF renderer preserves CJK text, page breaks, wrapping and repeated continuation headers", async () => {
  const route = await read("app/api/reports/pdf/route.ts");
  assert.match(route, /UniGB-UCS2-H/);
  assert.match(route, /utf16Hex/);
  assert.match(route, /if\(y-height<42\)\{newPage\(\);text\(section\.heading\+" \(continued\)"/);
  assert.match(route, /header\(\)/);
  assert.match(route, /wrap\(detail,88\)/);
});
