import { lessonPlatformTypeSql } from '@/lib/lesson-platform.mjs';
import { isZoomProviderAccountKey } from "@/lib/zoom-provider-accounts.mjs";
import { getDb } from '@/lib/server-auth';
import { createFreshZoomRestoreMeeting } from '@/lib/zoom-restore-provider';
import { captureZoomOccurrence, runZoomOccurrenceV3, ZoomV3Blocked } from '@/lib/zoom-occurrence-v3.mjs';
import { upperPendingStatement } from '@/lib/zoom-occurrence-overrides';
import { zoomLifecycleV3Enabled, getZoomAccessToken, getZoomMeeting, patchZoomMeetingOccurrence, deleteZoomMeetingOccurrence, updateZoomMeeting, deleteZoomMeeting, ZoomApiError, type ZoomProviderAccountKey } from '@/lib/zoom-api';

type Row = Record<string, unknown>;
type Frame = {table: string; row: Row};
type Resource = {account: ZoomProviderAccountKey; meetingId: string; hostId: string; joinUrl: string; occurrenceId: string; meetingType?: 2; restoreLessonId?: string; origin?: {account: ZoomProviderAccountKey; meetingId: string; hostId: string}};
type Schedule = {startTime: string; duration: number};
type Pointer = {resource: Resource; schedule: Schedule; cancelled: boolean; softCancelled?: boolean; keepSource?: boolean; generation: string; receiptKey?: string; source?: Row; offZoom?: boolean; onTop?: boolean};
type Receipt = {
  phase: string; kind: string; key: string; generation: string; payload: Row; lesson: Row; original?: Row; booking?: Row; lessonId: string;
  source?: Row; resource: Resource; before: Schedule; after: Schedule; frames: Frame[]; verifiedOccurrenceId?: string; offZoom?: boolean; timetable?: boolean; restoreNote?: string; activeResource?: Resource; restoreBaseline?: Row | null; keepSource?: boolean;
};
const same = (a: unknown,b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const blocked = (reason: string): never => { throw new ZoomV3Blocked(reason); };
const read = async (key: string) => getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(key).first<Row>();
const pointerKey = (lessonId: unknown) => `zoom-v3-resource:${String(lessonId)}`;
const decode = <T>(row: Row | null): T | null => row ? JSON.parse(String(row.metadata)) as T : null;

export function zoomV3Schedule(lesson: Row): Schedule {
  const date = String(lesson.lesson_date), start = String(lesson.start_time).slice(0,5), end = String(lesson.end_time).slice(0,5);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end)) return blocked('Invalid lesson schedule.');
  const startTime = `${date}T${start}:00+08:00`;
  const mins = (value: string) => Number(value.slice(0,2))*60+Number(value.slice(3,5));
  const duration = (mins(end)-mins(start)+1440)%1440;
  if (duration <= 0 || !Number.isFinite(Date.parse(startTime)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0,10)!==date) return blocked('Invalid lesson duration or date.');
  return {startTime,duration};
}
async function getResourceMeeting(resource: Resource, previousOccurrences=false) {
  const token=await getZoomAccessToken(resource.account);
  // Zoom omits started/past occurrences by default. Post-start Replacement
  // Cancel/Reschedule must still find its exact occurrence (read-only flag).
  try{return (await getZoomMeeting(resource.account,token,Number(resource.meetingId),previousOccurrences?{showPreviousOccurrences:true}:{})).data;}
  catch(error){if(resource.meetingType===2&&error instanceof ZoomApiError&&error.zoomCode===3001)return null;throw error;}
}
async function cancelledResourceSnapshot(resource: Resource) {
  const meeting=await getResourceMeeting(resource);
  if(resource.meetingType===2){if(meeting)return blocked('The cancelled one-off is still present. Fresh Restore is blocked.');return null;}
  if(!meeting||String(meeting.id)!==resource.meetingId||meeting.type!==8||meeting.host_id!==resource.hostId||meeting.join_url!==resource.joinUrl||['deleted','cancelled'].includes(String(meeting.status).toLowerCase())||!Array.isArray(meeting.occurrences))return blocked('The cancelled parent identity is unverified.');
  if(!meeting.occurrences.every(row=>row.occurrence_id&&Number.isFinite(Date.parse(String(row.start_time)))&&Number(row.duration)>0)||new Set(meeting.occurrences.map(row=>row.occurrence_id)).size!==meeting.occurrences.length)return blocked('The cancelled parent sibling evidence is incomplete.');
  if(meeting.occurrences.some(row=>row.occurrence_id===resource.occurrenceId&&!['deleted','cancelled'].includes(String(row.status??'available'))))return blocked('The original occurrence is available again. Fresh Restore is blocked.');
  return {id:meeting.id,hostId:meeting.host_id,joinUrl:meeting.join_url,topic:meeting.topic,timezone:meeting.timezone,recurrence:meeting.recurrence,occurrences:meeting.occurrences.map(row=>[row.occurrence_id,Date.parse(String(row.start_time)),Number(row.duration),row.status??'available']).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))};
}
async function framesFor(lesson: Row, actorId: string, booking?: Row, original?: Row, resource?: Resource): Promise<Frame[]> {
  const db=getDb(), frames: Frame[]=[];
  const reads: {table: string; sql: string; values: unknown[]; required: boolean; many: boolean}[]=[];
  const add=(table:string,sql:string,values:unknown[],required=true,many=false)=>{ reads.push({table,sql,values,required,many}); };
  add('accounts',"SELECT id,role,teacher_id,status,session_version FROM accounts WHERE id=? AND status='ACTIVE'",[actorId]);
  add('class_teachers','SELECT class_id,teacher_id FROM class_teachers WHERE class_id=?',[lesson.class_id],false,true);
  add('lesson_instances','SELECT * FROM lesson_instances WHERE id=?',[lesson.id]);
  if(original)add('lesson_instances','SELECT * FROM lesson_instances WHERE id=?',[original.id]);
  add('classes','SELECT * FROM classes WHERE id=? AND status=\'ACTIVE\'',[lesson.class_id]);
  if(lesson.class_slot_id){
    add('class_weekly_slots',"SELECT * FROM class_weekly_slots WHERE id=? AND class_id=? AND status='ACTIVE' AND platform_type='ZOOM'",[lesson.class_slot_id,lesson.class_id]);
    add('class_slot_provider_mappings',"SELECT * FROM class_slot_provider_mappings WHERE slot_id=? AND provider='ZOOM' AND status='ACTIVE'",[lesson.class_slot_id]);
  }
  // Shared imported meetings can map through an explicit member reference.
  add('zoom_class_mappings',"SELECT * FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED'",[lesson.class_id],false,true);
  if(booking){
    add('zoom_booking_requests','SELECT * FROM zoom_booking_requests WHERE id=?',[booking.id]);
    // Teaching Team requests store no Teacher: freeze the Class team instead (at least one row required).
    if(booking.teacher_id!=null){
      add('teachers',"SELECT * FROM teachers WHERE id=? AND status='ACTIVE'",[booking.teacher_id]);
      add('class_teachers','SELECT * FROM class_teachers WHERE class_id=? AND teacher_id=?',[booking.class_id,booking.teacher_id]);
    }else add('class_teachers',"SELECT ct.* FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id AND t.status='ACTIVE' WHERE ct.class_id=? ORDER BY ct.teacher_id",[booking.class_id],true,true);
    add('audit_logs',"SELECT * FROM audit_logs WHERE action='ZOOM_BOOKING_SOURCE' AND entity_id=? ORDER BY created_at DESC LIMIT 1",[booking.id]);
  }
  for(const target of [lesson,original].filter(Boolean) as Row[]){
    add('audit_logs',"SELECT * FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'",[pointerKey(target.id)],false);
  }
  // Only a Restore-created one-off carries an ownership receipt; an original one-time meeting has none.
  if(resource?.meetingType===2&&resource.restoreLessonId)add('audit_logs',"SELECT * FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'",[`zoom-restored-provider:${resource.restoreLessonId}`]);
  // One transaction/connection for independent snapshots, rather than opening
  // a connection and BEGIN/SET/COMMIT for every row on Hyperdrive.
  const results=await db.batch(reads.map(read=>db.prepare(read.sql).bind(...read.values)));
  results.forEach((result,index)=>{
    const read=reads[index];
    if(read.required&&!result.results.length)blocked('The exact lesson, class, slot or provider mapping is unavailable.');
    for(const row of read.many?result.results:result.results.slice(0,1))frames.push({table:read.table,row});
  });
  return frames;
}
function mappingPredicate(resource: Resource,lesson: Row) {
  // Restored overrides still belong to the stable slot's original series.
  resource={...resource,...resource.origin};
  return {sql:"(SELECT COUNT(*) FROM zoom_class_mappings m WHERE m.class_id=? AND m.provider_account_key=? AND m.zoom_meeting_id=? AND m.zoom_host_id=? AND m.disposition='LINKED' AND ((? IS NULL AND m.class_slot_id IS NULL) OR EXISTS(SELECT 1 FROM class_slot_provider_mappings pm WHERE pm.slot_id=? AND pm.provider='ZOOM' AND pm.status='ACTIVE' AND pm.provider_account_key=m.provider_account_key AND (pm.external_resource_id=m.zoom_meeting_id OR pm.external_resource_id='zoom-series:'||m.zoom_meeting_id||':slot:'||pm.slot_id))))=1",values:[lesson.class_id,resource.account,resource.meetingId,resource.hostId,lesson.class_slot_id??null,lesson.class_slot_id??null]};
}
async function currentMapping(resource: Resource,lesson: Row) {
  const predicate=mappingPredicate(resource,lesson);
  return Boolean(await getDb().prepare(`SELECT 1 WHERE ${predicate.sql}`).bind(...predicate.values).first());
}
// Where Zoom holds this Regular now. A period switch or a schedule save may give its day a new
// occurrence ID, so the day is found by its exact time. offZoom: the lesson has no occurrence of its
// own, because its period is not on Zoom yet, or another lesson that day holds the shared link (`onTop`:
// a Replacement or an Extra).
// null: Zoom should show it and does not. One GET, never a write.
async function placeOnZoom(resource: Resource,lesson: Row,schedule: Schedule): Promise<{occurrenceId: string; offZoom: boolean; onTop?: boolean}|null> {
  // Zoom leaves out an occurrence that has started; a Replacement may be cancelled or moved after its start.
  const meeting=await getResourceMeeting(resource,lesson.type==='REPLACEMENT');
  const live=(row: {status?: unknown})=>!['deleted','cancelled'].includes(String(row.status??'').toLowerCase());
  if(!meeting||!live(meeting)||String(meeting.id)!==resource.meetingId||meeting.host_id!==resource.hostId||meeting.type!==8||(resource.joinUrl&&meeting.join_url!==resource.joinUrl)||!Array.isArray(meeting.occurrences))return null;
  const rows=meeting.occurrences.filter(live).map(row=>({id:String(row.occurrence_id??''),ms:Date.parse(String(row.start_time)),duration:Number(row.duration)}));
  if(rows.some(row=>!row.id||!Number.isFinite(row.ms)))return null;
  const exact=rows.filter(row=>row.ms===Date.parse(schedule.startTime)&&row.duration===schedule.duration);
  const own=rows.find(row=>row.id===resource.occurrenceId);
  const match=exact.find(row=>row===own)??(exact.length===1?exact[0]:undefined);
  if(match)return {occurrenceId:match.id,offZoom:false};
  if(exact.length)return null;
  const local=(ms: number)=>new Date(ms+8*3600000).toISOString(),date=schedule.startTime.slice(0,10);
  const saved=await getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_OCCURRENCE_OVERRIDE'").bind(`zoom-occurrence-override:${resource.account}:${resource.meetingId}`).first<Row>();
  const state=saved?JSON.parse(String(saved.metadata)) as {through?: string|null; slots?: {slotId?: string; weekday: number; time: string; duration: number; startDate: string; endDate: string|null}[]}:null;
  const through=state?.through??rows.map(row=>local(row.ms).slice(0,10)).sort().at(-1);
  if(through&&date>through)return {occurrenceId:'',offZoom:true};
  // A Replacement that Zoom does not hold at all (wiped by a series change, not placed yet, or sharing an
  // earlier lesson's link) is put back from the timetable. One found at another time was changed by hand.
  if(lesson.type==='REPLACEMENT')return own?null:{occurrenceId:'',offZoom:true};
  const sameDay=rows.filter(row=>local(row.ms).slice(0,10)===date);
  const shared=sameDay.length===1&&(state?.slots??[]).some(slot=>slot.slotId!==String(lesson.class_slot_id??'')&&slot.weekday===new Date(`${date}T00:00:00Z`).getUTCDay()
    &&slot.startDate<=date&&(!slot.endDate||date<=slot.endDate)&&slot.time===local(sameDay[0].ms).slice(11,16)&&slot.duration===sameDay[0].duration);
  if(shared)return {occurrenceId:'',offZoom:true};
  if(sameDay.length!==1)return null;
  const holders=await getDb().prepare(`SELECT li.lesson_date,li.start_time,li.end_time FROM lesson_instances li JOIN zoom_booking_requests b ON b.approved_lesson_id=li.id
    WHERE li.class_id=? AND li.type IN ('EXTRA','REPLACEMENT') AND li.status='ACTIVE' AND li.lesson_date=? AND b.provider_account_key=? AND b.provider_meeting_id=?`).bind(lesson.class_id,date,resource.account,resource.meetingId).all<Row>();
  return holders.results.some(row=>{const at=zoomV3Schedule(row);return Date.parse(at.startTime)===sameDay[0].ms&&at.duration===sameDay[0].duration;})?{occurrenceId:'',offZoom:true,onTop:true}:null;
}
// Whether this move needs more than one change on Zoom: the day it leaves or the day it goes to has another
// lesson of the class on the same meeting (Zoom keeps one occurrence a day, the others use its link), or a
// cancelled Replacement goes back to a day of a later period. The timetable is saved first, then Zoom follows.
async function needsTimetable(kind: string,resource: Resource,lesson: Row,original: Row|undefined,before: Schedule,after: Schedule) {
  const ids=[lesson.id,original?.id??lesson.id];
  // A Replacement that already started leaves nothing to arrange on its day.
  const checks=[...new Set([...(Date.parse(before.startTime)>Date.now()?[before.startTime.slice(0,10)]:[]),after.startTime.slice(0,10)])].map(date=>({sql:`EXISTS(SELECT 1 FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.provider_account_key=?
        WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.weekday=? AND ws.start_date<=? AND (ws.end_date IS NULL OR ws.end_date>=?) AND (pm.external_resource_id=? OR pm.external_resource_id='zoom-series:'||?||':slot:'||ws.id)
          AND NOT EXISTS(SELECT 1 FROM lesson_instances li WHERE li.class_id=ws.class_id AND li.class_slot_id=ws.id AND li.type='REGULAR' AND li.lesson_date=? AND (li.status='REPLACED' OR li.id IN (?,?))))
      OR EXISTS(SELECT 1 FROM lesson_instances li JOIN zoom_booking_requests b ON b.approved_lesson_id=li.id
        WHERE li.class_id=? AND li.type IN ('EXTRA','REPLACEMENT') AND li.status='ACTIVE' AND li.lesson_date=? AND li.id NOT IN (?,?) AND b.provider_account_key=? AND b.provider_meeting_id=?)`,
    values:[resource.account,lesson.class_id,new Date(`${date}T00:00:00Z`).getUTCDay(),date,date,resource.meetingId,resource.meetingId,date,...ids,lesson.class_id,date,...ids,resource.account,resource.meetingId]}));
  const row=await getDb().prepare(`SELECT CASE WHEN ${checks.map(check=>check.sql).join(' OR ')} THEN 1 ELSE 0 END AS shared,(SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_OCCURRENCE_OVERRIDE') AS state`)
    .bind(...checks.flatMap(check=>check.values),`zoom-occurrence-override:${resource.account}:${resource.meetingId}`).first<Row>();
  if(Number(row?.shared))return true;
  const through=row?.state?(JSON.parse(String(row.state)) as {through?: string|null}).through:null;
  return Boolean(kind==='CANCEL_REPLACEMENT'&&through&&after.startTime.slice(0,10)>through);
}
// Ask for Zoom to follow the timetable, in the same transaction as the lesson (the series lock is held).
async function timetableStatement(state: Receipt,actorId: string) {
  const vacated=state.kind!=='REPLACE'&&state.resource.occurrenceId?[{date:state.before.startTime.slice(0,10),time:state.before.startTime.slice(11,16),minutes:state.before.duration}]:[];
  return upperPendingStatement(getDb(),actorId,{account:state.resource.account,meetingId:state.resource.meetingId,classId:String(state.lesson.class_id)},vacated);
}
// An attempt that stopped before its first write to Zoom, and no longer holds the series, left nothing behind.
async function abandoned(state: Receipt|null) {
  return state?.phase==='PREPARED'&&decode<{owner:string|null}>(await read(lockKey(state.resource)))?.owner!==state.key;
}
const softKind=(kind: string)=>['SOFT_CANCEL','SOFT_RESTORE'].includes(kind);
async function resolve(lesson: Row, allowRestored=false, soft=false, target: Row=lesson): Promise<Pointer> {
  const pointer=decode<Pointer>(await read(pointerKey(lesson.id)));
  if(pointer){if(!await currentMapping(pointer.resource,lesson))return blocked('The current Class mapping no longer owns this original occurrence.');
    // A lesson whose saved occurrence is out of date is found again at its current time. A lesson whose
    // Zoom day was deleted by an old cancellation, and a one-off meeting, keep their exact saved identity.
    if(!['REGULAR','REPLACEMENT'].includes(String(lesson.type))||pointer.resource.meetingType===2||(pointer.cancelled&&!pointer.softCancelled))return pointer;
    const schedule=zoomV3Schedule(target),place=await placeOnZoom(pointer.resource,lesson,schedule);
    if(!place)return pointer;
    return {...pointer,resource:{...pointer.resource,occurrenceId:place.occurrenceId},offZoom:place.offZoom,onTop:place.onTop,...(pointer.softCancelled?{}:{schedule})};}
  if(lesson.type!=='REGULAR')return blocked('This legacy Replacement has no verified V3 occurrence receipt.');
  const restoredRow=await getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${String(lesson.id)}`).first<Row>();
  if(restoredRow&&!allowRestored)return blocked('A legacy restored one-off cannot preserve an original recurring occurrence.');
  let mappings: Row[];
  if(lesson.class_slot_id){
    const slot=await getDb().prepare("SELECT * FROM class_slot_provider_mappings WHERE slot_id=? AND provider='ZOOM' AND status='ACTIVE'").bind(lesson.class_slot_id).first<Row>();
    if(!slot)return blocked('Exact slot mapping is missing.');
    const rows=await getDb().prepare("SELECT * FROM zoom_class_mappings WHERE class_id=? AND provider_account_key=? AND (zoom_meeting_id=? OR ?='zoom-series:'||zoom_meeting_id||':slot:'||?) AND disposition='LINKED'").bind(lesson.class_id,slot.provider_account_key,slot.external_resource_id,slot.external_resource_id,lesson.class_slot_id).all<Row>();
    mappings=rows.results;
  }else mappings=(await getDb().prepare("SELECT * FROM zoom_class_mappings WHERE class_id=? AND class_slot_id IS NULL AND disposition='LINKED'").bind(lesson.class_id).all<Row>()).results;
  if(mappings.length!==1)return blocked('The original recurring meeting mapping is missing or ambiguous.');
  const mapping=mappings[0],account=String(mapping.provider_account_key),meetingId=String(mapping.zoom_meeting_id);
  if(!isZoomProviderAccountKey(account)||!/^\d+$/.test(meetingId)||!Number.isSafeInteger(Number(meetingId)))return blocked('Invalid account-qualified provider identity.');
  let resource: Resource={account,meetingId,hostId:String(mapping.zoom_host_id),joinUrl:'',occurrenceId:''};
  if(restoredRow){
    const restored=decode<Row>(restoredRow)!;
    if(restored.phase!=='VERIFIED'||restored.classId!==lesson.class_id||!isZoomProviderAccountKey(String(restored.providerAccountKey))||!/^\d+$/.test(String(restored.meetingId)))return blocked('The restored Regular identity is unverified.');
    resource={account:restored.providerAccountKey as ZoomProviderAccountKey,meetingId:String(restored.meetingId),hostId:String(restored.hostId),joinUrl:String(restored.joinUrl),occurrenceId:'',meetingType:2,restoreLessonId:String(lesson.id),origin:{account,meetingId,hostId:String(mapping.zoom_host_id)}};
  }
  const meeting=await getResourceMeeting(resource);
  if(!meeting)return blocked('The original recurring meeting is unavailable.');
  if(resource.joinUrl&&resource.joinUrl!==meeting.join_url)return blocked('The original Regular Join Link changed.');
  resource.joinUrl=meeting.join_url;
  // A one-time Zoom meeting (type 2) has no occurrence selector; label it so identity() does not expect a recurring series.
  if(!restoredRow&&meeting.type===2)resource.meetingType=2;
  const schedule=zoomV3Schedule(lesson);
  // Legacy deleted occurrences lack a trustworthy original link/host receipt.
  if(lesson.status==='CANCELLED')return blocked('Original V3 cancellation identity/link receipt is missing. Exact recovery is unsupported.');
  if(soft&&meeting.type===8&&!restoredRow){
    const place=await placeOnZoom(resource,lesson,schedule);
    if(place?.offZoom)return {resource:{...resource,occurrenceId:''},schedule,cancelled:false,generation:'initial',offZoom:true};
  }
  try{return {resource:captureZoomOccurrence(meeting,resource,schedule,undefined),schedule,cancelled:false,generation:'initial'};}
  catch(error){
    if(restoredRow||meeting.type!==8||!(await placeOnZoom(resource,lesson,schedule))?.offZoom)throw error;
    return {resource:{...resource,occurrenceId:''},schedule,cancelled:false,generation:'initial',offZoom:true};
  }
}
// Audit timestamps are not identity. Postgres stores microseconds but drivers return milliseconds, so exact equality would reject unchanged rows.
const frameColumns=(row: Row)=>Object.keys(row).filter(column=>!/_at$/.test(column));
async function pendingReplacementForSource(lesson: Row) {
  const db=getDb();
  const requests=await db.prepare("SELECT id FROM zoom_booking_requests WHERE class_id=? AND lesson_type='REPLACEMENT' AND status='PENDING' AND (original_lesson_id=? OR (original_lesson_id IS NULL AND original_occurrence_date=?))").bind(lesson.class_id,lesson.id,lesson.lesson_date).all<Row>();
  for(const request of requests.results){
    const audit=await db.prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_BOOKING_SOURCE' AND entity_type='ZOOM_BOOKING' AND entity_id=? ORDER BY created_at DESC LIMIT 1").bind(request.id).first<Row>();
    if(!audit)return true;
    try{if(String((JSON.parse(String(audit.metadata)) as Row).originalLessonId??'')===String(lesson.id))return true;}
    catch{return true;}
  }
  return false;
}
function frameWhere(frame: Frame) {
  const columns=frameColumns(frame.row);
  return {sql:columns.map(column=>`(${column}=? OR (${column} IS NULL AND CAST(? AS TEXT) IS NULL))`).join(' AND '),values:columns.flatMap(column=>[frame.row[column],frame.row[column]])};
}
function framePredicate(frame: Frame) {
  const where=frameWhere(frame);
  return {...where,sql:`EXISTS(SELECT 1 FROM ${frame.table} WHERE ${where.sql})`};
}
// A released occurrence may have been booked by another BrightPath lesson.
// Include virtual weekly occurrences, just as the Zoom Schedule board does.
async function recoveryTimeBusy(
  state: Pick<Receipt, 'kind' | 'lesson' | 'original'> & { resource: Pick<Resource, 'account'> },
  excludedBookingId = "", db = getDb(),
) {
  const target=state.kind==='CANCEL_REPLACEMENT'?state.original!:state.lesson;
  return zoomOccurrenceTimeBusy({account:state.resource.account,lesson:target,excludedLessonIds:[state.lesson.id,state.original?.id??state.lesson.id]},excludedBookingId,db);
}
// A booking whose approved lesson is cancelled, replaced or rejected holds no time. A Soft Cancelled
// Extra keeps its booking BOOKED only so it can be restored; Restore re-runs this check for itself.
export async function zoomOccurrenceTimeBusy(input: {account: string; lesson: Row; excludedLessonIds: unknown[]}, excludedBookingId = "", db = getDb()) {
  const target=input.lesson, excluded=[input.excludedLessonIds[0],input.excludedLessonIds[1]??input.excludedLessonIds[0]];
  const date=String(target.lesson_date),account=input.account;
  const seconds = excludedBookingId ? ':00' : '';
  const start=String(target.start_time).slice(0,5)+seconds,end=String(target.end_time).slice(0,5)+seconds;
  function time(column: string) {
    const value = `CAST(${column} AS TEXT)`;
    return excludedBookingId
      ? `CASE WHEN LENGTH(${value})=5 THEN ${value}||':00' WHEN ${value} LIKE '%.%' THEN RTRIM(RTRIM(${value},'0'),'.') ELSE ${value} END`
      : `SUBSTR(${value},1,5)`;
  }
  const excludingBooking = excludedBookingId ? 'AND b.id<>?' : '';
  return Boolean(await db.prepare(`SELECT 1 WHERE
    EXISTS(SELECT 1 FROM lesson_instances li JOIN classes c ON c.id=li.class_id
      LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=c.id
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=li.class_slot_id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
      LEFT JOIN zoom_class_mappings m ON m.class_id=li.class_id AND (m.class_slot_id=li.class_slot_id OR (m.class_slot_id IS NULL AND li.class_slot_id IS NULL)) AND m.disposition='LINKED'
      LEFT JOIN zoom_booking_requests b ON b.approved_lesson_id=li.id AND b.status='BOOKED'
      WHERE c.status='ACTIVE' AND ${lessonPlatformTypeSql()}='ZOOM' AND li.id NOT IN (?,?) AND li.status NOT IN ('CANCELLED','REPLACED','REJECTED') AND li.lesson_date=?
        AND (CASE WHEN li.type='REGULAR' THEN COALESCE(pm.provider_account_key,m.provider_account_key) ELSE b.provider_account_key END)=?
        AND ${time('li.start_time')}<? AND ${time('li.end_time')}>?)
    OR EXISTS(SELECT 1 FROM zoom_booking_requests b JOIN classes c ON c.id=b.class_id
      WHERE c.status='ACTIVE' AND b.status IN ('PENDING','BOOKED')  ${excludingBooking} AND COALESCE(b.approved_lesson_id,'') NOT IN (?,?)
        AND NOT EXISTS(SELECT 1 FROM lesson_instances bl WHERE bl.id=b.approved_lesson_id AND bl.status IN ('CANCELLED','REPLACED','REJECTED'))
        AND b.provider_account_key=? AND b.lesson_date=? AND ${time('b.start_time')}<? AND ${time('b.end_time')}>?)
    OR EXISTS(SELECT 1 FROM classes c
      LEFT JOIN class_weekly_slots ws ON ws.class_id=c.id AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
      LEFT JOIN zoom_class_mappings m ON m.class_id=c.id AND (m.class_slot_id=ws.id OR (m.class_slot_id IS NULL AND ws.id IS NULL)) AND m.disposition='LINKED'
      WHERE c.status='ACTIVE' AND (ws.id IS NOT NULL OR (c.platform_type='ZOOM' AND NOT EXISTS(SELECT 1 FROM class_weekly_slots any_ws WHERE any_ws.class_id=c.id AND any_ws.status='ACTIVE')))
        AND COALESCE(pm.provider_account_key,m.provider_account_key)=? AND COALESCE(ws.start_date,c.start_date)<=? AND (ws.end_date IS NULL OR ws.end_date>=?) AND COALESCE(ws.weekday,c.weekly_day)=?
        AND ${time('COALESCE(ws.start_time,c.start_time)')}<? AND ${time('COALESCE(ws.end_time,c.end_time)')}>?
        AND NOT EXISTS(SELECT 1 FROM lesson_instances li WHERE li.class_id=c.id AND COALESCE(li.class_slot_id,'')=COALESCE(ws.id,'') AND li.type='REGULAR' AND (li.lesson_date=? OR li.original_occurrence_date=?)))`)
    .bind(...excluded,date,account,end,start,...(excludedBookingId ? [excludedBookingId] : []),...excluded,account,date,end,start,account,date,date,new Date(`${date}T00:00:00Z`).getUTCDay(),end,start,date,date).first());
}
export function zoomV3ExtraTimeBusy(db: ReturnType<typeof getDb>, booking: Row, account: ZoomProviderAccountKey) {
  // An approved Extra already owns its lesson row; that row is the booking itself, never a conflict.
  return recoveryTimeBusy({kind:'EXTRA',lesson:{...booking,id:booking.approved_lesson_id??booking.id},resource:{account}},String(booking.id),db);
}
// Same occupancy rules as recovery (lessons, bookings, virtual weekly occurrences), for a new target time.
function targetTimeBusy(lesson: Row,target: Row,resource: Resource) {
  return recoveryTimeBusy({kind:'EDIT',lesson:{...lesson,lesson_date:target.lesson_date,start_time:target.start_time,end_time:target.end_time},resource});
}
async function guard(state: Receipt, authorized: ()=>Promise<boolean>) {
  if(!await authorized())return false;
  if((state.kind==='SOFT_RESTORE'||(state.kind==='CANCEL_REPLACEMENT'&&!state.keepSource))&&await recoveryTimeBusy(state.kind==='SOFT_RESTORE'?{...state,lesson:{...state.lesson,...state.payload.target as Row}}:{...state,original:{...state.original,...state.payload.target as Row}}))return blocked('The original Regular time is now booked on this Zoom account. Resolve the conflicting BrightPath booking before restoring it.');
  if(state.lesson.type==='REGULAR'&&state.kind!=='REPLACE'&&await pendingReplacementForSource(state.lesson))return false;
  const predicates=[mappingPredicate(state.resource,state.lesson),...state.frames.map(framePredicate)];
  if(state.lesson.type==='REGULAR')predicates.push({sql:"NOT EXISTS(SELECT 1 FROM lesson_instances WHERE replaces_lesson_id=? AND type='REPLACEMENT' AND status!='CANCELLED')",values:[state.lesson.id]});
  for(const target of [state.lesson,state.original].filter(Boolean) as Row[])
    predicates.push({sql:'NOT EXISTS(SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=?)',values:[target.id]});
  return Boolean(await getDb().prepare(`SELECT 1 WHERE ${predicates.map(p=>p.sql).join(' AND ')}`).bind(...predicates.flatMap(p=>p.values)).first());
}
const save=async(before: Receipt,after: Receipt)=>{
  const result=await getDb().prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='ZOOM_LIFECYCLE_V3' AND metadata=?").bind(JSON.stringify(after),before.key,JSON.stringify(before)).run();
  if(Number(result.meta.changes)!==1)return blocked('This occurrence operation is already processing. Retry the same operation.');
  return after;
};
// The account-qualified parent lock also serializes changes to imported siblings.
export const lockKey=(resource: Pick<Resource,'account'|'meetingId'>)=>`zoom-v3-lock:${resource.account}:${resource.meetingId}`;
export async function lock(state: Pick<Receipt,'key'|'resource'>,actorId: string, db=getDb()) {
  const key=lockKey(state.resource),value=JSON.stringify({owner:state.key});
  const [,claim]=await db.batch([
    db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_LIFECYCLE_V3','ZOOM_SERIES',?,?) ON CONFLICT(id) DO NOTHING").bind(key,actorId,state.resource.meetingId,value),
    db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND (metadata=? OR metadata=?)").bind(value,key,value,JSON.stringify({owner:null})),
  ]);
  if(Number(claim.meta.changes)!==1)blocked('Another operation owns this recurring meeting. Reconcile it before continuing.');
}
function pointerStatement(lessonId: unknown,pointer: Pointer,actorId: string) {
  return getDb().prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_LIFECYCLE_V3','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata").bind(pointerKey(lessonId),actorId,lessonId,JSON.stringify(pointer));
}
async function publish(state: Receipt,actorId: string,authorized: ()=>Promise<boolean>) {
  if(!await guard(state,authorized))return blocked('Provider result retained; local publication is blocked by changed source or permission.');
  const db=getDb(),statements=[];
  // Lock and validate each frozen source inside the publication transaction.
  // audit_logs.action is NOT NULL: a failed predicate aborts the entire batch.
  // Group locks by table: retain every full frozen-row predicate and row lock,
  // but send one statement per table instead of per team/mapping/audit row.
  const locks=new Map<string,ReturnType<typeof framePredicate>[]>();
  for(const frame of state.frames){
    const list=locks.get(frame.table)??[];
    list.push(frameWhere(frame));
    locks.set(frame.table,list);
  }
  for(const [table,predicates] of locks){
    const column=frameColumns(state.frames.find(frame=>frame.table===table)!.row)[0];
    statements.push(db.prepare(`UPDATE ${table} SET ${column}=${column} WHERE ${predicates.map(p=>`(${p.sql})`).join(' OR ')}`).bind(...predicates.flatMap(p=>p.values)));
  }
  const frozen=state.frames.map(framePredicate);
  statements.push(db.prepare(`UPDATE audit_logs SET action=CASE WHEN ${frozen.map(p=>p.sql).join(' AND ')} THEN action ELSE NULL END WHERE id=?`).bind(...frozen.flatMap(p=>p.values),state.key));
  for(const target of [state.lesson,state.original].filter(Boolean) as Row[]){
    statements.push(db.prepare("UPDATE lesson_instances SET id=id WHERE id=?").bind(target.id));
    statements.push(db.prepare("UPDATE audit_logs SET action=CASE WHEN NOT EXISTS(SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=?) THEN action ELSE NULL END WHERE id=?").bind(target.id,state.key));
  }
  statements.push(db.prepare("UPDATE audit_logs SET action=CASE WHEN metadata=? THEN action ELSE NULL END WHERE id=?").bind(JSON.stringify(state),state.key));
  if(state.timetable)statements.push(await timetableStatement(state,actorId));
  const resource=state.activeResource??{...state.resource,occurrenceId:state.verifiedOccurrenceId??state.resource.occurrenceId};
  const pointer: Pointer={resource,schedule:state.after,cancelled:['CANCEL','SOFT_CANCEL'].includes(state.kind),...(['SOFT_CANCEL','SOFT_RESTORE'].includes(state.kind)?{softCancelled:state.kind==='SOFT_CANCEL'}:{}),generation:state.generation,receiptKey:state.key,source:state.source};
  if(state.kind==='REPLACE'){
    const booking=state.booking!;
    statements.push(db.prepare("UPDATE lesson_instances SET status='REPLACED',reason='Replacement scheduled',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(state.lesson.id));
    statements.push(db.prepare("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,team_assignment,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled) VALUES (?,?,?,?,?,'REPLACEMENT','ACTIVE',?,?,?,?,?,?,?)").bind(state.lessonId,booking.class_id,state.lesson.class_slot_id??null,booking.teacher_id??null,Number(booking.team_assignment??0)===1?1:0,booking.lesson_date,booking.start_time,booking.end_time,state.lesson.lesson_date,state.lesson.id,booking.notes??null,booking.calendar_sync_enabled??0));
    statements.push(db.prepare("UPDATE zoom_booking_requests SET status='BOOKED',provider_status='BOOKED',provider_account_key=?,provider_meeting_id=?,provider_meeting_kind=?,approved_lesson_id=?,reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(resource.account,resource.meetingId,resource.meetingType===2?'ONE_OFF':'RECURRING',state.lessonId,actorId,booking.id));
    statements.push(pointerStatement(state.lessonId,{...pointer,source:state.lesson},actorId));
    statements.push(pointerStatement(state.lesson.id,{...pointer,schedule:state.before,source:undefined},actorId));
  }else if(state.kind==='CANCEL_REPLACEMENT'&&state.keepSource){
    // The original Regular already passed: it stays REPLACED and its pointer is unchanged; Zoom was not changed.
    statements.push(db.prepare("UPDATE lesson_instances SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(state.lesson.id));
    statements.push(db.prepare("UPDATE zoom_booking_requests SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE approved_lesson_id=? AND status='BOOKED'").bind(state.lesson.id));
    statements.push(pointerStatement(state.lesson.id,{...pointer,schedule:state.before,cancelled:true,keepSource:true},actorId));
  }else if(state.kind==='CANCEL_REPLACEMENT'){
    statements.push(db.prepare("UPDATE lesson_instances SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(state.lesson.id));
    statements.push(db.prepare("UPDATE lesson_instances SET status='ACTIVE',reason=NULL,start_time=?,end_time=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind((state.payload.target as Row).start_time,(state.payload.target as Row).end_time,state.original!.id));
    statements.push(db.prepare("UPDATE zoom_booking_requests SET status='CANCELLED',provider_status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE approved_lesson_id=?").bind(state.lesson.id));
    statements.push(pointerStatement(state.original!.id,{...pointer,source:undefined},actorId),pointerStatement(state.lesson.id,{...pointer,cancelled:true},actorId));
  }else if(['SOFT_CANCEL','SOFT_RESTORE'].includes(state.kind)){
    statements.push(db.prepare("UPDATE lesson_instances SET status=?,reason=?,start_time=?,end_time=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(state.kind==='SOFT_CANCEL'?'CANCELLED':'ACTIVE',state.kind==='SOFT_CANCEL'?(state.payload.reason??state.lesson.reason??null):null,(state.payload.target as Row).start_time,(state.payload.target as Row).end_time,state.lesson.id));
    // The database bumps qr_revision on every status change, which would leave the printed QR credential stale
    // (rejected at check-in, flagged revoked, and silently rotated on the next download). Soft Cancel/Restore keep
    // the exact lesson identity, and a CANCELLED lesson cannot check in, so hand the revision back, but only if
    // nothing else (e.g. a QR reset) moved it since the snapshot. A Restore at a new class time is a real
    // schedule change, so its QR goes stale like any other time change.
    const revision=Number(state.lesson.qr_revision);
    if(Number.isSafeInteger(revision)&&same(zoomV3Schedule(state.lesson),state.after))statements.push(db.prepare("UPDATE lesson_instances SET qr_revision=? WHERE id=? AND status=? AND qr_revision=?").bind(revision,state.lesson.id,state.kind==='SOFT_CANCEL'?'CANCELLED':'ACTIVE',revision+1));
    statements.push(pointerStatement(state.lesson.id,pointer,actorId));
  }else{
    const target=state.payload.target as Row;
    statements.push(db.prepare("UPDATE lesson_instances SET original_occurrence_date=CASE WHEN type='REGULAR' AND original_occurrence_date IS NULL THEN lesson_date ELSE original_occurrence_date END,lesson_date=?,start_time=?,end_time=?,status=?,reason=CASE WHEN ?='RESTORE' THEN NULL ELSE reason END,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(target.lesson_date,target.start_time,target.end_time,state.kind==='CANCEL'?'CANCELLED':'ACTIVE',state.kind,state.lesson.id));
    statements.push(pointerStatement(state.lesson.id,pointer,actorId));
    if(state.lesson.type==='REPLACEMENT'&&state.kind==='EDIT')statements.push(db.prepare("UPDATE zoom_booking_requests SET lesson_date=?,start_time=?,end_time=?,updated_at=CURRENT_TIMESTAMP WHERE approved_lesson_id=? AND status='BOOKED'").bind(target.lesson_date,target.start_time,target.end_time,state.lesson.id));
  }
  if(state.resource.meetingType===2&&!['RESTORE','SOFT_CANCEL','SOFT_RESTORE'].includes(state.kind)){
    const frame=state.frames.find(frame=>frame.table==='audit_logs'&&frame.row.id===`zoom-restored-provider:${state.resource.restoreLessonId}`);
    if(!frame)return blocked('The fresh-meeting ownership receipt is missing.');
    const previous=JSON.parse(String(frame.row.metadata));
    if(previous.phase!=='VERIFIED'||String(previous.meetingId)!==resource.meetingId||previous.providerAccountKey!==resource.account||previous.hostId!==resource.hostId||previous.joinUrl!==resource.joinUrl)return blocked('The fresh-meeting ownership receipt changed.');
    const updated={...previous,phase:state.kind==='CANCEL'?'CANCELLED':'VERIFIED',input:{...previous.input,startTime:state.after.startTime.replace(/\+08:00$/,''),duration:state.after.duration},startTime:state.after.startTime,duration:state.after.duration};
    statements.push(db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify(updated),frame.row.id,frame.row.metadata));
  }
  statements.push(db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({...state,phase:'PUBLISHED'}),state.key,JSON.stringify(state)));
  statements.push(db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({owner:null}),lockKey(state.resource),JSON.stringify({owner:state.key})));
  await db.batch(statements);
  return {...state,phase:'PUBLISHED'};
}

/** Caller must establish current server-side Class + exact Lesson access first. */
export async function executeZoomLifecycleV3(options: {kind: string; operationId: string; lesson: Row; target?: Row; booking?: Row; original?: Row; actorId: string; authorized: ()=>Promise<boolean>; replacementReschedule?: boolean}) {
  if(!zoomLifecycleV3Enabled()&&!['REPLACE','SOFT_CANCEL','SOFT_RESTORE'].includes(options.kind)&&!((options.kind==='CANCEL_REPLACEMENT'||options.replacementReschedule)&&await read(pointerKey(options.lesson.id))))return blocked('Zoom lifecycle V3 is disabled.');
  const startedAt=performance.now();
  const {kind,lesson,actorId,authorized}=options;
  if(!/^[a-zA-Z0-9_-]{8,120}$/.test(options.operationId))return blocked('A stable operation ID is required for safe retries.');
  const key=`zoom-v3:${options.operationId}`,target=options.target??lesson;
  const payload={kind,lessonId:lesson.id,classId:lesson.class_id,target:{lesson_date:target.lesson_date,start_time:target.start_time,end_time:target.end_time},bookingId:options.booking?.id??null,originalId:options.original?.id??null,...(softKind(kind)?{reason:target.reason??null}:{}),...(options.replacementReschedule?{reschedule:'REPLACEMENT'}:{})};
  // Replacement Reschedule (Cancel dialog): the exact ACTIVE Replacement may move after its own start.
  const reschedule=payload.reschedule==='REPLACEMENT';
  let state=decode<Receipt>(await read(key));
  if(!state){
    // Reloaded clients may lose their request UUID. Resume only an identical
    // durable intent owned by this series lock, before trying to rediscover a
    // provider occurrence that may already have moved.
    const candidates=await getDb().prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_LIFECYCLE_V3' AND entity_type='LESSON_INSTANCE' AND entity_id=? AND id LIKE 'zoom-v3:%' ORDER BY created_at,id").bind(lesson.id).all<Row>();
    for(const row of candidates.results){
      const pending=decode<Receipt>(row);
      if(!pending||pending.phase==='PUBLISHED'||!same(pending.payload,payload))continue;
      const lock=decode<{owner:string|null}>(await read(lockKey(pending.resource)));
      if(lock?.owner===pending.key){state=pending;break;}
    }
  }
  // Start again from the lesson, class time, mapping and Zoom occurrence as they are now.
  if(state&&(softKind(kind)||['REPLACE','CANCEL_REPLACEMENT'].includes(kind))&&await abandoned(state)){
    await getDb().prepare("DELETE FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3' AND metadata=?").bind(state.key,JSON.stringify(state)).run();
    state=null;
  }
  if(state&&!same(state.payload,payload))return blocked('This operation ID belongs to a different lesson or schedule.');
  if(state?.phase==='PUBLISHED')return result(state,true);
  if(!state){
    if(!await authorized())return blocked('Current lesson permission denied.');
    const pointer=await resolve(lesson,kind==='SOFT_CANCEL',softKind(kind),kind==='SOFT_RESTORE'?target:lesson),before=pointer.schedule,after=zoomV3Schedule(target);
    if(['EDIT','REPLACE','CANCEL','SOFT_CANCEL'].includes(kind)&&lesson.status!=='ACTIVE')return blocked('The exact lesson is no longer ACTIVE.');
    if(!['REGULAR','REPLACEMENT'].includes(String(lesson.type)))return blocked('Extra lessons retain their existing workflow.');
    if(kind==='REPLACE'&&(lesson.type!=='REGULAR'||!options.booking||options.booking.provider_account_key!==pointer.resource.account))return blocked('Same-account Replacement requires an eligible Regular source.');
    if(reschedule&&(kind!=='EDIT'||lesson.type!=='REPLACEMENT'||lesson.status!=='ACTIVE'||!lesson.replaces_lesson_id||String(pointer.source?.id??'')!==String(lesson.replaces_lesson_id)))return blocked('Only the exact ACTIVE Replacement linked to its original Regular can be rescheduled.');
    if(kind==='CANCEL_REPLACEMENT'&&lesson.status!=='ACTIVE')return blocked('The exact Replacement is no longer ACTIVE.');
    if(kind==='CANCEL_REPLACEMENT'&&(lesson.type!=='REPLACEMENT'||!options.original||lesson.replaces_lesson_id!==options.original.id||options.original.status!=='REPLACED'||!pointer.source||!['id','class_id','class_slot_id'].every(field=>same(pointer.source![field],options.original![field]))))return blocked('The exact original Regular linkage changed.');
    if(kind==='RESTORE'&&(lesson.type!=='REGULAR'||lesson.status!=='CANCELLED'||!pointer.cancelled))return blocked('Original cancelled occurrence recovery receipt is required.');
    if(kind==='SOFT_RESTORE'&&target.off_weekday&&pointer.resource.meetingType!==2&&pointer.offZoom!==false)return blocked('The class is no longer on this weekday, so this lesson cannot be restored. Add an Extra lesson instead.');
    if(kind==='SOFT_RESTORE'&&!same(before,zoomV3Schedule(lesson)))return blocked('The cancelled Regular schedule changed.');
    if(['SOFT_CANCEL','SOFT_RESTORE'].includes(kind)&&(lesson.type!=='REGULAR'||(kind==='SOFT_RESTORE'&&(lesson.status!=='CANCELLED'||!pointer.softCancelled))))return blocked('A saved Soft Cancel receipt for this exact Regular is required.');
    if(!['EDIT','REPLACE','CANCEL','CANCEL_REPLACEMENT','RESTORE','SOFT_CANCEL','SOFT_RESTORE'].includes(kind))return blocked('Unsupported V3 action.');
    // Replacement Cancel is allowed after the Replacement's own start (Attendance and lifecycle guards still apply).
    // If its original Regular has already passed, the Regular cannot be restored: the Replacement is cancelled in
    // BrightPath only and the Zoom occurrence is left unchanged (keepSource). Reschedule may move a started
    // Replacement, but only to a future time. A Replacement may replace a Regular that already started or ended
    // (the Regular was not taught); its new time must still be in the future. Every other kind keeps the guard.
    // The same when the original's day is no longer a day of the class.
    const keepSource=kind==='CANCEL_REPLACEMENT'&&(Date.parse(after.startTime)<=Date.now()||Boolean(target.restore_note));
    if(softKind(kind)?Date.parse(after.startTime)+after.duration*60000<=Date.now()
      :kind==='CANCEL_REPLACEMENT'?false
      :Date.parse(after.startTime)<=Date.now()||(!reschedule&&kind!=='REPLACE'&&Date.parse(before.startTime)<=Date.now()))return blocked('Historical or started lessons cannot be changed.');
    if(reschedule&&await targetTimeBusy(lesson,target,pointer.resource))return blocked('The new time is already booked on this Zoom account.');
    // A Regular restored on a day a lesson on top holds: Zoom may have to go back to the Regular's time.
    const timetable=(kind==='SOFT_RESTORE'&&Boolean(pointer.onTop))||!keepSource&&Boolean(lesson.class_slot_id)&&pointer.resource.meetingType!==2&&(kind==='REPLACE'||kind==='CANCEL_REPLACEMENT'||reschedule)
      &&(Boolean(pointer.offZoom)||await needsTimetable(kind,pointer.resource,lesson,options.original,before,after));
    const frames=await framesFor(lesson,actorId,options.booking,options.original,kind==='RESTORE'?undefined:pointer.resource);
    const initial: Receipt={key,generation:crypto.randomUUID(),phase:'PREPARED',kind,payload,lesson,original:options.original,booking:options.booking,lessonId:kind==='REPLACE'?crypto.randomUUID():String(lesson.id),source:pointer.source,resource:pointer.resource,before,after,frames,...(pointer.offZoom?{offZoom:true}:{}),...(timetable?{timetable:true}:{}),...(keepSource?{keepSource:true,...(target.restore_note?{restoreNote:String(target.restore_note)}:{})}:{})};
    const written=JSON.stringify(initial);
    const inserted=await getDb().prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_LIFECYCLE_V3','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO NOTHING").bind(key,actorId,lesson.id,written).run();
    state=Number(inserted.meta.changes)===1?JSON.parse(written) as Receipt:decode<Receipt>(await read(key));
    if(!state||!same(state.payload,payload))return blocked('Concurrent operation identity changed.');
  }
  const preparedAt=performance.now();
  const previous=reschedule||kind==='CANCEL_REPLACEMENT';
  if(softKind(kind)||state.keepSource||state.timetable){
    await lock(state,actorId);
    try{
      // Read-only verification: a timetable change is saved first and Zoom follows it; neither Soft Cancel, its Restore, nor a keep-source Replacement Cancel may mutate Zoom.
      const place=softKind(kind)&&state.resource.meetingType!==2?await placeOnZoom(state.resource,lesson,state.after):null;
      const verified=place?.offZoom||(!softKind(kind)&&state.offZoom)?{occurrenceId:''}:captureZoomOccurrence(await getResourceMeeting(state.resource,previous),state.resource,softKind(kind)?state.after:state.before,state.resource.occurrenceId);
      if(verified.occurrenceId!==state.resource.occurrenceId||(softKind(kind)&&Boolean(place?.offZoom)!==Boolean(state.offZoom)))return blocked('The exact original occurrence changed.');
      if(!await guard(state,authorized))return blocked('The exact Regular, permissions, Attendance or mapping changed.');
      if(state.phase==='PREPARED')state=await save(state,{...state,phase:'VERIFIED',verifiedOccurrenceId:verified.occurrenceId});
    }catch(error){
      await getDb().prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({owner:null}),lockKey(state.resource),JSON.stringify({owner:state.key})).run();
      throw error;
    }
  }else if(kind==='RESTORE'){
    await lock(state,actorId);
    const baseline=await cancelledResourceSnapshot(state.resource);
    if(state.restoreBaseline===undefined)state=await save(state,{...state,restoreBaseline:baseline});
    else if(!same(state.restoreBaseline,baseline))return blocked('The cancelled resource or its siblings changed during fresh Restore.');
    // No occurrence Recover call. Reuse the existing CAS/marker creation service;
    // ambiguous POST outcomes reconcile there without creating another meeting.
    const restoring=state;
    const classRow=state.frames.find(frame=>frame.table==='classes')!.row;
    const fresh=await createFreshZoomRestoreMeeting({key:`zoom-restored-provider:${String(lesson.id)}`,entityId:String(lesson.id),entityType:'LESSON_INSTANCE',singleRegularRestore:true,classId:String(lesson.class_id),actorId,providerAccountKey:state.resource.account,oldMeetingId:state.resource.meetingId,oldHostId:state.resource.hostId,
      input:{topic:`${String(classRow.name)} · Regular Lesson`,startTime:state.after.startTime.replace(/\+08:00$/,''),duration:state.after.duration,timezone:'Asia/Kuala_Lumpur'},guard:()=>guard(restoring,authorized)});
    const activeResource: Resource={account:state.resource.account,meetingId:fresh.zoomMeetingId,hostId:fresh.zoomHostId,joinUrl:fresh.joinUrl,occurrenceId:'',meetingType:2,restoreLessonId:String(lesson.id),origin:state.resource.origin??{account:state.resource.account,meetingId:state.resource.meetingId,hostId:state.resource.hostId}};
    captureZoomOccurrence(await getResourceMeeting(activeResource),activeResource,state.after,'');
    if(!same(state.restoreBaseline,await cancelledResourceSnapshot(state.resource)))return blocked('The cancelled resource or its siblings changed during fresh Restore.');
    if(state.phase==='PREPARED')state=await save(state,{...state,phase:'VERIFIED',verifiedOccurrenceId:'',activeResource});
    else if(!same(state.activeResource,activeResource))return blocked('The verified fresh Restore identity changed.');
  }else{
    await lock(state,actorId);
    const mutationState=state;
    try{state=await runZoomOccurrenceV3(mutationState,{
      get:(resource: Resource)=>getResourceMeeting(resource,previous),guard:()=>guard(mutationState,authorized),save,
      mutate:async(resource:Resource,schedule:Schedule)=>{
        const token=await getZoomAccessToken(resource.account);
        if(resource.meetingType===2){
          if(kind==='CANCEL')await deleteZoomMeeting(resource.account,token,Number(resource.meetingId));
          else await updateZoomMeeting(resource.account,token,Number(resource.meetingId),schedule);
        }else if(kind==='CANCEL')await deleteZoomMeetingOccurrence(resource.account,token,Number(resource.meetingId),resource.occurrenceId);
        else await patchZoomMeetingOccurrence(resource.account,token,Number(resource.meetingId),resource.occurrenceId,schedule);
      },
    });}catch(error){
      // A read/guard failure before the durable mutation claim cannot have
      // changed Zoom. Release only that provably untouched series lock.
      const current=decode<Receipt>(await read(mutationState.key));
      if(current?.phase==='PREPARED')await getDb().prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({owner:null}),lockKey(mutationState.resource),JSON.stringify({owner:mutationState.key})).run();
      throw error;
    }
  }
  const verifiedAt=performance.now();
  const published=await publish(state!,actorId,authorized);
  console.info('brightpath_zoom_lifecycle_timing',{kind,prepare_ms:Math.round(preparedAt-startedAt),verify_ms:Math.round(verifiedAt-preparedAt),publish_ms:Math.round(performance.now()-verifiedAt),total_ms:Math.round(performance.now()-startedAt)});
  return result(published,false);
}
function result(state: Receipt,retried: boolean) {
  const resource=state.activeResource??state.resource;
  const identity={provider_account_key:resource.account,zoom_meeting_id:resource.meetingId,zoom_host_id:resource.hostId,zoom_join_url:resource.joinUrl};
  return {ok:true,retried,...(state.timetable?{zoomPending:true}:{}),id:state.booking?.id,lessonId:state.lessonId,status:state.kind==='REPLACE'?'BOOKED':['CANCEL','CANCEL_REPLACEMENT','SOFT_CANCEL'].includes(state.kind)?'CANCELLED':'ACTIVE',providerStatus:'VERIFIED',providerAccountKey:resource.account,providerMeetingId:resource.meetingId,
    cancelledOccurrence:['CANCEL','CANCEL_REPLACEMENT','SOFT_CANCEL'].includes(state.kind)?{...state.lesson,status:'CANCELLED',...(state.kind==='SOFT_CANCEL'?{zoom_soft_cancelled:true,reason:state.payload.reason??state.lesson.reason}:{})}:undefined,
    reactivatedOccurrence:(state.kind==='CANCEL_REPLACEMENT'&&!state.keepSource?{...state.original,...state.payload.target as Row,...identity,status:'ACTIVE',reason:null}:['RESTORE','SOFT_RESTORE'].includes(state.kind)?{...state.lesson,...state.payload.target as Row,...identity,status:'ACTIVE',reason:null,zoom_soft_cancelled:false}:undefined) as Row|undefined,
    softCancelled:state.kind==='SOFT_CANCEL',zoomRestoreMode:state.kind==='SOFT_RESTORE'?'ORIGINAL_OCCURRENCE':undefined,zoomCancellationWarning:state.kind==='SOFT_CANCEL'?'Cancelled in BrightPath only. The actual Zoom meeting remains scheduled and joinable.':undefined,
    originalRestoreStatus:state.kind==='CANCEL_REPLACEMENT'?(state.keepSource?'NOT_RESTORED':'RESTORED'):undefined,
    originalRestoreWarning:state.kind==='CANCEL_REPLACEMENT'&&state.keepSource?state.restoreNote??'Replacement cancelled. Its original Regular has already passed, so it stays Replaced and was not restored. The Zoom occurrence was not changed.':undefined,cancellationStatus:['CANCEL','CANCEL_REPLACEMENT','SOFT_CANCEL'].includes(state.kind)?'CANCELLED':undefined};
}


/** Uses the established cross-account booking lifecycle only across accounts. */
export async function bookSameAccountZoomV3(booking: Row,actorId: string,getOriginal: ()=>Promise<Row|null>,authorized: ()=>Promise<boolean>) {
  const operationId=`booking-${String(booking.id)}`;
  const found=decode<Receipt>(await read(`zoom-v3:${operationId}`)),saved=await abandoned(found)?null:found;
  const eligible=saved?.lesson??await getOriginal();
  if(!eligible)return blocked('An eligible exact Regular occurrence is required.');
  if(!saved&&eligible.original_provider_account_key&&booking.provider_account_key!==eligible.original_provider_account_key)return null;
  // These ownership reads are independent; retain their results in one short
  // transaction, without holding a connection during any provider request.
  const db=getDb();
  const ownership=saved?null:await db.batch([
    db.prepare('SELECT * FROM lesson_instances WHERE id=?').bind(eligible.id),
    db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(pointerKey(eligible.id)),
    db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${String(eligible.id)}`),
    db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_REPLACEMENT_BOOKING'").bind(`zoom-replacement-booking:${String(booking.id)}`),
  ]);
  const full=ownership?.[0].results[0];
  const original=saved?.lesson??(full?{...full,...eligible}:null);
  if(!original)return blocked('An eligible exact Regular occurrence is required.');
  const pointer=saved?{resource:saved.resource}:decode<Pointer>(ownership?.[1].results[0]??null);
  if(!saved&&!pointer&&ownership?.[2].results.length)return blocked('Legacy restored one-off source must be reconciled before V3 booking.');
  // The executor still resolves/verifies the full resource before preparation.
  const sourceAccount=pointer?.resource.account??original.original_provider_account_key;
  if(saved&&booking.provider_account_key!==sourceAccount)return blocked('Resume the Replacement on its saved Zoom account.');
  if(booking.provider_account_key!==sourceAccount)return null;
  if(!saved&&(booking.provider_meeting_id||ownership?.[3].results.length))return blocked('Legacy in-flight Replacement must be reconciled before V3 can move its source.');
  // Freeze the pending booking payload in the operation receipt. Publication
  // updates its state, but retries must still present the same requested fields.
  if(saved?.booking&&!['id','class_id','teacher_id','lesson_date','start_time','end_time','provider_account_key','notes','calendar_sync_enabled'].every(field=>same(saved.booking![field]??null,booking[field]??null)))return blocked('The Replacement request changed during reconciliation.');
  return executeZoomLifecycleV3({kind:'REPLACE',operationId,lesson:original,target:booking,booking:saved?.booking??booking,actorId,authorized});
}

