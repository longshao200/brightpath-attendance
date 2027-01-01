// Synthetic migrated database, cookie authentication and real route code only.
import { appRouteSource } from './app-source.mjs';
import {readFile} from 'node:fs/promises';
import {crossAccountFixture,strip} from './cross-account-runtime.mjs';
import {compile} from './route-runtime.mjs';
import {reportDeps} from './report-runtime.mjs';
import {reportMonthWindow} from '../../lib/report-month.mjs';
import {makeReportPdf,reportSlug} from '../../lib/report-pdf-renderer.mjs';
import {buildStudentAttendanceSummary,formatAttendanceRate} from '../../lib/attendance-report-summary.ts';
import {buildTeacherReport} from '../../lib/teacher-report-model.ts';
import {classRosterXlsx} from '../../lib/class-roster-xlsx.ts';
import * as zoomLifecycle from '../../lib/zoom-class-lifecycle.mjs';
import * as feedback from '../../lib/class-lifecycle-feedback.mjs';
import {currentMalaysiaDate} from '../../lib/regular-lesson-dates.mjs';
import {zoomMeetingJoinUrl} from '../../lib/zoom-schedule-projection.mjs';
const read=name=>readFile(new URL(`../../${name}`,import.meta.url),'utf8');
export async function systemPerformanceFixture(t,{appSource,pdfSource,restoreSource,postgres=false,seed=true}={}){
 const h=await crossAccountFixture(t,postgres);
 if(seed){
  const weekday=new Date(`${h.today}T00:00:00Z`).getUTCDay();
  for(let c=0;c<12;c++){
   const id=`perf-class-${c}`,slot=`${id}-slot`;
   await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,platform_other_name,calendar_sync_enabled)VALUES(?,?,?,'qa-junwei',?,?,'14:00','15:00','OTHER','QA Room',0)",[id,`Performance Class ${c+1}`,'Math',weekday,h.deps.addDays(h.today,-56)]);
   await h.exec("INSERT INTO class_teachers(class_id,teacher_id)VALUES(?,'qa-junwei'),(?,'qa-ngck')",[id,id]);
   await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type,platform_other_name)VALUES(?,?,?,?,'14:00','15:00','FIXED','OTHER','QA Room')",[slot,id,weekday,h.deps.addDays(h.today,-56)]);
   await h.exec("INSERT INTO class_slot_teachers(slot_id,teacher_id)VALUES(?,'qa-junwei')",[slot]);
   for(let s=0;s<12;s++){
    const student=`perf-student-${c}-${s}`;
    await h.exec("INSERT INTO students(id,english_full_name,normalized_english_name,status)VALUES(?,?,?,'ACTIVE')",[student,`Performance Student ${c}-${s}`,`PERFORMANCE STUDENT ${c}-${s}`]);
    await h.exec("INSERT INTO enrolments(id,class_id,student_id,status)VALUES(?,?,?,'ACTIVE')",[`enrol-${student}`,id,student]);
   }
   for(let w=0;w<12;w++){
    const lesson=`perf-lesson-${c}-${w}`,date=h.deps.addDays(h.today,(w-8)*7),closed=w<8;
    await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES(?,?,?,'qa-junwei','REGULAR',?,?,'14:00','15:00',0)",[lesson,id,slot,closed?'COMPLETED':'ACTIVE',date]);
    await h.exec("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id,sync_status)VALUES(?,?,'qa-junwei','primary',?,'SYNCED')",[`link-${lesson}`,lesson,`event-${lesson}`]);
    if(closed){
     const session=`perf-session-${c}-${w}`;
     await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status,lesson_note,qr_token_hash,qr_access_code,expires_at,closed_at)VALUES(?,?,?,'qa-junwei','CLOSED','Synthetic history note',?,?,?,?)",[session,lesson,id,`token-${session}`,`closed-${session}`,`${date}T07:00:00Z`,`${date}T07:00:00Z`]);
     for(let s=0;s<12;s++)await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES(?,?,?,?,?,'PRESENT','MANUAL')",[`record-${session}-${s}`,session,`perf-student-${c}-${s}`,id,`Performance Student ${c}-${s}`]);
    }
   }
  }
 }
 const lifecycle=compile(strip(await read('lib/zoom-class-sync.ts')),{...h.deps,...zoomLifecycle,...feedback,currentMalaysiaDate},'return {removeZoomClassMeeting};');
 const archive=compile(strip(await read('lib/zoom-booking-archive.ts')),h.deps,'return {removeFutureZoomClassBookings};');
 Object.assign(h.deps,lifecycle,archive,feedback);
 const restore=compile(strip(restoreSource??await read('lib/zoom-restore-provider.ts')),{...h.deps,zoomMeetingJoinUrl},'return {restoredZoomLessonProjection};');
 const app=compile(strip(appSource??await appRouteSource()),{...h.deps,...restore},'return {GET,POST};');
 Object.assign(h.api,app);
 const pdfDeps={...h.deps,...reportDeps,reportMonthWindow,reportSlug,makeReportPdf,buildTeacherReport,buildStudentAttendanceSummary,formatAttendanceRate};
 const pdf=compile(strip(pdfSource??await read('app/api/reports/pdf/route.ts')),pdfDeps,'return GET;');
 const excel=compile(strip(await read('app/api/reports/excel/route.ts')),{...pdfDeps,classRosterXlsx},'return GET;');
 return {...h,pdf,excel};
}
export function profileDatabase(db,delayMs=40){
 const prepare=db.prepare.bind(db),queries=[];
 let active=0,peak=0;
 db.prepare=sql=>{
  const statement=prepare(sql);
  for(const method of ['first','all','run']){
   const execute=statement[method].bind(statement);
   statement[method]=async()=>{
    const record={sql,method,start:performance.now(),active:++active};peak=Math.max(peak,active);queries.push(record);
    if(delayMs)await new Promise(resolve=>setTimeout(resolve,delayMs));
    const began=performance.now();
    try{const result=await execute();record.ok=true;return result;}
    catch(error){record.ok=false;throw error;}
    finally{record.executionMs=performance.now()-began;record.end=performance.now();active--;}
   };
  }
  return statement;
 };
 return {queries,delayMs,reset(){queries.length=0;peak=active;},peak:()=>peak,restore(){db.prepare=prepare;}};
}
