import { bookSameAccountZoomV3, withCrossAccountZoomV3 } from '@/lib/zoom-lifecycle-v3';
import { zoomLifecycleV3Enabled } from '@/lib/zoom-api';
import { getDb } from "@/lib/server-auth";
import { createFreshZoomRestoreMeeting, cancelRestoredZoomProvider } from "@/lib/zoom-restore-provider";
import { createOrVerifyZoomBookingMeeting } from "@/lib/zoom-one-off-booking";
import { removeZoomClassOccurrence } from "@/lib/zoom-class-sync";
import { getZoomAccessToken, getZoomMeeting, ZoomApiError, type ZoomProviderAccountKey } from "@/lib/zoom-api";
import { occurrenceAt } from "@/lib/zoom-class-lifecycle.mjs";

type Row = Record<string, unknown>;
type Frame = {table: string; row: Row};
const same = (a: unknown,b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const read = async(key: string) => getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_REPLACEMENT_BOOKING'").bind(key).first<Row>();
const decode = (row: Row | null) => row ? JSON.parse(String(row.metadata)) : null;
const save = async(key: string,before: Row,after: Row) => {
  const result = await getDb().prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='ZOOM_REPLACEMENT_BOOKING' AND metadata=?").bind(JSON.stringify(after),key,JSON.stringify(before)).run();
  if(Number(result.meta.changes)!==1) throw new Error("Replacement is being reconciled. Retry the same booking safely.");
  return after;
};

/** Snapshot the owned source, including #236's explicit shared member reference. */
async function sourceFrames(original: Row,booking: Row): Promise<Frame[]> {
  const db=getDb(),frames: Frame[]=[];
  const reads: {table:string;sql:string;values:unknown[]}[]=[];
  const add=(table:string,sql:string,values:unknown[]) => { reads.push({table,sql,values}); };
  add('zoom_booking_requests',"SELECT id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_occurrence_date,original_lesson_id,notes,calendar_sync_enabled FROM zoom_booking_requests WHERE id=?",[booking.id]);
  add('lesson_instances',"SELECT id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time FROM lesson_instances WHERE id=?",[original.id]);
  add('classes',"SELECT id,status,teacher_id,name,subject,platform_type FROM classes WHERE id=?",[original.class_id]);
  if(original.class_slot_id){
    add('class_weekly_slots',"SELECT id,class_id,status,platform_type,start_date,weekday,start_time,end_time,assignment_mode FROM class_weekly_slots WHERE id=? AND class_id=?",[original.class_slot_id,original.class_id]);
    add('class_slot_provider_mappings',"SELECT id,slot_id,provider,provider_account_key,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id=? AND provider='ZOOM'",[original.class_slot_id]);
  }
  add('zoom_class_mappings',"SELECT class_id,class_slot_id,provider_account_key,zoom_meeting_id,zoom_host_id,disposition,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND disposition='LINKED'",[original.class_id,original.original_provider_account_key,original.original_zoom_meeting_id]);
  add('audit_logs',"SELECT id,action,entity_type,entity_id,metadata FROM audit_logs WHERE action='ZOOM_BOOKING_SOURCE' AND entity_id=? ORDER BY created_at DESC LIMIT 1",[booking.id]);
  // Repeated lifecycle guards need fresh evidence, but not a separate
  // Hyperdrive connection/BEGIN/COMMIT for every independent snapshot row.
  const results=await db.batch(reads.map(read=>db.prepare(read.sql).bind(...read.values)));
  results.forEach((result,index)=>{
    const row=result.results[0];
    if(!row)throw new Error("The exact original source changed.");
    frames.push({table:reads[index].table,row});
  });
  return frames;
}

/** Only used when a Replacement actually becomes booked; PENDING submission never calls it. */
export async function bookZoomReplacement(booking: Row,actorId: string,getOriginal: ()=>Promise<Row|null>,teacherAllowed: ()=>Promise<boolean>) {
  if(booking.original_platform_type && booking.original_platform_type!=='ZOOM')return bookNonZoomSourceReplacement(booking,actorId,getOriginal,teacherAllowed);
  const prior=decode(await read(`zoom-replacement-booking:${String(booking.id)}`));
  // A cross-account operation keeps its frozen target even if the request's
  // account selection changes or its source becomes ineligible during retry.
  if(prior&&prior.account!==prior.resource?.account){
    if(typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled())return withCrossAccountZoomV3(booking,actorId,getOriginal,()=>bookZoomReplacementLegacy(booking,actorId,getOriginal,teacherAllowed));
    return bookZoomReplacementLegacy(booking,actorId,getOriginal,teacherAllowed);
  }
  // Same-account approval always moves the owned occurrence. The broader V3
  // rollout flag must never send a new Replacement through create/delete.
  const preserved=await bookSameAccountZoomV3(booking,actorId,getOriginal,teacherAllowed);
  if(preserved)return preserved;
  if(typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled())return withCrossAccountZoomV3(booking,actorId,getOriginal,()=>bookZoomReplacementLegacy(booking,actorId,getOriginal,teacherAllowed));
  return bookZoomReplacementLegacy(booking,actorId,getOriginal,teacherAllowed);
}

async function bookZoomReplacementLegacy(booking: Row,actorId: string,getOriginal: ()=>Promise<Row|null>,teacherAllowed: ()=>Promise<boolean>) {
  const db=getDb(),key=`zoom-replacement-booking:${String(booking.id)}`;
  const payload=Object.fromEntries(['id','class_id','teacher_id','lesson_type','lesson_date','start_time','end_time','notes','calendar_sync_enabled'].map(field=>[field,booking[field]??null]));
  let state=decode(await read(key));
  if(!state){
    const original=await getOriginal();
    if(!original||!await teacherAllowed())throw new Error("The original lesson or saved Teaching Team changed.");
    const frames=await sourceFrames(original,booking);
    const override=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${String(original.id)}`).first<Row>();
    const restored=override?JSON.parse(String(override.metadata)):null;
    if(restored&&(restored.phase!=='VERIFIED'||restored.classId!==original.class_id||restored.input?.startTime!==`${String(original.lesson_date)}T${String(original.start_time).slice(0,5)}:00`))throw new Error("The original restored meeting is not verified for this exact lesson.");
    const mapping=frames.find(frame=>frame.table==='zoom_class_mappings')!.row;
    const resource=restored?{kind:'ONE_OFF',account:restored.providerAccountKey,meetingId:String(restored.meetingId),hostId:restored.hostId,restore:restored}:{kind:'RECURRING',account:mapping.provider_account_key,meetingId:String(mapping.zoom_meeting_id),hostId:mapping.zoom_host_id};
    const token=await getZoomAccessToken(resource.account as ZoomProviderAccountKey);
    const meeting=(await getZoomMeeting(resource.account as ZoomProviderAccountKey,token,Number(resource.meetingId))).data;
    if(String(meeting.id)!==resource.meetingId||meeting.host_id!==resource.hostId)throw new Error("The original Zoom account/meeting/host changed.");
    const mins=(value:unknown)=>Number(String(value).slice(0,2))*60+Number(String(value).slice(3,5));
    const duration=mins(original.end_time)-mins(original.start_time);
    if(resource.kind==='ONE_OFF'&&(meeting.type!==2||Number(meeting.duration)!==duration||Date.parse(meeting.start_time)!==Date.parse(`${String(original.lesson_date)}T${String(original.start_time).slice(0,5)}:00+08:00`)))throw new Error("The restored original schedule changed.");
    if(resource.kind==='RECURRING'&&(meeting.type!==8||!Array.isArray(meeting.occurrences)))throw new Error("Original recurring occurrence evidence is incomplete.");
    const occurrence=resource.kind==='RECURRING'?occurrenceAt(meeting.occurrences,String(original.lesson_date),String(original.start_time)):null;
    if(occurrence&&(!occurrence.occurrence_id||Number(occurrence.duration??meeting.duration)!==duration))throw new Error("The exact original recurring occurrence changed.");
    const initial={priorMeetingId:String(booking.provider_meeting_id??''),phase:'PREPARED',operationId:crypto.randomUUID(),lessonId:crypto.randomUUID(),payload,account:booking.provider_account_key,original,frames,resource:{...resource,occurrenceId:occurrence?.occurrence_id??null}};
    await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_REPLACEMENT_BOOKING','ZOOM_BOOKING',?,?) ON CONFLICT(id) DO NOTHING").bind(key,actorId,booking.id,JSON.stringify(initial)).run();
    state=decode(await read(key));
  }
  if(!state||!same(state.payload,payload)||state.account!==booking.provider_account_key)throw new Error("The saved Replacement booking identity changed. Resume its exact account and schedule.");
  const result=(retried:boolean)=>({ok:true,id:booking.id,status:'BOOKED',lessonId:state.lessonId,providerStatus:'BOOKED',providerAccountKey:state.account,providerMeetingId:state.meetingId,retried});
  if(state.phase==='PUBLISHED'){
    const saved=await db.prepare("SELECT 1 FROM zoom_booking_requests WHERE id=? AND status='BOOKED' AND approved_lesson_id=? AND provider_account_key=? AND provider_meeting_id=?").bind(booking.id,state.lessonId,state.account,state.meetingId).first();
    if(!saved)throw new Error("The completed booking changed; refresh before retrying.");
    return result(true);
  }
  // The operation receipt owns account selection, even while a POST outcome is unknown.
  await db.prepare("UPDATE zoom_booking_requests SET provider_account_key=? WHERE id=? AND status='PENDING' AND provider_meeting_id IS NULL").bind(state.account,booking.id).run();
  const guard=async()=>{
    const current=await db.prepare("SELECT * FROM zoom_booking_requests WHERE id=? AND status='PENDING'").bind(booking.id).first<Row>();
    if(!current||current.provider_account_key!==state.account||!same(payload,Object.fromEntries(Object.keys(payload).map(field=>[field,current[field]??null])))||!await teacherAllowed())return false;
    if(state.meetingId&&String(current.provider_meeting_id??'')!==state.meetingId)return false;
    if(state.phase==='PREPARED'&&current.provider_meeting_id&&String(current.provider_meeting_id)!==state.priorMeetingId){
      const recorded=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER' AND entity_type='ZOOM_BOOKING' AND entity_id=?").bind(`zoom-replacement-provider:${String(booking.id)}`,booking.id).first<Row>();
      const owned=recorded?JSON.parse(String(recorded.metadata)):null;
      if(!owned||owned.classId!==booking.class_id||owned.providerAccountKey!==state.account||String(owned.meetingId)!==String(current.provider_meeting_id))return false;
    }
    const original=await getOriginal();
    if(!original||!same(original,state.original)||!same(await sourceFrames(original,current),state.frames))return false;
    if(await db.prepare("SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED') LIMIT 1").bind(original.id).first())return false;
    if(state.resource.kind==='ONE_OFF'){
      const row=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${String(original.id)}`).first<Row>();
      const restore=row?JSON.parse(String(row.metadata)):null;
      if(!restore||!['VERIFIED','CANCELLED'].includes(restore.phase)||!same({...restore,phase:'VERIFIED'},state.resource.restore))return false;
      if(restore.phase==='CANCELLED'&&state.phase==='PREPARED')return false;
    }
    return true;
  };
  const requireGuard=async()=>{if(!await guard())throw new Error("The exact original source, mapping, Attendance or booking changed. No new provider action was submitted.");};
  await requireGuard();
  if(state.phase==='PREPARED'){
    const current=await db.prepare("SELECT * FROM zoom_booking_requests WHERE id=?").bind(booking.id).first<Row>();
    let meetingId=String(current?.provider_meeting_id??''),hostId='';
    const creation=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER' AND entity_type='ZOOM_BOOKING' AND entity_id=?").bind(`zoom-replacement-provider:${String(booking.id)}`,booking.id).first<Row>();
    if(meetingId&&!creation){const verified=await createOrVerifyZoomBookingMeeting({...booking,provider_meeting_id:meetingId});hostId=verified.meeting.host_id;}
    else{
      const start=String(booking.start_time),end=String(booking.end_time);
      const minutes=(time:string)=>Number(time.slice(0,2))*60+Number(time.slice(3,5));
      // A new booking has no previous meeting in its target account. "0" is an
      // impossible Zoom identity, not a resource to GET/delete. Reuse the proven
      // durable CAS + marker creation service, isolated under a BOOKING entity.
      let created;
      try{created=await createFreshZoomRestoreMeeting({key:`zoom-replacement-provider:${String(booking.id)}`,entityId:String(booking.id),entityType:'ZOOM_BOOKING',classId:String(booking.class_id),actorId,providerAccountKey:String(state.account),oldMeetingId:state.account===state.resource.account?String(state.resource.meetingId):'0',
        input:{topic:`${String(booking.class_name)} · Replacement`,startTime:`${String(booking.lesson_date)}T${start.slice(0,5)}:00`,duration:minutes(end)-minutes(start),timezone:'Asia/Kuala_Lumpur'},guard});}
      catch(error){
        // Keep a returned provider identity attached even when a later source
        // guard or database publication failed. Never delete this standby
        // meeting or fall back to another POST on the next request.
        const row=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER' AND entity_type='ZOOM_BOOKING' AND entity_id=?").bind(`zoom-replacement-provider:${String(booking.id)}`,booking.id).first<Row>();
        const partial=row?JSON.parse(String(row.metadata)):null;
        if(partial&&['CREATED','VERIFIED'].includes(partial.phase)&&partial.classId===booking.class_id&&partial.providerAccountKey===state.account&&/^\d+$/.test(String(partial.meetingId)))await db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id=? WHERE id=? AND status='PENDING' AND provider_account_key=? AND (provider_meeting_id IS NULL OR provider_meeting_id=?)").bind(String(partial.meetingId),booking.id,state.account,String(partial.meetingId)).run();
        throw error;
      }
      meetingId=created.zoomMeetingId;hostId=created.zoomHostId;
    }
    await requireGuard();
    const saved=await db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id=?,provider_status='CREATING',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND provider_account_key=? AND (provider_meeting_id IS NULL OR provider_meeting_id=?)").bind(meetingId,booking.id,state.account,meetingId).run();
    if(Number(saved.meta.changes)!==1)throw new Error("The verified Replacement meeting is retained for reconciliation.");
    state=await save(key,state,{...state,phase:'MEETING_VERIFIED',meetingId,hostId});
  }
  const verifyReplacement=async()=>{
    const account=state.account as ZoomProviderAccountKey,token=await getZoomAccessToken(account);
    const meeting=(await getZoomMeeting(account,token,Number(state.meetingId))).data;
    const minutes=(value:unknown)=>Number(String(value).slice(0,2))*60+Number(String(value).slice(3,5));
    if(String(meeting.id)!==state.meetingId||meeting.host_id!==state.hostId||meeting.type!==2||meeting.topic!==`${String(booking.class_name)} · Replacement`
      ||Number(meeting.duration)!==minutes(booking.end_time)-minutes(booking.start_time)||Date.parse(meeting.start_time)!==Date.parse(`${String(booking.lesson_date)}T${String(booking.start_time).slice(0,5)}:00+08:00`)
      ||['deleted','cancelled'].includes(String(meeting.status).toLowerCase()))throw new Error("The exact Replacement meeting is not verified. Its receipt is retained.");
  };
  const resource=state.resource,original=state.original;
  const absent=async()=>{
    const token=await getZoomAccessToken(resource.account as ZoomProviderAccountKey);
    try{
      const meeting=(await getZoomMeeting(resource.account as ZoomProviderAccountKey,token,Number(resource.meetingId))).data;
      if(String(meeting.id)!==resource.meetingId||meeting.host_id!==resource.hostId)throw new Error("Original provider identity changed.");
      if(resource.kind==='ONE_OFF')return false;
      if(meeting.type!==8||!Array.isArray(meeting.occurrences))throw new Error("Original recurring occurrence evidence is incomplete.");
      return !meeting.occurrences?.some(row=>row.status!=='deleted'&&row.occurrence_id===resource.occurrenceId)
        && !occurrenceAt(meeting.occurrences,String(original.lesson_date),String(original.start_time));
    }catch(error){if(error instanceof ZoomApiError&&error.zoomCode===3001)return true;throw error;}
  };
  if(state.phase==='MEETING_VERIFIED'){
    await verifyReplacement();
    await requireGuard();
    state=await save(key,state,{...state,phase:'CANCELLING_SOURCE',startedAt:Date.now()});
    try{
      if(resource.kind==='ONE_OFF')await cancelRestoredZoomProvider(String(original.id),guard);
      else if(resource.occurrenceId){
        const cleanup=await removeZoomClassOccurrence(String(original.class_id),String(original.lesson_date),String(original.start_time),original.class_slot_id?String(original.class_slot_id):undefined,
          {guard,providerAccountKey:String(resource.account),meetingId:resource.meetingId,hostId:String(resource.hostId),occurrenceId:String(resource.occurrenceId)});
        if(cleanup.status==='FAILED')throw new Error("Original recurring occurrence cancellation remains incomplete.");
      }
      if(!await absent())throw new Error("Original Zoom resource remains active.");
      state=await save(key,state,{...state,phase:'SOURCE_CONFIRMED'});
    }catch(error){
      // Only an authoritative read of the frozen original may allow another
      // attempt. Unknown deletion outcomes retain the CANCELLING receipt.
      try{if(!await absent())state=await save(key,state,{...state,phase:'MEETING_VERIFIED'});}catch{/* keep unknown outcome */}
      throw error;
    }
  }else if(state.phase==='CANCELLING_SOURCE'){
    if(await absent())state=await save(key,state,{...state,phase:'SOURCE_CONFIRMED'});
    else{
      // Recover an interrupted worker only after all bounded provider requests
      // from its attempt have expired. The next attempt rechecks the exact ID.
      if(Date.now()-Number(state.startedAt)>60_000)await save(key,state,{...state,phase:'MEETING_VERIFIED'});
      throw new Error("Original cancellation is being verified. Retry the same booking safely.");
    }
  }
  if(state.phase!=='SOURCE_CONFIRMED')throw new Error("Original cancellation remains unconfirmed.");
  await requireGuard();
  await verifyReplacement();
  if(!await absent())throw new Error("The original Zoom resource is no longer confirmed absent.");
  const statements=[];
  for(const frame of state.frames as Frame[]){
    const columns=Object.keys(frame.row),where=columns.map(column=>`(${column}=? OR (${column} IS NULL AND CAST(? AS TEXT) IS NULL))`).join(' AND '),values=columns.flatMap(column=>[frame.row[column],frame.row[column]]);
    // Row locks + NOT NULL receipt guard keep the final publication atomic on
    // PostgreSQL and SQLite/D1; each statement stays below D1's parameter limit.
    statements.push(db.prepare(`UPDATE ${frame.table} SET ${columns[0]}=${columns[0]} WHERE ${where}`).bind(...values));
    statements.push(db.prepare(`UPDATE audit_logs SET action=CASE WHEN EXISTS(SELECT 1 FROM ${frame.table} WHERE ${where}) THEN action ELSE NULL END WHERE id=?`).bind(...values,key));
  }
  const team=Number(booking.team_assignment??0)===1?1:0;
  statements.push(db.prepare("UPDATE teachers SET id=id WHERE id=? AND status='ACTIVE'").bind(booking.teacher_id??null),db.prepare("UPDATE class_teachers SET class_id=class_id WHERE class_id=? AND (teacher_id=? OR ?=1)").bind(booking.class_id,booking.teacher_id??null,team));
  const ready=JSON.stringify(state),published=JSON.stringify({...state,phase:'PUBLISHED'});
  statements.push(db.prepare("UPDATE audit_logs SET action=CASE WHEN metadata=? AND EXISTS(SELECT 1 FROM zoom_booking_requests b WHERE b.id=? AND b.status='PENDING' AND b.provider_account_key=? AND b.provider_meeting_id=? AND COALESCE(b.teacher_id,'')=?) AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=? AND (ct.teacher_id=? OR ?=1) AND t.status='ACTIVE') AND NOT EXISTS(SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED')) THEN action ELSE NULL END WHERE id=?").bind(ready,booking.id,state.account,state.meetingId,booking.teacher_id??'',booking.class_id,booking.teacher_id??null,team,original.id,key));
  if(resource.kind==='ONE_OFF')statements.push(db.prepare("UPDATE audit_logs SET action=CASE WHEN EXISTS(SELECT 1 FROM audit_logs r WHERE r.id=? AND r.metadata=?) THEN action ELSE NULL END WHERE id=?").bind(`zoom-restored-provider:${String(original.id)}`,JSON.stringify({...resource.restore,phase:'CANCELLED'}),key));
  statements.push(
    db.prepare("UPDATE lesson_instances SET status='REPLACED',reason='Replacement scheduled',updated_at=CURRENT_TIMESTAMP WHERE id=? AND class_id=? AND status='ACTIVE'").bind(original.id,booking.class_id),
    db.prepare("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,team_assignment,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled) VALUES (?,?,?,?,?,'REPLACEMENT','ACTIVE',?,?,?,?,?,?,?)").bind(state.lessonId,booking.class_id,original.class_slot_id??null,booking.teacher_id??null,Number(booking.team_assignment??0)===1?1:0,booking.lesson_date,booking.start_time,booking.end_time,original.lesson_date,original.id,booking.notes??null,booking.calendar_sync_enabled??0),
    db.prepare("UPDATE zoom_booking_requests SET status='BOOKED',provider_status='BOOKED',approved_lesson_id=?,reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(state.lessonId,actorId,booking.id),
    db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(published,key,ready));
  try{await db.batch(statements);}catch(error){
    const after=decode(await read(key));
    if(after?.phase==='PUBLISHED'){state=after;return result(false);}
    throw error;
  }
  return result(false);
}