export async function zoomV3LessonAction(kind: string,lesson: Row,body: Row,actorId: string,authorized: ()=>Promise<boolean>,options: {replacementReschedule?: boolean; target?: Row}={}) {
  let original: Row|undefined;
  if(kind==='CANCEL_REPLACEMENT'){
    original=await getDb().prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR'").bind(lesson.replaces_lesson_id,lesson.class_id).first<Row>()??undefined;
    if(!original)return blocked('Exact original Regular linkage is missing.');
  }
  const back=original?.status==='REPLACED'?await replacedTarget(original):original;
  const pointer=decode<Pointer>(await read(pointerKey(lesson.id)));
  if(pointer?.receiptKey){
    const completed=decode<Receipt>(await read(pointer.receiptKey));
    if(completed?.phase==='PUBLISHED'&&completed.kind===kind&&((['CANCEL','CANCEL_REPLACEMENT','SOFT_CANCEL'].includes(kind)&&lesson.status==='CANCELLED')||(['RESTORE','SOFT_RESTORE'].includes(kind)&&lesson.status==='ACTIVE')))return result(completed,true);
  }
  const seed=`${kind}:${String(lesson.id)}:${pointer?.generation??'initial'}`;
  const operationId=String(body.operationId??Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(seed)))).map(byte=>byte.toString(16).padStart(2,'0')).join(''));
  // Use a previously supplied client ID for EDIT. Lifecycle double-clicks use
  // deterministic generation IDs; completed retries are found by callers.
  if(kind==='EDIT'&&!body.operationId)return blocked('Edit requires a stable client operation ID.');
  if(kind==='EDIT'&&!decode<Receipt>(await read(`zoom-v3:${operationId}`))){
    const expected=body.expected as Row|undefined;
    if(!expected||String(expected.lesson_date).slice(0,10)!==String(lesson.lesson_date).slice(0,10)||!['start_time','end_time'].every(field=>String(expected[field]).slice(0,5)===String(lesson[field]).slice(0,5))||expected.status!==lesson.status||(!same(expected.updated_at??null,lesson.updated_at??null)&&Date.parse(String(expected.updated_at))!==Date.parse(String(lesson.updated_at))))return blocked('This lesson changed. Refresh before editing.');
  }
  const target=options.target??(kind==='SOFT_CANCEL'?{...lesson,reason:body.reason}:kind==='EDIT'?{lesson_date:body.lessonDate,start_time:body.startTime,end_time:body.endTime}:kind==='CANCEL_REPLACEMENT'?back:lesson);
  return executeZoomLifecycleV3({kind,operationId,lesson,target,original,actorId,authorized,...(options.replacementReschedule?{replacementReschedule:true}:{})});
}


