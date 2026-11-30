import { isZoomProviderAccountKey, zoomAccountRequiresHostIdentity } from "@/lib/zoom-provider-accounts.mjs";
import {zoomMeetingJoinUrl} from "@/lib/zoom-schedule-projection.mjs";
import { getDb } from "@/lib/server-auth";
import { createZoomMeeting, getZoomAccessToken, getZoomMeeting, listZoomMeetings, listZoomUsers, deleteZoomMeeting, ZoomApiError, type ZoomProviderAccountKey, type CreateZoomMeetingInput } from "@/lib/zoom-api";

type Row=Record<string,unknown>;
type RestoreInput={key:string;entityId:string;entityType:string;classId:string;actorId:string;providerAccountKey:string;oldMeetingId:string;oldHostId?:string;input:CreateZoomMeetingInput;guard:()=>Promise<boolean>;replacementRecoveryId?:string;supersededMeetingId?:string;requireSavedHost?:boolean;restoreTarget?:Row;singleRegularRestore?:boolean};
const read=async(key:string)=>getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(key).first<Row>();
const decode=(row:Row|null)=>row?JSON.parse(String(row.metadata)) as Row:null;
const save=async(key:string,before:Row,after:Row)=>{
  const result=await getDb().prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='ZOOM_RESTORE_PROVIDER' AND metadata=?").bind(JSON.stringify(after),key,JSON.stringify(before)).run();
  if(Number(result.meta.changes)!==1)throw new Error("Zoom Restore is already processing. Refresh before retrying; no additional meeting was created.");
};
const identity=(state:Row)=>({providerAccountKey:String(state.providerAccountKey),zoomMeetingId:String(state.meetingId),zoomHostId:String(state.hostId),joinUrl:String(state.joinUrl)});

const providerStep=async<T>(phase:string,operation:()=>Promise<T>):Promise<T>=>{
  try{return await operation();}catch(error){if(error instanceof Error&&Object.isExtensible(error))Object.assign(error,{restorePhase:phase});throw error;}
};

/** Durable compare-and-swap before external POST. Uncertain POSTs only reconcile
 * the operation marker; absence from a provider list never permits another POST. */