/** A frozen non-Zoom source owns no Zoom resource. Only the new Replacement meeting is created. */
async function bookNonZoomSourceReplacement(booking: Row, actorId: string, getOriginal: ()=>Promise<Row|null>, teacherAllowed: ()=>Promise<boolean>) {
  const db=getDb(), key=`zoom-replacement-booking:${String(booking.id)}`;
  const fields=['id','class_id','teacher_id','lesson_type','lesson_date','start_time','end_time','notes','calendar_sync_enabled','original_lesson_id','original_platform_type'];
  const payload=Object.fromEntries(fields.map(field=>[field,booking[field]??null]));
  let state=decode(await read(key));
  if(!state){
    const original=await getOriginal();
    if(!original||!await teacherAllowed())throw new Error('The original Regular or Teaching Team changed.');
    const initial={phase:'PREPARED',payload,original,account:booking.provider_account_key,lessonId:crypto.randomUUID()};
    await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_REPLACEMENT_BOOKING','ZOOM_BOOKING',?,?) ON CONFLICT(id) DO NOTHING").bind(key,actorId,booking.id,JSON.stringify(initial)).run();
    state=decode(await read(key));
  }
  if(!same(state.payload,payload)||state.account!==booking.provider_account_key)throw new Error('The saved Replacement identity changed. Retry its original account and schedule.');
  const result=(retried: boolean)=>({ok:true,id:booking.id,status:'BOOKED',lessonId:state.lessonId,providerStatus:'BOOKED',providerAccountKey:state.account,providerMeetingId:state.meetingId,retried});
  if(state.phase==='PUBLISHED')return result(true);
  const guard=async()=>{
    const current=await db.prepare("SELECT * FROM zoom_booking_requests WHERE id=? AND status='PENDING'").bind(booking.id).first<Row>();
    return Boolean(current&&current.provider_account_key===state.account&&same(payload,Object.fromEntries(fields.map(field=>[field,current[field]??null])))&&await teacherAllowed()&&same(await getOriginal(),state.original));
  };
  if(!await guard())throw new Error('The source changed; the saved provider receipt remains recoverable.');
  const minutes=(value:unknown)=>Number(String(value).slice(0,2))*60+Number(String(value).slice(3,5));
  // Reuse the current durable create/GET/reconcile lifecycle; never inspect or mutate the non-Zoom source at Zoom.
  let created;
  try {
    created=await createFreshZoomRestoreMeeting({key:`zoom-replacement-provider:${String(booking.id)}`,entityId:String(booking.id),entityType:'ZOOM_BOOKING',classId:String(booking.class_id),actorId,providerAccountKey:String(state.account),oldMeetingId:'0',
    input:{topic:`${String(booking.class_name)} · Replacement`,startTime:`${String(booking.lesson_date)}T${String(booking.start_time).slice(0,5)}:00`,duration:minutes(booking.end_time)-minutes(booking.start_time),timezone:'Asia/Kuala_Lumpur'},guard});
  } catch(error) {
    const receipt=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-replacement-provider:${String(booking.id)}`).first<Row>();
    const partial=receipt?JSON.parse(String(receipt.metadata)):null;
    if(partial&&['CREATED','VERIFIED'].includes(partial.phase)&&partial.classId===booking.class_id&&partial.providerAccountKey===state.account&&/^\d+$/.test(String(partial.meetingId)))await db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id=? WHERE id=? AND status='PENDING' AND provider_account_key=? AND (provider_meeting_id IS NULL OR provider_meeting_id=?)").bind(String(partial.meetingId),booking.id,state.account,String(partial.meetingId)).run();
    throw error;
  }
  await db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id=?,provider_status='CREATING',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND provider_account_key=? AND (provider_meeting_id IS NULL OR provider_meeting_id=?)").bind(created.zoomMeetingId,booking.id,state.account,created.zoomMeetingId).run();
  if(!await guard())throw new Error('The source changed; the created Zoom meeting is retained for recovery.');
  const original=state.original, next={...state,phase:'PUBLISHED',meetingId:created.zoomMeetingId};
  const team=Number(booking.team_assignment??0)===1?1:0;
  const sourceGuard=`id=? AND class_id=? AND type='REGULAR' AND status='ACTIVE' AND COALESCE(class_slot_id,'')=? AND lesson_date=? AND start_time=? AND end_time=?
    AND COALESCE(teacher_id,'')=?
    AND EXISTS(SELECT 1 FROM classes c WHERE c.id=lesson_instances.class_id AND c.status='ACTIVE')
    AND (class_slot_id IS NULL OR EXISTS(SELECT 1 FROM class_weekly_slots ws WHERE ws.id=lesson_instances.class_slot_id AND ws.class_id=lesson_instances.class_id AND ws.status='ACTIVE'))
    AND NOT EXISTS(SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=lesson_instances.id AND status IN ('OPEN','CLOSED'))
    AND NOT EXISTS(SELECT 1 FROM lesson_instances r WHERE r.replaces_lesson_id=lesson_instances.id AND r.type='REPLACEMENT' AND r.status!='CANCELLED')`;
  const sourceValues=[original.id,booking.class_id,original.class_slot_id??'',original.lesson_date,original.start_time,original.end_time,original.teacher_id??''];
  const bookingPredicate=fields.map(field=>`(${field}=? OR (${field} IS NULL AND CAST(? AS TEXT) IS NULL))`).join(' AND ');
  const bookingValues=fields.flatMap(field=>[payload[field],payload[field]]);
  await db.batch([
    db.prepare(`UPDATE zoom_booking_requests SET updated_at=CURRENT_TIMESTAMP WHERE ${bookingPredicate} AND status='PENDING' AND provider_account_key=? AND provider_meeting_id=?`).bind(...bookingValues,state.account,created.zoomMeetingId),
    db.prepare(`UPDATE audit_logs SET action=CASE WHEN EXISTS(SELECT 1 FROM zoom_booking_requests WHERE ${bookingPredicate} AND status='PENDING' AND provider_account_key=? AND provider_meeting_id=?) THEN action ELSE NULL END WHERE id=?`).bind(...bookingValues,state.account,created.zoomMeetingId,key),
    db.prepare("UPDATE classes SET id=id WHERE id=? AND status='ACTIVE'").bind(booking.class_id),
    db.prepare("UPDATE class_weekly_slots SET id=id WHERE id=? AND class_id=?").bind(original.class_slot_id??null,booking.class_id),
    db.prepare("UPDATE class_teachers SET teacher_id=teacher_id WHERE class_id=? AND teacher_id=?").bind(booking.class_id,booking.teacher_id),
    db.prepare(`UPDATE lesson_instances SET id=id WHERE ${sourceGuard}`).bind(...sourceValues),
    db.prepare(`UPDATE audit_logs SET action=CASE WHEN EXISTS(SELECT 1 FROM lesson_instances WHERE ${sourceGuard}) THEN action ELSE NULL END WHERE id=?`).bind(...sourceValues,key),
    db.prepare(`UPDATE lesson_instances SET status='REPLACED',reason='Replacement scheduled',updated_at=CURRENT_TIMESTAMP WHERE ${sourceGuard}`).bind(...sourceValues),
    db.prepare(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,team_assignment,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled,platform_type)
      SELECT ?,?,?,?,?,'REPLACEMENT','ACTIVE',?,?,?,?,?,?,?,'ZOOM' WHERE EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND status='REPLACED')
      AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=? AND (ct.teacher_id=? OR ?=1) AND t.status='ACTIVE')
      AND NOT EXISTS(SELECT 1 FROM lesson_instances r WHERE r.replaces_lesson_id=? AND r.type='REPLACEMENT' AND r.status!='CANCELLED')`)
      .bind(state.lessonId,booking.class_id,original.class_slot_id??null,booking.teacher_id??null,team,booking.lesson_date,booking.start_time,booking.end_time,original.lesson_date,original.id,booking.notes??null,booking.calendar_sync_enabled??0,original.id,booking.class_id,booking.teacher_id??null,team,original.id),
    db.prepare("UPDATE zoom_booking_requests SET status='BOOKED',provider_status='BOOKED',approved_lesson_id=?,reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND provider_meeting_id=? AND provider_account_key=? AND EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)")
      .bind(state.lessonId,actorId,booking.id,created.zoomMeetingId,state.account,state.lessonId),
    db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify(next),key,JSON.stringify(state)),
    // A failed source/team/request CAS rolls back the complete publication, leaving the provider receipt for retry.
    db.prepare(`UPDATE audit_logs SET action=NULL WHERE id=? AND (metadata<>? OR NOT EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND status='ACTIVE') OR NOT EXISTS(SELECT 1 FROM zoom_booking_requests WHERE id=? AND status='BOOKED' AND approved_lesson_id=?))`)
      .bind(key,JSON.stringify(next),state.lessonId,booking.id,state.lessonId),
  ]);
  state=next;
  return result(false);
}