/** Cross-account creation reuses the existing durable creation/cleanup service,
 * but shares the V3 source lock so it cannot race a same-account occurrence move. */
export async function withCrossAccountZoomV3<T>(booking: Row,actorId: string,getOriginal: ()=>Promise<Row|null>,operation: ()=>Promise<T>) {
  const db=getDb(),key=`zoom-v3-cross:${String(booking.id)}`;
  const existing=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_REPLACEMENT_BOOKING'").bind(`zoom-replacement-booking:${String(booking.id)}`).first<Row>();
  const legacy=existing?JSON.parse(String(existing.metadata)):null;
  const original=legacy?.original??await getOriginal();
  const account=String(legacy?.resource?.account??original?.original_provider_account_key??''),meetingId=String(legacy?.resource?.meetingId??original?.original_zoom_meeting_id??'');
  if(!isZoomProviderAccountKey(account)||!/^\d+$/.test(meetingId)||booking.provider_account_key===account)return blocked('The cross-account source identity is unverified.');
  const pointer=original?decode<Pointer>(await read(pointerKey(original.id))):null;
  const resource: Resource=legacy?.resource??pointer?.resource??{account,meetingId,hostId:String(original?.zoom_host_id??''),joinUrl:'',occurrenceId:''};
  await lock({key,resource},actorId);
  const result=await operation();
  await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({owner:null}),lockKey(resource),JSON.stringify({owner:key})).run();
  return result;
}

