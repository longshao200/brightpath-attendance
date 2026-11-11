import {readFile,readdir} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {PGlite} from '@electric-sql/pglite';
import ts from 'typescript';
import {randomToken,sha256} from '../../lib/password-security.mjs';
import * as lessonPlatform from '../../lib/lesson-platform.mjs';
import { PORTAL_URL_HELPERS } from './route-runtime.mjs';
export const read=path=>readFile(new URL(`../../${path}`,import.meta.url),'utf8');
export const strip=source=>source.replace(/^import .*;\r?\n/gm,'').replace(/^export \{.*from.*\r?\n/gm,'').replace(/^export /gm,'');
export function compile(source,deps={},result=''){for(const [name,value] of Object.entries(lessonPlatform))if(!(name in deps)&&source.includes(name))deps={...deps,[name]:value};for(const [name,value] of Object.entries(PORTAL_URL_HELPERS))if(!(name in deps)&&source.includes(name))deps={...deps,[name]:value};if(!('env' in deps)&&/portalBaseUrl\(|emailLinkBase\(/.test(source))deps={...deps,env:{}};const js=ts.transpileModule(strip(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText;return new Function(...Object.keys(deps),js+'\n'+result)(...Object.values(deps));}
const time=compile(await read('lib/lesson-time.ts'),{},'return {malaysiaLessonWindow,malaysiaLessonTiming};');
const adapter=await read('lib/postgres-d1-adapter.ts');
const helpers=compile(adapter.slice(adapter.indexOf('function replaceQuestionParameters'),adapter.indexOf('function asDatabaseResult')),{},'return {translateSqlForPostgres,normalizePostgresRow};');
export async function qrHarness(t,{pg=false,seed=true,legacy=false,legacyRecords=false,beforeEffectiveMigration}={}){
 const sqlite=pg?null:new DatabaseSync(':memory:');const postgres=pg?new PGlite():null;t.after(async()=>pg?postgres.close():sqlite.close());
 if(pg)await postgres.exec('CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;');else sqlite.exec('PRAGMA foreign_keys=ON');
 const folder=pg?'drizzle-postgres':'drizzle';const files=(await readdir(new URL(`../../${folder}/`,import.meta.url))).filter(name=>name.endsWith('.sql')).sort();
 const index=files.findIndex(name=>name.includes('lesson_qr_credentials'));const migration=files[index];const later=files.splice(index+1);files.splice(index);
 for(const file of files){const sql=await read(`${folder}/${file}`);if(pg)await postgres.exec(sql);else sqlite.exec(sql);}
 if(pg)await postgres.exec('SET search_path TO brightpath,public');
 let clock=new Date('2026-10-19T10:00:00Z');
 class FixtureDate extends Date{constructor(...args){super(...(args.length?args:[clock.getTime()]));}static now(){return clock.getTime();}}
 let failAt=-1;let queue=Promise.resolve();
 async function exec(sql,values=[]){
  // Override only the explicit QR wall clock, never business predicates.
  sql=sql.replace(/\/\* qr-lock \*\//g,pg?"FOR SHARE":"");
  sql=sql.replace(/strftime\('%Y-%m-%dT%H:%M:%fZ','now'\) \/\* qr-clock \*\//g,pg?`CAST('${clock.toISOString()}' AS timestamptz)`:`'${clock.toISOString()}'`);
  sql=sql.replace(/\/\* attendance-lock \*\//g,pg?"FOR UPDATE":"");
  if(pg){const result=await postgres.query(helpers.translateSqlForPostgres(sql),values);return {results:result.rows.map(helpers.normalizePostgresRow),meta:{changes:result.affectedRows??result.rows.length}};}
  const statement=sqlite.prepare(sql);return statement.columns().length?{results:statement.all(...values),meta:{changes:0}}:{results:[],meta:{changes:Number(statement.run(...values).changes)}};
 }
 const db={prepare(sql){let values=[];return{bind(...args){values=args.map(v=>v??null);return this;},first:async()=>(await exec(sql,values)).results[0]??null,all:()=>exec(sql,values),run:()=>exec(sql,values)};},batch(statements){const job=queue.then(async()=>{await exec('BEGIN');try{const results=[];for(let i=0;i<statements.length;i++){if(i===failAt)throw new Error('isolated transaction failure');results.push(await statements[i].run());}await exec('COMMIT');return results;}catch(error){console.error('fixture transaction failure:',error.message);await exec('ROLLBACK');throw error;}});queue=job.catch(()=>{});return job;}};
 let actor={id:'teacher-a-account',role:'TEACHER',actorRole:'TEACHER',teacherId:'alice'};
 if(seed){
  await exec("INSERT INTO teachers(id,english_name,email,status)VALUES('alice','Alice','alice@example.test','ACTIVE'),('bob','Bob','bob@example.test','ACTIVE'),('sub','Sub','sub@example.test','ACTIVE'),('outside','Outside','outside@example.test','ACTIVE')");
  await exec("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status,teacher_id)VALUES('teacher-a-account','Alice','ALICE','hash','salt','TEACHER','ACTIVE','alice')");
  await exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time)VALUES('class','Mathematics F4','Math','alice',1,'2026-10-19','18:00','18:30')");
  await exec("INSERT INTO class_teachers(class_id,teacher_id)VALUES('class','alice'),('class','bob')");
  await exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time)VALUES('lesson','class','alice','REGULAR','2026-10-19','18:00','18:30')");
  await exec("INSERT INTO students(id,english_full_name,normalized_english_name)VALUES('a','Same Name','same name'),('b','Same Name','same name'),('other','Other Person','other person'),('unenrolled','Unenrolled','unenrolled')");
  await exec("INSERT INTO enrolments(id,class_id,student_id)VALUES('ea','class','a'),('eb','class','b'),('eo','class','other')");
 }
 if(legacy)await exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at)VALUES('legacy','lesson','class','alice',?,'legacy-token','2026-10-19T10:30:00Z')",[await sha256('legacy-token')]);
 if(legacyRecords)await exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method,check_in_time)VALUES('legacy-record','legacy','a','class','Same Name','PRESENT','QR','2026-10-19T10:00:00Z')");
 const sql=await read(`${folder}/${migration}`);if(pg)await postgres.exec(sql);else sqlite.exec(sql);
 for(const file of later){if(file.includes('qr_effective_lesson')&&beforeEffectiveMigration)await beforeEffectiveMigration({exec,pg});const next=await read(`${folder}/${file}`);if(pg)await postgres.exec(next);else sqlite.exec(next);}
 const deps={...time,env:{BRIGHTPATH_DATABASE:pg?"postgres":"d1"},waitUntil:()=>{},syncLessonToGoogle:async()=>({status:"SKIPPED"}),getDb:()=>db,randomToken,sha256,Date:FixtureDate,normalizeStudentName:s=>s.trim().toLowerCase(),requireUser:async()=>actor};
 Object.assign(deps,compile(await read('lib/lesson-qr-window.ts'),{...time,Date:FixtureDate},'return {qrWindow};'));
 Object.assign(deps,compile(await read('lib/lesson-qr.ts'),deps,'return {QR_DURATIONS,qrPolicyTeacherSql,qrIdentityLessonSql,prepareLessonQrIssuance,qrLessonSql,authorizedQrLesson,qrLessonEligible,issueLessonQr,findQrLesson,qrTargetAlignmentStatement};'));
 Object.assign(deps,compile(await read('lib/attendance-finalization.ts'),deps,'return {attendanceSessionLocks,finalizeAttendanceStatements};'));
 const finalizeDueQrAttendance=compile(await read('lib/attendance-auto-finalize.ts'),deps,'return finalizeDueQrAttendance;');
 Object.assign(deps,compile(await read('lib/qr-reset.ts'),deps,'return {resetLessonQr};'));
 const app=compile(await read('app/api/app/route.ts'),deps,'return POST;');
 const qr=compile(await read('app/api/qr/route.ts'),deps,'return {GET,POST};');
 Object.assign(deps,compile(await read('lib/regular-lesson-dates.mjs'),deps,'return {currentMalaysiaDate,deterministicRegularLessonId,futureRegularDates};'));
 Object.assign(deps,compile(await read('lib/qr-upcoming-lessons.ts'),deps,'return {upcomingQrLessons,resolveDownloadQrLessons};'));
 Object.assign(deps,compile(await read('lib/qr-manual-start.ts'),deps,'return {startDownloadQr};'));
 const download=compile(await read('app/api/qr-download/route.ts'),deps,'return {GET,POST};');
 const settings=compile(await read('app/api/qr-settings/route.ts'),deps,'return {GET,POST};');
 async function call(handler,body,url='https://qa.example.test/api/qr'){const response=await handler(new Request(url,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}));return{status:response.status,body:await response.json()};}
 return {sqlite,postgres,db,exec,deps,qrResponse:request=>qr[request.method](request),auto:callback=>finalizeDueQrAttendance(db,clock.getTime(),callback),app:body=>call(app,body,"https://qa.example.test/api/app"),clock:value=>{clock=new Date(value);},actor:value=>{actor=value;},failAt:value=>{failAt=value;},issue:(id='lesson')=>deps.issueLessonQr(actor,id),get:token=>call(qr.GET,null,`https://qa.example.test/api/qr?token=${token}`),post:body=>call(qr.POST,body),start:id=>call(download.POST,{classId:'class',action:'start',occurrenceIds:[id]}),download:ids=>call(download.POST,{classId:'class',occurrenceIds:ids}),list:()=>call(download.GET,null,'https://qa.example.test/api/qr-download?classId=class'),settings:minutes=>call(minutes===undefined?settings.GET:settings.POST,minutes===undefined?null:{minutes}),call};
}