/** Soft Cancel of a PENDING Replacement whose approval stopped part way. BrightPath-only: Zoom is never called,
 * and a Zoom meeting that the approval already created is kept on its booking row for the record.
 * Allowed only while the original Regular is provably untouched at Zoom: the legacy receipt has not started
 * removing the original occurrence, and a V3 receipt has not claimed its mutation. Otherwise the booking stays
 * PENDING and only a retried approval can finish it, so BrightPath and Zoom never disagree about the original. */
export async function softCancelPendingZoomReplacement(bookingId: string, actorId: string) {
  const db=getDb();
  // A new-meeting POST whose answer was lost: Zoom may or may not hold a meeting, and its ID is unknown. Only a
  // retried approval can find it without creating a duplicate, so Cancel waits for that reconciliation.
  const created=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-replacement-provider:${bookingId}`).first<Row>();
  if(created&&JSON.parse(String(created.metadata)).phase==='CREATING')
    return {ok:false as const,code:'ZOOM_PROVIDER_RECONCILIATION_REQUIRED',error:'This request has a durable Zoom creation receipt. Reconcile the same booking before cancellation.'};
  const legacy=decode(await read(`zoom-replacement-booking:${bookingId}`));
  if(legacy&&['CANCELLING_SOURCE','SOURCE_CONFIRMED','PUBLISHED'].includes(String(legacy.phase)))
    return {ok:false as const,code:'ZOOM_REPLACEMENT_RETRY_APPROVE',error:'The original Zoom lesson was already being removed. Retry Approve to finish this Replacement.'};
  const v3=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(`zoom-v3:booking-${bookingId}`).first<Row>();
  const v3Phase=v3?String(JSON.parse(String(v3.metadata)).phase):null;
  if(v3Phase&&v3Phase!=='PREPARED')
    return {ok:false as const,code:'ZOOM_REPLACEMENT_RETRY_APPROVE',error:'The original Zoom lesson was already being moved. Retry Approve to finish this Replacement.'};
  const booking=await db.prepare("SELECT provider_account_key,provider_meeting_id FROM zoom_booking_requests WHERE id=? AND status='PENDING' AND lesson_type='REPLACEMENT'").bind(bookingId).first<Row>();
  if(!booking)return {ok:false as const,code:'ZOOM_BOOKING_CHANGED',error:'The request changed before it could be cancelled.'};
  const cancelled="EXISTS(SELECT 1 FROM zoom_booking_requests z WHERE z.id=? AND z.status='CANCELLED')";
  const statements=[
    db.prepare("UPDATE zoom_booking_requests SET status='CANCELLED',provider_status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND lesson_type='REPLACEMENT'").bind(bookingId),
    // Free any recurring-series lock this unfinished approval still owns, so the series is not blocked.
    ...[`zoom-v3-cross:${bookingId}`,`zoom-v3:booking-${bookingId}`].map(owner=>db.prepare(`UPDATE audit_logs SET metadata=? WHERE action='ZOOM_LIFECYCLE_V3' AND id LIKE 'zoom-v3-lock:%' AND metadata=? AND ${cancelled}`).bind(JSON.stringify({owner:null}),JSON.stringify({owner}),bookingId)),
    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'ZOOM_BOOKING_SOFT_CANCELLED','ZOOM_BOOKING',?,? WHERE ${cancelled} ON CONFLICT(id) DO NOTHING`)
      .bind(`zoom-booking-soft-cancel:${bookingId}`,actorId,bookingId,JSON.stringify({providerAccountKey:booking.provider_account_key??null,retainedZoomMeetingId:booking.provider_meeting_id??null,legacyPhase:legacy?.phase??null,v3Phase}),bookingId),
  ];
  const [updated]=await db.batch(statements);
  if(Number(updated.meta.changes)!==1)return {ok:false as const,code:'ZOOM_BOOKING_CHANGED',error:'The request changed before it could be cancelled.'};
  return {ok:true as const,retainedZoomMeetingId:booking.provider_meeting_id?String(booking.provider_meeting_id):null};
}
