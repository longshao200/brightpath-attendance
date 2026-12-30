import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness} from './support/qr-workflow-runtime.mjs';
const count=async(h,table)=>(await h.exec(`SELECT COUNT(*) n FROM ${table}`)).results[0].n;
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} stable downloads, automatic activation, snapshot expiry, exact cutoff and manual session reuse`,async t=>{
 const h=await qrHarness(t,{pg});
 const issued=await h.issue();const token=issued.access_code;
 for(let i=0;i<10;i++){assert.equal((await h.issue()).access_code,token);const downloaded=await h.download(['lesson']);assert.equal(downloaded.status,200);assert.ok(downloaded.body.exports[0].url.endsWith(token));}
 assert.equal(await count(h,'attendance_sessions'),0);assert.equal(await count(h,'attendance_records'),0);
 h.clock('2026-10-19T09:59:59Z');assert.equal((await h.get(token)).status,410);
 h.clock('2026-10-19T10:00:00Z');let names=(await h.get(token)).body.students;assert.equal(names.length,3);assert.notEqual(names[1].selection,names[2].selection);
 assert.equal((await h.post({token,selection:'invalid'})).status,409);assert.equal(await count(h,'attendance_sessions'),0);
 assert.equal((await h.settings(30)).status,200);
 h.clock('2026-10-19T10:35:00Z');
 const submissions=await Promise.all(names.slice(1).map(st=>h.post({token,selection:st.selection})));assert.deepEqual(submissions.map(r=>r.status),[201,201],JSON.stringify(submissions));
 assert.equal(await count(h,'attendance_sessions'),1);assert.equal(await count(h,'attendance_records'),2);
 const activated=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(activated.duration_minutes,30);assert.match(String(activated.qr_expires_at),/2026-10-19T10:45:00/);
 h.clock('2026-10-19T10:40:00Z');assert.equal((await h.post({token,selection:names[1].selection})).body.alreadyRecorded,true);
 await h.settings(5);assert.equal((await h.issue()).access_code,token);assert.equal((await h.exec('SELECT first_check_in_at,qr_expires_at FROM lesson_qr_credentials')).results[0].first_check_in_at,activated.first_check_in_at);
 h.clock('2026-10-19T10:44:59Z');assert.equal((await h.download(['lesson'])).status,200);
 h.clock('2026-10-19T10:45:00Z');assert.equal((await h.get(token)).status,410);assert.equal((await h.post({token,selection:names[0].selection})).status,410);assert.equal((await h.download(['lesson'])).status,409);
 assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'OPEN');assert.equal(await count(h,'attendance_records'),2);
});
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} rollback, cancellation/restore revision and archive invalidate old PNGs`,async t=>{
 const h=await qrHarness(t,{pg});let token=(await h.issue()).access_code;const names=(await h.get(token)).body.students;
 h.failAt(7);assert.equal((await h.post({token,selection:names[0].selection})).status,500);assert.equal(await count(h,'attendance_sessions'),0);assert.equal((await h.exec('SELECT first_check_in_at FROM lesson_qr_credentials')).results[0].first_check_in_at,null);h.failAt(-1);
 await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='lesson'");assert.equal((await h.get(token)).status,410);
 await h.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='lesson'");assert.equal((await h.get(token)).status,410);
 let replacement=(await h.issue()).access_code;assert.notEqual(replacement,token);token=replacement;
 await h.exec("UPDATE lesson_instances SET start_time='18:01' WHERE id='lesson'");await h.exec("UPDATE lesson_instances SET start_time='18:00' WHERE id='lesson'");assert.equal((await h.get(token)).status,410);replacement=(await h.issue()).access_code;assert.notEqual(replacement,token);token=replacement;
 await h.exec("UPDATE classes SET status='ARCHIVED' WHERE id='class'");await h.exec("UPDATE classes SET status='ACTIVE' WHERE id='class'");assert.equal((await h.get(token)).status,410);assert.notEqual((await h.issue()).access_code,token);
});
test('Teacher A/B, outsider, Main Admin and retired legacy Substitute scope and settings ownership',async t=>{
 const h=await qrHarness(t);await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,substitute_teacher_id)VALUES('extra','class','alice','EXTRA','2026-10-19','19:00','19:30','sub')");
 h.actor({role:'TEACHER',teacherId:'outside'});assert.equal((await h.download(['lesson'])).status,403);
 h.actor({role:'TEACHER',teacherId:'bob'});assert.equal((await h.download(['lesson'])).status,200);await h.settings(30);assert.equal((await h.issue()).configured_minutes,15);
 // Owner decision 2026-10-09: the Substitute feature is retired. A saved legacy value grants no QR access or policy.
 h.actor({role:'TEACHER',teacherId:'alice'});assert.equal((await h.issue('extra')).configured_minutes,15);const legacySession=(await h.start('extra')).body.sessionId;assert.ok(legacySession);
 h.actor({id:'teacher-a-account',role:'TEACHER',teacherId:'sub'});await h.settings(20);assert.equal((await h.list()).status,403);assert.equal((await h.download(['extra'])).status,403);assert.equal((await h.start('extra')).status,403);
 assert.deepEqual(await h.deps.upcomingQrLessons({role:'TEACHER',teacherId:'sub'},'class'),[]);
 const denied=error=>error instanceof Response&&error.status===403,legacy={id:'teacher-a-account',role:'TEACHER',teacherId:'sub'};
 for(const act of [()=>h.issue('extra'),()=>h.deps.startDownloadQr(legacy,'extra'),()=>h.deps.resetLessonQr(legacy,'extra',legacySession),()=>h.deps.deactivateLessonQr(legacy,'extra'),()=>h.deps.activateLessonQr(legacy,'extra')])await assert.rejects(act,denied);
 assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'OPEN');
 h.actor({role:'MAIN_ADMIN',teacherId:null});assert.equal((await h.download(['lesson','extra'])).body.exports.length,2);assert.equal((await h.settings(5)).status,403);
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} configured durations, first legitimate QR record only, manual reuse and no automatic Finalize`,async t=>{
 const h=await qrHarness(t,{pg});
 await h.exec("UPDATE lesson_instances SET start_time='15:30',end_time='18:30' WHERE id='lesson'");h.clock('2026-10-19T07:35:00Z');
 for(const minutes of [5,10,15,20,30]){
  await h.exec('DELETE FROM attendance_records');await h.exec('DELETE FROM attendance_sessions');await h.exec('DELETE FROM lesson_qr_credentials');
  assert.equal((await h.settings(minutes)).status,200);assert.equal((await h.settings()).body.minutes,minutes);
  const token=(await h.issue()).access_code;const names=(await h.get(token)).body.students;
  assert.equal((await h.post({token,englishFullName:'Unenrolled'})).status,409);assert.equal((await h.post({token,englishFullName:'Same Name'})).status,409);
  assert.equal(await count(h,'attendance_sessions'),0);assert.equal((await h.exec('SELECT first_check_in_at FROM lesson_qr_credentials')).results[0].first_check_in_at,null);
  // An existing manual Session and Teacher Present must not start QR countdown.
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at)VALUES('manual','lesson','class','alice','manual-hash','manual-code','2026-10-19T10:45:00Z')");
  await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES('teacher-mark','manual','a','class','Same Name','PRESENT','MANUAL_CORRECTION')");
  const a=names.find((_,i)=>i===1);assert.equal((await h.post({token,selection:a.selection})).body.alreadyRecorded,true);assert.equal((await h.exec('SELECT first_check_in_at FROM lesson_qr_credentials')).results[0].first_check_in_at,null);
  assert.equal((await h.post({token,selection:names[0].selection})).status,201);
  const saved=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(saved.duration_minutes,minutes);assert.equal(new Date(saved.qr_expires_at).getTime(),Date.parse('2026-10-19T07:35:00Z')+minutes*60_000);
  assert.equal((await h.exec('SELECT id,status FROM attendance_sessions')).results[0].id,'manual');
  h.clock(new Date(saved.qr_expires_at).toISOString());assert.equal((await h.get(token)).status,410);assert.equal((await h.issue()).access_code,token);assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'OPEN');
  h.clock('2026-10-19T07:35:00Z');
 }
 for(const invalid of [-1,60,'15',null])assert.equal((await h.settings(invalid)).status,400);
});

test('unactivated hard cutoff, active enrolment revalidation, CLOSED/VOID sessions and batch bounds',async t=>{
 const h=await qrHarness(t);const token=(await h.issue()).access_code;const names=(await h.get(token)).body.students;
 await h.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='a'");assert.equal((await h.post({token,selection:names[1].selection})).status,409);assert.equal(await count(h,'attendance_sessions'),0);
 await h.exec("UPDATE students SET status='ARCHIVED' WHERE id='b'");assert.equal((await h.post({token,selection:names[2].selection})).status,409);assert.equal(await count(h,'attendance_sessions'),0);
 assert.equal((await h.download([])).status,400);assert.equal((await h.download(Array(201).fill('lesson'))).status,400);
 h.clock('2026-10-19T10:44:59Z');assert.equal((await h.download(['lesson'])).status,200);h.clock('2026-10-19T10:45:00Z');assert.equal((await h.get(token)).status,410);assert.equal((await h.download(['lesson'])).status,409);assert.equal(await count(h,'attendance_sessions'),0);
 h.clock('2026-10-19T10:00:00Z');await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,qr_token_hash,qr_access_code,expires_at,status)VALUES('closed','lesson','class','hash','code','2099-01-01','CLOSED')");
 for(const status of ['CLOSED','VOID']){await h.exec('UPDATE attendance_sessions SET status=?',[status]);assert.equal((await h.post({token,selection:names[0].selection})).status,410);assert.equal((await h.download(['lesson'])).status,409);assert.equal(await count(h,'attendance_records'),0);}
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} legacy migration preserves URL, expiry and historical records`,async t=>{
 const h=await qrHarness(t,{pg,legacy:true});const q=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(q.access_code,'legacy-token');assert.equal(new Date(q.qr_expires_at).toISOString(),'2026-10-19T10:30:00.000Z');
 assert.equal((await h.issue()).access_code,'legacy-token');h.clock('2026-10-19T10:30:00Z');assert.equal((await h.get('legacy-token')).status,410);assert.equal((await h.issue()).access_code,'legacy-token');assert.equal(await count(h,'attendance_sessions'),1);assert.equal(await count(h,'attendance_records'),0);
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} actual manual Start QR and automatic QR share session; expiry finalizes while preserving the saved Note`,async t=>{
 const h=await qrHarness(t,{pg});await h.settings(5);const printed=await h.issue();
 const opened=await h.app({action:'start_session',classId:'class',occurrenceId:'lesson',lessonDate:'2026-10-19'});assert.equal(opened.status,201,JSON.stringify(opened.body));assert.equal(opened.body.session.qr_access_code,printed.access_code);assert.equal((await h.exec('SELECT first_check_in_at FROM lesson_qr_credentials')).results[0].first_check_in_at,null);
 const names=(await h.get(printed.access_code)).body.students;assert.equal((await h.post({token:printed.access_code,selection:names[0].selection})).status,201);
 const sessionId=opened.body.session.id;assert.equal((await h.app({action:'start_session',classId:'class',occurrenceId:'lesson',lessonDate:'2026-10-19'})).body.session.id,sessionId);
 assert.equal((await h.app({action:'save_lesson_note',sessionId,lessonNote:'Protected QR lesson note',expectedLessonNote:''})).status,200);
 h.clock('2026-10-19T10:05:00Z');assert.equal((await h.get(printed.access_code)).status,410);
 assert.equal((await h.app({action:'set_attendance',sessionId,studentId:'a',status:'PRESENT'})).status,200);
 assert.equal((await h.app({action:'save_lesson_note',sessionId,lessonNote:'After expiry'})).status,409);
 const final=await h.app({action:'close_session',sessionId,lessonNote:'Protected QR lesson note',preserveSavedLessonNote:true});assert.equal(final.status,404,JSON.stringify(final.body));assert.equal((await h.exec('SELECT status,lesson_note FROM attendance_sessions')).results[0].status,'CLOSED');assert.equal((await h.exec('SELECT lesson_note FROM attendance_sessions')).results[0].lesson_note,'Protected QR lesson note');assert.equal(await count(h,'attendance_records'),3);assert.equal((await h.get(printed.access_code)).status,410);
});

test('unassigned TEAM policy resolves active responsible Teacher then earliest active saved team; downloading Teacher never changes it',async t=>{
 const h=await qrHarness(t);await h.settings(5);await h.exec("UPDATE lesson_instances SET teacher_id=NULL WHERE id='lesson'");await h.exec("UPDATE classes SET teacher_id=NULL WHERE id='class'");h.actor({role:'TEACHER',teacherId:'bob'});await h.settings(30);let issued=await h.issue();assert.equal(issued.policy_teacher_id,'alice');assert.equal(issued.configured_minutes,5);
 await h.exec("UPDATE teachers SET status='DISABLED' WHERE id='alice'");issued=await h.issue();assert.equal(issued.policy_teacher_id,'bob');assert.equal(issued.configured_minutes,30);
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} existing QR Present survives migration and legacy countdown can only shorten, never renew`,async t=>{
 const h=await qrHarness(t,{pg,legacy:true,legacyRecords:true});const before=(await h.exec("SELECT * FROM attendance_records WHERE id='legacy-record'")).results[0];const q=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(new Date(q.first_check_in_at).toISOString(),'2026-10-19T10:00:00.000Z');assert.equal(new Date(q.qr_expires_at).toISOString(),'2026-10-19T10:15:00.000Z');
 h.clock('2026-10-19T10:15:00Z');assert.equal((await h.get('legacy-token')).status,410);assert.equal((await h.issue()).access_code,'legacy-token');assert.deepEqual((await h.exec("SELECT * FROM attendance_records WHERE id='legacy-record'")).results[0],before);assert.equal(await count(h,'attendance_sessions'),1);
});

