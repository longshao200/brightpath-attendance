import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { compile } from './route-runtime.mjs';
import { sha256, randomToken } from '../../lib/password-security.mjs';
import { lessonCalendarState, classCalendarStatus } from '../../lib/lesson-calendar-state.mjs';
import { addIsoDays as addDays, malaysiaLessonTiming, malaysiaLessonWindow } from '../../lib/lesson-time.ts';
import { attendanceSessionForOccurrence } from '../../lib/attendance-occurrence.mjs';
import { deterministicRegularLessonId } from '../../lib/regular-lesson-dates.mjs';
import { ZOOM_PROVIDER_ACCOUNTS } from '../../lib/zoom-provider-accounts.mjs';
import { LEGACY_PORTAL_DEPS } from './legacy-portal-context.mjs';
const read = name => readFile(new URL(`../../${name}`, import.meta.url), 'utf8');
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const loginSource = await read('app/api/auth/login/route.ts');
const accessSource = await read('lib/teacher-access-email.ts');
const route = await read('app/api/app/route.ts'), service = await read('lib/teacher-permanent-removal.ts');
const adapter = await read('lib/postgres-d1-adapter.ts');
const translate = compile(adapter.slice(adapter.indexOf('function replaceQuestionParameters'),adapter.indexOf('export function normalizePostgresRow')).replace(/^export /gm,''),{},'return translateSqlForPostgres;');

export async function removalFixture(t, postgres=false) {
  const sqlDb = postgres ? new PGlite() : new DatabaseSync(':memory:');
  t.after(async()=>postgres?sqlDb.close():sqlDb.close());
  if(postgres)await sqlDb.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  else sqlDb.exec('PRAGMA foreign_keys=ON');
  const dir=postgres?'drizzle-postgres':'drizzle';
  for(const name of (await readdir(new URL(`../../${dir}/`,import.meta.url))).filter(x=>x.endsWith('.sql')).sort()) {
    const sql=await read(`${dir}/${name}`);if(postgres)await sqlDb.exec(sql);else sqlDb.exec(sql);
  }
  if(postgres)await sqlDb.exec('SET search_path TO brightpath,public');
  else sqlDb.exec(`ALTER TABLE teachers ADD COLUMN last_login_at TEXT;
    ALTER TABLE classes ADD COLUMN calendar_sync_enabled INTEGER DEFAULT 1;
    ALTER TABLE classes ADD COLUMN platform_type TEXT DEFAULT 'OTHER';
    ALTER TABLE classes ADD COLUMN platform_other_name TEXT;
    ALTER TABLE lesson_instances ADD COLUMN calendar_sync_enabled INTEGER DEFAULT 1;
    CREATE TABLE recovery_snapshots(id TEXT PRIMARY KEY,entity_type TEXT,entity_id TEXT,snapshot_version INTEGER,snapshot_json TEXT,restore_status TEXT,deleted_by_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,restored_by_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL)`);
  const normalize = row => Object.fromEntries(Object.entries(row).map(([key,value])=>[key,value instanceof Date?value.toISOString():value]));
  const exec=async(sql,values=[])=>{
    if(postgres){const r=await sqlDb.query(translate(sql),values);return{results:r.rows.map(normalize),meta:{changes:r.affectedRows??r.rows.length}};}
    const q=sqlDb.prepare(sql);return q.columns().length?{results:q.all(...values),meta:{changes:0}}:{results:[],meta:{changes:Number(q.run(...values).changes)}};
  };
  let queue=Promise.resolve(),beforeMutation=null,failAt=null;
  const queries=[];
  const db={prepare(sql){let values=[];return{sql,bind(...v){values=v;return this;},first:async()=> (await exec(sql,values)).results[0]??null,all:()=>exec(sql,values),run:()=>exec(sql,values)};},
    batch(statements){const job=queue.then(async()=>{
      const mutation=statements.some(s=>s.sql.includes('INSERT INTO teacher_permanent_removals'));
      if(mutation&&beforeMutation){const fn=beforeMutation;beforeMutation=null;await fn();}
      await exec('BEGIN');try{const result=[];for(const s of statements){queries.push(s.sql);if(mutation&&failAt&&s.sql.includes(failAt))throw new Error(`QA transaction failure at ${failAt}`);result.push(await s.run());}await exec('COMMIT');return result;}catch(error){await exec('ROLLBACK');throw error;}
    });queue=job.catch(()=>{});return job;}};
  const now=new Date('2026-10-12T04:00:00Z');let actor={id:'admin-account',role:'MAIN_ADMIN',teacherId:null};
  const access=compile(strip(accessSource),{sha256,randomToken},'return {restoreTeacherAccess,TeacherEmailError};');
  const svc=compile(strip(service),{sha256},'return {previewTeacherRemoval,permanentlyRemoveTeacher,TeacherRemovalError};');
  const deps={...access,...svc,previewTeacherRemoval:(db,id,pg)=>svc.previewTeacherRemoval(db,id,pg,now),permanentlyRemoveTeacher:(db,id,confirmed,token,pg)=>svc.permanentlyRemoveTeacher(db,id,confirmed,token,pg,now),
    getDb:()=>db,requireUser:async()=>actor,env:{BRIGHTPATH_DATABASE:postgres?'postgres':'d1'},sha256,randomToken,
    sendTeacherAccessEmail:async()=>({ok:true,emailAccepted:true,activationEmailSent:true}),addDays,lessonCalendarState,classCalendarStatus,malaysiaLessonTiming,malaysiaLessonWindow,attendanceSessionForOccurrence,deterministicRegularLessonId,ZOOM_PROVIDER_ACCOUNTS};
  const api=compile(strip(route),deps,'return {POST,GET};');
  const login=compile(strip(loginSource),{...LEGACY_PORTAL_DEPS,getDb:()=>db,ensureInitialAdmin:async()=>{},normalizeUsername:v=>v.toUpperCase(),verifyPassword:async()=>true,createSession:async()=>{throw new Error('Old login must never create a session');}},'return POST;');
  const call=async(body)=>{const response=await api.POST(new Request('https://fake.test/api/app',{method:'POST',body:JSON.stringify(body)}));return{status:response.status,body:await response.json()};};
  const get=async()=>{const r=await api.GET(new Request('https://fake.test/api/app?weekStart=2026-10-12'));return{status:r.status,body:await r.json()};};
  return {db,sqlDb,exec,queries,call,get,postgres,login:async()=>{const r=await login(new Request('https://fake.test/api/auth/login',{method:'POST',body:JSON.stringify({username:'alice-account',password:'qa-password'})}));return{status:r.status,body:await r.json()};},actor:value=>{actor=value;},beforeMutation:fn=>{beforeMutation=fn;},failAt:value=>{failAt=value;},
    preview:async()=>{const r=await call({action:'preview_permanent_delete_teacher',teacherId:'alice'});return r;},
    remove:token=>call({action:'permanent_delete_teacher',teacherId:'alice',confirmed:true,previewToken:token})};
}