/** The time a cancelled Regular comes back at: its Weekly Slot's time now, which may have changed since
 * the cancel. Blocked when its date is no longer a day of the class. A lesson that was itself moved to
 * another date keeps its own time. */
async function restoreTarget(lesson: Row): Promise<Row> {
  const slot=await getDb().prepare("SELECT COALESCE(ws.weekday,c.weekly_day) AS weekday,COALESCE(ws.start_date,c.start_date) AS start_date,ws.end_date,COALESCE(ws.start_time,c.start_time) AS start_time,COALESCE(ws.end_time,c.end_time) AS end_time FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=c.id WHERE li.id=?").bind(lesson.id).first<Row>();
  const date=String(lesson.lesson_date).slice(0,10),day=(value: unknown)=>String(value??'').slice(0,10);
  if(!slot||(lesson.original_occurrence_date&&day(lesson.original_occurrence_date)!==date))return lesson;
  if(day(slot.end_date)&&date>day(slot.end_date))return blocked(`This lesson is after the Class End Date (${day(slot.end_date)}). Change the End Date first, then restore it.`);
  if(day(slot.start_date)&&date<day(slot.start_date))return blocked(`This lesson is before the Class Start Date (${day(slot.start_date)}). Change the Start Date first, then restore it.`);
  // The class moved to another weekday: only a day Zoom still holds at the old time can come back.
  if(Number(slot.weekday)!==new Date(`${date}T00:00:00Z`).getUTCDay())return {...lesson,off_weekday:true};
  const same=['start_time','end_time'].every(field=>String(slot[field]).slice(0,5)===String(lesson[field]).slice(0,5));
  return same?lesson:{...lesson,start_time:slot.start_time,end_time:slot.end_time};
}

