import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';

const page = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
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

test('Substitute duty callback resolves exact occurrence from attendanceLessons rather than a same-date sibling', async () => {
  const source = page.match(/openAttendance=\{async\(\)=>\{([\s\S]*?)\}\}\/>/)?.[1];
  assert.ok(source);
  const h=harness(), sibling={ ...lesson,occurrence_id:'sibling',occurrence_key:'instance:sibling' };
  const openDuty=compile(`async function openDuty() { ${source} }`, {
    data:{attendanceLessons:[sibling,lesson]},selectedSubstituteDuty:{occurrence_id:'exact'},openReportLesson:h.open,showNotice:message=>h.notices.push(message),
  },'openDuty');
  await openDuty(); assert.equal(h.requests[0].occurrenceId,'exact'); assert.equal(h.opened.length,1);
  const missing=compile(`async function openDuty() { ${source} }`,{data:{attendanceLessons:[sibling]},selectedSubstituteDuty:{occurrence_id:'missing'},openReportLesson:()=>assert.fail('Sibling must not open'),showNotice:message=>h.notices.push(message)},'openDuty');
  await missing();assert.match(h.notices.at(-1),/exact lesson.*no longer available/i);
});
test('Substitute duty displays loading until attendance callback settles and reports thrown errors', async () => {
  const source=page.slice(page.indexOf('  async function attend()'),page.indexOf('  async function downloadRoster()'));
  let finish;const pending=new Promise(resolve=>{finish=resolve;});const states=[],notices=[];
  const attend=compile(source,{attendanceLock:{current:false},attendanceBusy:false,busy:false,setAttendanceBusy:value=>states.push(value),openAttendance:()=>pending,notify:message=>notices.push(message)},'attend');
  const opening=attend();assert.deepEqual(states,[true]);finish();await opening;assert.deepEqual(states,[true,false]);
  const failure=compile(source,{attendanceLock:{current:false},attendanceBusy:false,busy:false,setAttendanceBusy:value=>states.push(value),openAttendance:async()=>{throw new Error('Exact occurrence denied.');},notify:message=>notices.push(message)},'attend');
  await failure();assert.deepEqual(notices,['Exact occurrence denied.']);assert.equal(states.at(-1),false);
  const locked=compile(source,{attendanceLock:{current:false},attendanceBusy:true,busy:false,setAttendanceBusy:()=>assert.fail('Already loading'),openAttendance:()=>assert.fail('Duplicate request')},'attend');await locked();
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


test('Substitute duty loading renders a disabled Attendance / Lesson Note button', () => {
  const source=page.slice(page.indexOf('function SubstituteDutyDialog('),page.indexOf('function ReportsPanel('));
  let stateIndex=0;
  const wrapper=({children})=>children,icon=()=>null;
  const Dialog=compile(source,{useRef:initial=>({current:initial}),useState:initial=>[stateIndex++===2?true:initial,()=>{}],malaysiaLessonTiming:()=>({ended:false}),formatMalaysiaDate:()=> '8 Oct',
    ...Object.fromEntries(['Dialog','DialogContent','DialogHeader','DialogTitle','DialogDescription','AlertDialog','AlertDialogContent','AlertDialogHeader','AlertDialogTitle','AlertDialogDescription','AlertDialogFooter'].map(name=>[name,wrapper])),
    Button:'button',AlertDialogCancel:'button',Download:icon,CalendarX:icon,
  },'SubstituteDutyDialog');
  const html=renderToStaticMarkup(Dialog({duty:{...lesson,status:'ACTIVE'},post:async()=>{},openAttendance:async()=>{},close(){},notify(){}}));
  assert.match(html,/<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>Opening Attendance…<\/button>/);
});

test('Substitute duty rejects duplicate clicks before React renders the busy state, then allows retry',async()=>{
  const source=page.slice(page.indexOf('  async function attend()'),page.indexOf('  async function downloadRoster()'));
  let finish;const pending=new Promise(resolve=>{finish=resolve;});let requests=0;
  const attend=compile(source,{attendanceBusy:false,busy:false,attendanceLock:{current:false},setAttendanceBusy(){},openAttendance:()=>{requests++;return pending;},notify(){}},'attend');
  const first=attend(),second=attend();assert.equal(requests,1);finish();await Promise.all([first,second]);
  await attend();assert.equal(requests,2);
});
