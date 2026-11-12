import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const page = await readFile(new URL('../components/workspace/brightpath-workspace.tsx', import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
function compile(source, dependencies, result) {
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  return new Function('require', ...Object.keys(dependencies), `const exports = {};\n${output}\nreturn ${result};`)(require, ...Object.values(dependencies));
}
const lesson = { occurrence_id: 'exact', occurrence_key: 'instance:exact', class_id: 'class', lesson_date: '2026-10-08', start_time: '20:00', end_time: '21:00', attendance_state: 'AVAILABLE' };
function harness(state = 'AVAILABLE', override = {}) {
  const opened = [], notices = [], requests = [];
  const source = page.slice(page.indexOf('  async function openReportLesson('), page.indexOf('  async function openDashboardAttendance('));
  const open = compile(source, {
    data: { history: [] }, setActiveSession: session => opened.push(session), setHistorySession: session => opened.push(session),
    showNotice: message => notices.push(message), load: async () => {},
    malaysiaLessonTiming: () => ({ active: state === 'AVAILABLE', ended: state === 'NOT_RECORDED' }),
    post: async payload => { requests.push(payload); return { session: { id: 'session', status: 'OPEN' } }; }, ...override,
  }, 'openReportLesson');
  return { open: row => open({ ...lesson, attendance_state: state, ...row }), opened, notices, requests };
}
test('reproduction: current Substitute duty opens QR Attendance for its exact occurrence', async () => {
  const h = harness(); await h.open();
  assert.equal(h.opened.length, 1);
  assert.equal(h.requests[0].occurrenceId, 'exact');
  assert.equal(h.requests[0].attendanceMode, 'QR');
});
test('reproduction: future Substitute duty explains why Attendance cannot yet start', async () => {
  const h = harness('UPCOMING'); await h.open();
  assert.equal(h.requests.length, 0);
  assert.match(h.notices[0] ?? '', /effective lesson time|not started/i);
});
test('ended duty starts Manual Attendance and OPEN/CLOSED preserve session and note', async () => {
  const h = harness('NOT_RECORDED'); await h.open(); assert.equal(h.requests[0].attendanceMode, 'MANUAL');
  const session = { id: 'historical', status: 'CLOSED', lesson_note: 'Keep original note', teacher_id: 'previous' };
  const closed = harness('CLOSED', { data: { history: [session] } }); await closed.open({ session_id: session.id });
  assert.deepEqual(closed.opened, [session]); assert.equal(closed.requests.length, 0);
  const live = harness('OPEN'); await live.open({ session: { ...session, status: 'OPEN' } });
  assert.equal(live.opened[0].lesson_note, session.lesson_note); assert.equal(live.requests.length, 0);
});
test('missing session, cancelled/replaced and API errors always produce feedback', async () => {
  for (const state of ['OPEN', 'CLOSED', 'CANCELLED', 'REPLACED']) { const h = harness(state); await h.open(); assert.equal(h.notices.length, 1); assert.equal(h.requests.length, 0); }
  const h = harness('AVAILABLE', { post: async () => { throw new Error('Lesson access denied.'); } }); await h.open(); assert.deepEqual(h.notices, ['Lesson access denied.']);
  const malformed = harness('AVAILABLE', { post: async () => ({}) }); await malformed.open(); assert.equal(malformed.notices.length, 1);
});

test('opening occurrence Attendance keeps roster inside session and updates no sibling or historical teacher',async()=>{
  const source=page.slice(page.indexOf('  async function post(payload:'),page.indexOf('  async function openReportLesson('));
  const exact={...lesson,teacher_id:null},sibling={...lesson,occurrence_id:'sibling',occurrence_key:'instance:sibling',teacher_id:'historical'};
  let current={sessions:[],attendanceLessons:[exact,sibling]};let refreshes=0;
  const session={id:'session',lesson_instance_id:'exact',teacher_id:'alice',status:'OPEN',roster:[{id:'student'}]};
  const post=compile(source,{dataVersion:{current:0},performance,api:async()=>({session,roster:session.roster,claimedOccurrence:{id:'exact',teacher_id:'alice'}}),
    localStorage:{setItem(){}},APP_MUTATION_SIGNAL:'signal',showNotice(){},applyAuthoritativeRoster:()=>assert.fail('Session roster cannot populate Class roster'),
    setData:update=>{current=update(current);},load:async()=>{refreshes++;return true;},
  },'post');
  await post({action:'start_session',classId:'class',occurrenceId:'exact'},false);
  assert.equal(current.attendanceLessons[0].teacher_id,'alice');assert.equal(current.attendanceLessons[0].session_id,'session');
  assert.equal(current.attendanceLessons[1],sibling);assert.equal(current.sessions[0],session);assert.equal(refreshes,1);
});
