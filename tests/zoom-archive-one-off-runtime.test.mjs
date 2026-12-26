import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,action} from './support/attendance-integrity-runtime.mjs';
import {compile} from './support/route-runtime.mjs';

for (const name of ['remove_class','permanent_delete_class']) test(`${name} retains Extra/Replacement identity, receipts and history locally`,async t=>{
 const h=fixture(t);
 h.sqlite.exec(`INSERT INTO zoom_booking_requests(id,class_id,lesson_type,lesson_date,provider_account_key,provider_meeting_id,provider_status,status) VALUES
 ('extra','qa-class','EXTRA','2099-10-01','ZOOM_ACCOUNT_1','101','BOOKED','BOOKED'),
 ('replacement','qa-class','REPLACEMENT','2099-10-02','ZOOM_ACCOUNT_2','101','BOOKED','BOOKED');
 INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata) VALUES('restore','ZOOM_RESTORE_PROVIDER','LESSON_INSTANCE','qa-occurrence','{"phase":"VERIFIED","providerAccountKey":"ZOOM_ACCOUNT_2","meetingId":"202","joinUrl":"https://zoom.us/j/202"}');`);
 const snapshot=()=>({bookings:h.sqlite.prepare('SELECT * FROM zoom_booking_requests ORDER BY id').all(),receipts:h.sqlite.prepare('SELECT * FROM audit_logs ORDER BY id').all(),history:h.sqlite.prepare('SELECT * FROM attendance_records ORDER BY id').all(),lessons:h.sqlite.prepare('SELECT * FROM lesson_instances ORDER BY id').all()});
 const before=snapshot();let calendarCalls=0;
 const fail=()=>assert.fail('Class removal must not call any Zoom helper');
 const run=compile(`async function run(user,body){${action(name)}}`,{...h.deps,resetZoomToWeeklySchedule:async()=>({ok:true}),resumeZoomAfterReset:async()=>({ok:true}),removeZoomClassMeeting:fail,removeFutureZoomClassBookings:fail,archiveRestoredZoomClassOccurrences:fail,removeZoomBookingMeeting:fail,
 malaysiaNow:()=>({date:'2026-10-09'}),deleteOwnedFutureGoogleEvent:async()=>({}),runBoundedCalendarCleanup:async()=>{calendarCalls++;return{results:[],status:'NOT_REQUIRED',failed:0};}},'return run;');
 assert.equal((await run(h.admin,{classId:'qa-class'})).status,200);
 assert.deepEqual(snapshot(),before);assert.equal(calendarCalls,1);
 if(name==='permanent_delete_class') {
  const saved=JSON.parse(h.sqlite.prepare('SELECT snapshot_json FROM recovery_snapshots').get().snapshot_json);
  assert.equal(saved.zoomBookings.length,2);assert.equal(saved.zoomRestoreReceipts.length,1);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM enrolments').get().n,0);
  await assert.rejects(h.deps.ensureClassLifecycleAccess(h.admin,'qa-class'),e=>e.status===403);
 }
});