export async function createFreshZoomRestoreMeeting(options:RestoreInput){
  const {key,providerAccountKey:account,oldMeetingId,input}=options;
  // Regular recovery must keep its original host, including receipt retries.
  const requireSavedHost=options.requireSavedHost||options.singleRegularRestore;
  if(!isZoomProviderAccountKey(account)||!/^\d+$/.test(oldMeetingId))throw new Error("The original Zoom account or meeting identity is invalid.");
  if(!await options.guard())throw Object.assign(new Error("The exact restore target changed. Refresh before retrying."),{restoreConflict:true});
  const fresh=()=>({phase:"READY",operationId:crypto.randomUUID(),providerAccountKey:account,classId:options.classId,oldMeetingId,input,...(options.restoreTarget?{restoreTarget:options.restoreTarget}:{}),...(options.replacementRecoveryId?{replacementRecoveryId:options.replacementRecoveryId,supersededMeetingId:options.supersededMeetingId}:{})});
  let state=decode(await read(key));
  if(!state){
    const initial=fresh();
    await getDb().prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_RESTORE_PROVIDER',?,?,?) ON CONFLICT(id) DO NOTHING").bind(key,options.actorId,options.entityType,options.entityId,JSON.stringify(initial)).run();
    state=decode(await read(key));
  }
  if(!state)throw new Error("Zoom Restore could not register its operation.");
  if(state.phase==="CANCELLED"||(state.phase==="VERIFIED"&&String(state.meetingId)===oldMeetingId)){
    const next={...fresh(),...(options.singleRegularRestore&&state.meetingId?{supersededMeetingId:String(state.meetingId)}:{})};await save(key,state,next);state=next;
  }
  if(options.restoreTarget&&JSON.stringify(state.restoreTarget)!==JSON.stringify(options.restoreTarget))throw Object.assign(new Error('The saved Class restore target changed. No additional meeting was created.'),{restoreConflict:true});
  if(requireSavedHost&&state.hostId&&state.hostId!==options.oldHostId)throw Object.assign(new Error('The saved Zoom host changed. No additional meeting was created.'),{restoreConflict:true});
  if((options.requireSavedHost&&(state.input as Row)?.topic!==input.topic)||(options.replacementRecoveryId&&state.replacementRecoveryId!==options.replacementRecoveryId)||state.providerAccountKey!==account||state.oldMeetingId!==oldMeetingId||['startTime','duration','timezone','recurrence'].some(field=>JSON.stringify((state!.input as Row)?.[field])!==JSON.stringify((input as unknown as Row)[field])))throw new Error("The Zoom restore identity or schedule changed. No additional meeting was created.");
  const providerAccountKey=account as ZoomProviderAccountKey,token=await providerStep('TOKEN',()=>getZoomAccessToken(providerAccountKey));
  if(state.phase==="READY"){
    const users=(await providerStep('HOSTS',()=>listZoomUsers(providerAccountKey,token))).data.users;
    const host=users.find(user=>user.id===options.oldHostId)??(requireSavedHost?undefined:users.filter(user=>user.id).sort((a,b)=>Number(b.type===2)-Number(a.type===2)||String(a.id).localeCompare(String(b.id)))[0]);
    if(!host?.id)throw Object.assign(new Error("The saved Zoom host is not available in the selected account. Restore remains incomplete."),{restoreCode:"SAVED_HOST_UNAVAILABLE",restorePhase:"HOSTS"});
    if(!await options.guard())throw Object.assign(new Error("The exact restore target changed before meeting creation."),{restoreConflict:true});
    const creating={...state,phase:"CREATING",hostId:host.id};await save(key,state,creating);state=creating;
    try{
      const created=await providerStep('CREATE',()=>createZoomMeeting(providerAccountKey,token,host.id,{...input,agenda:`BrightPath Restore ${String(state!.operationId)}`}));
      if(!Number.isSafeInteger(Number(created.data.id))||Number(created.data.id)<=0||String(created.data.id)===oldMeetingId||String(created.data.id)===state.supersededMeetingId)throw new Error("Zoom did not return a new meeting identity. Verification remains pending.");
      const registered={...state,phase:"CREATED",meetingId:String(created.data.id)};await save(key,state,registered);state=registered;
    }catch(error){
      // An explicit provider rejection proves this POST did not create a meeting.
      // Lost/5xx responses retain CREATING; a subsequent request never re-POSTs.
      if(error instanceof ZoomApiError&&[400,401,403,404,422,429].includes(error.status))await save(key,state,{...state,phase:"READY"}).catch(()=>undefined);
      throw error;
    }
  }
  if(state.phase==="CREATING"){
    const matches=[];
    let pageToken:string|undefined;
    for(let page=0;page<10;page++){
      const response=await providerStep('RECONCILE_LIST',()=>listZoomMeetings(providerAccountKey,token,String(state!.hostId),pageToken));
      matches.push(...response.data.meetings.filter(meeting=>meeting.agenda===`BrightPath Restore ${String(state!.operationId)}`));
      pageToken=response.data.nextPageToken;if(!pageToken)break;
    }
    if(pageToken)throw new Error("Zoom restore verification could not finish scanning the selected host. No additional meeting was created.");
    if(matches.length!==1||String(matches[0].id)===oldMeetingId||String(matches[0].id)===state.supersededMeetingId)throw new Error("Zoom meeting creation is still pending verification. Retry Restore safely; no additional meeting will be created.");
    const registered={...state,phase:"CREATED",meetingId:String(matches[0].id)};await save(key,state,registered);state=registered;
  }
  const meeting=(await providerStep('VERIFY_NEW',()=>getZoomMeeting(providerAccountKey,token,Number(state!.meetingId)))).data;
  const start=Date.parse(input.startTime+(/(?:Z|[+-]\d\d:\d\d)$/.test(input.startTime)?"":"+08:00"));
  if(String(meeting.id)!==String(state.meetingId)||String(meeting.id)===oldMeetingId||String(meeting.id)===state.supersededMeetingId||meeting.host_id!==state.hostId||((options.restoreTarget||options.requireSavedHost)&&meeting.topic!==input.topic)||meeting.agenda!==`BrightPath Restore ${String(state.operationId)}`||meeting.type!==(input.recurrence?8:2)||(!input.recurrence&&Date.parse(String(meeting.start_time))!==start)||Number(meeting.duration)!==input.duration||!zoomMeetingJoinUrl(meeting.join_url)||['deleted','cancelled'].includes(String(meeting.status).toLowerCase()))throw new Error("The new Zoom meeting identity, schedule or link could not be verified. Restore remains incomplete.");
  if(!await options.guard())throw Object.assign(new Error("The target changed during Zoom Restore. The new meeting is recorded for safe reconciliation."),{restoreConflict:true});
  if(state.phase!=="VERIFIED"){
    const verified={...state,phase:"VERIFIED",joinUrl:meeting.join_url,...(options.singleRegularRestore?{startTime:meeting.start_time,duration:Number(meeting.duration),timezone:input.timezone}:{})};await save(key,state,verified);state=verified;
  }
  return {...identity(state),startTime:String(meeting.start_time),duration:Number(meeting.duration),timezone:input.timezone};
}

