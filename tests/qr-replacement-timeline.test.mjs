import test from 'node:test';
import assert from 'node:assert/strict';
import {replacementTimeline} from './support/replacement-qr-timeline.mjs';

for(const pg of [false,true])for(const originalDate of ['2026-10-19','2026-10-27'])for(const scanned of [false,true]) {
 test(`${pg?'PostgreSQL':'SQLite'} Replacement ${originalDate<'2026-10-20'?'after':'before'} Regular: ${scanned?'02:31 check-in and five-minute timer':'no-scan end+15 finalization'}`,async t=>{
  const {h,replacement,token}=await replacementTimeline(t,{pg,originalDate});
  assert.equal(replacement.lessonDate,'2026-10-20');assert.equal(replacement.startTime.slice(0,5),'02:30');assert.equal(replacement.endTime.slice(0,5),'04:30');
  const sessions=async()=>(await h.exec('SELECT * FROM attendance_sessions')).results;
  h.clock('2026-10-19T18:29:59Z');assert.equal((await h.get(token)).status,410);assert.deepEqual(await h.auto(),{finalized:0});
  const rejected=await h.qrResponse(new Request(`https://qa.example.test/api/qr?token=${token}`));assert.equal(rejected.headers.get('cache-control'),'no-store');
  h.clock('2026-10-19T18:31:00Z');const roster=await h.get(token);assert.equal(roster.status,200,JSON.stringify(roster));
  assert.equal(roster.body.session.lessonDate,'2026-10-20');assert.equal(roster.body.session.type,'REPLACEMENT');assert.equal((await sessions()).length,0);
  let present;
  if(scanned){
   assert.equal((await h.post({token,selection:roster.body.students[0].selection})).status,201);
   assert.equal((await sessions())[0].lesson_instance_id,'replacement');assert.equal((await sessions())[0].teacher_id,'bob');
   present=(await h.exec("SELECT * FROM attendance_records WHERE status='PRESENT'")).results[0];
   const before=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];
   assert.equal(before.duration_minutes,5);assert.equal(new Date(before.qr_expires_at).toISOString(),'2026-10-19T18:36:00.000Z');
   h.clock('2026-10-19T18:32:00Z');assert.equal((await h.get(token)).status,200);assert.equal((await h.download(['replacement'])).status,200);
   assert.equal((await h.post({token,selection:roster.body.students[0].selection})).status,200);
   const after=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];
   for(const key of ['access_code','active_lesson_instance_id','first_check_in_at','duration_minutes','qr_expires_at'])assert.equal(after[key],before[key]);
  }
  const deadline=scanned?'2026-10-19T18:36:00Z':'2026-10-19T20:45:00Z';
  h.clock(new Date(new Date(deadline).getTime()-1).toISOString());assert.deepEqual(await h.auto(),{finalized:0});
  h.clock(deadline);assert.deepEqual(await h.auto(),{finalized:1});
  const saved=await sessions();assert.equal(saved.length,1);assert.equal(saved[0].lesson_instance_id,'replacement');assert.equal(saved[0].status,'CLOSED');
  const records=(await h.exec('SELECT * FROM attendance_records')).results;assert.equal(records.length,3);assert.equal(records.filter(r=>r.status==='ABSENT').length,scanned?2:3);
  if(present)assert.deepEqual(records.find(r=>r.id===present.id),present);
  assert.equal((await h.exec("SELECT status FROM lesson_instances WHERE id='lesson'")).results[0].status,'REPLACED');
  assert.equal((await h.get(token)).status,410);assert.deepEqual(await h.auto(),{finalized:0});assert.deepEqual(await sessions(),saved);
 });
}