/** The time a replaced Regular comes back at when its Replacement is cancelled: the same rule as Restore. When
 * its day is no longer a day of the class, only the Replacement is cancelled. A meeting whose schedule BrightPath
 * never wrote to Zoom keeps the lesson's own time. */
async function replacedTarget(original: Row): Promise<Row> {
  const written=await getDb().prepare("SELECT 1 FROM audit_logs a JOIN zoom_class_mappings m ON a.id='zoom-occurrence-override:'||m.provider_account_key||':'||m.zoom_meeting_id JOIN class_slot_provider_mappings pm ON pm.provider='ZOOM' AND pm.provider_account_key=m.provider_account_key AND pm.slot_id=? WHERE m.class_id=? AND m.disposition='LINKED' AND a.action='ZOOM_OCCURRENCE_OVERRIDE'").bind(original.class_slot_id??'',original.class_id).first();
  if(!written)return original;
  let target: Row;
  try{target=await restoreTarget(original);}
  catch(error){if(error instanceof ZoomV3Blocked)target={...original,off_weekday:true};else throw error;}
  return target.off_weekday?{...original,restore_note:'Replacement cancelled. Its original Regular is no longer on a day of the class, so it was not restored. The Zoom occurrence was not changed.'}:target;
}

/** Only receipt-backed Soft Restore bypasses legacy deleted-occurrence recovery. */
export async function zoomRegularSoftAction(action: 'CANCEL'|'RESTORE',lesson: Row,body: Row,actorId: string,authorized: ()=>Promise<boolean>){
  const full=await getDb().prepare('SELECT * FROM lesson_instances WHERE id=?').bind(lesson.id).first<Row>();
  if(!full||['class_id','class_slot_id','teacher_id','type','status','lesson_date','start_time','end_time'].some(field=>String(full[field]??'')!==String(lesson[field]??'')))return blocked('The exact Regular changed before verification.');
  if(!await getDb().prepare("SELECT 1 FROM lesson_instances li JOIN classes c ON c.id=li.class_id AND c.status='ACTIVE' LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=c.id WHERE li.id=? AND COALESCE(ws.platform_type,c.platform_type)='ZOOM' AND (li.class_slot_id IS NULL OR ws.status='ACTIVE')").bind(lesson.id).first())return blocked('The original Regular no longer belongs to an active Zoom schedule.');
  lesson=full;
  const pointer=decode<Pointer>(await read(pointerKey(lesson.id)));
  if(action==='RESTORE'&&pointer?.softCancelled===undefined)return null;
  if(action==='CANCEL'&&lesson.status==='CANCELLED'&&!pointer?.softCancelled)return {ok:true,unchanged:true,softCancelled:false,cancelledOccurrence:lesson,zoomCancellationWarning:'Cancellation only changes BrightPath. This action does not cancel an actual Zoom meeting.'};
  return zoomV3LessonAction(action==='CANCEL'?'SOFT_CANCEL':'SOFT_RESTORE',lesson,body,actorId,authorized,action==='RESTORE'&&lesson.status==='CANCELLED'?{target:await restoreTarget(lesson)}:{});
}