export async function cancelRestoredZoomProvider(occurrenceId:string,guard?:()=>Promise<boolean>){
  const key=`zoom-restored-provider:${occurrenceId}`,state=decode(await read(key));
  if(!state)return {status:"SKIPPED" as const};
  if(state.phase==="CANCELLED")return {status:"REMOVED" as const};
  if(state.phase!=="VERIFIED")throw new Error("Zoom Restore is still pending verification; cancellation cannot guess its meeting identity.");
  const account=state.providerAccountKey as ZoomProviderAccountKey,token=await getZoomAccessToken(account);
  if(guard&&!await guard())throw new Error("The exact original restored meeting changed before cancellation.");
  try {
    if (zoomAccountRequiresHostIdentity(account)) {
      const meeting = (await getZoomMeeting(account, token, Number(state.meetingId))).data;
      if (!state.hostId || meeting.host_id !== state.hostId || String(meeting.id) !== String(state.meetingId)) throw new Error("zoom_restored_provider_identity_mismatch");
    }
    await deleteZoomMeeting(account,token,Number(state.meetingId));
  }
  catch(error){
    let absent=false;
    try{await getZoomMeeting(account,token,Number(state.meetingId));}
    catch(confirmation){if(confirmation instanceof ZoomApiError&&confirmation.zoomCode===3001)absent=true;else throw error;}
    if(!absent)throw error;
  }
  await save(key,state,{...state,phase:"CANCELLED"});
  return {status:"REMOVED" as const};
}

