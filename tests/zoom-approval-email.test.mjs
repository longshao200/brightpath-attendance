import {zoomMeetingJoinUrl} from '../lib/zoom-schedule-projection.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from './support/route-runtime.mjs';
import {strip} from './support/cross-account-runtime.mjs';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
const read=p=>readFile(new URL(`../${p}`,import.meta.url),'utf8');
const [mail,ledger,approval]=await Promise.all(['lib/email-notifications.ts','lib/zoom-notification-delivery.ts','lib/zoom-approval-email.ts'].map(read));
// qa-fixed has two Teachers: qa-junwei (main Teacher) and qa-ngck. Every Zoom notice goes to both, so the
// colleague's copies are collected separately and the per-recipient assertions below stay about qa-ngck.
const COLLEAGUE='qa-junwei@example.test';
const route=(deliveries,colleague)=>message=>(message.to.includes(COLLEAGUE)?colleague:deliveries).push(message);
async function addCompletedRegular(h) {
 const date=h.deps.addDays(h.date,-7);
 await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES('extra-source','qa-fixed','qa-fixed-slot','qa-junwei','REGULAR','COMPLETED',?,'09:00','10:00')",[date]);
 await h.exec("INSERT INTO attendance_sessions(id,class_id,teacher_id,lesson_instance_id,status,qr_token_hash,qr_access_code,expires_at) VALUES('extra-source-session','qa-fixed','qa-junwei','extra-source','CLOSED','old-hash','old-code','2026-01-01T00:00:00Z')");
 h.meetings.get('ZOOM_ACCOUNT_1:5151').occurrences.push({occurrence_id:'extra-source-occurrence',start_time:`${date}T09:00:00+08:00`,duration:60,status:'available'});
}
// The Class is taught on the weekday of its lessons, as on staging: Zoom follows this timetable.
const matchWeekday=h=>h.exec("UPDATE class_weekly_slots SET weekday=?,start_date=? WHERE id='qa-fixed-slot'",[new Date(`${h.date}T00:00:00Z`).getUTCDay(),h.date]);
for(const pg of [false,true])test(`confirmed approval sends once; failures preserve booking and safe retry (${pg?'Postgres':'SQLite'})`,async t=>{
 const deliveries=[],colleague=[];const record=route(deliveries,colleague);let reject=false, ambiguous=false;
 const runtime={ENVIRONMENT:'staging',RESEND_API_KEY:'fake',NOTIFICATION_FROM_EMAIL:'qa@example.test',APP_BASE_URL:'https://qa.example.test'};
 const transport=compile(strip(mail),{fetch:async(_url,init)=>{record(JSON.parse(init.body));return ambiguous?Response.json({},{status:503}):reject?Response.json({},{status:422}):Response.json({id:'fake-receipt'});}},'return {deliverEmail,EmailDeliveryRejectedError,stagingEmailConfiguration,emailConfigurationIssue};');
 const service=compile(strip(approval),{zoomMeetingJoinUrl,...compile(strip(ledger),transport,'return {deliverZoomNotification,usableNotificationEmail};')},'return notifyApprovedZoomBooking;');
 const h=await zoomRepairFixture(t,pg,false,{notifyApprovedZoomBooking:(db,_runtime,id,url)=>service(db,runtime,id,url)});
 await addCompletedRegular(h);await matchWeekday(h);
 const body=()=>({action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',classSlotId:'qa-fixed-slot',lessonDate:h.deps.addDays(h.date,1),startTime:'20:00',endTime:'21:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});
 const request=body();assert.equal((await h.call('ngck','zoom-schedule',request)).status,201);await h.drain();
 await service(h.db,runtime,request.bookingId);assert.equal(deliveries.length,0,'pending cannot send approval');
 reject=true;assert.equal((await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:request.bookingId})).status,200);await h.drain();
 assert.equal(deliveries.length,1);assert.deepEqual(deliveries[0].to,['qa-ngck@example.test']);assert.match(deliveries[0].text,/Status: Approved/);
 assert.equal(colleague.length,1,'the other Class Teacher is told too');assert.match(colleague[0].text,/Status: Approved/);assert.match(colleague[0].text,/Teacher: /);
 const saved=(await h.exec('SELECT status,provider_status FROM zoom_booking_requests WHERE id=?',[request.bookingId])).results[0];assert.deepEqual([saved.status,saved.provider_status],['BOOKED','BOOKED']);
 assert.match(deliveries[0].text,/Confirmed Zoom link: https:\/\//);
 const providerCalls=h.calls.length;reject=false;
 await h.exec("UPDATE teachers SET email='changed@example.test' WHERE id='qa-ngck'");await service(h.db,runtime,request.bookingId);assert.equal(deliveries.length,1,'cannot retry to a changed recipient');
 await h.exec("UPDATE teachers SET email='qa-ngck@example.test',english_name='Changed name' WHERE id='qa-ngck'");
 await Promise.all([service(h.db,runtime,request.bookingId),service(h.db,runtime,request.bookingId)]);
 assert.equal(deliveries.length,2);assert.equal(deliveries[1].text,deliveries[0].text,'retry uses frozen content');assert.equal(h.calls.length,providerCalls,'notification retry cannot book Zoom');
 await service(h.db,runtime,request.bookingId);assert.equal(deliveries.length,2,'sent receipt prevents replay');
 await h.exec("UPDATE accounts SET status='DISABLED' WHERE id='qa-ngck'");await service(h.db,runtime,request.bookingId);assert.equal(deliveries.length,2);
 assert.equal((await h.call('ngck','zoom-schedule',{action:'approved_email_status',bookingId:request.bookingId})).status,401);
 await h.exec("UPDATE accounts SET status='ACTIVE' WHERE id='qa-ngck'");
 assert.equal((await h.call('ngck','zoom-schedule',{action:'approved_email_retry',bookingId:request.bookingId})).status,403);
 const failed={...body(),startTime:'18:00',endTime:'19:00'};await h.call('ngck','zoom-schedule',failed);
 h.fail(()=>({status:503}));
 const waiting=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:failed.bookingId});
 h.fail(null);
 assert.equal(waiting.status,200);assert.equal(waiting.body.awaitingOccurrence,true);await h.drain();
 // Zoom never gates approval: the Teacher is told at once, and the email makes no Zoom-ready claim.
 assert.equal(deliveries.length,3);assert.match(deliveries[2].text,/Status: Approved/);assert.match(deliveries[2].text,/link will appear in BrightPath/);assert.doesNotMatch(deliveries[2].text,/Confirmed Zoom link|https:\/\//);
 const waitingLesson=(await h.exec('SELECT approved_lesson_id FROM zoom_booking_requests WHERE id=?',[failed.bookingId])).results[0].approved_lesson_id;assert.ok(waitingLesson,'approved Extra is already a lesson');
 const replacement={...body(),type:'REPLACEMENT',lessonDate:h.date,originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151'};
 assert.equal((await h.call('ngck','zoom-schedule',replacement)).status,201);ambiguous=true;
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:replacement.bookingId});assert.equal(approved.status,200,JSON.stringify(approved));await h.drain();assert.equal(deliveries.length,4);assert.match(deliveries[3].text,/Type: REPLACEMENT/);
 const beforeRetry=h.calls.length;ambiguous=false;await service(h.db,runtime,replacement.bookingId);assert.equal(deliveries.length,4,'ambiguous503 cannot resend');assert.equal(h.calls.length,beforeRetry);
 const diagnostics=await h.call('qa-admin','zoom-schedule',{action:'approved_email_status',bookingId:replacement.bookingId});assert.equal(diagnostics.status,200);assert.equal(diagnostics.body.deliveries[0].status,'UNCONFIRMED');
 await h.exec("DELETE FROM zoom_notification_deliveries WHERE request_id=?",[replacement.bookingId]);
 await h.exec("UPDATE teachers SET email='bad-address' WHERE id='qa-ngck'");await service(h.db,runtime,replacement.bookingId);assert.equal(deliveries.length,4);
 await h.exec("UPDATE teachers SET email='qa-ngck@example.test',status='DISABLED' WHERE id='qa-ngck'");await service(h.db,runtime,replacement.bookingId);assert.equal(deliveries.length,4);
 await h.exec("UPDATE teachers SET status='ACTIVE' WHERE id='qa-ngck'");
 // A reassigned account cannot inherit the original requester's notification.
 await h.exec("UPDATE accounts SET teacher_id=NULL WHERE id='qa-ngck'");await service(h.db,runtime,replacement.bookingId);assert.equal(deliveries.length,4);

 for(const failure of ['registration','async']) {
 const registration=await zoomRepairFixture(t,pg,false,{notifyApprovedZoomBooking:()=>{if(failure==='registration')throw Error('synthetic notification registration failure');return Promise.reject(Error('synthetic asynchronous delivery failure'));}});
 await addCompletedRegular(registration);
 const another=body();assert.equal((await registration.call('ngck','zoom-schedule',another)).status,201);
 const retained=await registration.call('qa-admin','zoom-schedule',{action:'approve',bookingId:another.bookingId});assert.equal(retained.status,200,JSON.stringify(retained));
 const durable=(await registration.exec('SELECT status,provider_status FROM zoom_booking_requests WHERE id=?',[another.bookingId])).results[0];assert.deepEqual([durable.status,durable.provider_status],['BOOKED','BOOKED']);await registration.drain();
 const calls=registration.calls.length;await service(registration.db,runtime,another.bookingId);assert.equal(registration.calls.length,calls,'notification retry never rebooks');
 }
});