test('manual Start QR reissues an explicitly revoked credential without changing session, attendance or countdown',async t=>{
 const h=await qrHarness(t);const body={action:'start_session',classId:'class',occurrenceId:'lesson',lessonDate:'2026-10-19'};const initial=await h.app(body);assert.equal(initial.status,201);const sessionId=initial.body.session.id;const old=initial.body.session.qr_access_code;
 await h.exec('UPDATE lesson_qr_credentials SET revoked=1');const reopened=await h.app(body);assert.equal(reopened.status,200);assert.equal(reopened.body.session.id,sessionId);assert.notEqual(reopened.body.session.qr_access_code,old);assert.equal((await h.get(old)).status,404);assert.equal((await h.get(reopened.body.session.qr_access_code)).status,200);assert.equal(await count(h,'attendance_records'),0);assert.equal((await h.exec('SELECT first_check_in_at FROM lesson_qr_credentials')).results[0].first_check_in_at,null);
});

for(const change of ['enrolment','student'])test(`duplicate QR revalidates ${change} revoked after name lookup and never starts countdown`,async t=>{
 const h=await qrHarness(t);const opened=await h.app({action:'start_session',classId:'class',occurrenceId:'lesson',lessonDate:'2026-10-19'});const token=opened.body.session.qr_access_code;
 assert.equal((await h.app({action:'set_attendance',sessionId:opened.body.session.id,studentId:'a',status:'PRESENT'})).status,200);const name=(await h.get(token)).body.students[1];
 const batch=h.db.batch;h.db.batch=async statements=>{await h.exec(change==='enrolment'?"UPDATE enrolments SET status='INACTIVE' WHERE student_id='a'":"UPDATE students SET status='ARCHIVED' WHERE id='a'");return batch(statements);};
 assert.equal((await h.post({token,selection:name.selection})).status,410);assert.equal(await count(h,'attendance_sessions'),1);assert.equal(await count(h,'attendance_records'),1);assert.equal((await h.exec('SELECT first_check_in_at FROM lesson_qr_credentials')).results[0].first_check_in_at,null);
});

test('hard cutoff crossed inside first-check-in transaction rolls back Session and Present and returns normal expiry',async t=>{
 const h=await qrHarness(t);const token=(await h.issue()).access_code;const name=(await h.get(token)).body.students[0];h.clock('2026-10-19T10:44:59.999Z');
 const batch=h.db.batch;h.db.batch=statements=>batch(statements.map((statement,index)=>index===6?{run:async()=>{h.clock('2026-10-19T10:45:00Z');return statement.run();}}:statement));
 assert.equal((await h.post({token,selection:name.selection})).status,410);assert.equal(await count(h,'attendance_sessions'),0);assert.equal(await count(h,'attendance_records'),0);assert.equal((await h.exec('SELECT first_check_in_at FROM lesson_qr_credentials')).results[0].first_check_in_at,null);
});
