import {zoomMeetingJoinUrl} from '../lib/zoom-schedule-projection.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from './support/route-runtime.mjs';
import {strip} from './support/cross-account-runtime.mjs';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
const read=p=>readFile(new URL(`../${p}`,import.meta.url),'utf8');
const [mail,ledger,approval]=await Promise.all(['lib/email-notifications.ts','lib/zoom-notification-delivery.ts','lib/zoom-approval-email.ts'].map(read));
for(const pg of [false,true])test(`confirmed approval sends once; failures preserve booking and safe retry (${pg?'Postgres':'SQLite'})`,async t=>{
 const deliveries=[];let reject=false, ambiguous=false;
 const runtime={ENVIRONMENT:'staging',RESEND_API_KEY:'fake',NOTIFICATION_FROM_EMAIL:'qa@example.test',APP_BASE_URL:'https://qa.example.test'};
 const transport=compile(strip(mail),{fetch:async(_url,init)=>{deliveries.push(JSON.parse(init.body));return ambiguous?Response.json({},{status:503}):reject?Response.json({},{status:422}):Response.json({id:'fake-receipt'});}},'return {deliverEmail,EmailDeliveryRejectedError,stagingEmailConfiguration};');
 const service=compile(strip(approval),{zoomMeetingJoinUrl,...compile(strip(ledger),transport,'return {deliverZoomNotification,usableNotificationEmail};')},'return notifyApprovedZoomBooking;');
 const h=await zoomRepairFixture(t,pg,false,{notifyApprovedZoomBooking:(db,_runtime,id,url)=>service(db,runtime,id,url)});
 const body=()=>({action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type:'EXTRA',lessonDate:h.deps.addDays(h.date,1),startTime:'20:00',endTime:'21:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false});
 const request=body();assert.equal((await h.call('ngck','zoom-schedule',request)).status,201);await h.drain();
 await service(h.db,runtime,request.bookingId);assert.equal(deliveries.length,0,'pending cannot send approval');
 reject=true;assert.equal((await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:request.bookingId})).status,200);await h.drain();
 assert.equal(deliveries.length,1);assert.deepEqual(deliveries[0].to,['qa-ngck@example.test']);assert.match(deliveries[0].text,/Status: Approved/);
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
 h.fail(({method,path})=>method==='POST'&&path.includes('/meetings'));
 assert.equal((await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:failed.bookingId})).status,502);await h.drain();assert.equal(deliveries.length,2);h.fail(null);
 const replacement={...body(),type:'REPLACEMENT',lessonDate:h.date,originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151'};
 assert.equal((await h.call('ngck','zoom-schedule',replacement)).status,201);ambiguous=true;
 const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:replacement.bookingId});assert.equal(approved.status,200,JSON.stringify(approved));await h.drain();assert.equal(deliveries.length,3);assert.match(deliveries[2].text,/Type: REPLACEMENT/);
 const beforeRetry=h.calls.length;ambiguous=false;await service(h.db,runtime,replacement.bookingId);assert.equal(deliveries.length,3,'ambiguous503 cannot resend');assert.equal(h.calls.length,beforeRetry);
 const diagnostics=await h.call('qa-admin','zoom-schedule',{action:'approved_email_status',bookingId:replacement.bookingId});assert.equal(diagnostics.status,200);assert.equal(diagnostics.body.deliveries[0].status,'UNCONFIRMED');
 await h.exec("DELETE FROM zoom_notification_deliveries WHERE request_id=?",[replacement.bookingId]);
 await h.exec("UPDATE teachers SET email='bad-address' WHERE id='qa-ngck'");await service(h.db,runtime,replacement.bookingId);assert.equal(deliveries.length,3);
 await h.exec("UPDATE teachers SET email='qa-ngck@example.test',status='DISABLED' WHERE id='qa-ngck'");await service(h.db,runtime,replacement.bookingId);assert.equal(deliveries.length,3);
 await h.exec("UPDATE teachers SET status='ACTIVE' WHERE id='qa-ngck'");
 // A reassigned account cannot inherit the original requester's notification.
 await h.exec("UPDATE accounts SET teacher_id=NULL WHERE id='qa-ngck'");await service(h.db,runtime,replacement.bookingId);assert.equal(deliveries.length,3);

 for(const failure of ['registration','async']) {
 const registration=await zoomRepairFixture(t,pg,false,{notifyApprovedZoomBooking:()=>{if(failure==='registration')throw Error('synthetic notification registration failure');return Promise.reject(Error('synthetic asynchronous delivery failure'));}});
 const another=body();assert.equal((await registration.call('ngck','zoom-schedule',another)).status,201);
 const retained=await registration.call('qa-admin','zoom-schedule',{action:'approve',bookingId:another.bookingId});assert.equal(retained.status,200,JSON.stringify(retained));
 const durable=(await registration.exec('SELECT status,provider_status FROM zoom_booking_requests WHERE id=?',[another.bookingId])).results[0];assert.deepEqual([durable.status,durable.provider_status],['BOOKED','BOOKED']);await registration.drain();
 const calls=registration.calls.length;await service(registration.db,runtime,another.bookingId);assert.equal(registration.calls.length,calls,'notification retry never rebooks');
 }
});
