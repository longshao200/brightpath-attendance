import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness,compile,read} from './support/qr-workflow-runtime.mjs';

async function replace(h,id='replacement',date='2026-10-20') {
 await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='lesson'");
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id,original_occurrence_date) VALUES(?,'class','bob','REPLACEMENT',?,'19:00','20:00','lesson','2026-10-19')",[id,date]);
}
const count=async(h,table)=>(await h.exec(`SELECT COUNT(*) AS n FROM ${table}`)).results[0].n;
for(const pg of [false,true]) for(const [platform,other] of [['ZOOM',null],['GOOGLE_MEET',null],['MICROSOFT_TEAMS',null],['OTHER','Physical'],['OTHER','Custom']]) {
 test(`${pg?'PostgreSQL':'SQLite'} ${other??platform}: original printed QR automatically follows Replacement; Extra stays independent`,async t=>{
  const h=await qrHarness(t,{pg});
  if(!pg){await h.exec('ALTER TABLE classes ADD COLUMN platform_type text');await h.exec('ALTER TABLE classes ADD COLUMN platform_other_name text');}
  await h.exec('UPDATE classes SET platform_type=?,platform_other_name=?',[platform,other]);
  const original=(await h.issue()).access_code;
  await replace(h);
  // No teacher download/Start QR is needed to activate the old printed identity.
  assert.equal((await h.get(original)).status,410);
  assert.equal(await count(h,'attendance_sessions'),0);
  const replacement=await h.issue('replacement');assert.equal(replacement.access_code,original);
  assert.equal(await count(h,'lesson_qr_credentials'),1);
  assert.equal(replacement.qr_identity_id,'lesson');assert.equal(replacement.qr_active_lesson_id,'replacement');
  const download=await h.download(['replacement']);assert.equal(download.status,200,JSON.stringify(download));
  assert.ok(download.body.exports[0].url.endsWith(original));assert.equal(download.body.exports[0].lessonDate,'2026-10-20');assert.equal(download.body.exports[0].startTime.slice(0,5),'19:00');
  h.clock('2026-10-20T10:59:59Z');assert.equal((await h.get(original)).status,410);
  h.clock('2026-10-20T11:00:00Z');const roster=await h.get(original);assert.equal(roster.status,200);assert.equal(roster.body.session.type,'REPLACEMENT');
  assert.equal(await count(h,'attendance_sessions'),0);
  await h.exec("UPDATE teachers SET qr_expiry_minutes=5 WHERE id='bob'");
  const results=await Promise.all(roster.body.students.slice(0,2).map(st=>h.post({token:original,selection:st.selection})));
  assert.deepEqual(results.map(r=>r.status),[201,201],JSON.stringify(results));
  const session=(await h.exec('SELECT * FROM attendance_sessions')).results[0];assert.equal(session.lesson_instance_id,'replacement');assert.equal(session.teacher_id,'bob');
  assert.equal(await count(h,'attendance_sessions'),1);assert.equal(await count(h,'attendance_records'),2);
  const q=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(q.lesson_instance_id,'lesson');assert.equal(q.duration_minutes,5);assert.equal(new Date(q.qr_expires_at).toISOString(),'2026-10-20T11:05:00.000Z');
  const opened=await h.app({action:'start_session',classId:'class',occurrenceId:'replacement',lessonDate:'2026-10-20'});assert.equal(opened.status,200,JSON.stringify(opened));assert.equal(opened.body.session.id,session.id);assert.equal(opened.body.session.qr_access_code,original);
  assert.equal(new Date(opened.body.session.qr_expires_at).toISOString(),'2026-10-20T11:05:00.000Z');
  h.clock('2026-10-20T11:05:00Z');assert.equal((await h.get(original)).status,410);assert.equal((await h.exec('SELECT status FROM attendance_sessions')).results[0].status,'OPEN');
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time) VALUES('extra','class','alice','EXTRA','2026-10-20','20:00','20:30')");
  const extra=await h.issue('extra');assert.notEqual(extra.access_code,original);assert.equal(extra.qr_identity_id,'extra');
  h.clock('2026-10-20T12:00:00Z');const extraNames=await h.get(extra.access_code);assert.equal(extraNames.status,200);
  assert.equal((await h.post({token:extra.access_code,selection:extraNames.body.students[0].selection})).status,201);
  const lessons=(await h.exec('SELECT lesson_instance_id FROM attendance_sessions ORDER BY lesson_instance_id')).results.map(r=>r.lesson_instance_id);assert.deepEqual(lessons,['extra','replacement']);
 });
}
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} Replacement first issuance, manual Start QR, peer projection, grace cutoff and closed rejection`,async t=>{
 const h=await qrHarness(t,{pg});await replace(h);h.clock('2026-10-20T11:00:00Z');
 const printed=await h.issue('replacement');assert.equal(await count(h,'lesson_qr_credentials'),1);assert.equal(printed.qr_identity_id,'lesson');
 const opened=await h.app({action:'start_session',classId:'class',occurrenceId:'replacement',lessonDate:'2026-10-20'});assert.equal(opened.status,201,JSON.stringify(opened));assert.equal(opened.body.session.qr_access_code,printed.access_code);
 if(!pg)await h.exec('CREATE TABLE recovery_snapshots(entity_type text,entity_id text,snapshot_version integer,restore_status text)');
 const projection=compile(await read('lib/shared-session-projection.ts'),{},'return sharedSessionProjection;');
 const peer=await projection(h.db,{role:'TEACHER',teacherId:'alice'},[opened.body.session.id],pg);assert.equal(peer.status,200);assert.equal(peer.body.sessions[0].qr_access_code,printed.access_code);
 h.clock('2026-10-20T12:14:59Z');const roster=await h.get(printed.access_code);assert.equal(roster.status,200);
 assert.equal((await h.post({token:printed.access_code,selection:roster.body.students[0].selection})).status,201);
 const q=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(new Date(q.qr_expires_at).toISOString(),'2026-10-20T12:15:00.000Z');
 h.clock('2026-10-20T12:15:00Z');assert.equal((await h.get(printed.access_code)).status,410);
 h.clock('2026-10-20T12:14:59Z');await h.exec("UPDATE attendance_sessions SET status='CLOSED'");assert.equal((await h.get(printed.access_code)).status,410);assert.equal((await h.download(['replacement'])).status,409);
});

for(const change of ['missing','wrong-class','wrong-slot','extra-source','duplicate','source-active','source-session'])test(`Replacement link ${change} fails closed without issuing independent identity`,async t=>{
 const h=await qrHarness(t);const original=(await h.issue()).access_code;await replace(h);
 if(change==='missing')await h.exec("UPDATE lesson_instances SET replaces_lesson_id=NULL WHERE id='replacement'");
 if(change==='wrong-class')await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time)VALUES('other','Other','Math','alice',1,'2026-10-19','18:00','18:30')");
 if(change==='wrong-class')await h.exec("UPDATE lesson_instances SET class_id='other' WHERE id='replacement'");
 if(change==='wrong-slot')await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type,platform_other_name)VALUES('slot','class',1,'2026-10-19','18:00','18:30','TEAM','OTHER','Physical')");
 if(change==='wrong-slot')await h.exec("UPDATE lesson_instances SET class_slot_id='slot' WHERE id='replacement'");
 if(change==='extra-source')await h.exec("UPDATE lesson_instances SET type='EXTRA' WHERE id='lesson'");
 if(change==='duplicate')await replace(h,'duplicate');
 if(change==='source-active')await h.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='lesson'");
 if(change==='source-session')await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at)VALUES('source-session','lesson','class','alice','source-hash','source-code','2026-10-19T10:45:00Z')");
 assert.equal((await h.download(['replacement'])).status,409);assert.ok([404,410].includes((await h.get(original)).status));assert.equal(await count(h,'lesson_qr_credentials'),1);assert.equal(await count(h,'attendance_records'),0);
});
for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} cancellation, relinking, archive and stale choices cannot redirect attendance`,async t=>{
 const h=await qrHarness(t,{pg});const token=(await h.issue()).access_code;const oldChoice=(await h.get(token)).body.students[0].selection;
 await replace(h);h.clock('2026-10-20T11:00:00Z');assert.equal((await h.post({token,selection:oldChoice})).status,409);
 const roster=await h.get(token);await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='replacement'");assert.ok([404,410].includes((await h.get(token)).status));
 await h.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='replacement'");assert.equal((await h.get(token)).status,410); // revision remains stale
 const reissued=await h.issue('replacement');assert.notEqual(reissued.access_code,token);
 const current=await h.get(reissued.access_code);const batch=h.db.batch;h.db.batch=async stmts=>{await h.exec("UPDATE lesson_instances SET replaces_lesson_id=NULL WHERE id='replacement'");return batch(stmts);};
 assert.equal((await h.post({token:reissued.access_code,selection:current.body.students[0].selection})).status,410);assert.equal(await count(h,'attendance_records'),0);assert.equal(await count(h,'attendance_sessions'),0);
 h.db.batch=batch;await h.exec("UPDATE lesson_instances SET replaces_lesson_id='lesson' WHERE id='replacement'");await h.issue('replacement');
 await h.exec("UPDATE classes SET status='ARCHIVED'");assert.ok([404,410].includes((await h.get(reissued.access_code)).status));
 assert.equal(roster.status,200);
});

