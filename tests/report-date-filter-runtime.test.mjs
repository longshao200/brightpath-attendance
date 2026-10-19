import {reportDeps} from './support/report-runtime.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
const dateSource = readFileSync(new URL('../components/report-date-filter.tsx', import.meta.url), 'utf8');
function compile(source, dependencies, result = 'exports') {
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  return new Function('require', ...Object.keys(dependencies), `const exports = {};\n${output}\nreturn ${result};`)(require, ...Object.values(dependencies));
}
function hooks() {
  const values = []; let index = 0;
  return {
    reset() { index = 0; },
    useState(initial) {
      const key = index++;
      if (!(key in values)) values[key] = typeof initial === 'function' ? initial() : initial;
      return [values[key], value => { values[key] = typeof value === 'function' ? value(values[key]) : value; }];
    },
  };
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object' || !tree.props) return [];
  return [tree, ...nodes(tree.props.children)];
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join('');
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  return tree?.props ? text(tree.props.children) : '';
}
function find(tree, predicate) {
  const found = nodes(tree).find(predicate);
  assert.ok(found, 'Expected control is rendered'); return found;
}
function button(tree, label) { return find(tree, node => node.type === 'button' && (node.props['aria-label'] === label || text(node) === label)); }
const helpers = compile(page.slice(page.indexOf('function addIsoDays('), page.indexOf('class ApiError ')), {
  getMalaysiaDefaults: () => ({ date: '2026-10-11' }),
}, '({addIsoDays, weekForDate, formatWeekRange})');
const teacherModel = compile(readFileSync(new URL('../lib/teacher-report-model.ts', import.meta.url), 'utf8'), {});
const attendanceModel = compile(readFileSync(new URL('../lib/attendance-report-summary.ts', import.meta.url), 'utf8').replace(/^import .*;\n/gm,''), reportDeps);
const dateModel = compile(readFileSync(new URL('../lib/malaysia-date-time.ts', import.meta.url), 'utf8'), {});

