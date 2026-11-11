import {readFile} from 'node:fs/promises';
import {removalFixture} from './teacher-removal-runtime.mjs';
import {compile} from './route-runtime.mjs';
import {observeDatabase,withDatabaseUpdates} from '../../lib/database-update-context.ts';
import {updateScopes,sharedStudentChanges} from '../../lib/teacher-update-scopes.mjs';
import {sha256,randomToken,hashPassword} from '../../lib/password-security.mjs';
import {normalizePlatform} from '../../lib/platform.mjs';
import {deterministicRegularLessonId,futureRegularDates,currentMalaysiaDate} from '../../lib/regular-lesson-dates.mjs';
import {malaysiaLessonTiming,malaysiaLessonWindow,addIsoDays as addDays} from '../../lib/lesson-time.ts';
import {lessonCalendarState,classCalendarStatus} from '../../lib/lesson-calendar-state.mjs';
import {attendanceSessionForOccurrence} from '../../lib/attendance-occurrence.mjs';
import {lessonCalendarSyncRequested} from '../../lib/lesson-calendar-preference.mjs';
import {weekdayFromCalendarDate} from '../../lib/calendar-date.mjs';
import {ZOOM_PROVIDER_ACCOUNTS} from '../../lib/zoom-provider-accounts.mjs';
import { LEGACY_PORTAL_DEPS } from './legacy-portal-context.mjs';
const read=name=>readFile(new URL(`../../${name}`,import.meta.url),'utf8');
export const strip=source=>source.replace(/^import .*;\n/gm,'').replace(/^export \{[^\n]*\} from [^\n]*\n/gm,'').replace(/^export /gm,'');
const route=await read('app/api/app/route.ts');
const publication=compile(strip(await read('lib/teacher-update-publication.ts')),{updateScopes,sharedStudentChanges},'return {captureUpdateRecipients,publishCommittedUpdate};');
const projection=compile(strip(await read('lib/shared-session-projection.ts')),{},'return sharedSessionProjection;');
const actors=[['qa-junwei','junwei','CHONG JUN WEI','TEACHER'],['qa-ngck','ngck','NG CHUN KIAT','TEACHER'],['qa-outsider','qa-outsider','QA Outsider','TEACHER'],['qa-admin','qa-admin','QA Admin','MAIN_ADMIN']];
export async function crossAccountFixture(t,postgres=false){
 const h=await removalFixture(t,postgres),tasks=[],notices=[],commits=[];
 const normalizeRow=row=>row&&Object.fromEntries(Object.entries(row).map(([key,value])=>[key,['start_date','lesson_date','original_occurrence_date'].includes(key)&&typeof value==='string'?value.slice(0,10):value]));
 const normalizeResult=result=>({...result,results:result.results?.map(normalizeRow)});
 const db={prepare(sql){const raw=h.db.prepare(sql);return{sql,bind(...values){raw.bind(...values);return this;},first:async()=>normalizeRow(await raw.first()),all:async()=>normalizeResult(await raw.all()),run:async()=>normalizeResult(await raw.run())};},batch:async statements=>(await h.db.batch(statements)).map(normalizeResult)};
 const getDb=()=>observeDatabase(db);
 const auth=compile(strip(await read('lib/server-auth.ts')),{env:{},getDatabase:getDb,hashPassword,randomToken,sha256,...LEGACY_PORTAL_DEPS},'return {getUser,requireUser,normalizeStudentName};');
 const cookies={};
 for(const [id,username,name,role] of actors){
  if(role==='TEACHER')await h.exec("INSERT INTO teachers(id,english_name,email,status)VALUES(?,?,?,'ACTIVE')",[id,name,`${id}@example.test`]);
  await h.exec("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,teacher_id,status)VALUES(?,?,?,?,?,?,?,'ACTIVE')",[id,username,username.toUpperCase(),crypto.randomUUID(),crypto.randomUUID(),role,role==='TEACHER'?id:null]);
  const token=crypto.randomUUID();cookies[username]=`brightpath_session=${token}`;
  await h.exec('INSERT INTO auth_sessions(id,account_id,token_hash,session_version,expires_at)VALUES(?,?,?,1,?)',[crypto.randomUUID(),id,await sha256(token),new Date(Date.now()+86400000).toISOString()]);
 }
 const today=currentMalaysiaDate(),day=new Date(`${today}T00:00:00Z`).getUTCDay();
 for(const [id,mode] of [['qa-fixed','FIXED'],['qa-team','TEAM']]){
  await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,platform_other_name,calendar_sync_enabled)VALUES(?,?,?,'qa-junwei',?,?,'00:00','23:59','OTHER','QA Room',0)",[id,`QA ${mode} shared`,`${mode} subject`,day,today]);
  await h.exec("INSERT INTO class_teachers(class_id,teacher_id)VALUES(?,'qa-junwei'),(?,'qa-ngck')",[id,id]);
  await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type,platform_other_name)VALUES(?,?,?,?,'00:00','23:59',?,'OTHER','QA Room')",[`${id}-slot`,id,day,today,mode]);
  if(mode==='FIXED')await h.exec("INSERT INTO class_slot_teachers(slot_id,teacher_id)VALUES(?,'qa-junwei')",[`${id}-slot`]);
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES(?,?,?,?,'REGULAR','ACTIVE',?,'00:00','23:59',0)",[`${id}-occ`,id,`${id}-slot`,mode==='FIXED'?'qa-junwei':null,today]);
 }
 for(let n=1;n<=3;n++){
  await h.exec("INSERT INTO students(id,english_full_name,normalized_english_name,school,level,status)VALUES(?,?,?,'QA School','F4','ACTIVE')",[`qa-student-${n}`,`QA Student ${n}`,`QA STUDENT ${n}`]);
  if(n<3)for(const classId of ['qa-fixed','qa-team'])await h.exec("INSERT INTO enrolments(id,class_id,student_id,status)VALUES(?,?,?,'ACTIVE')",[`${classId}-enrol-${n}`,classId,`qa-student-${n}`]);
 }
 let providerGate=null,providerCalls=0;
 const deps={getDb,...auth,env:{BRIGHTPATH_DATABASE:postgres?'postgres':'d1'},randomToken,sha256,normalizePlatform,addDays,malaysiaLessonTiming,malaysiaLessonWindow,lessonCalendarState,classCalendarStatus,attendanceSessionForOccurrence,lessonCalendarSyncRequested,ZOOM_PROVIDER_ACCOUNTS,deterministicRegularLessonId,futureRegularDates,
  weekdayFromCalendarDate,sharedSessionProjection:projection,waitUntil:p=>tasks.push(p),syncLessonToGoogle:async()=>{providerCalls++;if(providerGate)await providerGate;return{status:'SKIPPED'};},
  removeZoomClassOccurrence:async()=>({status:'SKIPPED'}),deleteOwnedFutureGoogleEvent:async()=>({status:'SKIPPED'}),restoreZoomClassOccurrence:async()=>({status:'SKIPPED'}),removeZoomBookingMeeting:async()=>({status:'SKIPPED'}),safeReconcileZoomClassMeeting:async()=>({status:'SKIPPED'}),reconcileZoomClassSlots:async()=>({status:'SKIPPED'})};
 Object.assign(deps,compile(strip(await read('lib/regular-lesson-materialization.ts')),deps,'return {materializeFutureRegularLessons,syncRegularLessons,maintainRegularLessonWindow};'));
 const api=compile(strip(route),deps,'return {POST,GET};');
 const qr=compile(strip(await read('app/api/qr/route.ts')),{getDb,sha256,malaysiaLessonTiming,normalizeStudentName:auth.normalizeStudentName},'return {POST,GET};');
 let publish=async(account,scopes,committedAt,mutationId)=>{notices.push({account,scopes,committedAt,...(mutationId?{mutationId}:{})});};
 const env={TEACHER_UPDATES:{getByName:account=>({notify:(...args)=>publish(account,...args)})}};
 const request=(actor,path,body)=>new Request(`http://qa.local${path}`,{method:body?'POST':'GET',headers:{cookie:cookies[actor]??'',...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const callRequest=async req=>{
  const path=new URL(req.url).pathname;
  if(path==='/api/qr')return req.method==='POST'?qr.POST(req):qr.GET(req);
  if(req.method==='GET')return api.GET(req);
  const body=await req.clone().json(),user=await auth.getUser(req);
  const capture=user?await publication.captureUpdateRecipients(db,path,body,postgres,user.id):null;
  return withDatabaseUpdates(time=>{commits.push({action:body.action,time});tasks.push(publication.publishCommittedUpdate(db,env,capture,body,{ok:true},time,req.headers.get('x-brightpath-mutation-id')??undefined));},()=>api.POST(req));
 };
 const call=async(actor,body)=>{const response=await callRequest(request(actor,'/api/app',body));return{status:response.status,body:await response.json()};};
 const get=async actor=>{const response=await callRequest(request(actor,`/api/app?weekStart=${today}`));return{status:response.status,body:await response.json()};};
 return {...h,db,cookies,today,deps,api,auth,notices,commits,call,get,callRequest,request,publication,env,drain:async()=>{while(tasks.length)await Promise.all(tasks.splice(0));},publisher:fn=>{publish=fn;},providerGate:p=>{providerGate=p;},providerCalls:()=>providerCalls};
}
