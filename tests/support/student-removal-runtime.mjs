import { readFile } from 'node:fs/promises';
import { removalFixture } from './teacher-removal-runtime.mjs';
import { compile } from './route-runtime.mjs';
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const source = await readFile(new URL('../../lib/student-bulk-removal.ts', import.meta.url), 'utf8');
const operationSource = await readFile(new URL('../../lib/student-bulk-operations.ts', import.meta.url), 'utf8');
const route = await readFile(new URL('../../app/api/app/route.ts', import.meta.url), 'utf8');
export const operation = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
export async function studentFixture(t, postgres=false) {
  const h=await removalFixture(t,postgres);
  if(!postgres)for(const [column,type] of [['deleted_by_role','text'],['expires_at','text'],['calendar_cleanup_status','text'],['deleted_at','text DEFAULT CURRENT_TIMESTAMP'],['created_at','text DEFAULT CURRENT_TIMESTAMP']])await h.exec(`ALTER TABLE recovery_snapshots ADD COLUMN ${column} ${type}`);
  await h.exec("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status)VALUES('qa-admin','QA_ADMIN','QA_ADMIN','qa-hash','qa-salt','MAIN_ADMIN','ACTIVE'),('qa-teacher','QA_TEACHER','QA_TEACHER','qa-hash','qa-salt','TEACHER','ACTIVE')");
  await h.exec("INSERT INTO teachers(id,english_name,email,status)VALUES('qa-teacher','QA Teacher','qa@example.test','ACTIVE')");
  await h.exec("UPDATE accounts SET teacher_id='qa-teacher' WHERE id='qa-teacher'");
  await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,platform_other_name)VALUES('qa-class','QA Class','QA Subject','qa-teacher',1,'2026-10-01','10:00','11:00','OTHER','QA Room')");
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('qa-lesson','qa-class','qa-teacher','REGULAR','COMPLETED','2026-10-01','10:00','11:00')");
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,opened_at,expires_at,closed_at)VALUES('qa-session','qa-lesson','qa-class','qa-teacher','qa-token','qa-code','CLOSED','Keep this shared note','2026-10-01T02:00:00Z','2026-10-01T03:00:00Z','2026-10-01T03:00:00Z')");
  const svc=compile(strip(source),{RECOVERY_RETENTION_DAYS:90},'return {bulkPermanentlyRemoveStudents,studentRemovalStatus,studentRemovalSupersessionStatus,StudentRemovalError};');
  let actor={id:'qa-admin',role:'MAIN_ADMIN',teacherId:null}, fail='',before=null,reads=0,batches=0;
  const db={prepare(sql){reads++;const q=h.db.prepare(sql);const bind=q.bind;q.bind=function(...values){if(values.length>100)throw new Error("D1 binding limit exceeded");return bind.apply(q,values);};q.source=sql;return q;},async batch(statements){batches++;if(before){const fn=before;before=null;await fn();}const wrapped=statements.map(s=>({...s,async run(){if(fail&&s.source?.includes(fail)){const error=new Error('QA database failure');error.transactionRolledBack=true;throw error;}return s.run();}}));return h.db.batch(wrapped);}};
  const operations=compile(strip(operationSource),{},'return {studentBulkOperation};');
  const backgroundTasks=[];
  const api=compile(strip(route),{waitUntil:task=>backgroundTasks.push(task),...operations,...svc,getDb:()=>db,requireUser:async()=>actor,env:{BRIGHTPATH_DATABASE:postgres?'postgres':'d1'}},'return POST;');
  const call=async body=>{const r=await api(new Request('https://qa.test/api/app',{method:'POST',body:JSON.stringify(body)}));return{status:r.status,body:await r.json()};};
  const remove=(ids,op=operation(1))=>call({action:'bulk_permanent_remove_students',operationId:op,studentIds:ids});
  const status=(ids,op=operation(1))=>call({action:'student_removal_status',operationId:op,studentIds:ids});
  const seed=async(count,history=false)=>{
    const ids=Array.from({length:count},(_,i)=>`qa-student-${i}`);
    for(const id of [...ids,'qa-retained']){
      await h.exec("INSERT INTO students(id,english_full_name,normalized_english_name,created_by_account_id)VALUES(?,?,?,'qa-admin')",[id,id,id]);
      if(history){await h.exec("INSERT INTO enrolments(id,class_id,student_id,status)VALUES(?,'qa-class',?,'ACTIVE')",[`enrol-${id}`,id]);await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES(?,'qa-session',?,'qa-class',?,'PRESENT','FINALIZED')",[`record-${id}`,id,id]);}
    }return ids;
  };
  return {...h,db,seed,remove,status,call,svc,backgroundTasks,actor:value=>{actor=value;},fail:value=>{fail=value;},before:fn=>{before=fn;},stats:()=>({prepared_statements:reads,transaction_batches:batches})};
}