function harness(role = 'MAIN_ADMIN', today = '2026-10-11') {
  const panelState = hooks(), dateState = hooks();
  const dateRequire = name => name === 'react' ? { useState: dateState.useState } : name.startsWith('@/components/ui/') ?
    { Button: 'button', Input: 'input', Popover: 'popover', PopoverTrigger: 'trigger', PopoverContent: 'content' } : require(name);
  const output = ts.transpileModule(dateSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const dateExports = {};
  new Function('require', 'exports', output)(dateRequire, dateExports);
  const { ReportDateFilter } = dateExports;
  const requests = [], downloads = [], errors = [];
  const panel = compile(page.slice(page.indexOf('function ReportsPanel('), page.indexOf('function ReportTable(')), {
    ...reportDeps, useState: panelState.useState, ...helpers, ...teacherModel, ...attendanceModel, ...dateModel,
    getMalaysiaDefaults: () => ({ date: today }), ReportDateFilter,
    Button: 'button', Input: 'input', Select: 'select', SelectTrigger: 'trigger', SelectValue: 'value', SelectContent: 'content', SelectItem: 'option',
    ExportFileButton:'export-button',MonthlyAttendanceTable:'monthly-table',downloadReport:async url=>{requests.push(new URL(url,'https://example.test'));downloads.push('selected-report.pdf');},ReportTable: 'report-table', StatusPill: 'status', EmptyState: 'empty', Download: () => null, BarChart3: () => null, Search:()=>null, BookOpen:()=>null, UserRound:()=>null, Users:()=>null, GraduationCap:()=>null,
    fetch: async url => { requests.push(new URL(url, 'https://example.test')); return new Response(new Blob(['%PDF-fixture'], { type: 'application/pdf' }), { headers: { 'content-disposition': 'attachment; filename="selected-report.pdf"' } }); },
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
    document: { createElement: () => ({ click() { downloads.push(this.download); }, remove() {} }), body: { appendChild() {} } },
    window: { setTimeout() {} },
  }, 'ReportsPanel');
  const row = (date, status = 'PRESENT', lessonStatus = 'ACTIVE') => ({ lesson_date: date, lesson_status: lessonStatus, class_id: 'math', class_name: 'Math', teacher_id: 'alice', teacher_name: 'Alice', student_id: 'student', student_name: 'Student', session_id: date + lessonStatus, status });
  const data = {
    user: { role, teacherId: 'alice' }, teachers: [{ id: 'alice', english_name: 'Alice', status: 'ACTIVE' }],
    classes: [{ id: 'math', name: 'Math', subject: 'Math', teacher_id: 'alice', teacher_name: 'Alice', start_date: '2026-01-01', weekly_day: 0, start_time: '10:00', end_time: '11:00' }],
    historyRecords: [row('2026-09-30'), row('2026-10-04'), row('2026-10-11', 'LATE'), row('2026-10-12'), row('2026-10-11', 'ABSENT', 'CANCELLED'), row('2026-10-11', 'ABSENT', 'REPLACED')],
    students:[],upcoming: [], attendanceLessons: [], sessions: [], history: [],
    classStudents: [{ class_id: 'math', english_full_name: 'Current Student', level: 'S3', enrolment_status: 'ACTIVE', student_status: 'ACTIVE' }],
  };
  function render() { panelState.reset(); return panel({ data, openHistory() {}, openLesson: async () => {}, reportError: message => errors.push(message) }); }
  function dates() { dateState.reset(); return ReportDateFilter(find(render(), node => node.type === ReportDateFilter).props); }
  return {
    render, dates, requests, downloads, errors, data,
    choose(label) { button(render(), label).props.onClick(); },
    click(label) { button(dates(), label).props.onClick(); },
    month(value) { find(dates(), node => node.type === 'input' && node.props.type === 'month').props.onChange({ target: { value } }); },
    period() { return find(render(), node => node.type === ReportDateFilter).props; },
    async pdf() { await find(render(),node=>node.type==='export-button').props.onExport(); assert.deepEqual(errors, []); return requests.at(-1).searchParams; },
  };
}

for (const mode of ['Teacher']) {
  test(`${mode}: current-month default, quick selections and existing custom ranges reach the PDF unchanged`, async () => {
    const h = harness(); h.choose(mode);
    assert.equal(h.period().label, 'Oct 2026'); assert.equal(h.period().period, 'month');
    let p = await h.pdf(); assert.equal(p.get('type'), mode.toLowerCase()); assert.equal(p.get('id'), 'all'); assert.equal(p.get('start'), '2026-10-01'); assert.equal(p.get('end'), '2026-10-31');
    h.click('Today'); p = await h.pdf(); assert.equal(p.get('start'), '2026-10-11'); assert.equal(p.get('end'), '2026-10-11');
    h.click('This Week'); p = await h.pdf(); assert.equal(p.get('start'), '2026-10-05'); assert.equal(p.get('end'), '2026-10-11');
    h.click('Custom');
    const inputs = nodes(h.dates()).filter(node => node.type === 'input' && node.props.type === 'date');
    inputs[0].props.onChange({ target: { value: '2026-09-28' } }); inputs[1].props.onChange({ target: { value: '2026-10-04' } });
    p = await h.pdf(); assert.equal(p.get('start'), '2026-09-28'); assert.equal(p.get('end'), '2026-10-04');
    h.click('This Month'); p = await h.pdf(); assert.equal(p.get('start'), '2026-10-01'); assert.equal(p.get('end'), '2026-10-31');
    assert.equal(p.has('month'), false); assert.equal(h.downloads.at(-1), 'selected-report.pdf');
  });
}

test('Week/Month changes retain the selected month; calendar navigation handles leap months and year boundaries', async () => {
  const h = harness(); h.month('2024-02');
  let p = await h.pdf(); assert.equal(p.get('end'), '2024-02-29');
  h.click('Week'); p = await h.pdf(); assert.equal(p.get('start'), '2026-10-05');
  assert.equal(nodes(h.dates()).filter(node => node.props['aria-label']?.includes('report month')).length, 0);
  h.click('Month'); assert.equal(h.period().label, 'Feb 2024');
  h.month('2026-12'); h.click('Next report month'); assert.equal(h.period().label, 'Jan 2027');
  p = await h.pdf(); assert.equal(p.get('start'), '2027-01-01'); assert.equal(p.get('end'), '2027-01-31');
  h.click('Previous report month'); assert.equal(h.period().label, 'Dec 2026');
  h.month(''); assert.equal(h.period().label, 'Dec 2026');
});

test('Class Student List exposes only months, exports only month query, and preserves the current roster and other reports period', async () => {
  const h = harness(); h.click('Week'); h.choose('Class Student List');
  assert.equal(h.period().monthOnly, true); assert.equal(h.period().label, 'Oct 2026');
  const visible = nodes(h.dates()).filter(node => node.type === 'button').map(text);
  assert.ok(visible.includes('This Month')); for (const label of ['Today', 'This Week', 'Week', 'Month', 'Custom']) assert.ok(!visible.includes(label));
  h.month('2026-11'); const p = await h.pdf();
  assert.deepEqual(Object.fromEntries(p), { type: 'class_students', id: 'all', month: '2026-11',q:'' });
  const select = find(h.render(), node => node.type === 'select'); select.props.onValueChange('math');
  const table = find(h.render(), node => node.type === 'report-table'); assert.deepEqual(table.props.rows, [['Current Student']]);
  assert.equal((await h.pdf()).get('id'), 'math');
  h.choose('Class'); assert.equal(h.period().period, 'week');
  h.choose('Class Student List'); h.click('This Month'); assert.equal(h.period().label, 'Oct 2026');
});

test('Teacher report permissions and entity scopes are unchanged, including effective Teacher View', async () => {
  const h = harness('TEACHER');
  assert.ok(!nodes(h.render()).some(node => node.type === 'button' && text(node) === 'Teacher'));
  for (const [mode, scopeLabel] of [['Class', 'All My Classes'], ['Student', 'All My Students'], ['Class Student List', 'All My Classes']]) {
    h.choose(mode); assert.ok(nodes(h.render()).some(node => node.type === 'option' && text(node) === scopeLabel));
    find(h.render(), node => node.type === 'select').props.onValueChange('id with space/&');
    assert.equal((await h.pdf()).get('id'), 'id with space/&');
  }
});

test('date choices preserve report results: exclude future, cancelled and replaced attendance and keep Late counted as Present', () => {
  const h = harness();
  const rows = () => nodes(h.render()).filter(node=>node.type==='monthly-table').flatMap(node=>node.props.group.rows);
  assert.equal(rows()[0].cells[3].value,'P'); assert.equal(rows()[0].cells[10].value,'P');assert.equal(rows()[0].cells[11].value,'');
  h.click('Week');assert.equal(rows()[0].cells.length,7);assert.equal(rows()[0].cells[6].value,'P');
  h.click('Month');h.month('2026-09');assert.equal(rows()[0].cells[29].value,'P');
});

test('all report defaults follow the supplied Malaysia date across a month/year boundary', async () => {
  const h = harness('MAIN_ADMIN', '2027-01-01');
  assert.equal(h.period().label, 'Jan 2027');
  assert.equal((await h.pdf()).get('end'), '2027-01-31');
  h.click('Week'); const p = await h.pdf(); assert.equal(p.get('start'), '2026-12-28'); assert.equal(p.get('end'), '2027-01-03');
  h.choose('Class Student List'); assert.equal((await h.pdf()).get('month'), '2027-01');
});

for(const role of ['MAIN_ADMIN','TEACHER'])test(`${role}: inline week navigation/picker exports the selected inclusive week and switching Week resets to current week`,async()=>{
 const h=harness(role);h.click('Week');h.click('Previous report week');let p=await h.pdf();assert.equal(p.get('start'),'2026-09-28');assert.equal(p.get('end'),'2026-10-04');
 h.click('Next report week');p=await h.pdf();assert.equal(p.get('start'),'2026-10-05');assert.equal(p.get('end'),'2026-10-11');
 find(h.dates(),node=>node.type==='input'&&node.props['aria-label']==='Choose report week').props.onChange({target:{value:'2026-12-31'}});p=await h.pdf();assert.equal(p.get('start'),'2026-12-28');assert.equal(p.get('end'),'2027-01-03');
 h.click('Month');h.click('Week');p=await h.pdf();assert.equal(p.get('start'),'2026-10-05');assert.equal(p.get('end'),'2026-10-11');
});

for (const role of ['MAIN_ADMIN','TEACHER']) test(`${role}: All Classes preview includes every supplied authorized current roster and empty Class, deduplicated by identity`, () => {
 const h=harness(role);h.data.classes.push({...h.data.classes[0],id:'empty',name:'Empty Class'});
 h.data.classStudents[0].student_id='student';h.data.classStudents.push({...h.data.classStudents[0]});h.choose('Class Student List');
 const rosters=nodes(h.render()).filter(node=>node.type==='article');assert.equal(rosters.length,2);
 const ordered=[rosters.find(row=>text(row).includes('Math')),rosters.find(row=>text(row).includes('Empty Class'))];const tables=ordered.map(row=>find(row,node=>node.type==='report-table'));assert.equal(tables[0].props.rows.length,1);assert.deepEqual(tables[0].props.rows[0],['Current Student']);assert.deepEqual(tables[1].props.rows,[]);
});

for(const mode of ['Class','Student'])test(`${mode}: only Month/Week and shared grid, substring search/highlight preserve period and target`,async()=>{
 const h=harness();h.choose(mode);assert.equal(h.period().attendanceOnly,true);const buttons=nodes(h.dates()).filter(node=>node.type==='button').map(text);for(const label of ['Today','Custom','This Week','This Month'])assert.ok(!buttons.includes(label));assert.ok(buttons.includes('Week')&&buttons.includes('Month'));
 find(h.render(),node=>node.type==='select').props.onValueChange(mode==='Class'?'math':'student');const before=await h.pdf();h.choose(mode==='Class'?'Search Classes':'Search Students');
 const input=()=>find(h.render(),node=>node.type==='input'&&node.props['aria-label']===`Search ${mode==='Class'?'Class names':'Student names'}`);
 input().props.onChange({target:{value:mode==='Class'?'aTh':'sTu'}});assert.equal(nodes(h.render()).filter(node=>node.type==='article').length,1);assert.equal(text(find(h.render(),node=>node.type==='mark')),mode==='Class'?'ath':'Stu');
 let p=await h.pdf();assert.equal(p.get('start'),before.get('start'));assert.equal(p.get('id'),before.get('id'));assert.equal(p.get('q'),mode==='Class'?'aTh':'sTu');h.click('Week');assert.equal(input().props.value,mode==='Class'?'aTh':'sTu');assert.equal(find(h.render(),node=>node.type==='monthly-table').props.group.days.length,7);
 input().props.onChange({target:{value:mode==='Class'?'Student':'Math'}});assert.equal(nodes(h.render()).filter(node=>node.type==='article').length,0);assert.match(text(h.render()),/No matching/);h.choose('Clear report search');assert.equal(input().props.value,'');assert.equal((await h.pdf()).get('id'),before.get('id'));
});
