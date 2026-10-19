import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from './support/route-runtime.mjs';
import {strip} from './support/cross-account-runtime.mjs';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {zoomProviderAccountLabel} from '../lib/zoom-provider-accounts.mjs';
import {zoomBookingReviewTarget} from '../lib/zoom-booking-review.mjs';
const read=p=>readFile(new URL(`../${p}`,import.meta.url),'utf8');
const [mailSource,serviceSource]=await Promise.all(['lib/email-notifications.ts','lib/zoom-booking-email.ts'].map(read));
const runtime={ENVIRONMENT:'staging',RESEND_API_KEY:'fake-test-only',NOTIFICATION_FROM_EMAIL:'BrightPath <qa@example.test>',APP_BASE_URL:'https://qa.example.test'};
async function setup(t,pg=false,fetcher){
 const deliveries=[];
 const mail=compile(strip(mailSource),{fetch:async(url,init)=>{deliveries.push({url,init,body:JSON.parse(init.body)});return fetcher?fetcher(url,init):Response.json({id:'fake-message'});}},'return {deliverEmail,stagingEmailConfiguration};');
 const service=compile(strip(serviceSource),{...mail,zoomProviderAccountLabel},'return notifyPendingZoomBooking;');
 let registrations=0;
 const h=await zoomRepairFixture(t,pg,false,{notifyPendingZoomBooking:(db,_env,id)=>{registrations++;return service(db,runtime,id);}});
 // Existing recovery_email is PostgreSQL-only; mirror that column for SQLite
 // service fixtures without changing production's schema or staging gate.
 if(!pg)await h.exec('ALTER TABLE accounts ADD COLUMN recovery_email TEXT');
 await h.exec("UPDATE accounts SET recovery_email='admin@example.test' WHERE id='qa-admin'");
 const body=(type='EXTRA',override={})=>({action:'submit',bookingId:crypto.randomUUID(),classId:'qa-fixed',teacherId:'qa-ngck',type,lessonDate:h.deps.addDays(h.date,1),startTime:'20:00',endTime:'21:00',providerAccountKey:'ZOOM_ACCOUNT_1',calendarSyncEnabled:false,...(type==='REPLACEMENT'?{originalLessonId:'qa-zoom-source',classSlotId:'qa-fixed-slot',originalProviderAccountKey:'ZOOM_ACCOUNT_1',originalMeetingId:'5151'}:{}),...override});
 return {h,deliveries,body,service,registrations:()=>registrations};
}
for(const pg of [false,true])for(const type of ['EXTRA','REPLACEMENT'])test(`${type} pending save sends once through existing Resend (${pg?'Postgres':'SQLite'})`,async t=>{
 const {h,body,deliveries,registrations}=await setup(t,pg);
 await h.exec("UPDATE classes SET name=? WHERE id='qa-fixed'",['Class <script> & "A"']);
 const request=body(type),saved=await h.call('ngck','zoom-schedule',request);assert.equal(saved.status,201,JSON.stringify(saved));assert.equal(saved.body.status,'PENDING');await h.drain();
 assert.equal(registrations(),1);assert.equal(deliveries.length,1);
 const {url,init,body:message}=deliveries[0];assert.equal(url,'https://api.resend.com/emails');assert.deepEqual(message.to,['admin@example.test']);assert.equal(message.from,runtime.NOTIFICATION_FROM_EMAIL);
 assert.equal(message.subject,"BrightPath — New Zoom Booking request");
 assert.equal(init.headers['Idempotency-Key'],`zoom-booking-pending/${request.bookingId}`);assert.ok(init.signal instanceof AbortSignal);
 for(const value of ['Class <script> & "A"','NG CHUN KIAT',type,request.lessonDate,'20:00–21:00','Zoom Account 1','Sign in','Approve or Reject'])assert.ok(message.text.includes(value),value);
 assert.ok(!message.html.includes('<script>'));assert.ok(message.html.includes('&lt;script&gt;'));assert.ok(message.html.includes('&amp;'));
 const review=new URL(message.text.match(/Review request: (.+)/)[1]);assert.equal(review.origin,runtime.APP_BASE_URL);assert.deepEqual(zoomBookingReviewTarget(review.search),{bookingId:request.bookingId,lessonDate:request.lessonDate});assert.ok(!review.search.includes('token'));assert.ok(!review.search.includes('action'));
 assert.equal(message.text,`A new Zoom Booking request is pending approval.\n\nClass: Class <script> & "A"\nTeacher: NG CHUN KIAT\nBooking Type: ${type}\nDate: ${request.lessonDate}\nTime: 20:00–21:00 (Malaysia time)\nZoom Account: Zoom Account 1\n\nSign in to BrightPath as Main Admin to review this request and Approve or Reject. This email is notification only.\n\nReview request: ${review.href}`);
 assert.equal((await h.call('ngck','zoom-schedule',request)).status,200);await h.drain();assert.equal(deliveries.length,1);assert.equal(h.calls.length,0,'Teacher requests do not create or modify Zoom meetings');
 assert.equal((await h.call('qa-admin','zoom-schedule',{action:'reject',bookingId:request.bookingId})).status,200);await h.drain();assert.equal(deliveries.length,1,'review is not another notification');
 const second=body(type);assert.equal((await h.call('ngck','zoom-schedule',second)).status,201);await h.drain();assert.equal(deliveries.length,2,'a new request gets a new email');assert.notEqual(deliveries[0].init.headers['Idempotency-Key'],deliveries[1].init.headers['Idempotency-Key']);
});
for(const pg of [false,true])test(`parallel new-request insert has one winning email (${pg?'Postgres':'SQLite'})`,async t=>{
 const {h,body,deliveries,registrations}=await setup(t,pg),request=body(),prepare=h.db.prepare.bind(h.db);let arrivals=0,release;const gate=new Promise(r=>release=r);
 h.db.prepare=sql=>{const s=prepare(sql);if(sql.startsWith('SELECT id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_lesson_id,status,provider_status'))s.first=async()=>{if(++arrivals===2)release();await gate;return null;};return s;};
 const results=await Promise.all([h.call('ngck','zoom-schedule',request),h.call('ngck','zoom-schedule',request)]);assert.ok(results.every(r=>r.status===201),JSON.stringify(results));await h.drain();assert.equal(registrations(),1);assert.equal(deliveries.length,1);
});
for(const failure of ['http','network','unconfirmed'])test(`email ${failure} failure preserves pending request and cannot repeat on retry`,async t=>{
 const {h,body,deliveries}=await setup(t,false,()=>{if(failure==='network')throw Error('fake delivery failure');return failure==='http'?Response.json({error:'fake'},{status:503}):Response.json({});});
 const request=body();assert.equal((await h.call('ngck','zoom-schedule',request)).status,201);await h.drain();
 const row=(await h.exec('SELECT status,provider_status FROM zoom_booking_requests WHERE id=?',[request.bookingId])).results[0];assert.equal(row.status,'PENDING');assert.equal(row.provider_status,'DISABLED');
 assert.equal((await h.call('ngck','zoom-schedule',request)).status,200);await h.drain();assert.equal(deliveries.length,1);
});
test('saved response does not wait for the email provider',async t=>{
 let release;const gate=new Promise(r=>release=r);const {h,body}=await setup(t,false,async()=>{await gate;return Response.json({id:'fake'});});
 try{const result=await Promise.race([h.call('ngck','zoom-schedule',body()),new Promise((_,reject)=>setTimeout(()=>reject(Error('booking blocked by email')),1500).unref())]);assert.equal(result.status,201);}finally{release();await h.drain();}
});
test('failed saves, invalid permissions, and Main Admin immediate bookings do not notify',async t=>{
 const {h,body,deliveries,registrations}=await setup(t);assert.equal((await h.call('qa-outsider','zoom-schedule',body())).status,403);
 const batch=h.db.batch.bind(h.db);h.db.batch=entries=>{if(entries.some(s=>s.sql.includes('INSERT INTO zoom_booking_requests')))throw Error('fake save rollback');return batch(entries);};
 assert.equal((await h.call('ngck','zoom-schedule',body())).status,500);h.db.batch=batch;await h.drain();assert.equal(deliveries.length,0);assert.equal(registrations(),0);
 assert.equal((await h.call('qa-admin','zoom-schedule',body())).status,201);await h.drain();assert.equal(registrations(),0);
});
test('missing recipient or configuration is contained after the booking save',async t=>{
 const {h,body,deliveries,service}=await setup(t);await h.exec("UPDATE accounts SET recovery_email=NULL WHERE id='qa-admin'");assert.equal((await h.call('ngck','zoom-schedule',body())).status,201);await h.drain();assert.equal(deliveries.length,0);await service(h.db,{},crypto.randomUUID());assert.equal(deliveries.length,0);
});
test('review links reject malformed IDs/dates and never contain an approval action',()=>{
 for(const search of ['', '?zoomBooking=not-a-uuid&zoomDate=2026-10-20',`?zoomBooking=${crypto.randomUUID()}&zoomDate=2026-02-30`,`?zoomBooking=${crypto.randomUUID()}&zoomDate=https://evil.test`])assert.equal(zoomBookingReviewTarget(search),null);
});
