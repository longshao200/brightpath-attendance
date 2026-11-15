import {reportSnapshot} from '@/lib/reports-v2';
import {reportConfig,reportsV2PdfSections} from '@/lib/reports-v2-model';
import { classRosterReport } from "@/lib/class-roster-report";
import { effectiveAttendance, monthlyPdfSections, attendanceDateGrid, reportNameMatches, reportRangeLabel, attendanceReportLabel } from "@/lib/monthly-attendance.mjs";
import { attendanceStatus } from "@/lib/attendance-status.mjs";
import { getDb, requireUser } from "@/lib/server-auth";
import { buildTeacherReport, type TeacherReportClass, type TeacherReportInstance, type TeacherReportSession } from "@/lib/teacher-report-model";
import { buildStudentAttendanceSummary, formatAttendanceRate } from "@/lib/attendance-report-summary";
import { makeReportPdf, reportSlug } from "@/lib/report-pdf-renderer.mjs";
import { reportMonthWindow } from "@/lib/report-month.mjs";

type AttendanceRow = { session_id:string; class_id:string; student_id:string; lesson_date:string; start_time:string; end_time:string; type:string; lesson_note:string|null; class_name:string; teacher_name:string|null; student_name:string; status:string };
type Section = { heading:string; headers:string[]; rows:string[][]; widths:number[]; newPage?:boolean; meta?:string[] };

