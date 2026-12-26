import { lessonCalendarState } from '../../lib/lesson-calendar-state.mjs';
import { DatabaseSync } from 'node:sqlite';
import { readFile, readdir } from 'node:fs/promises';
import { compile } from './route-runtime.mjs';
import { weekdayFromCalendarDate } from '../../lib/calendar-date.mjs';
import { deterministicRegularLessonId, futureRegularDates } from '../../lib/regular-lesson-dates.mjs';
import { buildGoogleLessonEvent, googleEventIdForLesson, isGoogleSyncableLesson } from '../../lib/google-calendar-event.mjs';
import { reconcileGoogleEvent } from '../../lib/google-calendar-reconcile.mjs';
import { GoogleRequestError } from '../../lib/google-calendar-http.mjs';
import { malaysiaLessonTiming, malaysiaLessonWindow } from '../../lib/lesson-time.ts';
import { normalizePlatform } from '../../lib/platform.mjs';
import { randomToken, sha256 } from '../../lib/password-security.mjs';
export const routeSource = await readFile(new URL('../../app/api/app/route.ts', import.meta.url),'utf8');
const syncSource = await readFile(new URL('../../lib/google-calendar-sync.ts', import.meta.url),'utf8');
const materializerSource = await readFile(new URL('../../lib/regular-lesson-materialization.ts', import.meta.url),'utf8');
const migrationRoot = new URL('../../drizzle/', import.meta.url);
const schema = await Promise.all((await readdir(migrationRoot)).filter(n=>n.endsWith('.sql')).sort().map(n=>readFile(new URL(n,migrationRoot),'utf8')));
const strip = source=>source.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');

