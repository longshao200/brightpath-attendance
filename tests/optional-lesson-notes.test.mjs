import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness} from './support/qr-workflow-runtime.mjs';
import {component,hooks,elements,primitives,text} from './support/component-runtime.mjs';

for(const pg of [false,true])for(const lessonNote of [undefined,'',' \n\t '])test(`${pg?'PostgreSQL':'SQLite'} Finalize with ${lessonNote===undefined?'omitted':'blank'} Note retains QR records and finalizes the remaining roster`,async t=>{
 const h=await qrHarness(t,{pg});const q=await h.issue();const names=(await h.get(q.access_code)).body.students;
 assert.equal((await h.post({token:q.access_code,selection:names[0].selection})).status,201);
 const before=(await h.exec('SELECT * FROM attendance_records')).results[0];const session=(await h.exec('SELECT * FROM attendance_sessions')).results[0];
 const closed=await h.app({action:'close_session',sessionId:session.id,...(lessonNote===undefined?{}:{lessonNote})});assert.equal(closed.status,200,JSON.stringify(closed));assert.equal(closed.body.session.status,'CLOSED');assert.equal(closed.body.session.lesson_note,null);
 const records=(await h.exec('SELECT * FROM attendance_records ORDER BY student_id')).results;assert.equal(records.length,3);assert.deepEqual(records.find(r=>r.id===before.id),before);assert.equal(records.filter(r=>r.status==='ABSENT'&&r.method==='FINALIZED').length,2);
 assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='lesson'")).results[0].status,'COMPLETED');assert.equal((await h.get(q.access_code)).status,410);
 assert.equal((await h.app({action:'close_session',sessionId:session.id})).status,404);
});
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} saved draft survives omitted Note; finalized editor adds/edits Note without reopening or touching Attendance`,async t=>{
 const h=await qrHarness(t,{pg});if(!pg)await h.exec('CREATE TABLE recovery_snapshots(entity_type text,entity_id text,snapshot_version integer,restore_status text)');
 const started=await h.app({action:'start_session',classId:'class',occurrenceId:'lesson',lessonDate:'2026-10-19'});const sessionId=started.body.session.id;
 assert.equal((await h.app({action:'save_lesson_note',sessionId,lessonNote:'Saved draft'})).status,200);
 const closed=await h.app({action:'close_session',sessionId});assert.equal(closed.status,200);assert.equal(closed.body.session.lesson_note,'Saved draft');
 const records=(await h.exec('SELECT * FROM attendance_records ORDER BY id')).results;const saved=(await h.exec('SELECT * FROM attendance_sessions')).results[0];
 for(const note of ['', 'Added after Finalize', 'Edited later']){
  const response=await h.app({action:'edit_closed_attendance',sessionId,records:[],lessonNote:note});assert.equal(response.status,200,JSON.stringify(response));assert.equal(response.body.session.status,'CLOSED');assert.equal(response.body.session.lesson_note,note||null);
  assert.deepEqual((await h.exec('SELECT * FROM attendance_records ORDER BY id')).results,records);
  const current=(await h.exec('SELECT * FROM attendance_sessions')).results[0];assert.equal(current.closed_at,saved.closed_at);assert.equal(current.opened_at,saved.opened_at);
 }
 h.actor({role:'TEACHER',teacherId:'outside'});assert.equal((await h.app({action:'edit_closed_attendance',sessionId,records:[],lessonNote:'Unauthorized'})).status,403);
 h.actor({role:'TEACHER',teacherId:'bob'});assert.equal((await h.app({action:'edit_closed_attendance',sessionId,records:[],lessonNote:'Peer note'})).status,200);
 assert.equal((await h.exec('SELECT * FROM attendance_sessions')).results[0].lesson_note,'Peer note');assert.deepEqual((await h.exec('SELECT * FROM attendance_records ORDER BY id')).results,records);
});

test('existing finalized editor saves only the Lesson Note with no Attendance changes or reopening action',async()=>{
 const page=await homePageSource();const source=page.slice(page.indexOf('function EditClosedAttendanceDialog('),page.indexOf('function TeacherEditDialog('));const state=hooks(),calls=[];
 const Dialog=component(source,{...primitives(source),...state,formatMalaysiaDate:value=>value,attendanceStatus:value=>value},'EditClosedAttendanceDialog');
 const props={session:{id:'closed',class_name:'Math',lesson_date:'2026-10-19',status:'CLOSED',lesson_note:null},records:[{id:'record',session_id:'closed',student_id:'student',status:'PRESENT',student_name:'A'}],save:async payload=>{calls.push(payload);},close(){}};
 const render=()=>{state.reset();return Dialog(props);};let tree=render();assert.ok(text(tree).includes('Attendance stays finalized'));assert.ok(text(tree).includes('Lesson Note (optional)'));
 elements(tree).find(el=>el.type==='Textarea').props.onChange({target:{value:'Late note'}});tree=render();await elements(tree).find(el=>el.type==='Button'&&text(el)==='Save Changes').props.onClick();
 assert.deepEqual(calls,[{action:'edit_closed_attendance',sessionId:'closed',lessonNote:'Late note',records:[]}]);
});
