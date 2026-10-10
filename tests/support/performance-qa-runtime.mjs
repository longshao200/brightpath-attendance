// Small deterministic QA dataset; local SQLite and fake providers only.
import { readFileSync } from 'node:fs';
import { compile } from './route-runtime.mjs';
import { calendarHarness, routeSource } from './calendar-lifecycle-runtime.mjs';
import * as calendarState from '../../lib/lesson-calendar-state.mjs';
import { addIsoDays, malaysiaLessonTiming } from '../../lib/lesson-time.ts';
import { attendanceSessionForOccurrence } from '../../lib/attendance-occurrence.mjs';
import { normalizePlatform } from '../../lib/platform.mjs';
import { reportMonthWindow, slotOccursInReportMonth } from '../../lib/report-month.mjs';
import { makeReportPdf, reportSlug } from '../../lib/report-pdf-renderer.mjs';
import { buildStudentAttendanceSummary, formatAttendanceRate } from '../../lib/attendance-report-summary.ts';
import { buildTeacherReport } from '../../lib/teacher-report-model.ts';
import { ZOOM_PROVIDER_ACCOUNTS } from '../../lib/zoom-provider-accounts.mjs';
import { withZoomAccountLabel } from '../../lib/zoom-account-occupancy.mjs';
import { eligibleZoomReplacementLessons } from '../../lib/zoom-replacement-booking.mjs';
import { zoomAttendanceState } from '../../lib/zoom-schedule-projection.mjs';
import { zoomBookingTeacherScope, zoomBookableClassScope } from '../../lib/zoom-schedule-permissions.mjs';
import { sha256 } from '../../lib/password-security.mjs';
const strip = source => source.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
export function performanceQa({source=routeSource}={}) {
  const h=calendarHarness(); const {sqlite}=h;
  sqlite.exec("ALTER TABLE teachers ADD COLUMN last_login_at TEXT; UPDATE teachers SET zoom_scheduling_enabled=1");
  const insert=(sql,...args)=>sqlite.prepare(sql).run(...args);
  for(let c=0;c<12;c++) {
    const classId=`qa-class-${c}`,slotId=`qa-slot-${c}`;
    insert("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,calendar_sync_enabled)VALUES(?,?,'Math','alice',0,'2026-08-02','10:00','11:00','OTHER',1)",classId,`QA Class ${c+1}`);
    insert("INSERT INTO class_teachers(class_id,teacher_id)VALUES(?,'alice')",classId);
    insert("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,platform_type,assignment_mode)VALUES(?,?,0,'2026-08-02','10:00','11:00','OTHER','FIXED')",slotId,classId);
    insert("INSERT INTO class_slot_teachers(slot_id,teacher_id)VALUES(?,'alice')",slotId);
    for(let s=0;s<12;s++) {
      const studentId=`qa-student-${c}-${s}`;
      insert("INSERT INTO students(id,english_full_name,normalized_english_name,school,level)VALUES(?,?,?,'QA School','F4')",studentId,`QA Student ${c}-${s}`,`QA STUDENT ${c}-${s}`);
      insert("INSERT INTO enrolments(id,class_id,student_id)VALUES(?,?,?)",`enrol-${studentId}`,classId,studentId);
    }
    for(let l=0;l<14;l++) {
      const lessonId=`qa-lesson-${c}-${l}`,date=addIsoDays('2026-08-02',l*7),sessionId=`qa-session-${c}-${l}`;
      insert("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES(?,?,?,'alice','REGULAR','ACTIVE',?,'10:00','11:00',1)",lessonId,classId,slotId,date);
      insert("INSERT INTO lesson_calendar_links(id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id,sync_status)VALUES(?,?,'alice','primary',?,'SYNCED')",`link-${lessonId}`,lessonId,`event-${lessonId}`);
      if(l<8) {
        insert("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status,qr_token_hash,qr_access_code,expires_at,closed_at)VALUES(?,?,?,'alice','CLOSED',?,'fake-code','2026-10-01',?)",sessionId,lessonId,classId,`hash-${sessionId}`,`${date}T04:00:00Z`);
        for(let s=0;s<12;s++)insert("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES(?,?,?,?,?,'PRESENT','MANUAL')",`record-${sessionId}-${s}`,sessionId,`qa-student-${c}-${s}`,classId,`QA Student ${c}-${s}`);
      }
    }
  }
  sqlite.exec("UPDATE classes SET platform_type='ZOOM' WHERE id='qa-class-0'; UPDATE class_weekly_slots SET platform_type='ZOOM' WHERE id='qa-slot-0'; INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES('qa-map','qa-slot-0','ZOOM','ZOOM_ACCOUNT_2','123456','ACTIVE'); INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,disposition)VALUES('ZOOM_ACCOUNT_2','123456','qa-class-0','qa-slot-0','LINKED')");
  const stats={queries:[],providerRequests:0};
  const db={prepare(sql){let values=[];const execute=()=>{const start=performance.now();try{const statement=sqlite.prepare(sql);return statement.columns().length?{results:statement.all(...values),meta:{changes:0}}:{results:[],meta:{changes:Number(statement.run(...values).changes)}};}finally{stats.queries.push({sql,ms:performance.now()-start});}};return{bind(...args){values=args.map(value=>value===undefined?null:value);return this;},async first(){return execute().results[0]??null;},async all(){return execute();},async run(){return execute();}};},batch:statements=>h.db.batch(statements)};
  h.db.prepare=db.prepare;
  let actor={id:'admin',username:'QA ADMIN',role:'MAIN_ADMIN',actorRole:'MAIN_ADMIN',teacherId:null};
  const deps={...calendarState,addDays:addIsoDays,malaysiaLessonTiming,attendanceSessionForOccurrence,normalizePlatform,getDb:()=>db,requireUser:async()=>actor};
  const frozen=strip(source).replace(/function malaysiaNow\(\) \{[\s\S]*?\n\}/,'function malaysiaNow(){return {date:"2026-10-09",minutes:480};}');
  const get=compile(frozen,deps,'return GET;');
  const pdfSource=readFileSync(new URL('../../app/api/reports/pdf/route.ts',import.meta.url),'utf8');
  const pdf=compile(strip(pdfSource),{...deps,reportMonthWindow,slotOccursInReportMonth,makeReportPdf,reportSlug,buildStudentAttendanceSummary,formatAttendanceRate,buildTeacherReport},'return GET;');
  const zoomDeps={...deps,ZOOM_PROVIDER_ACCOUNTS,withZoomAccountLabel,eligibleZoomReplacementLessons,zoomAttendanceState,zoomBookingTeacherScope,zoomBookableClassScope,env:{}};delete zoomDeps.addDays;
  const zoom=compile(strip(readFileSync(new URL('../../app/api/zoom-schedule/route.ts',import.meta.url),'utf8')),zoomDeps,'return GET;');
  class QaDate extends Date {constructor(value){super(value??'2026-10-09T00:00:00Z');}static now(){return Date.parse('2026-10-09T00:00:00Z');}}
  const qr=compile(strip(readFileSync(new URL('../../app/api/qr/route.ts',import.meta.url),'utf8')),{getDb:()=>db,sha256,normalizeStudentName:name=>name.trim().replace(/\s+/g,' ').toUpperCase(),malaysiaLessonTiming:(date,start,end)=>malaysiaLessonTiming(date,start,end,QaDate.now()),Date:QaDate},'return {GET,POST};');
  return{...h,db,stats,get,pdf,zoom,qr,setRole(role){actor=role==='TEACHER'?{id:'alice',username:'QA ALICE',role,actorRole:role,teacherId:'alice'}:{id:'admin',username:'QA ADMIN',role,actorRole:role,teacherId:null};h.actor(actor);},reset(){stats.queries.length=0;},close(){sqlite.close();}};
}