// Attendance closing marks the approved lesson COMPLETED. A deferred cron
// publication or Admin retry after that must still notify the requester, while
// cancelled lessons stay ineligible and Teacher/booking identity is unchanged.
for(const pg of [false,true])test(`approval email still sends after the approved lesson is COMPLETED, never when CANCELLED; Production runtime (${pg?'Postgres':'SQLite'})`,async t=>{
 const deliveries=[],colleague=[];const record=route(deliveries,colleague);let reject=true;
 const runtime={ENVIRONMENT:'production',RESEND_API_KEY:'fake',NOTIFICATION_FROM_EMAIL:'qa@example.test',APP_BASE_URL:'https://qa.example.test'};
 const transport=compile(strip(mail),{fetch:async(_url,init)=>{record(JSON.parse(init.body));return reject?Response.json({},{status:422}):Response.json({id:'fake-receipt'});}},'return {deliverEmail,EmailDeliveryRejectedError,stagingEmailConfiguration,emailConfigurationIssue};');
 const service=compile(strip(approval),{zoomMeetingJoinUrl,...compile(strip(ledger),transport,'return {deliverZoomNotification,usableNotificationEmail};')},'return notifyApprovedZoomBooking;');
 const h=await zoomRepairFixture(t,pg,false,{notifyApprovedZoomBooking:(db,_runtime,id,url)=>service(db,runtime,id,url),emailConfigurationIssue:()=>transport.emailConfigurationIssue(runtime)});
 await addCompletedRegular(h);await matchWeekday(h);
 const submit=async (startTime,type='EXTRA')=>{const request={action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type,classSlotId:'qa-fixed-slot',lessonDate:type==='EXTRA'?h.deps.addDays(h.date,1):h.date,startTime,endTime:`${String(Number(startTime.slice(0,2))+1).padStart(2,'0')}:00`,providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false,
  ...(type==='REPLACEMENT'?{originalLessonId:'qa-zoom-source',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151'}:{})};
  assert.equal((await h.call('ngck','zoom-schedule',request)).status,201);const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:request.bookingId});assert.equal(approved.status,200,JSON.stringify(approved));await h.drain();return request.bookingId;};
 const completed=await submit('20:00');assert.equal(deliveries.length,1,'first attempt definitively rejected');
 const lesson=(await h.exec('SELECT approved_lesson_id FROM zoom_booking_requests WHERE id=?',[completed])).results[0].approved_lesson_id;assert.ok(lesson);
 await h.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?",[lesson]);
 const providerCalls=h.calls.length;reject=false;await service(h.db,runtime,completed);
 assert.equal(deliveries.length,2,'completed lesson keeps a valid approval notification');assert.deepEqual(deliveries[1].to,['qa-ngck@example.test']);assert.equal(h.calls.length,providerCalls,'no Zoom call');
 await service(h.db,runtime,completed);assert.equal(deliveries.length,2,'sent receipt prevents replay');
 reject=true;const cancelled=await submit('20:00','REPLACEMENT');assert.equal(deliveries.length,3);
 const cancelledLesson=(await h.exec('SELECT approved_lesson_id FROM zoom_booking_requests WHERE id=?',[cancelled])).results[0].approved_lesson_id;
 await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?",[cancelledLesson]);reject=false;await service(h.db,runtime,cancelled);assert.equal(deliveries.length,3,'cancelled lesson never notifies');
 // Identity checks still bind the exact requesting Teacher to the lesson.
 await h.exec("UPDATE lesson_instances SET status='COMPLETED',teacher_id='qa-junwei' WHERE id=?",[cancelledLesson]);await service(h.db,runtime,cancelled);assert.equal(deliveries.length,3);
});

// Zoom never gates approval: the Teacher is told at approval, and once a verified meeting is attached a separate
// ready notice goes out exactly once. The approval is never re-sent and the ready notice never precedes it.
for(const pg of [false,true])test(`approval email is sent without Zoom, then one ready notice follows the verified meeting (${pg?'Postgres':'SQLite'})`,async t=>{
 const deliveries=[],colleague=[];const record=route(deliveries,colleague);
 const runtime={ENVIRONMENT:'staging',RESEND_API_KEY:'fake',NOTIFICATION_FROM_EMAIL:'qa@example.test',APP_BASE_URL:'https://qa.example.test'};
 const transport=compile(strip(mail),{fetch:async(_url,init)=>{record(JSON.parse(init.body));return Response.json({id:`receipt-${crypto.randomUUID()}`});}},'return {deliverEmail,EmailDeliveryRejectedError,emailConfigurationIssue,stagingEmailConfiguration};');
 const service=compile(strip(approval),{zoomMeetingJoinUrl,...compile(strip(ledger),transport,'return {deliverZoomNotification,usableNotificationEmail};')},'return notifyApprovedZoomBooking;');
 const h=await zoomRepairFixture(t,pg,false,{notifyApprovedZoomBooking:(db,_runtime,id,url)=>service(db,runtime,id,url)});
 const request={action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',classSlotId:'qa-fixed-slot',lessonDate:h.deps.addDays(h.date,1),startTime:'20:00',endTime:'21:00'};
 assert.equal((await h.call('ngck','zoom-schedule',request)).status,201);await h.drain();assert.equal(deliveries.length,0,'a pending request sends no approval');
 h.fail(()=>({status:503}));
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:request.bookingId});assert.equal(approved.status,200,JSON.stringify(approved));await h.drain();
 assert.equal(approved.body.awaitingOccurrence,true);assert.ok(approved.body.lessonId,'the approved Extra is already a lesson');
 assert.equal(deliveries.length,1);assert.deepEqual(deliveries[0].to,['qa-ngck@example.test']);
 assert.match(deliveries[0].text,/Status: Approved/);assert.match(deliveries[0].text,/link will appear in BrightPath/);assert.doesNotMatch(deliveries[0].text,/Confirmed Zoom link|https:\/\//);
 assert.equal(h.calls.filter(call=>['PATCH','POST','DELETE'].includes(call.method)).length,0,'no Zoom write while Zoom cannot be read');
 await service(h.db,runtime,request.bookingId);assert.equal(deliveries.length,1,'the approval is never re-sent');

 h.fail(null);await matchWeekday(h);
 const publish=async()=>h.extra.processApprovedZoomExtras(h.db,async result=>{await service(h.db,runtime,result.bookingId,result.joinUrl);});
 await publish();
 assert.equal(deliveries.length,2,'one ready notice');assert.match(deliveries[1].subject,/Zoom meeting ready/);assert.match(deliveries[1].text,/now ready/);assert.match(deliveries[1].text,/Confirmed Zoom link: https:\/\//);
 await publish();await service(h.db,runtime,request.bookingId);assert.equal(deliveries.length,2,'the ready notice is sent once');
 assert.equal(colleague.length,2,'the other Class Teacher gets the same approval and ready notice');assert.match(colleague[1].subject,/Zoom meeting ready/);
 const keys=(await h.exec("SELECT delivery_key,event_type FROM zoom_notification_deliveries WHERE request_id=? AND account_id='qa-ngck' ORDER BY delivery_key",[request.bookingId])).results;assert.deepEqual(keys.map(row=>row.event_type),['approved','approved']);assert.deepEqual(keys.map(row=>row.delivery_key.endsWith('/ready')),[false,true]);
});

// A Main Admin rejection is final for the request: every ACTIVE Teacher of the Class is told once, no lesson or
// Zoom resource exists, and a repeated or unauthorised reject sends nothing.
for(const pg of [false,true])test(`Main Admin rejection notifies every Class Teacher once and creates nothing (${pg?'Postgres':'SQLite'})`,async t=>{
 const deliveries=[],colleague=[];const record=route(deliveries,colleague);
 const runtime={ENVIRONMENT:'staging',RESEND_API_KEY:'fake',NOTIFICATION_FROM_EMAIL:'qa@example.test',APP_BASE_URL:'https://qa.example.test'};
 const transport=compile(strip(mail),{fetch:async(_url,init)=>{record(JSON.parse(init.body));return Response.json({id:`receipt-${crypto.randomUUID()}`});}},'return {deliverEmail,EmailDeliveryRejectedError,emailConfigurationIssue,stagingEmailConfiguration};');
 const service=compile(strip(approval),{zoomMeetingJoinUrl,...compile(strip(ledger),transport,'return {deliverZoomNotification,usableNotificationEmail};')},'return {notifyApprovedZoomBooking,notifyRejectedZoomBooking};');
 const h=await zoomRepairFixture(t,pg,false,{notifyApprovedZoomBooking:(db,_runtime,id,url)=>service.notifyApprovedZoomBooking(db,runtime,id,url),notifyRejectedZoomBooking:(db,_runtime,id)=>service.notifyRejectedZoomBooking(db,runtime,id)});
 const request={action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',classSlotId:'qa-fixed-slot',lessonDate:h.deps.addDays(h.date,1),startTime:'20:00',endTime:'21:00'};
 assert.equal((await h.call('ngck','zoom-schedule',request)).status,201);await h.drain();
 await service.notifyRejectedZoomBooking(h.db,runtime,request.bookingId);assert.equal(deliveries.length+colleague.length,0,'a pending request is never reported as rejected');
 assert.equal((await h.call('ngck','zoom-schedule',{action:'reject',bookingId:request.bookingId})).status,403);await h.drain();assert.equal(deliveries.length+colleague.length,0,'only the Main Admin can reject');
 const rejected=await h.call('qa-admin','zoom-schedule',{action:'reject',bookingId:request.bookingId});assert.equal(rejected.status,200,JSON.stringify(rejected));await h.drain();
 assert.equal(deliveries.length,1);assert.deepEqual(deliveries[0].to,['qa-ngck@example.test']);
 assert.match(deliveries[0].subject,/not approved/);assert.match(deliveries[0].text,/Status: Not approved/);assert.match(deliveries[0].text,/Class: QA Zoom/);assert.match(deliveries[0].text,/Type: EXTRA/);assert.match(deliveries[0].text,/20:00–21:00/);
 assert.doesNotMatch(deliveries[0].text,/https:\/\/|Confirmed Zoom link/);
 assert.equal(colleague.length,1,'the other Class Teacher is told too');assert.deepEqual(colleague[0].to,[COLLEAGUE]);assert.match(colleague[0].text,/Status: Not approved/);
 assert.equal((await h.call('qa-admin','zoom-schedule',{action:'reject',bookingId:request.bookingId})).status,404);await h.drain();
 await service.notifyRejectedZoomBooking(h.db,runtime,request.bookingId);assert.equal(deliveries.length+colleague.length,2,'the rejection is sent once per Teacher');
 const saved=(await h.exec('SELECT status,provider_status,provider_meeting_id,approved_lesson_id FROM zoom_booking_requests WHERE id=?',[request.bookingId])).results[0];
 assert.deepEqual([saved.status,saved.provider_meeting_id,saved.approved_lesson_id],['REJECTED',null,null]);
 assert.equal(Number((await h.exec("SELECT COUNT(*) count FROM lesson_instances WHERE type='EXTRA'")).results[0].count),0,'no lesson is created');
 assert.equal(h.calls.length,0,'no Zoom call');
 const keys=(await h.exec('SELECT delivery_key FROM zoom_notification_deliveries WHERE request_id=? ORDER BY delivery_key',[request.bookingId])).results.map(row=>row.delivery_key);assert.equal(keys.length,2);assert.ok(keys.every(key=>key.endsWith('/rejected')));

 // A Teacher requesting for another Teacher of the Class: both are told, whoever submitted it.
 const forColleague={...request,bookingId:crypto.randomUUID(),teacherId:'qa-junwei',startTime:'18:00',endTime:'19:00'};
 assert.equal((await h.call('ngck','zoom-schedule',forColleague)).status,201,'a Teacher may request for a colleague');await h.drain();
 assert.equal((await h.call('qa-admin','zoom-schedule',{action:'reject',bookingId:forColleague.bookingId})).status,200);await h.drain();
 assert.equal(deliveries.length,2);assert.equal(colleague.length,2);assert.match(colleague[1].text,/18:00–19:00/);assert.match(deliveries[1].text,/18:00–19:00/);

 // An inactive Teacher of the Class is skipped; the active one is still told.
 await h.exec("UPDATE teachers SET status='DISABLED' WHERE id='qa-junwei'");
 const inactive={...request,bookingId:crypto.randomUUID(),startTime:'16:00',endTime:'17:00'};
 assert.equal((await h.call('ngck','zoom-schedule',inactive)).status,201);await h.drain();
 assert.equal((await h.call('qa-admin','zoom-schedule',{action:'reject',bookingId:inactive.bookingId})).status,200);await h.drain();
 assert.equal(deliveries.length,3);assert.equal(colleague.length,2,'an inactive Teacher gets nothing');
});