export async function restoredZoomLessonProjection<T extends Row>(rows:T[]):Promise<T[]>{
  const states=new Map<string,Row>();
  const pointers=new Map<string,Row>();
  // Retain the 64-identity query size and input order, with at most three
  // independent receipt reads at once. Never turn a failed read into a partial
  // meeting projection or an unbounded database request burst.
  for(let offset=0;offset<rows.length;offset+=64*3){
    const reads:Promise<{results:Row[]}>[]=[];
    for(let batch=offset;batch<Math.min(offset+64*3,rows.length);batch+=64){
      const ids=rows.slice(batch,batch+64).map(row=>String(row.occurrence_id??row.id));
      reads.push(getDb().prepare(`SELECT entity_id,metadata FROM audit_logs WHERE action='ZOOM_RESTORE_PROVIDER' AND entity_type='LESSON_INSTANCE' AND entity_id IN (${ids.map(()=>"?").join(",")})`).bind(...ids).all<Row>());
    }
    for(const result of await Promise.all(reads))for(const row of result.results)states.set(String(row.entity_id),JSON.parse(String(row.metadata)) as Row);
    { // Saved occurrence receipts remain authoritative outside the V3 rollout.
      const ids=rows.slice(offset,offset+64*3).map(row=>`zoom-v3-resource:${String(row.occurrence_id??row.id)}`);
      // Keep the existing bounded query size for D1 as well as PostgreSQL.
      for(let index=0;index<ids.length;index+=64){
        const batch=ids.slice(index,index+64);
        const result=await getDb().prepare(`SELECT entity_id,metadata FROM audit_logs WHERE action='ZOOM_LIFECYCLE_V3' AND id IN (${batch.map(()=>'?').join(',')})`).bind(...batch).all<Row>();
        for(const row of result.results)pointers.set(String(row.entity_id),JSON.parse(String(row.metadata)) as Row);
      }
    }
  }
  return rows.map(row=>{
    const state=states.get(String(row.occurrence_id??row.id));
    const pointer=pointers.get(String(row.occurrence_id??row.id));
    // Class Archive/Restore owns its existing creation receipts. A newer receipt
    // must not be shadowed by a stale lesson pointer after that independent flow.
    const resource=pointer?.resource as Row|undefined;
    if(pointer?.softCancelled===true&&row.status==='CANCELLED'){
      const schedule=pointer.schedule as Row,start=Date.parse(String(schedule.startTime))+8*60*60*1000;
      if(!Number.isFinite(start)||!Number.isFinite(Number(schedule.duration))||Number(schedule.duration)<=0)throw new Error('The saved Soft Cancel provider schedule is invalid.');
      return {...row,zoom_soft_cancelled:true,zoom_restore_state:'SOFT_CANCELLED',provider_account_key:resource?.account,zoom_meeting_id:resource?.meetingId,provider_meeting_id:resource?.meetingId,zoom_join_url:resource?.joinUrl,
        zoom_reserved_date:new Date(start).toISOString().slice(0,10),zoom_reserved_start_time:new Date(start).toISOString().slice(11,16),zoom_reserved_end_time:new Date(start+Number(schedule.duration)*60_000).toISOString().slice(11,16)};
    }
    const currentRecurring=resource?.meetingType!==2&&String(row.provider_account_key??'')===String(resource?.account)&&String(row.zoom_meeting_id??row.provider_meeting_id??'')===String(resource?.meetingId);
    if(pointer&&(pointer.cancelled||((resource?.meetingType===2||currentRecurring)&&(!state||(state.phase==='VERIFIED'&&String(state.meetingId)===String(resource?.meetingId)))))){
      const resource=pointer.resource as Row,schedule=pointer.schedule as Row;
      const minutes=(value:unknown)=>Number(String(value).slice(0,2))*60+Number(String(value).slice(3,5));
      const duration=(minutes(row.end_time)-minutes(row.start_time)+1440)%1440;
      const verified=!pointer.cancelled&&Number(schedule.duration)===duration&&zoomMeetingJoinUrl(resource.joinUrl)&&Date.parse(String(schedule.startTime))===Date.parse(`${String(row.lesson_date)}T${String(row.start_time).slice(0,5)}:00+08:00`);
      return {...row,zoom_restore_state:verified?'VERIFIED':'CANCELLED',provider_account_key:resource.account,zoom_host_id:verified?resource.hostId:null,zoom_meeting_id:verified?resource.meetingId:null,provider_meeting_id:verified?resource.meetingId:null,zoom_join_url:verified?resource.joinUrl:null};
    }
    if(!state)return row;
    const input=state.input as Row;
    const duration=(Number(String(row.end_time).slice(0,2))*60+Number(String(row.end_time).slice(3,5))-Number(String(row.start_time).slice(0,2))*60-Number(String(row.start_time).slice(3,5))+1440)%1440||1440;
    const currentSchedule=state.classId===row.class_id&&input.startTime===`${String(row.lesson_date)}T${String(row.start_time).slice(0,5)}:00`&&input.duration===duration;
    const verified=state.phase==="VERIFIED"&&currentSchedule;
    return {...row,zoom_restore_state:state.phase==='VERIFIED'&&!currentSchedule?'SCHEDULE_CHANGED':state.phase,zoom_host_id:verified?state.hostId:null,provider_account_key:state.providerAccountKey,zoom_meeting_id:verified?state.meetingId:null,provider_meeting_id:verified?state.meetingId:null,zoom_join_url:verified?state.joinUrl:null};
  });
}

