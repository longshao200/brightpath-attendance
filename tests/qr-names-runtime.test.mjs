import {qrHarness} from './support/qr-workflow-runtime.mjs';
import {sha256} from '../lib/password-security.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { component, hooks, elements, primitives, text } from './support/component-runtime.mjs';
const pageSource = (await readFile(new URL('../app/qr/page.tsx', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '').replace('export default ', '');
async function harness(t) {
  const h=await qrHarness(t);await h.issue();
  await h.exec("UPDATE lesson_qr_credentials SET token_hash=?,access_code='token'",[await sha256('token')]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at)VALUES('session','lesson','class','alice',?,'token','2099-01-01')",[await sha256('token')]);
  return {sqlite:h.sqlite,call:body=>h.post({token:'token',englishFullName:'Same Name',...body}),get:()=>h.get('token').then(r=>Response.json(r.body,{status:r.status})),selection:async index=>(await h.get('token')).body.students[index].selection};
}
test('same-name QR requires a session-scoped opaque selection, not school/level or first name match',async t=>{
  const h=await harness(t);const ambiguous=await h.call({});assert.equal(ambiguous.status,409);assert.equal(ambiguous.body.code,'NAME_SELECTION_REQUIRED');
  const roster=await(await h.get()).json();assert.equal(roster.students.filter(row=>row.englishFullName==='Same Name').length,2);assert.notEqual(roster.students[1].selection,roster.students[2].selection);
  assert.ok(roster.students.every(row=>/^[0-9a-f]{64}$/.test(row.selection)));assert.doesNotMatch(JSON.stringify(roster),/School A|School B|studentId|studentNumber|normalized/);
  assert.equal((await h.call({school:'School B',level:'F4',studentId:'b'})).status,409);
  assert.equal((await h.call({selection:await h.selection(2)})).status,201);assert.equal(h.sqlite.prepare('SELECT student_id FROM attendance_records').get().student_id,'b');
});
test('repeat and simultaneous QR submissions remain one record per student/session and preserve Teacher correction and QR provenance',async t=>{
  const h=await harness(t);const responses=await Promise.all([h.call({selection:await h.selection(1)}),h.call({selection:await h.selection(1)})]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get().n,1);
  h.sqlite.exec("UPDATE attendance_records SET status='ABSENT'");const before=h.sqlite.prepare('SELECT * FROM attendance_records').get();
  const again=await h.call({selection:await h.selection(1)});assert.equal(again.status,200);assert.equal(again.body.alreadyRecorded,true);assert.equal(again.body.status,'ABSENT');assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').get(),before);
});
test('identical name/school/level remains ambiguous and closed session rejects writes',async t=>{
  const h=await harness(t);h.sqlite.exec("UPDATE students SET school='School A' WHERE id IN ('a','b')");assert.equal((await h.call({})).status,409);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get().n,0);
  const choice=await h.selection(1);h.sqlite.exec("UPDATE attendance_sessions SET status='CLOSED'");assert.equal((await h.call({selection:choice})).status,410);
});

test('QR may fill an untouched PENDING placeholder, while enrolment and student status are mandatory',async t=>{
 const h=await harness(t);h.sqlite.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,status,student_name_snapshot)VALUES('pending','session','a','class','PENDING','Same Name')");
 assert.equal((await h.call({selection:await h.selection(1)})).status,201);assert.equal(h.sqlite.prepare("SELECT method FROM attendance_records WHERE id='pending'").get().method,'QR');
 h.sqlite.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='b'");assert.equal((await h.call({selection:'invalid-choice'})).status,409);
 h.sqlite.exec("UPDATE students SET status='ARCHIVED' WHERE id='a'");assert.equal((await h.call({selection:'expired-choice'})).status,409);
});


test('QR GET lists only current active enrolled names and selection uses the existing check-in workflow', async t => {
  const h = await harness(t);
  h.sqlite.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='b'; INSERT INTO classes(id,name,subject,weekly_day,start_date,start_time,end_time)VALUES('other-class','Other','Math',1,'2026-10-19','18:00','18:30'); INSERT INTO enrolments(id,class_id,student_id,status)VALUES('other-e','other-class','unenrolled','ACTIVE'); UPDATE students SET status='ARCHIVED' WHERE id='other'");
  const response = await h.get();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.students.length,1);assert.equal(body.students[0].englishFullName,'Same Name');assert.ok(body.students[0].selection);
  assert.equal((await h.call({ englishFullName: body.students[0].englishFullName })).status, 201);
  h.sqlite.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='a'");
  const duringGrace=await h.get();assert.equal(duringGrace.status,200,'ALL MARKED keeps Attendance OPEN during grace');
  assert.deepEqual((await duringGrace.json()).students,[],'removed students are not exposed during grace');
  assert.equal((await h.call({ selection:body.students[0].selection })).status,409,'removed students cannot check in during grace');
});