/** Read-only reconciliation. Caller must recheck current Class/lesson permission. */
export async function zoomLifecycleStatus(operationId: string,classId: string,lessonId: string,action: string) {
  if(!/^[a-zA-Z0-9_-]{8,120}$/.test(operationId))return {status:'UNCONFIRMED'};
  const state=decode<Receipt>(await read(`zoom-v3:${operationId}`));
  const kinds=action==='cancel_lesson'?['SOFT_CANCEL','CANCEL_REPLACEMENT','CANCEL']:action==='restore_lesson'?['SOFT_RESTORE','RESTORE']:[];
  if(!state||state.lesson.class_id!==classId||state.lesson.id!==lessonId||!kinds.includes(state.kind))return {status:'UNCONFIRMED'};
  if(state.phase!=='PUBLISHED')return {status:'UNCONFIRMED'};
  const pointer=decode<Pointer>(await read(pointerKey(lessonId)));
  const current=await getDb().prepare('SELECT status FROM lesson_instances WHERE id=? AND class_id=?').bind(lessonId,classId).first<Row>();
  const expected=['SOFT_CANCEL','CANCEL_REPLACEMENT','CANCEL'].includes(state.kind)?'CANCELLED':'ACTIVE';
  if(pointer?.receiptKey!==state.key||current?.status!==expected)return {status:'SUPERSEDED'};
  if(state.kind==='CANCEL_REPLACEMENT'&&!state.keepSource){
    const sourcePointer=decode<Pointer>(await read(pointerKey(state.original!.id)));
    const source=await getDb().prepare('SELECT status FROM lesson_instances WHERE id=? AND class_id=?').bind(state.original!.id,classId).first<Row>();
    if(sourcePointer?.receiptKey!==state.key||source?.status!=='ACTIVE')return {status:'SUPERSEDED'};
  }
  return {status:'CONFIRMED',result:result(state,true)};
}