function malaysiaNow(){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kuala_Lumpur",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date());const part=(key:string)=>parts.find(value=>value.type===key)?.value??"00";return{date:`${part("year")}-${part("month")}-${part("day")}`,time:`${part("hour")}:${part("minute")}`}}
export async function GET(request:Request) {
  const startedAt=performance.now();
  try {
    const user=await requireUser(request); const db=getDb(); const p=new URL(request.url).searchParams; const type=p.get("type")??"class",id=p.get("id")??"all",start=p.get("start"),end=p.get("end"),month=p.get("month")??malaysiaNow().date.slice(0,7);
    if(p.get('v')==='2'){
      const config=reportConfig(p);
      if(config.type==='health')return Response.json({error:'Attendance Health does not support PDF export.'},{status:400});
      const report=await reportSnapshot(db,user,config),groupId=p.get('groupId');
      if(groupId){const group=report.groups.find(g=>g.id===groupId);if(!group)return Response.json({error:'Report group not found in the active filters.'},{status:403});report.groups=[group];}
      const calendarReport=config.type==='class'||config.type==='student';
      const pdf=makeReportPdf(`${report.title} Report · ${report.monthLabel}`,calendarReport?[]:[report.filterSummary,report.disclaimer],reportsV2PdfSections(report),{landscape:config.type!=='class_students',compactHeader:calendarReport});
      const subject=groupId?report.groups[0].name:report.filterSummary;
      return new Response(pdf,{headers:{'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="brightpath-${config.type==='class_students'?'class-student-list':config.type}-${reportSlug(subject)}-${config.month}.pdf"`,'Cache-Control':'private, no-store'}});
    }
    if(!["teacher","class","student","class_students"].includes(type))return Response.json({error:"Invalid report request."},{status:400});

    if(type==="class_students"){
      const monthWindow=reportMonthWindow(month);if(!monthWindow)return Response.json({error:"Invalid report month."},{status:400});
      const authorizedClasses=await classRosterReport(db,user,id);
      const classes=authorizedClasses.filter(row=>reportNameMatches(row.name,p.get("q")??""));
      const sections=classes.map((row,index):Section=>({heading:row.name,headers:["Student"],rows:row.students.length?row.students.map(student=>[student.name]):[["No enrolled students"]],widths:[511],newPage:index>0}));
      const subject=id==="all"?(user.role==="TEACHER"?"All My Classes":"All Classes"):authorizedClasses[0]?.name??"No records";
      const pdf=makeReportPdf(`Class Student List · ${monthWindow.label}`,[`Current roster · ${monthWindow.label}`],sections.length?sections:[{heading:"No active Classes",headers:["Student"],rows:[],widths:[511]}]);
      return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-class-student-list-${reportSlug(subject)}-${month}.pdf"`,"Cache-Control":"private, no-store"}});
    }
    if(!start||!end||!/^\d{4}-\d{2}-\d{2}$/.test(start)||start>end)return Response.json({error:"Invalid report request."},{status:400});
    if(type==="teacher"){
      if(user.role!=="MAIN_ADMIN")return Response.json({error:"Teacher reports are available to Main Admin only."},{status:403});
      const where=id==="all"?"":" AND c.teacher_id=?",bind=id==="all"?[]:[id];
      const [cr,ir,sr]=await Promise.all([
        db.prepare(`SELECT c.id,c.name,c.teacher_id,t.english_name teacher_name,c.start_date,c.weekly_day,c.start_time,c.end_time FROM classes c JOIN teachers t ON t.id=c.teacher_id WHERE c.status='ACTIVE'${where} ORDER BY t.english_name,c.name`).bind(...bind).all<Record<string,unknown>>(),
        db.prepare(`SELECT li.id,li.class_id,li.type,li.lesson_date,li.status,li.original_occurrence_date FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.lesson_date>=? AND li.lesson_date<=?${where}`).bind(start,end,...bind).all<Record<string,unknown>>(),
        db.prepare(`SELECT s.id,s.class_id,s.lesson_instance_id,s.status,li.type,li.lesson_date FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id WHERE li.lesson_date>=? AND li.lesson_date<=?${where}`).bind(start,end,...bind).all<Record<string,unknown>>(),
      ]);
      const classes=cr.results.map((r):TeacherReportClass=>({id:String(r.id),name:String(r.name),teacherId:String(r.teacher_id),teacherName:String(r.teacher_name),startDate:String(r.start_date),weeklyDay:Number(r.weekly_day),startTime:String(r.start_time),endTime:String(r.end_time)}));
      const instances=ir.results.map((r):TeacherReportInstance=>({id:String(r.id),classId:String(r.class_id),type:String(r.type),date:String(r.lesson_date),status:String(r.status),originalDate:r.original_occurrence_date?String(r.original_occurrence_date):null}));
      const sessions=sr.results.map((r):TeacherReportSession=>({id:String(r.id),classId:String(r.class_id),lessonInstanceId:String(r.lesson_instance_id),type:String(r.type),date:String(r.lesson_date),status:String(r.status)}));
      const now=malaysiaNow(),report=buildTeacherReport(classes,instances,sessions,start,end,now.date,now.time);
      const groups=Array.from(report.reduce((map,row)=>{const value=map.get(row.teacherId)??{name:row.teacherName,rows:[] as typeof report};value.rows.push(row);map.set(row.teacherId,value);return map},new Map<string,{name:string;rows:typeof report}>()).values());
      const sections=groups.map((group,index):Section=>({heading:group.name,headers:["Class","Lessons","Completed","Not Completed"],rows:group.rows.map(row=>[row.className,String(row.lessons),String(row.completed),String(row.notCompleted)]),widths:[270,80,85,76],newPage:id==="all"&&index>0}));
      const subject=id==="all"?"All Teachers":groups[0]?.name??"Teacher"; const pdf=makeReportPdf("Teacher Attendance Report",[`Teacher: ${subject}`,`Period: ${start} - ${end}`],sections.length?sections:[{heading:"No lessons",headers:["Class","Lessons","Completed","Not Completed"],rows:[],widths:[270,80,85,76]}]);
      return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-teacher-${reportSlug(subject)}-${start.slice(0,7)}.pdf"`,"Cache-Control":"private, no-store"}});
    }
    if(type==="class" && id!=="all") {
      const allowed=await db.prepare("SELECT c.id FROM classes c WHERE c.id=? AND c.status='ACTIVE' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))").bind(id,user.role,user.teacherId,user.teacherId).first();
      if(!allowed)return Response.json({error:"Class not found or access denied."},{status:403});
    }
    const today=malaysiaNow().date;
    const conditions=["s.status='CLOSED'","li.lesson_date>=?","li.lesson_date<=?","li.lesson_date<=?","li.status NOT IN ('CANCELLED','REPLACED')","li.type IN ('REGULAR','EXTRA','REPLACEMENT')"],values:unknown[]=[start,end,today];
    if(type==="class")conditions.push("c.status='ACTIVE'");
    // Class ownership is the authority for both a Teacher account and Main Admin's
    // effective Teacher View. Do not rely on the historical session snapshot.
    if(user.role==="TEACHER"){conditions.push("(c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers report_team WHERE report_team.class_id=c.id AND report_team.teacher_id=?))");values.push(String(user.teacherId),String(user.teacherId))}
    if(id!=="all"){conditions.push(type==="class"?"s.class_id=?":"ar.student_id=?");values.push(id)}
    const result=await db.prepare(`SELECT s.id session_id,s.class_id,ar.student_id,li.lesson_date,li.start_time,li.end_time,li.type,s.lesson_note,c.name class_name,t.english_name teacher_name,ar.student_name_snapshot student_name,ar.status,li.id occurrence_id,li.status lesson_status,s.status session_status FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id LEFT JOIN teachers t ON t.id=s.teacher_id WHERE ${conditions.join(" AND ")} ORDER BY c.name,ar.student_name_snapshot,li.lesson_date`).bind(...values).all<AttendanceRow>();
    const rows=effectiveAttendance(result.results,start,end,today).map(row=>({...row,status:attendanceStatus(row.status)})) as AttendanceRow[], sections:Section[]=[];
    if(type==="student" && id!=="all" && user.role==="TEACHER" && !rows.length){
      const allowed=await db.prepare("SELECT e.id FROM enrolments e JOIN classes c ON c.id=e.class_id WHERE e.student_id=? AND (c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)) LIMIT 1").bind(id,user.teacherId,user.teacherId).first();
      if(!allowed)return Response.json({error:"Student not found or access denied."},{status:403});
    }
    const window=reportMonthWindow(start.slice(0,7));
    const monthly=p.get("layout")==="monthly" && window?.start===start && window?.end===end;
    const weekly=p.get("layout")==="weekly" && new Date(`${start}T00:00:00Z`).getUTCDay()===1 && Date.parse(`${end}T00:00:00Z`)-Date.parse(`${start}T00:00:00Z`)===6*86400000;
    if(p.get("layout")==="monthly"&&!monthly)return Response.json({error:"Select a complete report month."},{status:400});
    if(p.get("layout")==="weekly"&&!weekly)return Response.json({error:"Select a Monday–Sunday week."},{status:400});
    if(monthly||weekly){
      let entities:{id:string;name:string}[]=[],lessons:Record<string,unknown>[]=[];
      if(type==="class"){
        const access=user.role==="MAIN_ADMIN"?"":" AND (c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))";
        const values=user.role==="MAIN_ADMIN"?[]:[user.teacherId,user.teacherId];
        const conditions=["s.status='CLOSED'","li.status NOT IN ('CANCELLED','REPLACED')","li.lesson_date>=?","li.lesson_date<=?","li.lesson_date<=?"],lessonValues:unknown[]=[start,end,today];
        conditions.push("c.status='ACTIVE'");
        if(user.role==="TEACHER"){conditions.push("(c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))");lessonValues.push(user.teacherId,user.teacherId);}
        if(id!=="all"){conditions.push("c.id=?");lessonValues.push(id);}
        // Authorization and range checks above are complete. These two scoped
        // reads are independent inputs to the same unchanged report projection.
        const [classRows,lessonRows]=await Promise.all([
          db.prepare(`SELECT c.id,c.name FROM classes c WHERE c.status='ACTIVE'${access}${id==="all"?"":" AND c.id=?"} ORDER BY c.name,c.id`).bind(...values,...(id==="all"?[]:[id])).all<{id:string;name:string}>(),
          db.prepare(`SELECT s.id,s.status,s.class_id,s.lesson_note,c.name class_name,li.id occurrence_id,li.status lesson_status,li.lesson_date,li.start_time,li.end_time,li.type FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id WHERE ${conditions.join(" AND ")}`).bind(...lessonValues).all<Record<string,unknown>>(),
        ]);
        entities=classRows.results;lessons=lessonRows.results;
      }
      if(type==="student"){
        const access=user.role==="MAIN_ADMIN"?"":" AND EXISTS(SELECT 1 FROM enrolments e JOIN classes c ON c.id=e.class_id WHERE e.student_id=st.id AND e.status='ACTIVE' AND c.status='ACTIVE' AND (c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)))";
        entities=(await db.prepare(`SELECT st.id,st.english_full_name AS name FROM students st WHERE st.status='ACTIVE'${access}${id==="all"?"":" AND st.id=?"} ORDER BY st.english_full_name,st.id`).bind(...(user.role==="MAIN_ADMIN"?[]:[user.teacherId,user.teacherId]),...(id==="all"?[]:[id])).all<{id:string;name:string}>()).results;
      }
      const groups=attendanceDateGrid(rows,type,start,end,today,entities,lessons,weekly).filter(group=>reportNameMatches(group.name,p.get("q")??""));
      const subject=id==="all"?`All ${type==="class"?"Classes":"Students"}`:groups[0]?.name??"No records";
      const pdf=makeReportPdf(`${type==="class"?"Class":"Student"} Attendance Report`,[weekly?reportRangeLabel(start,end):window!.label],monthlyPdfSections(groups,type),{landscape:true,format:"a3"});
      return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-${type}-${reportSlug(subject)}-${start.slice(0,7)}.pdf"`,"Cache-Control":"private, no-store"}});
    }
    if(type==="class"){
      const groups=id==="all"?Array.from(new Map(rows.map(row=>[row.class_id,{name:row.class_name,teacher:row.teacher_name,rows:rows.filter(item=>item.class_id===row.class_id)}])).values()):[{name:rows[0]?.class_name??"Class",teacher:rows[0]?.teacher_name,rows}];
      groups.forEach((group,index)=>{const summary=Array.from(group.rows.reduce((map,row)=>{const value=map.get(row.student_id)??[row.student_name,"0","0","0"];if(["PRESENT","LATE"].includes(row.status))value[1]=String(+value[1]+1);else if(row.status==="ABSENT")value[2]=String(+value[2]+1);else if(row.status==="LEAVE")value[3]=String(+value[3]+1);map.set(row.student_id,value);return map},new Map<string,string[]>()).values());sections.push({heading:`${group.name} - ${group.teacher??"Unassigned"}`,headers:["Student","Present","Absent"],rows:summary.map(row=>row.slice(0,3)),widths:[351,80,80],newPage:index>0});const lessons=Array.from(new Map(group.rows.map(row=>[row.session_id,row])).values());sections.push({heading:"Attendance by Lesson",headers:["Date","P","A","Lesson Note"],rows:lessons.map(lesson=>{const own=group.rows.filter(row=>row.session_id===lesson.session_id);return[`${lesson.lesson_date} · ${attendanceReportLabel(lesson.type)} · ${lesson.start_time.slice(0,5)}–${lesson.end_time.slice(0,5)}`,String(own.filter(row=>["PRESENT","LATE"].includes(row.status)).length),String(own.filter(row=>row.status==="ABSENT").length),lesson.lesson_note??"-"]}),widths:[150,35,35,291]})});
    } else {
      const groups=Array.from(new Map(rows.map(row=>[row.student_id,{id:row.student_id,name:row.student_name}])).values()).sort((a,b)=>a.name.localeCompare(b.name,"en")||a.id.localeCompare(b.id,"en"));
      groups.forEach((student,index)=>{
        const own=rows.filter(row=>row.student_id===student.id),summary=buildStudentAttendanceSummary(own);
        sections.push({heading:student.name,newPage:index>0,headers:["Total Lessons","Present","Absent","Attendance Rate"],rows:summary.map(row=>[String(row.totalLessons),String(row.present),String(row.absent),formatAttendanceRate(row.attendanceRate)]),widths:[150,100,100,161]});
        sections.push({heading:`${student.name} · Detailed attendance`,headers:["Date","Class","Status"],rows:own.map(row=>[`${row.lesson_date} · ${attendanceReportLabel(row.type)} · ${row.start_time.slice(0,5)}–${row.end_time.slice(0,5)}`,row.class_name,row.status]),widths:[180,230,101]});
      });
    }
    const subject=id==="all"?`All ${type[0].toUpperCase()+type.slice(1)}s`:type==="class"?rows[0]?.class_name:rows[0]?.student_name; const title=`${type[0].toUpperCase()+type.slice(1)} Attendance Report`;
    const pdf=makeReportPdf(title,[`${type[0].toUpperCase()+type.slice(1)}: ${subject??"No records"}`,`Period: ${start} - ${end}`],sections.length?sections:[{heading:"No attendance records",headers:type==="student"&&id==="all"?["Student","Date","Class","Status"]:["Date","Class","Status"],rows:[],widths:type==="student"&&id==="all"?[140,80,211,80]:[100,310,101]}]);
    return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-${type}-${reportSlug(String(subject??"all"))}-${start.slice(0,7)}.pdf"`,"Cache-Control":"private, no-store"}});
  } catch(error){if(error instanceof Response)return error;return Response.json({error:"Unable to generate this PDF report."},{status:500})}
  finally{console.info("brightpath_operation_timing",{operation:"pdf_export",total_ms:Math.round(performance.now()-startedAt)})}
}