for(const pg of [false,true])for(const sourcePrinted of [false,true])test(`${pg?'PostgreSQL':'SQLite'} upgrade existing Replacement ${sourcePrinted?'with':'without'} printed Regular preserves timer and Attendance`,async t=>{
 const {sha256}=await import('../lib/password-security.mjs');
 const h=await qrHarness(t,{pg,beforeEffectiveMigration:async({exec})=>{
  await replace({exec});
  if(sourcePrinted)await exec("INSERT INTO lesson_qr_credentials(lesson_instance_id,token_hash,access_code,revision)VALUES('lesson',?,'printed-regular',0)",[await sha256('printed-regular')]);
  await exec("INSERT INTO lesson_qr_credentials(lesson_instance_id,token_hash,access_code,revision,first_check_in_at,duration_minutes,qr_expires_at)VALUES('replacement',?,'old-replacement',0,'2026-10-20T11:00:00Z',5,'2026-10-20T11:05:00Z')",[await sha256('old-replacement')]);
  await exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at)VALUES('saved','replacement','class','bob',?,'old-replacement','2026-10-20T12:15:00Z')",[await sha256('old-replacement')]);
  await exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method,check_in_time)VALUES('saved-record','saved','a','class','Same Name','PRESENT','QR','2026-10-20T11:00:00Z')");
 }});
 h.clock('2026-10-20T11:01:00Z');const q=(await h.exec('SELECT * FROM lesson_qr_credentials')).results;
 assert.equal(q.length,1);assert.equal(q[0].lesson_instance_id,'lesson');assert.equal(q[0].active_lesson_instance_id,'replacement');assert.equal(q[0].access_code,sourcePrinted?'printed-regular':'old-replacement');assert.equal(q[0].duration_minutes,5);assert.equal(new Date(q[0].qr_expires_at).toISOString(),'2026-10-20T11:05:00.000Z');
 assert.equal((await h.get(q[0].access_code)).status,200);assert.equal((await h.issue('replacement')).access_code,q[0].access_code);
 assert.equal(await count(h,'attendance_sessions'),1);assert.equal(await count(h,'attendance_records'),1);
 const before=(await h.exec('SELECT * FROM attendance_records')).results[0];await h.download(['replacement']);assert.deepEqual((await h.exec('SELECT * FROM attendance_records')).results[0],before);
 if(sourcePrinted)assert.equal((await h.get('old-replacement')).status,404);
 h.clock('2026-10-20T11:05:00Z');assert.equal((await h.get(q[0].access_code)).status,410);
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} original PNG directly auto-opens Replacement without another download or Start QR`,async t=>{
 const h=await qrHarness(t,{pg});const token=(await h.issue()).access_code;await replace(h);h.clock('2026-10-20T11:00:00Z');
 const result=await h.post({token,englishFullName:'Other Person'});assert.equal(result.status,201,JSON.stringify(result));
 assert.equal((await h.exec('SELECT lesson_instance_id FROM attendance_sessions')).results[0].lesson_instance_id,'replacement');assert.equal(await count(h,'lesson_qr_credentials'),1);
 const before=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(before.access_code,token);
 assert.equal((await h.download(['replacement'])).status,200);assert.equal((await h.issue('replacement')).access_code,token);
 const after=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(after.first_check_in_at,before.first_check_in_at);assert.equal(after.qr_expires_at,before.qr_expires_at);
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'} cancel unused Replacement restores exact Regular QR; next Replacement keeps identity`,async t=>{
 const h=await qrHarness(t,{pg});const token=(await h.issue()).access_code;await replace(h);assert.equal((await h.issue('replacement')).access_code,token);
 await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='replacement'");await h.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='lesson'");
 assert.equal((await h.get(token)).status,200);assert.equal((await h.get(token)).body.session.type,'REGULAR');assert.equal(await count(h,'attendance_sessions'),0);
 await replace(h,'next-replacement','2026-10-21');h.clock('2026-10-21T11:00:00Z');
 assert.equal((await h.post({token,englishFullName:'Other Person'})).status,201);
 assert.equal((await h.exec('SELECT lesson_instance_id FROM attendance_sessions')).results[0].lesson_instance_id,'next-replacement');assert.equal(await count(h,'lesson_qr_credentials'),1);
});

test('Replacement QR download and policy ignore a legacy Substitute; outside Teacher cannot issue the source identity',async t=>{
 const h=await qrHarness(t);const token=(await h.issue()).access_code;await replace(h);
 await h.exec("UPDATE lesson_instances SET substitute_teacher_id='sub' WHERE id='replacement'");
 h.actor({role:'TEACHER',teacherId:'outside'});assert.equal((await h.download(['replacement'])).status,403);
 h.actor({role:'TEACHER',teacherId:'sub'});await h.settings(20);assert.equal((await h.download(['replacement'])).status,403);
 h.actor({role:'TEACHER',teacherId:'bob'});await h.settings(30);const downloaded=await h.download(['replacement']);assert.equal(downloaded.status,200);assert.ok(downloaded.body.exports[0].url.endsWith(token));
 assert.equal((await h.download(['lesson'])).status,409);
 h.clock('2026-10-20T11:00:00Z');assert.equal((await h.post({token,englishFullName:'Other Person'})).status,201);
 const q=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];assert.equal(q.duration_minutes,30);assert.equal((await h.exec('SELECT teacher_id FROM attendance_sessions')).results[0].teacher_id,'bob');
});
