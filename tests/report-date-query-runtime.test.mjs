import {reportDeps} from './support/report-runtime.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compile } from './support/route-runtime.mjs';
import { reportMonthWindow, slotOccursInReportMonth } from '../lib/report-month.mjs';
import { reportSlug } from '../lib/report-pdf-renderer.mjs';
const load = path => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replaceAll('export ', '');
const teacherModel = compile(load('../lib/teacher-report-model.ts'), {}, 'return {buildTeacherReport};');
const attendanceModel = compile(load('../lib/attendance-report-summary.ts'), reportDeps, 'return {buildStudentAttendanceSummary,formatAttendanceRate};');
function harness(role) {
  const queries = [], reports = [];
  const db = { prepare(sql) {
    const query = { sql, bindings: [] }; queries.push(query);
    return { bind(...bindings) { query.bindings = bindings; return this; }, async first() { return {id:"selected"}; }, async all() { return { results: [] }; } };
  } };
  const get = compile(load('../app/api/reports/pdf/route.ts'), {
    ...reportDeps,
    requireUser: async () => ({ role, teacherId: 'alice', actorRole: 'MAIN_ADMIN' }), getDb: () => db, Response,
    ...teacherModel, ...attendanceModel, reportMonthWindow, slotOccursInReportMonth, reportSlug,
    makeReportPdf: (title, meta) => { reports.push({ title, meta }); return new Uint8Array([37, 80, 68, 70]); },
  }, 'return GET;');
  return { queries, reports, get };
}
test('Class, Student and Teacher PDF routes retain inclusive start/end query parameters and period metadata', async () => {
  for (const type of ['class', 'student', 'teacher']) {
    const h = harness('MAIN_ADMIN');
    const response = await h.get(new Request(`https://example.test/api/reports/pdf?type=${type}&id=all&start=2026-09-28&end=2026-10-04`));
    assert.equal(response.status, 200); assert.match(h.reports[0].meta.join(' '), /Period: 2026-09-28 - 2026-10-04/);
    const datedQueries = h.queries.filter(query => query.sql.includes('lesson_date>=?'));
    assert.ok(datedQueries.length > 0);
    for (const query of datedQueries) assert.deepEqual(query.bindings.slice(0, 2), ['2026-09-28', '2026-10-04']);
    if (type !== 'teacher') {
      assert.match(datedQueries[0].sql, /s.status='CLOSED'/);
      assert.match(datedQueries[0].sql, /li.status NOT IN \('CANCELLED','REPLACED'\)/);
      assert.match(datedQueries[0].sql, /li.lesson_date<=\?/);
    }
  }
});
test('effective Teacher View remains saved-team/owner-scoped for Class/Student PDFs and cannot access Teacher PDFs', async () => {
  for (const type of ['class', 'student']) {
    const h = harness('TEACHER');
    const response = await h.get(new Request(`https://example.test/api/reports/pdf?type=${type}&id=selected&start=2026-10-11&end=2026-10-11`));
    assert.equal(response.status, 200);
    const dated=h.queries.find(query=>query.sql.includes("lesson_date>=?"));
    assert.match(dated.sql, /c.teacher_id=\?/);
    assert.match(dated.sql, /class_teachers report_team/);
    assert.deepEqual(dated.bindings.slice(-3), ['alice', 'alice', 'selected']);
    assert.deepEqual(dated.bindings.slice(0, 2), ['2026-10-11', '2026-10-11']);
  }
  const h = harness('TEACHER');
  assert.equal((await h.get(new Request('https://example.test/api/reports/pdf?type=teacher&start=2026-10-01&end=2026-10-31'))).status, 403);
  assert.equal(h.queries.length, 0); assert.equal(h.reports.length, 0);
});
