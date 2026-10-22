import test from 'node:test';
import assert from 'node:assert/strict';
import {crossAccountFixture} from './support/cross-account-runtime.mjs';
import {observeDatabase,withDatabaseUpdates} from '../lib/database-update-context.ts';
const open=(h,classId)=>({action:'start_session',classId,occurrenceId:`${classId}-occ`,lessonDate:h.today});
for(const pg of [false,true]){
 const label=pg?'PostgreSQL':'SQLite';
 for(const mode of ['fixed','team'])test(`${label} ${mode}: A/B isolated authenticated sessions share one OPEN occurrence and peer projections; scheduled identities and CLOSED history remain`,async t=>{
  const h=await crossAccountFixture(t,pg),classId=`qa-${mode}`,original=(await h.exec('SELECT * FROM lesson_instances WHERE id=?',[`${classId}-occ`])).results[0];
  const results=await Promise.all([h.call('junwei',open(h,classId)),h.call('ngck',open(h,classId))]);assert.ok(results.every(r=>[200,201].includes(r.status)),JSON.stringify(results));await h.drain();
  assert.equal((await h.exec('SELECT COUNT(*) n FROM attendance_sessions')).results[0].n,1);assert.deepEqual((await h.exec('SELECT * FROM lesson_instances WHERE id=?',[`${classId}-occ`])).results[0],original);
  const sessionId=results[0].body.session.id;const beforeQr=await h.callRequest(h.request('','/api/qr',{token:results[0].body.session.qr_access_code,englishFullName:'QA Student 1'}));assert.equal(beforeQr.status,201,JSON.stringify(await beforeQr.clone().json()));
  assert.equal((await h.call('junwei',{action:'save_lesson_note',sessionId,lessonNote:'A saved Note',expectedLessonNote:''})).status,200);
  const stale=await h.call('ngck',{action:'save_lesson_note',sessionId,lessonNote:'B unfinished draft',expectedLessonNote:''});assert.equal(stale.status,409);assert.equal(stale.body.code,'LESSON_NOTE_CONFLICT');assert.equal(stale.body.lessonNote,'A saved Note');
  const marked=await h.call('ngck',{action:'set_attendance',sessionId,studentId:'qa-student-2',status:'ABSENT'});assert.equal(marked.status,200);assert.equal(marked.body.finalized,undefined);
  const r=await h.call('ngck',{action:'close_session',sessionId,lessonNote:'stale local text',preserveSavedLessonNote:true});assert.equal(r.status,200,'teacher can finalize immediately during grace');assert.equal((await h.exec('SELECT lesson_note FROM attendance_sessions WHERE id=?',[sessionId])).results[0].lesson_note,'A saved Note');
  for(const actor of ['junwei','ngck']){const p=await h.call(actor,{action:'refresh_shared_sessions',sessionIds:[sessionId]});assert.equal(p.status,200,JSON.stringify(p.body));assert.equal(p.body.sessions[0].status,'CLOSED');assert.equal(p.body.sessions[0].qr_access_code,null);assert.equal(p.body.sessions[0].qr_available,0);assert.equal(p.body.records.length,2);assert.equal(p.body.records.find(row=>row.student_id==='qa-student-2').status,'ABSENT');}
  const afterQr=await h.callRequest(h.request('','/api/qr',{token:results[0].body.session.qr_access_code,englishFullName:'QA Student 1'}));assert.equal(afterQr.status,410,'closed QR must not accept check-ins');
  assert.equal((await h.exec('SELECT teacher_id FROM lesson_instances WHERE id=?',[`${classId}-occ`])).results[0].teacher_id,original.teacher_id);
  await h.drain();assert.ok(h.notices.some(n=>n.account==='qa-ngck'));assert.ok(h.notices.some(n=>n.account==='qa-junwei'));assert.ok(!h.notices.some(n=>n.account==='qa-outsider'));
 });
 test(`${label}: Class create, Extra/Replacement and team removal notify only relevant active accounts; revoked team reads lose Class access`,async t=>{
  const h=await crossAccountFixture(t,pg),weeklySlots=[{id:'qa-new-slot',weekday:new Date(`${h.today}T00:00:00Z`).getUTCDay(),startDate:h.today,startTime:'09:00',endTime:'10:00',platformType:'OTHER',platformOtherName:'QA Room',assignmentMode:'TEAM',teacherIds:[],status:'ACTIVE'}];
  const created=await h.call('junwei',{action:'add_class',name:'QA new Class',subject:'QA new subject',startDate:h.today,startTime:'09:00',endTime:'10:00',platformType:'OTHER',platformOtherName:'QA Room',teacherIds:['qa-junwei','qa-ngck'],weeklySlots});assert.equal(created.status,201,JSON.stringify(created.body));await h.drain();
  assert.ok(h.notices.some(n=>n.account==='qa-ngck'));assert.ok((await h.get('ngck')).body.classes.some(c=>c.id===created.body.id));
  h.notices.length=0;
  const extra=await h.call('ngck',{action:'schedule_lesson',classId:'qa-team',teacherId:'qa-junwei',type:'EXTRA',lessonDate:h.today,startTime:'10:00',endTime:'11:00',allowSimilar:true});assert.equal(extra.status,201,JSON.stringify(extra.body));await h.drain();assert.ok(h.notices.some(n=>n.account==='qa-junwei'));
  const replacement=await h.call('junwei',{action:'schedule_lesson',classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',originalOccurrenceId:'qa-fixed-occ',originalOccurrenceDate:h.today,lessonDate:h.today,startTime:'12:00',endTime:'13:00',allowSimilar:true});assert.equal(replacement.status,201,JSON.stringify(replacement.body));await h.drain();
  assert.ok(h.notices.some(n=>n.account==='qa-ngck'));assert.ok(!h.notices.some(n=>n.account==='qa-outsider'));assert.ok((await h.get('ngck')).body.upcoming.some(li=>li.type==='REPLACEMENT'&&li.class_id==='qa-fixed'));
  h.notices.length=0;
  const edit=await h.call('junwei',{action:'edit_class',classId:created.body.id,name:'QA new Class',subject:'QA revoked team',teacherIds:['qa-junwei'],weeklySlots,startDate:h.today,startTime:'09:00',endTime:'10:00',platformType:'OTHER',platformOtherName:'QA Room'});assert.equal(edit.status,200,JSON.stringify(edit.body));await h.drain();
  assert.ok(h.notices.some(n=>n.account==='qa-ngck'),'old team member gets generic invalidation to remove stale UI');assert.ok(!(await h.get('ngck')).body.classes.some(c=>c.id===created.body.id));
 });
 test(`${label}: projection is read-only, rejects outsiders/bad IDs, and hides permanently removed Class history anchors`,async t=>{
  const h=await crossAccountFixture(t,pg),r=await h.call('junwei',open(h,'qa-fixed')),id=r.body.session.id;
  const outsider=await h.call('qa-outsider',{action:'refresh_shared_sessions',sessionIds:[id]});assert.deepEqual(outsider.body.sessions,[]);assert.deepEqual(outsider.body.missingSessionIds,[id]);assert.equal((await h.call('ngck',{action:'refresh_shared_sessions',sessionIds:Array(65).fill(id)})).status,400);
  const before=h.commits.length;await h.call('ngck',{action:'refresh_shared_sessions',sessionIds:[id]});assert.equal(h.commits.length,before);
  await h.exec("UPDATE attendance_sessions SET status='CLOSED' WHERE id=?",[id]);await h.exec("UPDATE classes SET status='ARCHIVED' WHERE id='qa-fixed'");
  if(pg)await h.exec("INSERT INTO recovery_snapshots(id,entity_type,entity_id,snapshot_version,snapshot_json,deleted_by_role,expires_at,restore_status)VALUES('qa-hidden','CLASS','qa-fixed',3,'{}','MAIN_ADMIN','2099-01-01','AVAILABLE')");
  else await h.exec("INSERT INTO recovery_snapshots(id,entity_type,entity_id,snapshot_version,snapshot_json,restore_status)VALUES('qa-hidden','CLASS','qa-fixed',3,'{}','AVAILABLE')");
  const hidden=await h.call('ngck',{action:'refresh_shared_sessions',sessionIds:[id]});assert.equal(hidden.body.sessions.length,0);assert.equal(hidden.body.records.length,0);
 });
 test(`${label}: commit notification precedes a slow provider tail, scopes old/new team, and carries no business payload`,async t=>{
  const h=await crossAccountFixture(t,pg),before=h.notices.length;
  const r=await h.call('junwei',{action:'enrol_student',classId:'qa-fixed',studentId:'qa-student-3'});assert.equal(r.status,200);await h.drain();assert.ok(h.notices.length>before);
  const payloads=h.notices.map(({scopes,committedAt,mutationId})=>({scopes,committedAt,...(mutationId?{mutationId}:{})}));const text=JSON.stringify(payloads);assert.doesNotMatch(text,/student|QR|token|meeting|QA Student|Lesson Note|class_id|teacher_id/i);
  const requests=[];const base=h.db;let release;const gate=new Promise(r=>{release=r;});
  const run=withDatabaseUpdates(time=>requests.push(time),async()=>{await observeDatabase(base).prepare("UPDATE classes SET subject='Confirmed change' WHERE id='qa-fixed'").run();await gate;});
  await new Promise(r=>setImmediate(r));assert.equal(requests.length,1,'must publish commit before request/provider tail finishes');release();await run;
 });
 test(`${label}: rollback/read/no-op never publish; parallel async contexts cannot notify the wrong account`,async t=>{
  const h=await crossAccountFixture(t,pg),a=[],b=[];
  await Promise.all([withDatabaseUpdates(t=>a.push(t),()=>observeDatabase(h.db).prepare("UPDATE classes SET subject='A' WHERE id='qa-fixed'").run()),withDatabaseUpdates(t=>b.push(t),()=>observeDatabase(h.db).prepare("UPDATE classes SET subject='B' WHERE id='qa-team'").run())]);assert.equal(a.length,1);assert.equal(b.length,1);
  const log=[];await withDatabaseUpdates(t=>log.push(t),async()=>{
   const db=observeDatabase(h.db);await db.prepare('SELECT * FROM classes').all();await db.prepare("UPDATE classes SET subject='none' WHERE id='missing'").run();
   await assert.rejects(db.batch([db.prepare("UPDATE classes SET subject='should rollback' WHERE id='qa-fixed'"),db.prepare("INSERT INTO enrolments(id,class_id,student_id,status)VALUES('bad','qa-fixed','missing','ACTIVE')")]));
  });assert.equal(log.length,0);assert.equal((await h.exec("SELECT subject FROM classes WHERE id='qa-fixed'")).results[0].subject,'A');
 });
}