export async function archiveRestoredZoomClassOccurrences(classId:string,now=Date.now(),includePast=false){
  const rows=await getDb().prepare("SELECT li.id,li.lesson_date,li.start_time FROM lesson_instances li JOIN audit_logs a ON a.entity_id=li.id AND a.action='ZOOM_RESTORE_PROVIDER' AND a.entity_type='LESSON_INSTANCE' WHERE li.class_id=? AND (?=1 OR li.lesson_date>=?) ORDER BY li.id").bind(classId,includePast?1:0,new Date(now).toLocaleDateString('en-CA',{timeZone:'Asia/Kuala_Lumpur'})).all<Row>();
  const failures:Row[]=[];let removed=0,cursor=0;
  const worker=async()=>{while(cursor<rows.results.length){const row=rows.results[cursor++];if(!includePast&&Date.parse(`${String(row.lesson_date)}T${String(row.start_time).slice(0,5)}:00+08:00`)<now)continue;try{const result=await cancelRestoredZoomProvider(String(row.id));if(result.status==='REMOVED')removed++;}catch{failures.push({bookingId:`restored:${String(row.id)}`,providerAccountKey:null,providerMeetingId:null,providerStatus:null,providerCode:null});}}};
  await Promise.all(Array.from({length:Math.min(2,rows.results.length)},worker));
  return {status:failures.length?'FAILED' as const:removed?'CLEANED' as const:'SKIPPED' as const,removed,failed:failures.length,failures};
}

export async function restoreArchivedZoomClassOverrides(classId:string,actorId:string){
  const db=getDb();
  const rows=await db.prepare("SELECT li.*,c.name AS class_name,a.metadata AS restore_metadata FROM lesson_instances li JOIN classes c ON c.id=li.class_id JOIN audit_logs a ON a.entity_id=li.id AND a.entity_type='LESSON_INSTANCE' AND a.action='ZOOM_RESTORE_PROVIDER' WHERE li.class_id=? AND li.status='ACTIVE' AND li.type IN ('REGULAR','REPLACEMENT') ORDER BY li.id").bind(classId).all<Row>();
  const failures:Row[]=[];
  for(const row of rows.results){
    if(Date.parse(`${String(row.lesson_date)}T${String(row.start_time).slice(0,5)}:00+08:00`)<Date.now())continue;
    const state=JSON.parse(String(row.restore_metadata)) as Row;
    try{
      const minutes=(value:unknown)=>Number(String(value).slice(0,2))*60+Number(String(value).slice(3,5));
      const input:CreateZoomMeetingInput={topic:`${String(row.class_name)} · ${row.type==='REPLACEMENT'?'Replacement':'Regular Lesson'}`,startTime:`${String(row.lesson_date)}T${String(row.start_time).slice(0,5)}:00`,duration:(minutes(row.end_time)-minutes(row.start_time)+1440)%1440||1440,timezone:'Asia/Kuala_Lumpur'};
      await createFreshZoomRestoreMeeting({key:`zoom-restored-provider:${String(row.id)}`,requireSavedHost:true,entityId:String(row.id),entityType:'LESSON_INSTANCE',classId,actorId,providerAccountKey:String(state.providerAccountKey),oldMeetingId:String(state.phase==='CANCELLED'?state.meetingId:state.oldMeetingId),oldHostId:String(state.hostId),input,
        guard:async()=>Boolean(await db.prepare("SELECT 1 FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.id=? AND li.class_id=? AND li.status='ACTIVE' AND c.status IN ('ACTIVE','ARCHIVED','REMOVED') AND c.name=? AND li.lesson_date=? AND li.start_time=? AND li.end_time=? AND li.type=? AND COALESCE(li.teacher_id,'')=? AND COALESCE(li.class_slot_id,'')=? AND COALESCE(li.replaces_lesson_id,'')=? AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id AND s.status IN ('OPEN','CLOSED'))").bind(row.id,classId,row.class_name,row.lesson_date,row.start_time,row.end_time,row.type,row.teacher_id??'',row.class_slot_id??'',row.replaces_lesson_id??'').first())});
    }catch{failures.push({providerAccountKey:state.providerAccountKey,reason:'RESTORE_CREATION_FAILED'});}
  }
  return {status:failures.length?'FAILED' as const:'MATCHED' as const,failures};
}
