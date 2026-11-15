import {getDb, type AppUser} from './server-auth';
import {classRosterReport} from './class-roster-report';
import {buildReportsV2, type ReportConfig, type ReportOptions, type ReportRow} from './reports-v2-model';
import {reportMonthWindow} from './report-month.mjs';
type Db=ReturnType<typeof getDb>;
function scope(user:AppUser){return {sql:user.role==='MAIN_ADMIN'?'':` AND (c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))`,values:user.role==='MAIN_ADMIN'?[]:[user.teacherId,user.teacherId]};}
export async function reportOptions(db:Db,user:AppUser):Promise<ReportOptions>{
 const {sql,values}=scope(user);
 const [classes,students,teachers]=await Promise.all([
  db.prepare(`SELECT c.id,c.name,c.status FROM classes c WHERE 1=1${sql} ORDER BY c.name,c.id`).bind(...values).all<{id:string;name:string}>(),
  db.prepare(`SELECT DISTINCT st.id,st.english_full_name name,st.preferred_name FROM students st WHERE EXISTS(SELECT 1 FROM enrolments e JOIN classes c ON c.id=e.class_id WHERE e.student_id=st.id${sql}) OR EXISTS(SELECT 1 FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN classes c ON c.id=s.class_id WHERE ar.student_id=st.id${sql}) ORDER BY name,st.id`).bind(...values,...values).all<{id:string;name:string;preferred_name:string|null}>(),
  user.role==='MAIN_ADMIN'?db.prepare('SELECT id,english_name name FROM teachers ORDER BY english_name,id').all<{id:string;name:string}>():Promise.resolve({results:[]}),
 ]);
 return {user:{id:user.id,role:user.role,teacherId:user.teacherId},classes:classes.results,students:students.results.map(({id,name,preferred_name})=>({id,name,preferredName:preferred_name??''})),teachers:teachers.results};
}
export async function reportSnapshot(db:Db,user:AppUser,config:ReportConfig){
 if(config.type==='teacher'&&user.role!=='MAIN_ADMIN')throw Response.json({error:'Teacher reports are available to Main Admin only.'},{status:403});
 const options=await reportOptions(db,user);
 if(config.type==='class'||config.type==='health')options.classes=options.classes.filter(c=>c.status==='ACTIVE');
 for(const [id,entities] of [[config.classId,options.classes],[config.studentId,options.students],[config.teacherId,options.teachers]] as const)if(id!=='all'&&!entities.some(e=>e.id===id))throw Response.json({error:'Report selection not found or access denied.'},{status:403});
 const rosters=await classRosterReport(db,user,'all',config.type==='class_students');
 if(config.type==='class_students'&&config.classId!=='all'&&!rosters.some(c=>c.id===config.classId))throw Response.json({error:'Active class not found or access denied.'},{status:403});
 if(config.type==='class_students')return buildReportsV2({...options,classes:options.classes.filter(c=>rosters.some(r=>r.id===c.id))},config,[],[],rosters);
 const access=scope(user),sql=access.sql+((config.type==='class'||config.type==='health')?" AND c.status='ACTIVE'":''),values=access.values,window=reportMonthWindow(config.month)!;
 const [lessons,records,schedules]=await Promise.all([
  db.prepare(`SELECT li.*,c.name class_name,s.id session_id,s.status session_status,s.lesson_note,COALESCE(s.teacher_id,li.teacher_id) actual_teacher_id,original.id regular_reference,original.lesson_date regular_date,
   EXISTS(SELECT 1 FROM lesson_instances replacement JOIN attendance_sessions completed ON completed.lesson_instance_id=replacement.id AND completed.status='CLOSED' WHERE replacement.replaces_lesson_id=li.id AND replacement.class_id=li.class_id AND replacement.type='REPLACEMENT' AND replacement.status NOT IN ('CANCELLED','REPLACED') AND li.type='REGULAR' AND replacement.lesson_date<=?) superseded_by_completed
   FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN attendance_sessions s ON s.lesson_instance_id=li.id LEFT JOIN lesson_instances original ON original.id=li.replaces_lesson_id AND original.class_id=li.class_id AND original.type='REGULAR' WHERE li.lesson_date>=? AND li.lesson_date<=?${sql} ORDER BY li.lesson_date,li.start_time,li.id`).bind(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),window.start,window.end,...values).all<ReportRow>(),
  db.prepare(`SELECT ar.student_id,ar.student_name_snapshot student_name,ar.status,s.id session_id,s.class_id FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id WHERE li.lesson_date>=? AND li.lesson_date<=?${sql}`).bind(window.start,window.end,...values).all<ReportRow>(),
  config.type==='class'?db.prepare(`SELECT ws.class_id,ws.weekday,ws.start_time,ws.end_time FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id WHERE ws.status='ACTIVE' AND (ws.start_date IS NULL OR ws.start_date<=?) AND (ws.end_date IS NULL OR ws.end_date>=?)${sql}
   UNION ALL SELECT c.id class_id,c.weekly_day weekday,c.start_time,c.end_time FROM classes c WHERE NOT EXISTS(SELECT 1 FROM class_weekly_slots existing WHERE existing.class_id=c.id)${sql} ORDER BY class_id,weekday,start_time,end_time`).bind(window.end,window.start,...values,...values).all<ReportRow>():Promise.resolve({results:[] as ReportRow[]}),
 ]);
 if(config.type==='class')options.classes=options.classes.map(c=>({...c,schedule:[...new Map(schedules.results.filter(s=>s.class_id===c.id).map(s=>{const slot={weekday:Number(s.weekday),start:String(s.start_time).slice(0,5),end:String(s.end_time).slice(0,5)};return [`${slot.weekday}:${slot.start}:${slot.end}`,slot];})).values()]}));
 return buildReportsV2(options,config,lessons.results,records.results,rosters);
}