test('closed, expired and invalid QR links do not expose enrolled names', async t => {
  const h = await harness(t);
  for (const sql of ["UPDATE attendance_sessions SET status='CLOSED'", "UPDATE attendance_sessions SET status='OPEN'; UPDATE lesson_qr_credentials SET qr_expires_at='2000-01-01'", "DELETE FROM lesson_qr_credentials"]) {
    h.sqlite.exec(sql);
    const response = await h.get();
    assert.ok([404, 410].includes(response.status));
    assert.equal((await response.json()).students, undefined);
  }
});

test('actual QR page loads enrolled names, requires explicit choice, and submits only the opaque session selection', async t => {
  const h = await harness(t);
  const longName = 'Alexandra Elizabeth Montgomery A Very Long Fully Registered English Student Name';
  h.sqlite.prepare("UPDATE students SET english_full_name=?, normalized_english_name=? WHERE id='other'").run(longName, longName.toLowerCase());
  const state = hooks();
  let effect;
  let pendingLoad;
  const requests = [];
  const render = component(pageSource, {
    ...primitives(pageSource), ...state,
    useEffect: callback => { effect ??= callback; },
    window: { location: { search: '?token=token' }, setTimeout: callback => { callback(); return 1; }, clearTimeout() {}, setInterval(){return 2;}, clearInterval(){}, addEventListener(){}, removeEventListener(){} },
    document:{addEventListener(){},removeEventListener(){},visibilityState:"visible"},
    fetch: async (url, options) => {
      if (options?.method !== 'POST') { assert.equal(options.cache,'no-store'); pendingLoad=h.get(); return pendingLoad; }
      const body = JSON.parse(options.body);
      requests.push(body);
      const result = await h.call(body);
      return { ok: result.status < 400, json: async () => result.body };
    },
    FormData: class { constructor(form) { this.form = form; } get() { return this.form.name ?? ''; } },
    formatMalaysiaDate: () => '10/10/2026', formatMalaysiaTime: () => '18:01',
  }, 'QrAttendancePage');
  const draw = () => { state.reset(); return render(); };
  draw(); effect();
  await pendingLoad;
  await new Promise(resolve => setImmediate(resolve));
  let tree = draw();
  const picker = () => elements(tree).find(node => node.type === 'QrStudentNamePicker');
  assert.equal(picker().props.students.length,3);
  assert.equal(picker().props.selected,null);
  assert.equal(elements(tree).find(node=>node.type==='Button'&&text(node)==='Confirm Attendance').props.disabled,true);
  assert.equal(elements(tree).filter(node => node.props.name === 'school' || node.props.name === 'level').length, 0);
  const submit = async name => elements(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {}, currentTarget: { name } });
  await submit('');
  tree = draw();
  assert.match(text(tree), /Please select your name/);
  assert.equal(requests.length, 0);
  picker().props.onSelect(picker().props.students.findIndex(row=>row.englishFullName===longName));
  tree = draw();
  assert.notEqual(picker().props.selected,null);
  assert.equal(elements(tree).find(node=>node.type==='Button'&&text(node)==='Confirm Attendance').props.disabled,false);
  await submit(longName);
  tree = draw();
  assert.match(text(tree), /Attendance Recorded/);
  assert.match(text(tree), /You are marked present/);
  assert.equal(requests.length,1);assert.deepEqual(Object.keys(requests[0]).sort(),['selection','token']);assert.match(requests[0].selection,/^[0-9a-f]{64}$/);
  assert.equal(h.sqlite.prepare('SELECT student_id, method, status FROM attendance_records').get().student_id, 'other');
  const saved = h.sqlite.prepare('SELECT * FROM attendance_records').get();
  assert.equal(saved.method, 'QR');
  assert.equal(saved.status, 'PRESENT');
});

test('opaque QR choice is scoped to session and rejects tampering or revoked enrolment without recording attendance',async t=>{
 const h=await harness(t),choice=await h.selection(1);
 assert.equal((await h.call({selection:choice.slice(0,63)+'x'})).status,409);
 h.sqlite.exec("UPDATE lesson_qr_credentials SET revoked=1");assert.equal((await h.call({selection:choice})).status,410);
 assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get().n,0);
});
