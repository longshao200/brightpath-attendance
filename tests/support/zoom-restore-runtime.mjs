import {seedLegacyDeletedRegular} from './legacy-zoom-cancel.mjs';
import {zoomMeetingJoinUrl} from '../../lib/zoom-schedule-projection.mjs';
import {readFile} from 'node:fs/promises';
import {compile} from './route-runtime.mjs';
import {fixture,action} from './attendance-integrity-runtime.mjs';
import * as lifecycle from '../../lib/zoom-class-lifecycle.mjs';
import * as feedback from '../../lib/class-lifecycle-feedback.mjs';
import {futureRegularDates,currentMalaysiaDate} from '../../lib/regular-lesson-dates.mjs';
import {normalizeZoomMeeting,zoomImportMutationId} from '../../lib/zoom-import.mjs';
import {shouldReconcileZoomSlot} from '../../lib/zoom-slot-reconciliation.mjs';
import {validateZoomWeeklyMeeting,zoomWeeklyRecurrence} from '../../lib/zoom-recurrence.mjs';
const strip=s=>s.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const [restoreSource,syncSource]=await Promise.all(['zoom-restore-provider.ts','zoom-class-sync.ts'].map(file=>readFile(new URL(`../../lib/${file}`,import.meta.url),'utf8')));
export class FakeZoomError extends Error{constructor(status,zoomCode){super('Synthetic Zoom failure');this.status=status;this.zoomCode=zoomCode;}}
export function zoomRestoreFixture(t){
 // These fixtures deliberately use 18/19 October 2026 occurrences. Keep their
 // provider and route clocks aligned so future-only guards remain meaningful
 // after that date; the test context restores the real clock automatically.
 try{t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-12T00:00:00Z')});}
 catch(error){if(error.code!=='ERR_INVALID_STATE')throw error;} // Some cases create several fixtures in the same test context.
 const h=fixture(t);h.sqlite.exec(`ALTER TABLE audit_logs RENAME TO permissive_audit_fixture;CREATE TABLE audit_logs(id TEXT PRIMARY KEY,account_id TEXT,action TEXT NOT NULL,entity_type TEXT,entity_id TEXT,metadata TEXT);INSERT INTO audit_logs SELECT * FROM permissive_audit_fixture;DROP TABLE permissive_audit_fixture;DROP TABLE zoom_class_mappings;DROP TABLE zoom_booking_requests;
 CREATE TABLE zoom_class_mappings(provider_account_key TEXT,zoom_meeting_id TEXT,class_id TEXT,class_slot_id TEXT,zoom_host_id TEXT,zoom_topic_snapshot TEXT,disposition TEXT,reconciliation_state TEXT,acted_by_account_id TEXT,last_seen_at TEXT,updated_at TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(provider_account_key,zoom_meeting_id));
 CREATE UNIQUE INDEX linked_slot ON zoom_class_mappings(class_slot_id) WHERE disposition='LINKED' AND class_slot_id IS NOT NULL;
 ALTER TABLE accounts ADD COLUMN teacher_id TEXT;ALTER TABLE accounts ADD COLUMN status TEXT DEFAULT 'ACTIVE';ALTER TABLE accounts ADD COLUMN session_version INTEGER DEFAULT 0;ALTER TABLE audit_logs ADD COLUMN created_at TEXT DEFAULT '';
 CREATE TABLE zoom_booking_requests(original_platform_type TEXT,id TEXT,class_id TEXT,approved_lesson_id TEXT,lesson_type TEXT,lesson_date TEXT,start_time TEXT,end_time TEXT,original_occurrence_date TEXT,original_lesson_id TEXT,provider_account_key TEXT,provider_meeting_id TEXT,provider_meeting_kind TEXT,provider_status TEXT,status TEXT,updated_at TEXT);
 UPDATE classes SET platform_type='ZOOM',weekly_day=0,start_date='2026-10-04',start_time='10:00',end_time='11:00',calendar_sync_enabled=0 WHERE id='qa-class';
 UPDATE class_weekly_slots SET platform_type='ZOOM',weekday=0,start_date='2026-10-04',start_time='10:00',end_time='11:00' WHERE id='qa-slot';
 UPDATE class_weekly_slots SET status='ARCHIVED' WHERE id='qa-sibling-slot';
 INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('qa-zoom-slot','qa-slot','ZOOM','ZOOM_ACCOUNT_1','101','ACTIVE');
 INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition,reconciliation_state)VALUES('ZOOM_ACCOUNT_1','101','qa-class','qa-slot','synthetic-host','LINKED','MATCHED');
 INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,reason)VALUES('synthetic-regular','qa-class','qa-slot','alice','REGULAR','ACTIVE','2026-10-18','10:00','11:00','Preserve note');`);
 h.calls=[];h.meetings=new Map();h.fail=null;h.delay=0;h.next=1000;h.background=[];
 const resource=(account,id)=>`${account}:${id}`;
 const dates=futureRegularDates({weekly_day:0,start_date:'2026-10-04'},currentMalaysiaDate(),50);
 h.meetings.set(resource('ZOOM_ACCOUNT_1',101),{id:101,host_id:'synthetic-host',type:8,timezone:'Asia/Kuala_Lumpur',duration:60,join_url:'https://zoom.us/j/101',recurrence:{type:2,repeat_interval:1,weekly_days:'1'},occurrences:dates.map(date=>({occurrence_id:`synthetic-${date}`,start_time:new Date(`${date}T10:00:00+08:00`).toISOString(),duration:60,status:'available'}))});
 const before=async(method,account,id)=>{h.calls.push({method,account,id});if(h.delay)await new Promise(r=>setTimeout(r,h.delay));const error=h.fail?.({method,account,id});if(error)throw error;};
 const sdk={ZoomApiError:FakeZoomError,
  getZoomAccessToken:async account=>{await before('TOKEN',account);return `synthetic-${account}`;},
  resolveZoomMeetingHost:async(account,token,{savedHostId,requireSavedHost}={})=>{
   await before('HOSTS',account);
   const host=(h.users?.[account]??[{id:'synthetic-host',type:2}]).find(user=>!requireSavedHost||user.id===savedHostId);
   if(!host)throw Object.assign(new Error('Synthetic missing Zoom host'),{restoreCode:'SAVED_HOST_UNAVAILABLE'});
   return {status:200,host};
  },
  createZoomMeeting:async(account,token,host,input)=>{await before('CREATE',account);const id=++h.next,meeting={id,host_id:host,topic:input.topic,agenda:input.agenda,start_time:new Date(`${input.startTime}+08:00`).toISOString(),duration:input.duration,timezone:input.timezone,type:input.recurrence?8:2,join_url:`https://zoom.us/j/${id}`};
   if(input.recurrence){meeting.recurrence={type:2,repeat_interval:1,weekly_days:input.recurrence.weeklyDays};meeting.occurrences=Array.from({length:input.recurrence.endTimes},(_,i)=>{const date=new Date(meeting.start_time);date.setUTCDate(date.getUTCDate()+i*7);return{occurrence_id:`synthetic-new-${id}-${i}`,start_time:date.toISOString(),duration:input.duration,status:'available'};});}
   h.meetings.set(resource(account,id),meeting);if(h.loseCreate){h.loseCreate=false;throw new Error('Synthetic lost creation response');}return{status:201,data:structuredClone(meeting)};},
  getZoomMeeting:async(account,token,id)=>{await before('GET',account,id);const meeting=h.meetings.get(resource(account,id));if(!meeting)throw new FakeZoomError(400,3001);return{status:200,data:structuredClone(meeting)};},
  listZoomMeetings:async(account)=>{await before('LIST',account);return{status:200,data:{...(h.listPageToken?{nextPageToken:h.listPageToken}:{}),meetings:[...h.meetings.entries()].filter(([key])=>key.startsWith(account+':')).map(([,meeting])=>structuredClone(meeting))}};},
  deleteZoomMeeting:async(account,token,id)=>{await before('DELETE',account,id);h.meetings.delete(resource(account,id));if(h.loseDelete){h.loseDelete=false;throw new Error('Synthetic lost deletion response');}return{status:204};},
  deleteZoomMeetingOccurrence:async(account,token,id,occurrenceId)=>{await before('DELETE_OCCURRENCE',account,id);const meeting=h.meetings.get(resource(account,id));if(!meeting)throw new FakeZoomError(400,3001);meeting.occurrences=meeting.occurrences.filter(row=>row.occurrence_id!==occurrenceId);return{status:204};},
 };
 const restored=compile(strip(restoreSource),{...h.deps,...sdk,zoomMeetingJoinUrl},'return {createFreshZoomRestoreMeeting,cancelRestoredZoomProvider,archiveRestoredZoomClassOccurrences,restoreArchivedZoomClassOverrides,restoredZoomLessonProjection};');
 const sync=compile(strip(syncSource),{...h.deps,...sdk,...restored,...lifecycle,...feedback,normalizeZoomMeeting,zoomImportMutationId,shouldReconcileZoomSlot,futureRegularDates,currentMalaysiaDate,validateZoomWeeklyMeeting,zoomWeeklyRecurrence},'return {restoreZoomClassOccurrence,removeZoomClassOccurrence,verifyZoomClassRestore,commitZoomClassRestore,reconcileZoomClassSlots,removeZoomClassMeeting};');
 const removeBooking=async booking=>{if(booking.provider_status==='CANCELLED')return{status:'REMOVED'};await sdk.deleteZoomMeeting(booking.provider_account_key,'synthetic',Number(booking.provider_meeting_id));h.sqlite.prepare("UPDATE zoom_booking_requests SET provider_status='CANCELLED' WHERE id=?").run(booking.id);return{status:'REMOVED'};};
 // A recorded Restore that already started its own meeting: the Class-meeting step hands it back to be finished.
 const deps={...h.deps,...sdk,...feedback,...restored,...sync,restoreRegularFromClassMeeting:async()=>null,waitUntil:p=>h.background.push(p),id:()=>crypto.randomUUID(),malaysiaNow:()=>({date:currentMalaysiaDate()}),weekdayFromCalendarDate:date=>new Date(date+'T00:00:00Z').getUTCDay(),malaysiaLessonTiming:()=>({ended:false}),
  lessonCancellationConflict:async id=>h.sqlite.prepare("SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED')").get(id)?{error:'Synthetic protected Attendance',code:'ATTENDANCE_PROTECTED'}:null,
  deleteOwnedFutureGoogleEvent:async()=>({status:'SKIPPED'}),calendarCleanupFeedback:()=>({}),lifecycleCalendarFeedback:async()=>({}),deferLifecycleCalendarSync:(ids,action)=>{(h.calendarSyncCalls??=[]).push({ids,action});},materializeFutureRegularLessons:async()=>{},
  removeZoomBookingMeeting:removeBooking,removeFutureZoomClassBookings:async()=>({status:'SKIPPED',removed:0,failed:0,failures:[]}),runBoundedCalendarCleanup:async()=>({status:'SKIPPED',failed:0}),
 };
 const actions=Object.fromEntries(['restore_lesson','cancel_lesson','remove_class','restore_class'].map(name=>[name,compile(`async function run(user,body){${action(name)}}`,deps,'return run;')]));
 h.call=async(body,user=h.admin)=>{try{const response=await actions[body.action](user,body);return{status:response.status,body:await response.json()};}catch(error){if(error instanceof Response)return{status:error.status,body:await error.json()};throw error;}};
 h.restore=(id='synthetic-regular',user)=>h.call({action:'restore_lesson',classId:'qa-class',occurrenceId:id},user);
 h.cancel=(id='synthetic-regular',user)=>h.call({action:'cancel_lesson',classId:'qa-class',occurrenceId:id,lessonDate:id==='synthetic-regular'?'2026-10-18':'2026-10-19'},user);
 // Explicit historical fixture setup: the former implementation deleted this
 // provider resource. Production h.cancel() continues to exercise Soft Cancel.
 h.legacyCancel=(id='synthetic-regular')=>seedLegacyDeletedRegular(h.db,{...restored,...sync},id);
 h.sdk=sdk;h.restored=restored;h.sync=sync;h.resource=resource;
 h.replacement=()=>{h.sqlite.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='synthetic-regular'; INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id)VALUES('synthetic-replacement','qa-class','qa-slot','alice','REPLACEMENT','ACTIVE','2026-10-19','14:00','15:00','synthetic-regular');INSERT INTO zoom_booking_requests(id,class_id,approved_lesson_id,lesson_type,lesson_date,start_time,end_time,provider_account_key,provider_meeting_id,provider_status,status,updated_at)VALUES('synthetic-booking','qa-class','synthetic-replacement','REPLACEMENT','2026-10-19','14:00','15:00','ZOOM_ACCOUNT_2','202','BOOKED','BOOKED',NULL)");h.meetings.set(resource('ZOOM_ACCOUNT_2',202),{id:202,type:2,host_id:'synthetic-host',duration:60,start_time:'2026-10-19T06:00:00Z',join_url:'https://zoom.us/j/202'});};
 return h;
}
