import { getDb } from '@/lib/server-auth';
import { createFreshZoomRestoreMeeting } from '@/lib/zoom-restore-provider';
import { captureZoomOccurrence, runZoomOccurrenceV3, ZoomV3Blocked } from '@/lib/zoom-occurrence-v3.mjs';
import { zoomLifecycleV3Enabled, getZoomAccessToken, getZoomMeeting, patchZoomMeetingOccurrence, deleteZoomMeetingOccurrence, updateZoomMeeting, deleteZoomMeeting, ZoomApiError, type ZoomProviderAccountKey } from '@/lib/zoom-api';

type Row = Record<string, unknown>;
type Frame = {table: string; row: Row};
type Resource = {account: ZoomProviderAccountKey; meetingId: string; hostId: string; joinUrl: string; occurrenceId: string; meetingType?: 2; restoreLessonId?: string; origin?: {account: ZoomProviderAccountKey; meetingId: string; hostId: string}};
type Schedule = {startTime: string; duration: number};
type Pointer = {resource: Resource; schedule: Schedule; cancelled: boolean; softCancelled?: boolean; generation: string; receiptKey?: string; source?: Row};
type Receipt = {
  phase: string; kind: string; key: string; generation: string; payload: Row; lesson: Row; original?: Row; booking?: Row; lessonId: string;
  source?: Row; resource: Resource; before: Schedule; after: Schedule; frames: Frame[]; verifiedOccurrenceId?: string; activeResource?: Resource; restoreBaseline?: Row | null;
};
const same = (a: unknown,b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const blocked = (reason: string): never => { throw new ZoomV3Blocked(reason); };
const read = async (key: string) => getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(key).first<Row>();
const pointerKey = (lessonId: unknown) => `zoom-v3-resource:${String(lessonId)}`;
const decode = <T>(row: Row | null): T | null => row ? JSON.parse(String(row.metadata)) as T : null;
const accountValid = (account: string): account is ZoomProviderAccountKey => ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'].includes(account);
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
  // Zoom omits past occurrences by default. Only the unheld-Replacement repair,
  // whose source occurrence has already passed, asks for them (read-only).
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
    add('teachers',"SELECT * FROM teachers WHERE id=? AND status='ACTIVE'",[booking.teacher_id]);
    add('class_teachers','SELECT * FROM class_teachers WHERE class_id=? AND teacher_id=?',[booking.class_id,booking.teacher_id]);
    add('audit_logs',"SELECT * FROM audit_logs WHERE action='ZOOM_BOOKING_SOURCE' AND entity_id=? ORDER BY created_at DESC LIMIT 1",[booking.id]);
  }
  for(const target of [lesson,original].filter(Boolean) as Row[]){
    add('audit_logs',"SELECT * FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'",[pointerKey(target.id)],false);
  }
  if(resource?.meetingType===2)add('audit_logs',"SELECT * FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'",[`zoom-restored-provider:${resource.restoreLessonId}`]);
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
async function resolve(lesson: Row, allowRestored=false): Promise<Pointer> {
  const pointer=decode<Pointer>(await read(pointerKey(lesson.id)));
  if(pointer){if(!await currentMapping(pointer.resource,lesson))return blocked('The current Class mapping no longer owns this original occurrence.');return pointer;}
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
  if(!accountValid(account)||!/^\d+$/.test(meetingId)||!Number.isSafeInteger(Number(meetingId)))return blocked('Invalid account-qualified provider identity.');
  let resource: Resource={account,meetingId,hostId:String(mapping.zoom_host_id),joinUrl:'',occurrenceId:''};
  if(restoredRow){
    const restored=decode<Row>(restoredRow)!;
    if(restored.phase!=='VERIFIED'||restored.classId!==lesson.class_id||!accountValid(String(restored.providerAccountKey))||!/^\d+$/.test(String(restored.meetingId)))return blocked('The restored Regular identity is unverified.');
    resource={account:restored.providerAccountKey as ZoomProviderAccountKey,meetingId:String(restored.meetingId),hostId:String(restored.hostId),joinUrl:String(restored.joinUrl),occurrenceId:'',meetingType:2,restoreLessonId:String(lesson.id),origin:{account,meetingId,hostId:String(mapping.zoom_host_id)}};
  }
  const meeting=await getResourceMeeting(resource);
  if(!meeting)return blocked('The original recurring meeting is unavailable.');
  if(resource.joinUrl&&resource.joinUrl!==meeting.join_url)return blocked('The original Regular Join Link changed.');
  resource.joinUrl=meeting.join_url;
  const schedule=zoomV3Schedule(lesson);
  // Legacy deleted occurrences lack a trustworthy original link/host receipt.
  if(lesson.status==='CANCELLED')return blocked('Original V3 cancellation identity/link receipt is missing. Exact recovery is unsupported.');
  return {resource:captureZoomOccurrence(meeting,resource,schedule,undefined),schedule,cancelled:false,generation:'initial'};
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
async function recoveryTimeBusy(state: Receipt) {
  const target=state.kind==='CANCEL_REPLACEMENT'?state.original!:state.lesson;
  const excluded=[state.lesson.id,state.original?.id??state.lesson.id];
  const date=String(target.lesson_date),start=String(target.start_time).slice(0,5),end=String(target.end_time).slice(0,5),account=state.resource.account;
  return Boolean(await getDb().prepare(`SELECT 1 WHERE
    EXISTS(SELECT 1 FROM lesson_instances li JOIN classes c ON c.id=li.class_id
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=li.class_slot_id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
      LEFT JOIN zoom_class_mappings m ON m.class_id=li.class_id AND (m.class_slot_id=li.class_slot_id OR (m.class_slot_id IS NULL AND li.class_slot_id IS NULL)) AND m.disposition='LINKED'
      LEFT JOIN zoom_booking_requests b ON b.approved_lesson_id=li.id AND b.status='BOOKED'
      WHERE c.status='ACTIVE' AND li.id NOT IN (?,?) AND li.status NOT IN ('CANCELLED','REPLACED','REJECTED') AND li.lesson_date=?
        AND (CASE WHEN li.type='REGULAR' THEN COALESCE(pm.provider_account_key,m.provider_account_key) ELSE b.provider_account_key END)=?
        AND SUBSTR(CAST(li.start_time AS TEXT),1,5)<? AND SUBSTR(CAST(li.end_time AS TEXT),1,5)>?)
    OR EXISTS(SELECT 1 FROM zoom_booking_requests b JOIN classes c ON c.id=b.class_id
      WHERE c.status='ACTIVE' AND b.status IN ('PENDING','BOOKED') AND COALESCE(b.approved_lesson_id,'') NOT IN (?,?)
        AND b.provider_account_key=? AND b.lesson_date=? AND SUBSTR(CAST(b.start_time AS TEXT),1,5)<? AND SUBSTR(CAST(b.end_time AS TEXT),1,5)>?)
    OR EXISTS(SELECT 1 FROM classes c
      LEFT JOIN class_weekly_slots ws ON ws.class_id=c.id AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
      LEFT JOIN zoom_class_mappings m ON m.class_id=c.id AND (m.class_slot_id=ws.id OR (m.class_slot_id IS NULL AND ws.id IS NULL)) AND m.disposition='LINKED'
      WHERE c.status='ACTIVE' AND (ws.id IS NOT NULL OR (c.platform_type='ZOOM' AND NOT EXISTS(SELECT 1 FROM class_weekly_slots any_ws WHERE any_ws.class_id=c.id AND any_ws.status='ACTIVE')))
        AND COALESCE(pm.provider_account_key,m.provider_account_key)=? AND COALESCE(ws.start_date,c.start_date)<=? AND (ws.end_date IS NULL OR ws.end_date>=?) AND COALESCE(ws.weekday,c.weekly_day)=?
        AND SUBSTR(CAST(COALESCE(ws.start_time,c.start_time) AS TEXT),1,5)<? AND SUBSTR(CAST(COALESCE(ws.end_time,c.end_time) AS TEXT),1,5)>?
        AND NOT EXISTS(SELECT 1 FROM lesson_instances li WHERE li.class_id=c.id AND COALESCE(li.class_slot_id,'')=COALESCE(ws.id,'') AND li.type='REGULAR' AND (li.lesson_date=? OR li.original_occurrence_date=?)))`)
    .bind(...excluded,date,account,end,start,...excluded,account,date,end,start,account,date,date,new Date(`${date}T00:00:00Z`).getUTCDay(),end,start,date,date).first());
}
const unheldRepairKey=(lessonId: unknown,sessionId: unknown)=>`unheld-replacement-repair:${String(lessonId)}:${String(sessionId)}`;
// Same occupancy rules as recovery (lessons, bookings and virtual weekly occurrences), for a new target time.
function targetTimeBusy(lesson: Row,target: Row,resource: Resource) {
  return recoveryTimeBusy({kind:'EDIT',lesson:{...lesson,lesson_date:target.lesson_date,start_time:target.start_time,end_time:target.end_time},resource} as Receipt);
}
async function guard(state: Receipt, authorized: ()=>Promise<boolean>) {
  if(!await authorized())return false;
  if(['SOFT_RESTORE','CANCEL_REPLACEMENT'].includes(state.kind)&&await recoveryTimeBusy(state))return blocked('The original Regular time is now booked on this Zoom account. Resolve the conflicting BrightPath booking before restoring it.');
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
const lockKey=(resource: Resource)=>`zoom-v3-lock:${resource.account}:${resource.meetingId}`;
async function lock(state: Pick<Receipt,'key'|'resource'>,actorId: string) {
  const key=lockKey(state.resource),value=JSON.stringify({owner:state.key});
  const db=getDb();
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
  const resource=state.activeResource??{...state.resource,occurrenceId:state.verifiedOccurrenceId??state.resource.occurrenceId};
  const pointer: Pointer={resource,schedule:state.after,cancelled:['CANCEL','SOFT_CANCEL'].includes(state.kind),...(['SOFT_CANCEL','SOFT_RESTORE'].includes(state.kind)?{softCancelled:state.kind==='SOFT_CANCEL'}:{}),generation:state.generation,receiptKey:state.key,source:state.source};
  if(state.kind==='REPLACE'){
    const booking=state.booking!;
    statements.push(db.prepare("UPDATE lesson_instances SET status='REPLACED',reason='Replacement scheduled',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(state.lesson.id));
    statements.push(db.prepare("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled) VALUES (?,?,?,?,'REPLACEMENT','ACTIVE',?,?,?,?,?,?,?)").bind(state.lessonId,booking.class_id,state.lesson.class_slot_id??null,booking.teacher_id,booking.lesson_date,booking.start_time,booking.end_time,state.lesson.lesson_date,state.lesson.id,booking.notes??null,booking.calendar_sync_enabled??0));
    statements.push(db.prepare("UPDATE zoom_booking_requests SET status='BOOKED',provider_status='BOOKED',provider_account_key=?,provider_meeting_id=?,provider_meeting_kind=?,approved_lesson_id=?,reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(resource.account,resource.meetingId,resource.meetingType===2?'ONE_OFF':'RECURRING',state.lessonId,actorId,booking.id));
    statements.push(pointerStatement(state.lessonId,{...pointer,source:state.lesson},actorId));
    statements.push(pointerStatement(state.lesson.id,{...pointer,schedule:state.before,source:undefined},actorId));
  }else if(state.kind==='CANCEL_REPLACEMENT'){
    statements.push(db.prepare("UPDATE lesson_instances SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(state.lesson.id));
    statements.push(db.prepare("UPDATE lesson_instances SET status='ACTIVE',reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(state.original!.id));
    statements.push(db.prepare("UPDATE zoom_booking_requests SET status='CANCELLED',provider_status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE approved_lesson_id=?").bind(state.lesson.id));
    statements.push(pointerStatement(state.original!.id,{...pointer,source:undefined},actorId),pointerStatement(state.lesson.id,{...pointer,cancelled:true},actorId));
  }else if(['SOFT_CANCEL','SOFT_RESTORE'].includes(state.kind)){
    statements.push(db.prepare("UPDATE lesson_instances SET status=?,reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(state.kind==='SOFT_CANCEL'?'CANCELLED':'ACTIVE',state.kind==='SOFT_CANCEL'?(state.payload.reason??state.lesson.reason??null):null,state.lesson.id));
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
export async function executeZoomLifecycleV3(options: {kind: string; operationId: string; lesson: Row; target?: Row; booking?: Row; original?: Row; actorId: string; authorized: ()=>Promise<boolean>; unheldRepair?: {sessionId: string}}) {
  if(!zoomLifecycleV3Enabled()&&!['REPLACE','SOFT_CANCEL','SOFT_RESTORE'].includes(options.kind)&&!((options.kind==='CANCEL_REPLACEMENT'||options.unheldRepair)&&await read(pointerKey(options.lesson.id))))return blocked('Zoom lifecycle V3 is disabled.');
  const startedAt=performance.now();
  const {kind,lesson,actorId,authorized}=options;
  if(!/^[a-zA-Z0-9_-]{8,120}$/.test(options.operationId))return blocked('A stable operation ID is required for safe retries.');
  const key=`zoom-v3:${options.operationId}`,target=options.target??lesson;
  const payload={kind,lessonId:lesson.id,classId:lesson.class_id,target:{lesson_date:target.lesson_date,start_time:target.start_time,end_time:target.end_time},bookingId:options.booking?.id??null,originalId:options.original?.id??null,...(['SOFT_CANCEL','SOFT_RESTORE'].includes(kind)?{reason:target.reason??null}:{}),...(options.unheldRepair?{repair:'UNHELD_REPLACEMENT',sessionId:options.unheldRepair.sessionId}:{})};
  // Incident repair only: an auto-completed Replacement that was never held.
  const repair=payload.repair==='UNHELD_REPLACEMENT';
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
  if(state&&!same(state.payload,payload))return blocked('This operation ID belongs to a different lesson or schedule.');
  if(state?.phase==='PUBLISHED')return result(state,true);
  if(!state){
    if(!await authorized())return blocked('Current lesson permission denied.');
    const pointer=await resolve(lesson,kind==='SOFT_CANCEL'),before=pointer.schedule,after=zoomV3Schedule(target);
    if(['EDIT','REPLACE','CANCEL','SOFT_CANCEL'].includes(kind)&&lesson.status!=='ACTIVE'&&!(repair&&lesson.status==='COMPLETED'))return blocked('The exact lesson is no longer ACTIVE.');
    if(repair&&(kind!=='EDIT'||lesson.type!=='REPLACEMENT'||!await getDb().prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ATTENDANCE_UNHELD_REPLACEMENT_REPAIR'").bind(unheldRepairKey(lesson.id,payload.sessionId)).first()))return blocked('The unheld Replacement Attendance repair receipt is required.');
    if(!['REGULAR','REPLACEMENT'].includes(String(lesson.type)))return blocked('Extra lessons retain their existing workflow.');
    if(kind==='REPLACE'&&(lesson.type!=='REGULAR'||!options.booking||options.booking.provider_account_key!==pointer.resource.account))return blocked('Same-account Replacement requires an eligible Regular source.');
    if(kind==='CANCEL_REPLACEMENT'&&(lesson.type!=='REPLACEMENT'||!options.original||lesson.replaces_lesson_id!==options.original.id||options.original.status!=='REPLACED'||!pointer.source||!['id','class_id','class_slot_id'].every(field=>same(pointer.source![field],options.original![field]))))return blocked('The exact original Regular linkage changed.');
    if(kind==='RESTORE'&&(lesson.type!=='REGULAR'||lesson.status!=='CANCELLED'||!pointer.cancelled))return blocked('Original cancelled occurrence recovery receipt is required.');
    if(kind==='SOFT_RESTORE'&&!same(before,after))return blocked('The cancelled Regular schedule changed.');
    if(['SOFT_CANCEL','SOFT_RESTORE'].includes(kind)&&(lesson.type!=='REGULAR'||(kind==='SOFT_RESTORE'&&(lesson.status!=='CANCELLED'||!pointer.softCancelled))))return blocked('A saved Soft Cancel receipt for this exact Regular is required.');
    if(!['EDIT','REPLACE','CANCEL','CANCEL_REPLACEMENT','RESTORE','SOFT_CANCEL','SOFT_RESTORE'].includes(kind))return blocked('Unsupported V3 action.');
    // The repair moves a source occurrence that has already passed (it was never
    // held); the new schedule must still be in the future.
    if(['SOFT_CANCEL','SOFT_RESTORE'].includes(kind)?Date.parse(before.startTime)+before.duration*60000<=Date.now():Date.parse(after.startTime)<=Date.now()||(!repair&&Date.parse(before.startTime)<=Date.now()))return blocked('Historical or started lessons cannot be changed.');
    if(repair&&await targetTimeBusy(lesson,target,pointer.resource))return blocked('The new time is already booked on this Zoom account.');
    const frames=await framesFor(lesson,actorId,options.booking,options.original,kind==='RESTORE'?undefined:pointer.resource);
    const initial: Receipt={key,generation:crypto.randomUUID(),phase:'PREPARED',kind,payload,lesson,original:options.original,booking:options.booking,lessonId:kind==='REPLACE'?crypto.randomUUID():String(lesson.id),source:pointer.source,resource:pointer.resource,before,after,frames};
    await getDb().prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_LIFECYCLE_V3','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO NOTHING").bind(key,actorId,lesson.id,JSON.stringify(initial)).run();
    state=decode<Receipt>(await read(key));
    if(!state||!same(state.payload,payload))return blocked('Concurrent operation identity changed.');
  }
  const preparedAt=performance.now();
  if(['SOFT_CANCEL','SOFT_RESTORE'].includes(kind)){
    await lock(state,actorId);
    try{
      // Read-only verification: neither Soft Cancel nor its Restore may mutate Zoom.
      const verified=captureZoomOccurrence(await getResourceMeeting(state.resource),state.resource,state.before,state.resource.occurrenceId);
      if(verified.occurrenceId!==state.resource.occurrenceId)return blocked('The exact original occurrence changed.');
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
      get:(resource: Resource)=>getResourceMeeting(resource,repair),guard:()=>guard(mutationState,authorized),save,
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
  return {ok:true,retried,id:state.booking?.id,lessonId:state.lessonId,status:state.kind==='REPLACE'?'BOOKED':['CANCEL','CANCEL_REPLACEMENT','SOFT_CANCEL'].includes(state.kind)?'CANCELLED':'ACTIVE',providerStatus:'VERIFIED',providerAccountKey:resource.account,providerMeetingId:resource.meetingId,
    cancelledOccurrence:['CANCEL','CANCEL_REPLACEMENT','SOFT_CANCEL'].includes(state.kind)?{...state.lesson,status:'CANCELLED',...(state.kind==='SOFT_CANCEL'?{zoom_soft_cancelled:true,reason:state.payload.reason??state.lesson.reason}:{})}:undefined,
    reactivatedOccurrence:(state.kind==='CANCEL_REPLACEMENT'?{...state.original,...identity,status:'ACTIVE',reason:null}:['RESTORE','SOFT_RESTORE'].includes(state.kind)?{...state.lesson,...identity,status:'ACTIVE',reason:null,zoom_soft_cancelled:false}:undefined) as Row|undefined,
    softCancelled:state.kind==='SOFT_CANCEL',zoomRestoreMode:state.kind==='SOFT_RESTORE'?'ORIGINAL_OCCURRENCE':undefined,zoomCancellationWarning:state.kind==='SOFT_CANCEL'?'Cancelled in BrightPath only. The actual Zoom meeting remains scheduled and joinable.':undefined,
    originalRestoreStatus:state.kind==='CANCEL_REPLACEMENT'?'RESTORED':undefined,cancellationStatus:['CANCEL','CANCEL_REPLACEMENT','SOFT_CANCEL'].includes(state.kind)?'CANCELLED':undefined};
}


/** Uses the established cross-account booking lifecycle only across accounts. */
export async function bookSameAccountZoomV3(booking: Row,actorId: string,getOriginal: ()=>Promise<Row|null>,authorized: ()=>Promise<boolean>) {
  const operationId=`booking-${String(booking.id)}`;
  const saved=decode<Receipt>(await read(`zoom-v3:${operationId}`));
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

export async function zoomV3LessonAction(kind: string,lesson: Row,body: Row,actorId: string,authorized: ()=>Promise<boolean>) {
  let original: Row|undefined;
  if(kind==='CANCEL_REPLACEMENT'){
    original=await getDb().prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR'").bind(lesson.replaces_lesson_id,lesson.class_id).first<Row>()??undefined;
    if(!original)return blocked('Exact original Regular linkage is missing.');
  }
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
  const target=kind==='SOFT_CANCEL'?{...lesson,reason:body.reason}:kind==='EDIT'?{lesson_date:body.lessonDate,start_time:body.startTime,end_time:body.endTime}:kind==='CANCEL_REPLACEMENT'?original:lesson;
  return executeZoomLifecycleV3({kind,operationId,lesson,target,original,actorId,authorized});
}


/** Cross-account creation reuses the existing durable creation/cleanup service,
 * but shares the V3 source lock so it cannot race a same-account occurrence move. */
export async function withCrossAccountZoomV3<T>(booking: Row,actorId: string,getOriginal: ()=>Promise<Row|null>,operation: ()=>Promise<T>) {
  const db=getDb(),key=`zoom-v3-cross:${String(booking.id)}`;
  const existing=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_REPLACEMENT_BOOKING'").bind(`zoom-replacement-booking:${String(booking.id)}`).first<Row>();
  const legacy=existing?JSON.parse(String(existing.metadata)):null;
  const original=legacy?.original??await getOriginal();
  const account=String(legacy?.resource?.account??original?.original_provider_account_key??''),meetingId=String(legacy?.resource?.meetingId??original?.original_zoom_meeting_id??'');
  if(!accountValid(account)||!/^\d+$/.test(meetingId)||booking.provider_account_key===account)return blocked('The cross-account source identity is unverified.');
  const pointer=original?decode<Pointer>(await read(pointerKey(original.id))):null;
  const resource: Resource=legacy?.resource??pointer?.resource??{account,meetingId,hostId:String(original?.zoom_host_id??''),joinUrl:'',occurrenceId:''};
  await lock({key,resource},actorId);
  const result=await operation();
  await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({owner:null}),lockKey(resource),JSON.stringify({owner:key})).run();
  return result;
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
  return zoomV3LessonAction(action==='CANCEL'?'SOFT_CANCEL':'SOFT_RESTORE',lesson,body,actorId,authorized);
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
  if(state.kind==='CANCEL_REPLACEMENT'){
    const sourcePointer=decode<Pointer>(await read(pointerKey(state.original!.id)));
    const source=await getDb().prepare('SELECT status FROM lesson_instances WHERE id=? AND class_id=?').bind(state.original!.id,classId).first<Row>();
    if(sourcePointer?.receiptKey!==state.key||source?.status!=='ACTIVE')return {status:'SUPERSEDED'};
  }
  return {status:'CONFIRMED',result:result(state,true)};
}

/**
 * Incident repair (Main Admin only, caller authorizes): a Zoom Replacement that
 * was never held but was auto-finalized (system-created session, FINALIZED
 * Absent only, no check-in) is rescheduled in place on its exact original-link
 * occurrence. Attendance evidence is snapshotted to audit_logs before the
 * auto-created session is detached; the lesson stays COMPLETED (ignored by the
 * scheduled finalizer) until the verified V3 EDIT publishes it as ACTIVE.
 */
export async function repairUnheldReplacementV3(options: {lesson: Row; sessionId: string; target: Row; operationId: string; actorId: string; reason?: string; authorized: ()=>Promise<boolean>}) {
  const db=getDb(),{lesson,sessionId,actorId}=options,repairKey=unheldRepairKey(lesson.id,sessionId);
  const target={lesson_date:options.target.lesson_date,start_time:options.target.start_time,end_time:options.target.end_time};
  if(lesson.type!=='REPLACEMENT'||!lesson.replaces_lesson_id)return blocked('Only a linked Replacement can be repaired.');
  const after=zoomV3Schedule(target);
  if(Date.parse(after.startTime)<=Date.now())return blocked('The new Replacement time must be in the future.');
  let receipt=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ATTENDANCE_UNHELD_REPLACEMENT_REPAIR'").bind(repairKey).first<Row>();
  if(!receipt){
    if(lesson.status!=='COMPLETED')return blocked('Only an auto-completed Replacement can be repaired.');
    const pointer=decode<Pointer>(await read(pointerKey(lesson.id)));
    if(!pointer||pointer.cancelled||String(pointer.source?.id??'')!==String(lesson.replaces_lesson_id))return blocked('The exact original Regular linkage is unverified.');
    if(!same(pointer.schedule,zoomV3Schedule(lesson)))return blocked('The saved Zoom occurrence schedule differs from the lesson.');
    if(!await currentMapping(pointer.resource,lesson))return blocked('The current Class mapping no longer owns this occurrence.');
    const source=await db.prepare("SELECT id FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR' AND status='REPLACED'").bind(lesson.replaces_lesson_id,lesson.class_id).first<Row>();
    if(!source)return blocked('The exact original Regular is no longer REPLACED.');
    if(await db.prepare("SELECT 1 FROM lesson_instances WHERE replaces_lesson_id=? AND type='REPLACEMENT' AND status!='CANCELLED' AND id!=?").bind(lesson.replaces_lesson_id,lesson.id).first())return blocked('Another active Replacement already exists for this Regular.');
    if(!await options.authorized())return blocked('Current lesson permission denied.');
    // Read-only provider preflight before any Attendance change: the exact
    // occurrence must still exist at its saved (past) time on the same meeting.
    captureZoomOccurrence(await getResourceMeeting(pointer.resource,true),pointer.resource,pointer.schedule,pointer.resource.occurrenceId);
    if(await targetTimeBusy(lesson,target,pointer.resource))return blocked('The new time is already booked on this Zoom account.');
    const [sessions,records,credentials]=await db.batch([
      db.prepare('SELECT * FROM attendance_sessions WHERE lesson_instance_id=?').bind(lesson.id),
      db.prepare('SELECT * FROM attendance_records WHERE attendance_session_id=? ORDER BY id').bind(sessionId),
      db.prepare('SELECT lesson_instance_id,active_lesson_instance_id,revision,revoked,first_check_in_at,manual_activated_at,manual_cutoff_at,qr_expires_at FROM lesson_qr_credentials WHERE COALESCE(active_lesson_instance_id,lesson_instance_id)=?').bind(lesson.id),
    ]);
    const session=sessions.results[0];
    if(sessions.results.length!==1||String(session.id)!==sessionId||session.status!=='CLOSED'||session.all_marked_at||String(session.lesson_note??'').trim())return blocked('The Attendance Session is not an untouched automatic finalization.');
    if(records.results.some(record=>record.status!=='ABSENT'||record.method!=='FINALIZED'||record.check_in_time))return blocked('Attendance contains a check-in or manual record. It cannot be treated as unheld.');
    if(credentials.results.some(row=>row.first_check_in_at||row.manual_activated_at||row.manual_cutoff_at||row.qr_expires_at))return blocked('The lesson QR was used. It cannot be treated as unheld.');
    // The printed credential must belong to the exact original Regular (or this Replacement). It is left in
    // place: the V3 EDIT bumps lesson qr_revision (DB trigger), so the old token stops validating and the
    // next Start QR / Download rotates a fresh token for the new date through the existing issuance rule.
    if(credentials.results.some(row=>![String(lesson.replaces_lesson_id),String(lesson.id)].includes(String(row.lesson_instance_id))))return blocked('The lesson QR identity does not match the exact original Regular.');
    const snapshot={phase:'DETACHED',reason:options.reason??'Replacement was not held; auto-finalized Attendance removed before reschedule.',operationId:options.operationId,
      lesson:{...lesson},session,records:records.results,qrCredentials:credentials.results,target,
      corrections:records.results.map(record=>({recordId:record.id,studentId:record.student_id,from:{status:record.status,method:record.method},to:'REMOVED_NOT_HELD'}))};
    const evidence="EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND action='ATTENDANCE_UNHELD_REPLACEMENT_REPAIR')";
    const statements=[
      db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
        SELECT ?,?,'ATTENDANCE_UNHELD_REPLACEMENT_REPAIR','LESSON_INSTANCE',?,?
        WHERE EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND status='COMPLETED' AND type='REPLACEMENT')
          AND EXISTS(SELECT 1 FROM attendance_sessions WHERE id=? AND lesson_instance_id=? AND status='CLOSED')
          AND (SELECT COUNT(*) FROM attendance_records WHERE attendance_session_id=?)=?
          AND NOT EXISTS(SELECT 1 FROM attendance_records WHERE attendance_session_id=? AND (status!='ABSENT' OR method IS NULL OR method!='FINALIZED' OR check_in_time IS NOT NULL))
        ON CONFLICT(id) DO NOTHING`).bind(repairKey,actorId,lesson.id,JSON.stringify(snapshot),lesson.id,sessionId,lesson.id,sessionId,records.results.length,sessionId),
      ...records.results.map(record=>db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
        SELECT ?,?,'ATTENDANCE_RECORD_REMOVED_NOT_HELD','ATTENDANCE_RECORD',?,? WHERE ${evidence} ON CONFLICT(id) DO NOTHING`)
        .bind(`unheld-replacement-record:${String(record.id)}`,actorId,record.id,JSON.stringify({repairKey,lessonId:lesson.id,sessionId,original:record}),repairKey)),
      db.prepare(`DELETE FROM attendance_records WHERE attendance_session_id=? AND ${evidence}`).bind(sessionId,repairKey),
      db.prepare(`DELETE FROM attendance_sessions WHERE id=? AND lesson_instance_id=? AND ${evidence}`).bind(sessionId,lesson.id,repairKey),
    ];
    const results=await db.batch(statements);
    if(Number(results[0].meta.changes)!==1)return blocked('Attendance evidence changed during repair. Nothing was removed.');
    receipt=await db.prepare("SELECT metadata FROM audit_logs WHERE id=?").bind(repairKey).first<Row>();
  }
  const fresh=await db.prepare('SELECT * FROM lesson_instances WHERE id=? AND class_id=?').bind(lesson.id,lesson.class_id).first<Row>();
  if(!fresh)return blocked('The exact Replacement is unavailable.');
  const moved=await executeZoomLifecycleV3({kind:'EDIT',operationId:options.operationId,lesson:fresh,target,actorId,authorized:options.authorized,unheldRepair:{sessionId}});
  const saved=JSON.parse(String(receipt!.metadata));
  if(saved.phase!=='RESCHEDULED')await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({...saved,phase:'RESCHEDULED',zoomReceiptKey:`zoom-v3:${options.operationId}`}),repairKey,receipt!.metadata).run();
  return {...moved,attendanceRepair:{repairKey,removedRecords:(saved.records as Row[]).length,status:'RESCHEDULED'}};
}