/* ------------------------------------------------------------------------ *
 * Zoom Regular -> non-Zoom Replacement ("soft replacement").
 *
 * Confirmed rules: the original Zoom meeting, Meeting ID and account mapping
 * are preserved and never PATCHed, DELETEd or recreated. Only the exact
 * original Regular occurrence becomes REPLACED in BrightPath, which releases
 * its BrightPath Zoom occupancy. Removing the Replacement reactivates the same
 * Regular with its existing mapping. Provider access is read-only (GET), the
 * same verification Soft Cancel / Soft Restore use.
 * ------------------------------------------------------------------------ */
type SoftReplaceReceipt = {
  phase: 'ACTIVE' | 'REPLACEMENT_CANCELLED' | 'RESTORED' | 'HISTORICAL';
  replacementId: string; originalLessonId: string; classId: string; classSlotId: string | null;
  resource: {account: string; meetingId: string; hostId: string; occurrenceId: string; meetingType?: number};
  schedule: Schedule; platformType: string; platformOtherName: string | null;
};
const softReplaceKey = (replacementId: unknown) => `zoom-soft-replace:${String(replacementId)}`;
export class ZoomSoftReplacementBusy extends Error { code='ZOOM_SOFT_REPLACEMENT_TIME_BUSY'; }

async function readSoftReplaceReceipt(replacementId: unknown) {
  const row=await getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_SOFT_REPLACE'").bind(softReplaceKey(replacementId)).first<Row>();
  return row?{metadata:String(row.metadata),receipt:JSON.parse(String(row.metadata)) as SoftReplaceReceipt}:null;
}

/** Saved soft-replacement receipt for a Replacement, or for the Regular it replaced. */
export async function zoomSoftReplacementFor(lesson: Row) {
  if(lesson.type==='REPLACEMENT')return (await readSoftReplaceReceipt(lesson.id))?.receipt??null;
  const rows=await getDb().prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_SOFT_REPLACE' AND entity_type='LESSON_INSTANCE' AND entity_id=? ORDER BY created_at DESC,id DESC").bind(lesson.id).all<Row>();
  const receipts=rows.results.map(row=>JSON.parse(String(row.metadata)) as SoftReplaceReceipt);
  // SQLite timestamps can tie across rapid Remove / Replace cycles. The open receipt owns recovery.
  return receipts.find(receipt=>['ACTIVE','REPLACEMENT_CANCELLED'].includes(receipt.phase))??receipts[0]??null;
}

/** Read-only identity check: the exact original occurrence still exists on its saved account and series. */
async function verifyZoomRegularOccurrence(lesson: Row) {
  const pointer=await resolve(lesson,true,true);
  if(pointer.cancelled)return blocked('The original Zoom occurrence was cancelled. It cannot be preserved for a Replacement.');
  const schedule=zoomV3Schedule(lesson);
  if(!same(pointer.schedule,schedule))return blocked('The original Regular schedule no longer matches its Zoom occurrence.');
  // Its period is not on Zoom yet, or an earlier lesson that day holds the shared link: nothing to preserve.
  if(pointer.offZoom)return {resource:pointer.resource,schedule};
  const verified=captureZoomOccurrence(await getResourceMeeting(pointer.resource),pointer.resource,schedule,pointer.resource.occurrenceId||undefined);
  return {resource:verified as Resource,schedule};
}

async function withSeriesLock<T>(resource: Resource,owner: string,actorId: string,work: ()=>Promise<T>) {
  await lock({key:owner,resource},actorId);
  try{return await work();}
  finally{await getDb().prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({owner:null}),lockKey(resource),JSON.stringify({owner})).run();}
}

/** Lock frozen source/permission rows and abort publication if any comparison loses. */
function softReplacementFrames(db: ReturnType<typeof getDb>, frames: Frame[], resource: Resource) {
  const statements=[];
  for(const frame of frames){
    const where=frameWhere(frame),column=frameColumns(frame.row)[0];
    statements.push(db.prepare(`UPDATE ${frame.table} SET ${column}=${column} WHERE ${where.sql}`).bind(...where.values));
    const predicate=framePredicate(frame);
    statements.push(db.prepare(`UPDATE audit_logs SET action=CASE WHEN ${predicate.sql} THEN action ELSE NULL END WHERE id=?`).bind(...predicate.values,lockKey(resource)));
  }
  return statements;
}

/** Create one non-Zoom Replacement for an exact Zoom Regular. Zero provider mutations. */
export async function createZoomSoftReplacement(input: {
  originalLessonId: string; classId: string; replacementId: string; teacherId: string | null; teamAssignment?: number; lessonDate: string; startTime: string; endTime: string;
  platformType: string; platformOtherName: string | null; calendarSyncEnabled: boolean; actorId: string; operatorTeacherId: string | null;
}) {
  if(input.platformType==='ZOOM')return blocked('A Zoom Replacement must use the Zoom Slot Request workflow.');
  const db=getDb();
  const original=await db.prepare(`SELECT li.* FROM lesson_instances li JOIN classes c ON c.id=li.class_id AND c.status='ACTIVE'
    LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=c.id
    WHERE li.id=? AND li.class_id=? AND li.type='REGULAR' AND COALESCE(ws.platform_type,c.platform_type)='ZOOM' AND (li.class_slot_id IS NULL OR ws.status='ACTIVE')`).bind(input.originalLessonId,input.classId).first<Row>();
  if(!original)return blocked('The exact original Zoom Regular lesson is unavailable.');
  if(original.status!=='ACTIVE')return blocked('The exact original Regular lesson is no longer ACTIVE.');
  if(await pendingReplacementForSource(original))return blocked('A Zoom Replacement request already reserves this Regular lesson.');
  const frozen=await framesFor(original,input.actorId);
  const {resource,schedule}=await verifyZoomRegularOccurrence(original);
  const receipt: SoftReplaceReceipt={phase:'ACTIVE',replacementId:input.replacementId,originalLessonId:String(original.id),classId:input.classId,classSlotId:(original.class_slot_id as string|null)??null,
    resource:{account:resource.account,meetingId:resource.meetingId,hostId:resource.hostId,occurrenceId:resource.occurrenceId,...(resource.meetingType?{meetingType:resource.meetingType}:{})},
    schedule,platformType:input.platformType,platformOtherName:input.platformOtherName};
  return withSeriesLock(resource,softReplaceKey(input.replacementId),input.actorId,async()=>{
    const mapping=mappingPredicate(resource,original);
    const team=input.teamAssignment===1?1:0;
    const replacementInsert=db.prepare(`INSERT INTO lesson_instances(id,class_id,teacher_id,team_assignment,class_slot_id,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled,platform_type,platform_other_name)
      SELECT ?,?,?,?,?,'REPLACEMENT','ACTIVE',?,?,?,?,?,NULL,?,?,? WHERE EXISTS(SELECT 1 FROM lesson_instances source WHERE source.id=? AND source.status='REPLACED'
        AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=source.id AND ats.status IN ('OPEN','CLOSED')))
      AND NOT EXISTS(SELECT 1 FROM lesson_instances WHERE replaces_lesson_id=? AND type='REPLACEMENT' AND status!='CANCELLED')
      AND NOT EXISTS(SELECT 1 FROM zoom_booking_requests b WHERE b.class_id=? AND b.lesson_type='REPLACEMENT' AND b.status IN ('PENDING','BOOKED') AND b.original_lesson_id=?)
      AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=? AND (ct.teacher_id=? OR ?=1) AND t.status='ACTIVE')`)
      .bind(input.replacementId,input.classId,team?null:input.teacherId,team,original.class_slot_id??null,input.lessonDate,input.startTime,input.endTime,String(original.lesson_date).slice(0,10),original.id,input.calendarSyncEnabled?1:0,input.platformType,input.platformOtherName,
        original.id,original.id,input.classId,original.id,input.classId,team?null:input.teacherId,team);
    const statements=[
      ...softReplacementFrames(db,frozen,resource),
      db.prepare("UPDATE classes SET id=id WHERE id=? AND status='ACTIVE'").bind(input.classId),
      db.prepare(`UPDATE lesson_instances SET status='REPLACED',reason='Replacement scheduled',updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND class_id=? AND type='REGULAR' AND status='ACTIVE' AND COALESCE(class_slot_id,'')=? AND lesson_date=? AND start_time=? AND end_time=?
        AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))
        AND ${mapping.sql}`).bind(original.id,input.classId,original.class_slot_id??'',original.lesson_date,original.start_time,original.end_time,...mapping.values),
      replacementInsert,
      db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'ZOOM_SOFT_REPLACE','LESSON_INSTANCE',?,? WHERE EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)")
        .bind(softReplaceKey(input.replacementId),input.actorId,original.id,JSON.stringify(receipt),input.replacementId),
      db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'LESSON_SCHEDULED','LESSON_INSTANCE',?,? WHERE EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)")
        .bind(crypto.randomUUID(),input.actorId,input.replacementId,JSON.stringify({scheduledTeacherId:team?null:input.teacherId,teamAssignment:team===1,originalLessonId:original.id,operatorTeacherId:input.operatorTeacherId,platformType:input.platformType,originalPlatform:'ZOOM',zoomProviderMutation:'NONE'}),input.replacementId),
    ];
    statements.push(db.prepare(`UPDATE audit_logs SET action=NULL WHERE id=? AND NOT EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND replaces_lesson_id=? AND status='ACTIVE')`).bind(lockKey(resource),input.replacementId,original.id));
    const written=await db.batch(statements);
    if(Number(written[statements.indexOf(replacementInsert)].meta.changes)!==1)return blocked('The original lesson or Teaching Team changed. Retry safely.');
    return {ok:true,replacementId:input.replacementId,originalLessonId:String(original.id),zoomProviderMutation:'NONE' as const,
      providerAccountKey:resource.account,zoomMeetingId:resource.meetingId,originalZoomRetained:true};
  });
}