export function calendarHarness(t, {connected=true,source=routeSource,providerDelayMs=0,providerJsonTransform=value=>value}={}) {
  const sqlite = new DatabaseSync(':memory:'); t?.after(()=>sqlite.close());
  sqlite.exec('PRAGMA foreign_keys=ON'); for(const sql of schema) sqlite.exec(sql);
  // These staging columns are declared by the Postgres scheduling-preferences
  // migration; the older D1 migration set predates them. Use their real defaults.
  sqlite.exec("ALTER TABLE classes ADD COLUMN platform_type TEXT DEFAULT 'OTHER'; ALTER TABLE classes ADD COLUMN platform_other_name TEXT; ALTER TABLE classes ADD COLUMN calendar_sync_enabled INTEGER NOT NULL DEFAULT 1; ALTER TABLE lesson_instances ADD COLUMN calendar_sync_enabled INTEGER NOT NULL DEFAULT 1;");
  sqlite.exec(`CREATE TABLE recovery_snapshots(entity_type TEXT,entity_id TEXT,restore_status TEXT,snapshot_version INTEGER);
    INSERT INTO teachers(id,english_name,email,status) VALUES ('alice','Alice','alice@example.test','ACTIVE'),('outsider','Outsider','outsider@example.test','ACTIVE');
    INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,calendar_sync_enabled)
      VALUES('class','Calendar QA','Math','alice',0,'2026-10-11','10:00','11:00','OTHER',1);
    INSERT INTO class_teachers(class_id,teacher_id) VALUES('class','alice');
    INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,platform_type,assignment_mode)
      VALUES('slot','class',0,'2026-10-11','10:00','11:00','OTHER','FIXED'),('sibling-slot','class',0,'2026-10-11','12:00','13:00','OTHER','FIXED');
    INSERT INTO class_slot_teachers(slot_id,teacher_id) VALUES('slot','alice'),('sibling-slot','alice');
    INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)
      VALUES('source','class','slot','alice','REGULAR','REPLACED','2026-10-11','10:00','11:00'),('sibling','class','sibling-slot','alice','REGULAR','ACTIVE','2026-10-11','12:00','13:00');
    INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id,original_occurrence_date)
      VALUES('replacement','class','slot','alice','REPLACEMENT','ACTIVE','2026-10-12','10:00','11:00','source','2026-10-11');`);
  sqlite.exec("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,teacher_id) VALUES('admin','fake-admin','fake-admin','fake','fake','MAIN_ADMIN',NULL),('alice','fake-alice','fake-alice','fake','fake','TEACHER','alice')");
  const connect=()=>sqlite.exec("INSERT OR IGNORE INTO teacher_calendar_connections(id,teacher_id,access_token,token_expires_at,calendar_sync_default_enabled) VALUES('connection','alice','fake-test-token','2099-01-01T00:00:00Z',1)");
  if(connected)connect();
  const db={prepare(sql){let values=[];const run=()=>{const q=sqlite.prepare(sql);return q.columns().length?{results:q.all(...values),meta:{changes:0}}:{results:[],meta:{changes:Number(q.run(...values).changes)}};};return{bind(...v){values=v.map(x=>x===undefined?null:x);return this;},async first(){return run().results[0]??null;},async all(){return run();},async run(){return run();}};},async batch(statements){sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
  const events=new Map(),requests=[],tasks=[]; let failure=null; let failedTeacher=null; let actor={id:'admin',role:'MAIN_ADMIN',actorRole:'MAIN_ADMIN'};
  const provider=async(url,init)=>{
    if (providerDelayMs) await new Promise(resolve=>setTimeout(resolve,providerDelayMs));
    const method=init.method;const eventId=decodeURIComponent(url.split('/events/')[1]??'');const input=init.body?JSON.parse(init.body):null;
    requests.push({method,eventId,lessonId:input?.extendedProperties?.private?.brightpath_lesson_instance_id,teacherId:input?.extendedProperties?.private?.brightpath_teacher_id,calendarId:decodeURIComponent(url.split("/calendars/")[1]?.split("/events")[0]??"")});
    if(failure && (!failedTeacher || input?.extendedProperties?.private?.brightpath_teacher_id === failedTeacher || events.get(eventId)?.extendedProperties?.private?.brightpath_teacher_id === failedTeacher))throw new GoogleRequestError(failure.status,failure.reason);
    if(method==='DELETE'){if(!events.has(eventId))throw new GoogleRequestError(404);events.set(eventId,{...events.get(eventId),status:'cancelled'});return{};}
    if(method==='POST'){if(events.has(input.id))throw new GoogleRequestError(409);events.set(input.id,{...input,status:'confirmed'});return{id:input.id,status:'confirmed'};}
    if(method==='PATCH'){if(!events.has(eventId))throw new GoogleRequestError(404);if(events.get(eventId).status==='cancelled')return{id:eventId,status:'cancelled'};events.set(eventId,{...input,id:eventId,status:'confirmed'});return{id:eventId,status:'confirmed'};}
    throw new Error(`Unexpected fake method ${method}`);
  };
  const deps={lessonCalendarState,randomToken,sha256,malaysiaLessonWindow,malaysiaLessonTiming:(date,start,end)=>malaysiaLessonTiming(date,start,end,Date.parse("2026-10-09T08:00:00+08:00")),getDb:()=>db,requireUser:async()=>actor,env:{},weekdayFromCalendarDate,normalizePlatform,deterministicRegularLessonId,futureRegularDates,
    buildGoogleLessonEvent,googleEventIdForLesson,isGoogleSyncableLesson,reconcileGoogleEvent,GoogleRequestError,safeGoogleJson:async(...args)=>providerJsonTransform(await provider(...args)),
    googleConfig:()=>{throw new Error('No real OAuth is allowed');},
    fetch:async(url,init)=>{try{await provider(url,init);return new Response(null,{status:204});}catch(error){return Response.json({error:{errors:[{reason:error.reason}]}},{status:error.status});}},
    waitUntil:task=>tasks.push(task),
    removeFutureZoomClassBookings:async()=>({status:'SKIPPED',removed:0,failed:0,failures:[]}),
    resetZoomToWeeklySchedule:async()=>({ok:true}),resumeZoomAfterReset:async()=>({ok:true}),removeZoomClassMeeting:async()=>({status:'SKIPPED'}),safeReconcileZoomClassMeeting:async()=>({status:'SKIPPED'}),reconcileZoomClassSlots:async()=>({status:'SKIPPED'}),removeZoomClassOccurrence:async()=>({status:'SKIPPED'}),removeZoomBookingMeeting:async()=>{throw new Error('Unexpected Zoom booking');}};
  const sync=compile(strip(syncSource),deps,'return {syncLessonToGoogle,deleteOwnedFutureGoogleEvent};');Object.assign(deps,sync);
  Object.assign(deps,compile(strip(materializerSource),deps,'return {materializeFutureRegularLessons,syncRegularLessons,maintainRegularLessonWindow};'));
  // Freeze only the route's clock; exercise its actual validation, lifecycle SQL,
  // Calendar sync, provider reconciliation, and materializer with real migrations.
  const frozen=strip(source).replace(/function malaysiaNow\(\) \{[\s\S]*?\n\}/,'function malaysiaNow(){return {date:"2026-10-09",time:"08:00"};}');
  const post=compile(frozen,deps,'return POST;');
  const call=async body=>{const response=await post(new Request('https://example.test/api/app',{method:'POST',body:JSON.stringify(body)}));return{status:response.status,body:await response.json()};};
  const drain=async()=>{while(tasks.length)await Promise.all(tasks.splice(0));};
  return{maintenance:deps.maintainRegularLessonWindow,materialize:deps.materializeFutureRegularLessons,sqlite,db,events,requests,connect,call,drain,sync,fail:(status=500,reason=null)=>{failure={status,reason};},failTeacher:(teacherId,status=500)=>{failedTeacher=teacherId;failure={status,reason:null};},recover:()=>{failure=null;failedTeacher=null;},actor:user=>{actor=user;},live:()=>[...events.values()].filter(e=>e.status!=='cancelled'),row:id=>sqlite.prepare('SELECT * FROM lesson_instances WHERE id=?').get(id),link:id=>sqlite.prepare('SELECT * FROM lesson_calendar_links WHERE lesson_instance_id=?').get(id)};
}