export async function seedRemovalFixture(h) {
  await h.exec("INSERT INTO teachers(id,english_name,email,status) VALUES('alice','QA Alice','alice@example.test','DISABLED'),('bob','QA Bob','bob@example.test','ACTIVE')");
  for(const [id,role,teacher,status] of [['admin-account','MAIN_ADMIN',null,'ACTIVE'],['alice-account','TEACHER','alice','DISABLED'],['bob-account','TEACHER','bob','ACTIVE']])
    await h.exec('INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status,teacher_id)VALUES(?,?,?,?,?,?,?,?)',[id,id,id.toUpperCase(),'qa-hash','qa-salt',role,status,teacher]);
  await h.exec("INSERT INTO classes(id,name,subject,teacher_id,previous_teacher_id,weekly_day,start_date,start_time,end_time,location)VALUES('shared','QA Shared','Math','bob','alice',1,'2026-10-12','10:00','11:00','Room')");
  await h.exec("INSERT INTO class_teachers(class_id,teacher_id)VALUES('shared','alice'),('shared','bob')");
  await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type)VALUES('shared-slot','shared',1,'2026-10-12','10:00','11:00','TEAM','OTHER')");
  await h.exec("INSERT INTO class_slot_teachers(slot_id,teacher_id)VALUES('shared-slot','alice'),('shared-slot','bob')");
  await h.exec("INSERT INTO students(id,english_full_name,normalized_english_name,created_by_account_id)VALUES('student','QA Student','QA STUDENT','alice-account')");
  await h.exec("INSERT INTO enrolments(id,class_id,student_id)VALUES('enrol','shared','student')");
  for(const [id,teacher] of [['alice-lesson','alice'],['bob-lesson','bob']]){
    await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES(?,'shared','shared-slot',?,'REGULAR','COMPLETED','2026-10-01','10:00','11:00')",[id,teacher]);
    await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at)VALUES(?,?,'shared',?,?,?,'CLOSED',?,'2026-10-01T04:00:00Z')",[`${teacher}-session`,id,teacher,`${teacher}-hash`,`${teacher}-code`,`${teacher} original note`]);
    await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES(?,?,'student','shared','QA Student','PRESENT','QR')",[`${teacher}-record`,`${teacher}-session`]);
  }
  await h.exec("INSERT INTO activation_tokens(id,teacher_id,token_hash,expires_at)VALUES('activation','alice','qa-token','2026-10-20T00:00:00Z')");
  await h.exec("INSERT INTO auth_sessions(id,account_id,token_hash,session_version,expires_at)VALUES('old-login','alice-account','qa-auth',1,'2026-10-20T00:00:00Z')");
  await h.exec("INSERT INTO teacher_calendar_connections(id,teacher_id,provider,access_token)VALUES('personal-setting','alice','GOOGLE','fake-token')");
  await h.exec("INSERT INTO google_calendar_oauth_states(id,state_hash,account_id,teacher_id,session_token_hash,expires_at)VALUES('oauth','qa-oauth','alice-account','alice','qa-session-hash','2026-10-20T00:00:00Z')");
  await h.exec("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)VALUES('alice-audit','alice-account','CORRECTION','ATTENDANCE_RECORD','alice-record',?),('shared-audit','alice-account','ATTENDANCE_MANUAL_CORRECTION','ATTENDANCE_RECORD','bob-record',?)",[JSON.stringify({operatorTeacherId:'alice'}),JSON.stringify({operatorTeacherId:'alice',studentId:'student',status:'PRESENT'})]);
  if(h.postgres){await h.exec("INSERT INTO password_reset_tokens(id,account_id,token_hash,expires_at)VALUES('reset','alice-account','qa-reset','2026-10-20T00:00:00Z')");await h.exec("INSERT INTO email_deliveries(id,occurrence_key,reminder_type,recipient_email,status,scheduled_for)VALUES('email','instance:alice-lesson','CLASS_5_MIN','alice@example.test','SENT','2026-10-01T02:00:00Z')");}
}