/**
 * Remove (cancel) a soft Replacement and restore its exact original Regular with
 * the existing Zoom mapping. Never creates, PATCHes or DELETEs a Zoom meeting.
 * - Original time now booked on the same account: blocked entirely (nothing changes).
 * - Provider transport failure: thrown; nothing changes; safe to retry.
 * - Original ended: the Replacement is cancelled; the historical original stays REPLACED.
 * - Original no longer eligible (mapping/slot/occurrence changed): the Replacement is
 *   cancelled and the original stays REPLACED with a retryable BLOCKED status.
 * Also resumes source recovery after an earlier BLOCKED removal (replacement CANCELLED).
 */
export type ZoomSoftReplacementResult = Row & {ok: boolean; originalRestoreStatus: string; unchanged?: boolean; originalRestoreWarning?: string};
export async function removeZoomSoftReplacement(replacementId: string,actorId: string,authorized: ()=>Promise<boolean>,options: {cancelReason?: string|null; operatorTeacherId?: string|null}={}): Promise<ZoomSoftReplacementResult|null> {
  const db=getDb(),saved=await readSoftReplaceReceipt(replacementId);
  if(!saved)return null;
  const receipt=saved.receipt;
  const replacement=await db.prepare('SELECT * FROM lesson_instances WHERE id=? AND class_id=? AND type=\'REPLACEMENT\'').bind(replacementId,receipt.classId).first<Row>();
  const original=await db.prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR'").bind(receipt.originalLessonId,receipt.classId).first<Row>();
  if(!replacement||!original||String(replacement.replaces_lesson_id)!==String(original.id))return blocked('The exact original Regular linkage is missing.');
  if(!await authorized())return blocked('Current lesson permission denied.');
  if(receipt.phase==='RESTORED'||receipt.phase==='HISTORICAL'||(replacement.status==='CANCELLED'&&original.status!=='REPLACED'))
    return {ok:true,unchanged:true,cancellationStatus:'CANCELLED',originalRestoreStatus:original.status==='ACTIVE'?'RESTORED':'NOT_RESTORED',cancelledOccurrence:replacement,reactivatedOccurrence:original.status==='ACTIVE'?original:null,zoomProviderMutation:'NONE'};
  if(!await authorized())return blocked('Current lesson permission denied.');
  const replacementGuard="NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=? AND ats.status IN ('OPEN','CLOSED'))";
  const cancelReplacement=db.prepare(`UPDATE lesson_instances SET status='CANCELLED',reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('ACTIVE','CANCELLED') AND replaces_lesson_id=? AND ${replacementGuard}`)
    .bind(options.cancelReason??replacement.reason??null,replacementId,original.id,replacementId);
  const cancelAudit=replacement.status==='ACTIVE'?[db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'LESSON_CANCELLED','LESSON_INSTANCE',?,?)")
    .bind(crypto.randomUUID(),actorId,replacementId,JSON.stringify({scheduledTeacherId:replacement.teacher_id??null,operatorTeacherId:options.operatorTeacherId??null,softReplacement:true}))]:[];
  const setPhase=(phase: SoftReplaceReceipt['phase'])=>db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='ZOOM_SOFT_REPLACE' AND metadata=?").bind(JSON.stringify({...receipt,phase}),softReplaceKey(replacementId),saved.metadata);
  const finishWithoutSource=async(phase: SoftReplaceReceipt['phase'],status: 'NOT_RESTORED'|'BLOCKED',warning?: string)=>{
    const statements=[cancelReplacement,...cancelAudit,setPhase(phase)];
    const written=await db.batch(statements);
    if(Number(written[0].meta.changes)!==1)return blocked('This Replacement changed during cancellation. Refresh before retrying.');
    if(status==='BLOCKED')await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'REPLACEMENT_SOURCE_RESTORE_BLOCKED','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata")
      .bind(`soft-replacement-source-blocked:${replacementId}`,actorId,original.id,JSON.stringify({replacementId,reason:warning,providerCall:'READ_ONLY'})).run();
    return {ok:true,cancellationStatus:'CANCELLED',cancelledOccurrence:{...replacement,status:'CANCELLED'},reactivatedOccurrence:null,originalRestoreStatus:status,partialSuccess:status==='BLOCKED',
      ...(warning?{originalRestoreWarning:warning}:{}),originalLessonId:String(original.id),zoomProviderMutation:'NONE'};
  };
  const schedule=zoomV3Schedule(original);
  if(original.status!=='REPLACED'||Date.parse(schedule.startTime)+schedule.duration*60000<=Date.now())return finishWithoutSource('HISTORICAL','NOT_RESTORED');
  const originalLocked=await db.prepare("SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED')").bind(original.id).first();
  if(originalLocked)return finishWithoutSource('HISTORICAL','NOT_RESTORED');
  const lockResource={account:receipt.resource.account,meetingId:receipt.resource.meetingId} as Resource;
  if(await zoomOccurrenceTimeBusy({account:receipt.resource.account,lesson:original,excludedLessonIds:[replacementId,original.id]}))
    throw new ZoomSoftReplacementBusy('The original Regular time is now booked on this Zoom account. Resolve the conflicting BrightPath booking before removing this Replacement.');
  let verified: {resource: Resource; schedule: Schedule};
  try{verified=await verifyZoomRegularOccurrence(original);}
  catch(error){
    if(!(error instanceof ZoomV3Blocked)&&!(error instanceof ZoomApiError&&error.zoomCode===3001))throw error;
    return finishWithoutSource('REPLACEMENT_CANCELLED','BLOCKED',`Replacement cancelled. The original Zoom Regular could not be verified (${error instanceof Error?error.message:'unknown'}); no Zoom meeting was created. Retry Restore from Class Detail after checking the original occurrence.`);
  }
  // A period switch may give the same day a new occurrence ID; its exact time on this meeting identifies it.
  const identityMatches=verified.resource.account===receipt.resource.account&&verified.resource.meetingId===receipt.resource.meetingId
    &&verified.resource.hostId===receipt.resource.hostId&&same(verified.schedule,receipt.schedule);
  if(!identityMatches)return finishWithoutSource('REPLACEMENT_CANCELLED','BLOCKED','Replacement cancelled. The original Zoom meeting identity changed since the Replacement was created; no Zoom meeting was created. Review Class Detail.');
  return withSeriesLock(lockResource,softReplaceKey(replacementId),actorId,async()=>{
    if(await zoomOccurrenceTimeBusy({account:receipt.resource.account,lesson:original,excludedLessonIds:[replacementId,original.id]}))
      throw new ZoomSoftReplacementBusy('The original Regular time is now booked on this Zoom account. Resolve the conflicting BrightPath booking before removing this Replacement.');
    const mapping=mappingPredicate(verified.resource,original);
    const restoreOriginal=db.prepare(`UPDATE lesson_instances SET status='ACTIVE',reason=NULL,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND class_id=? AND type='REGULAR' AND status='REPLACED' AND COALESCE(class_slot_id,'')=? AND COALESCE(teacher_id,'')=? AND lesson_date=? AND start_time=? AND end_time=?
      AND EXISTS(SELECT 1 FROM classes c WHERE c.id=lesson_instances.class_id AND c.status='ACTIVE')
      AND (class_slot_id IS NULL OR EXISTS(SELECT 1 FROM class_weekly_slots ws WHERE ws.id=lesson_instances.class_slot_id AND ws.class_id=lesson_instances.class_id AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'))
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))
      AND NOT EXISTS(SELECT 1 FROM lesson_instances competing WHERE competing.replaces_lesson_id=lesson_instances.id AND competing.status!='CANCELLED')
      AND ${mapping.sql}`).bind(original.id,receipt.classId,original.class_slot_id??'',original.teacher_id??'',original.lesson_date,original.start_time,original.end_time,...mapping.values);
    const frozen=await framesFor(original,actorId,undefined,replacement,verified.resource);
    const statements=[...softReplacementFrames(db,frozen,lockResource),cancelReplacement,...cancelAudit,restoreOriginal,setPhase('RESTORED'),
      db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'REPLACEMENT_SOURCE_RESTORED','LESSON_INSTANCE',?,? WHERE EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND status='ACTIVE') ON CONFLICT(id) DO NOTHING")
        .bind(`replacement-source-restored:${softReplaceKey(replacementId)}`,actorId,original.id,JSON.stringify({replacementId,scheduledTeacherId:original.teacher_id??null,providerVerified:true,providerCall:'READ_ONLY',zoomProviderMutation:'NONE'}),original.id)];
    statements.push(db.prepare(`UPDATE audit_logs SET action=NULL WHERE id=? AND (NOT EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND status='CANCELLED') OR NOT EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND status='ACTIVE'))`).bind(lockKey(lockResource),replacementId,original.id));
    const written=await db.batch(statements);
    if(Number(written[statements.indexOf(cancelReplacement)].meta.changes)!==1)return blocked('This Replacement changed during cancellation. Refresh before retrying.');
    if(Number(written[statements.indexOf(restoreOriginal)].meta.changes)!==1)return blocked('The original Regular changed during recovery. Retry safely.');
    const current=await db.prepare('SELECT * FROM lesson_instances WHERE id=?').bind(original.id).first<Row>();
    return {ok:true,cancellationStatus:'CANCELLED',cancelledOccurrence:{...replacement,status:'CANCELLED'},originalRestoreStatus:'RESTORED',partialSuccess:false,zoomProviderMutation:'NONE',
      reactivatedOccurrence:{...current,occurrence_id:original.id,provider_account_key:receipt.resource.account,zoom_meeting_id:receipt.resource.meetingId,zoom_host_id:receipt.resource.hostId,zoom_join_url:verified.resource.joinUrl}};
  });
}
