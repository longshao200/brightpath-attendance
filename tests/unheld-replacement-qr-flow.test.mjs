import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {compile,read} from './support/qr-workflow-runtime.mjs';
import {randomToken,sha256} from '../lib/password-security.mjs';

// PR339 review: QR credential behaviour around the unheld-Replacement repair, driven through the
// real QR download/start API, the public /api/qr check-in API and the scheduled auto-finalizer.
const one=async(h,sql,args=[])=>(await h.exec(sql,args)).results[0];
const all=async(h,sql,args=[])=>(await h.exec(sql,args)).results;
const tokenOf=url=>decodeURIComponent(new URL(url,'https://qa.local').searchParams.get('token'));

async function qrApis(h){
 const time=compile(await read('lib/lesson-time.ts'),{},'return {malaysiaLessonWindow,malaysiaLessonTiming};');
 const deps={...h.routeDeps,...time,randomToken,sha256,waitUntil:()=>{},syncLessonToGoogle:async()=>({status:'SKIPPED'})};
 Object.assign(deps,compile(await read('lib/lesson-qr-window.ts'),time,'return {qrWindow};'));
 Object.assign(deps,compile(await read('lib/lesson-qr.ts'),deps,'return {QR_DURATIONS,qrPolicyTeacherSql,qrIdentityLessonSql,prepareLessonQrIssuance,qrLessonSql,authorizedQrLesson,qrLessonEligible,issueLessonQr,findQrLesson,qrTargetAlignmentStatement};'));
 Object.assign(deps,compile(await read('lib/attendance-finalization.ts'),deps,'return {attendanceSessionLocks,finalizeAttendanceStatements};'));
 const finalize=compile(await read('lib/attendance-auto-finalize.ts'),deps,'return finalizeDueQrAttendance;');
 Object.assign(deps,compile(await read('lib/regular-lesson-dates.mjs'),deps,'return {currentMalaysiaDate,deterministicRegularLessonId,futureRegularDates};'));
 Object.assign(deps,compile(await read('lib/qr-upcoming-lessons.ts'),deps,'return {upcomingQrLessons,resolveDownloadQrLessons};'));
 Object.assign(deps,compile(await read('lib/qr-manual-start.ts'),deps,'return {startDownloadQr};'));
 const download=compile(await read('app/api/qr-download/route.ts'),deps,'return {GET,POST};');
 const qr=compile(await read('app/api/qr/route.ts'),deps,'return {GET,POST};');
 const send=async(handler,url,actor,body)=>{const response=await handler(new Request(url,{method:body?'POST':'GET',headers:{cookie:h.cookies[actor]??'',...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}));return{status:response.status,body:await response.json()};};
 return {
  issue:(actor,ids)=>send(download.POST,'https://qa.local/api/qr-download',actor,{classId:'qa-fixed',occurrenceIds:ids}),
  start:(actor,id)=>send(download.POST,'https://qa.local/api/qr-download',actor,{action:'start',classId:'qa-fixed',occurrenceIds:[id]}),
  open:token=>send(qr.GET,`https://qa.local/api/qr?token=${encodeURIComponent(token)}`),
  checkIn:(token,selection)=>send(qr.POST,'https://qa.local/api/qr',undefined,{token,selection}),
  finalize:()=>finalize(h.db,Date.now()),
 };
}

for(const postgres of [false,true])test(`printed Regular QR: incident reproduced by the real finalizer, repaired, fresh QR works on the new date (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await zoomRepairFixture(t,postgres,true),api=await qrApis(h),source=await one(h,"SELECT * FROM lesson_instances WHERE id='qa-zoom-source'");
 // 1. Teacher prints the Regular QR before the Replacement exists.
 const printed=await api.issue('qa-admin',[source.id]);assert.equal(printed.status,200,JSON.stringify(printed));
 const oldToken=tokenOf(printed.body.exports[0].url),oldHash=await sha256(oldToken);
 // 2. Same-account Zoom Replacement moves the occurrence (source becomes REPLACED).
 const booked=await h.call('qa-admin','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:source.id,classSlotId:source.class_slot_id,originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',originalOccurrenceDate:h.date,providerAccountKey:'ZOOM_ACCOUNT_1',notes:'QR flow',calendarSyncEnabled:false});
 assert.equal(booked.status,201,JSON.stringify(booked));const R=booked.body.lessonId;
 // 3. Time passes: the Replacement was scheduled yesterday and never held (DB, V3 pointer, booking and Zoom agree;
 //    its qr_revision is what it was at booking, as on Staging where it was never edited).
 const past=h.deps.addDays(h.today,-1),pointerId=`zoom-v3-resource:${R}`,pointer=JSON.parse((await one(h,'SELECT metadata FROM audit_logs WHERE id=?',[pointerId])).metadata);
 const created=(await one(h,'SELECT qr_revision FROM lesson_instances WHERE id=?',[R])).qr_revision;
 h.meetings.get('ZOOM_ACCOUNT_1:5151').occurrences.find(r=>r.occurrence_id===pointer.resource.occurrenceId).start_time=`${past}T14:00:00+08:00`;
 pointer.schedule={startTime:`${past}T14:00:00+08:00`,duration:60};
 await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?',[JSON.stringify(pointer),pointerId]);
 await h.exec('UPDATE lesson_instances SET lesson_date=? WHERE id=?',[past,R]);
 await h.exec('UPDATE lesson_instances SET qr_revision=? WHERE id=?',[created,R]);
 await h.exec('UPDATE zoom_booking_requests SET lesson_date=? WHERE approved_lesson_id=?',[past,R]);
 // 4. The real scheduled finalizer reproduces the incident from the printed Regular QR alone.
 await api.finalize();
 const incident=await one(h,'SELECT * FROM attendance_sessions WHERE lesson_instance_id=?',[R]);
 assert.ok(incident,'finalizer created the session');assert.equal(incident.status,'CLOSED');assert.equal(incident.qr_token_hash,oldHash);
 assert.equal((await one(h,'SELECT status FROM lesson_instances WHERE id=?',[R])).status,'COMPLETED');
 assert.deepEqual((await all(h,'SELECT status,method,check_in_time FROM attendance_records WHERE attendance_session_id=? ORDER BY student_id',[incident.id])).map(r=>[r.status,r.method,r.check_in_time]),[['ABSENT','FINALIZED',null],['ABSENT','FINALIZED',null]]);
 const aligned=await one(h,'SELECT * FROM lesson_qr_credentials WHERE lesson_instance_id=?',[source.id]);
 assert.equal(aligned.active_lesson_instance_id,R);assert.equal(aligned.token_hash,oldHash);
 // 5. Repair moves the same Replacement to a future date.
 const target=h.deps.addDays(h.today,3);
 const repaired=await h.call('qa-admin','app',{action:'repair_unheld_replacement',classId:'qa-fixed',occurrenceId:R,sessionId:incident.id,operationId:'qr-flow-repair-0001',lessonDate:target,startTime:'17:30',endTime:'19:30'});
 assert.equal(repaired.status,200,JSON.stringify(repaired));
 const moved=await one(h,'SELECT * FROM lesson_instances WHERE id=?',[R]),cred=await one(h,'SELECT * FROM lesson_qr_credentials WHERE lesson_instance_id=?',[source.id]);
 assert.equal(moved.status,'ACTIVE');assert.ok(Number(moved.qr_revision)>Number(cred.revision),'the move invalidates the old credential revision');
 assert.equal(cred.active_lesson_instance_id,R);assert.equal(cred.token_hash,oldHash);assert.equal(cred.revoked,0);
 assert.equal((await all(h,'SELECT 1 FROM lesson_qr_credentials')).length,1,'no extra credential row');
 // 6. The old printed QR cannot open, check in, or create a session; the finalizer ignores the stale credential.
 // Known token, stale revision: rejected with 410 (not 'invalid'), and no write happens.
 assert.equal((await api.open(oldToken)).status,410);
 assert.equal((await api.checkIn(oldToken,'any')).status,410);
 await api.finalize();
 assert.equal((await all(h,'SELECT 1 FROM attendance_sessions WHERE lesson_instance_id IN (?,?)',[R,source.id])).length,0);
 assert.equal((await one(h,'SELECT status FROM lesson_instances WHERE id=?',[R])).status,'ACTIVE');
 assert.equal((await one(h,'SELECT status FROM lesson_instances WHERE id=?',[source.id])).status,'REPLACED');
 // 7. The assigned Teacher starts QR for the new date: fresh token, current revision, one OPEN session on R.
 const started=await api.start('ngck',R);assert.equal(started.status,200,JSON.stringify(started));
 const freshToken=tokenOf(started.body.url),fresh=await one(h,'SELECT * FROM lesson_qr_credentials WHERE lesson_instance_id=?',[source.id]);
 assert.notEqual(freshToken,oldToken);assert.notEqual(fresh.token_hash,oldHash);
 assert.equal(Number(fresh.revision),Number((await one(h,'SELECT qr_revision FROM lesson_instances WHERE id=?',[R])).qr_revision));assert.equal(fresh.active_lesson_instance_id,R);
 const sessions=await all(h,'SELECT * FROM attendance_sessions WHERE lesson_instance_id=?',[R]);
 assert.equal(sessions.length,1);assert.equal(sessions[0].status,'OPEN');assert.equal(sessions[0].id,started.body.sessionId);assert.equal(sessions[0].qr_token_hash,fresh.token_hash);
 // 8. A Student checks in with the fresh QR; the old QR is still rejected and creates nothing.
 const roster=await api.open(freshToken);assert.equal(roster.status,200,JSON.stringify(roster));
 const checkIn=await api.checkIn(freshToken,roster.body.students[0].selection);assert.equal(checkIn.status,201,JSON.stringify(checkIn));
 assert.deepEqual((await all(h,"SELECT status,method FROM attendance_records WHERE attendance_session_id=? AND method='QR'",[sessions[0].id])).map(r=>[r.status,r.method]),[['PRESENT','QR']]);
 // After rotation the old token no longer exists at all.
 assert.equal((await api.open(oldToken)).status,404);assert.equal((await api.checkIn(oldToken,roster.body.students[1].selection)).status,404);
 assert.equal((await all(h,'SELECT 1 FROM attendance_sessions WHERE lesson_instance_id IN (?,?)',[R,source.id])).length,1);
 // 9. The finalizer does not close the live round early or touch the REPLACED source.
 await api.finalize();
 assert.equal((await one(h,'SELECT status FROM attendance_sessions WHERE lesson_instance_id=?',[R])).status,'OPEN');
 assert.equal((await one(h,'SELECT status FROM lesson_instances WHERE id=?',[R])).status,'ACTIVE');
});

test('repair refuses a credential owned by a different lesson',async t=>{
 const h=await zoomRepairFixture(t,false,true),api=await qrApis(h);
 const sibling=await api.issue('qa-admin',['qa-zoom-sibling']);assert.equal(sibling.status,200,JSON.stringify(sibling));
 const source=await one(h,"SELECT * FROM lesson_instances WHERE id='qa-zoom-source'");
 const booked=await h.call('qa-admin','zoom-schedule',{action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'REPLACEMENT',lessonDate:h.deps.addDays(h.date,1),startTime:'14:00',endTime:'15:00',originalLessonId:source.id,classSlotId:source.class_slot_id,originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151',originalOccurrenceDate:h.date,providerAccountKey:'ZOOM_ACCOUNT_1',notes:'QR identity',calendarSyncEnabled:false});
 assert.equal(booked.status,201,JSON.stringify(booked));const R=booked.body.lessonId;
 // Forge a foreign credential pointing at R (should never happen; repair must fail closed).
 await h.exec("UPDATE lesson_qr_credentials SET active_lesson_instance_id=? WHERE lesson_instance_id='qa-zoom-sibling'",[R]);
 await h.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at)VALUES('auto','qa-fixed','qa-ngck',?,'CLOSED','auto-hash','auto-code','2026-01-01T00:00:00Z')",[R]);
 await h.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?",[R]);
 const before=await all(h,'SELECT * FROM attendance_sessions ORDER BY id');
 const result=await h.call('qa-admin','app',{action:'repair_unheld_replacement',classId:'qa-fixed',occurrenceId:R,sessionId:'auto',operationId:'qr-identity-0001',lessonDate:h.deps.addDays(h.today,5),startTime:'17:30',endTime:'19:30'});
 assert.equal(result.status,409);assert.match(result.body.error,/QR identity does not match/);
 assert.deepEqual(await all(h,'SELECT * FROM attendance_sessions ORDER BY id'),before);
});
