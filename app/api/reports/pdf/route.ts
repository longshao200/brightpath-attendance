import { getDb, requireUser } from "@/lib/server-auth";
import { buildTeacherReport, type TeacherReportClass, type TeacherReportInstance, type TeacherReportSession } from "@/lib/teacher-report-model";
import { buildStudentAttendanceSummary, formatAttendanceRate } from "@/lib/attendance-report-summary";
import { makeReportPdf, reportSlug } from "@/lib/report-pdf-renderer.mjs";
import { reportMonthWindow, slotOccursInReportMonth } from "@/lib/report-month.mjs";

type AttendanceRow = { session_id:string; class_id:string; student_id:string; lesson_date:string; start_time:string; end_time:string; lesson_note:string|null; class_name:string; teacher_name:string|null; student_name:string; status:string };
type Section = { heading:string; headers:string[]; rows:string[][]; widths:number[]; newPage?:boolean; meta?:string[] };

function malaysiaNow(){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kuala_Lumpur",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date());const part=(key:string)=>parts.find(value=>value.type===key)?.value??"00";return{date:`${part("year")}-${part("month")}-${part("day")}`,time:`${part("hour")}:${part("minute")}`}}
export async function GET(request:Request) {
  const startedAt=performance.now();
  try {
    const user=await requireUser(request); const db=getDb(); const p=new URL(request.url).searchParams; const type=p.get("type")??"class",id=p.get("id")??"all",start=p.get("start"),end=p.get("end"),month=p.get("month")??malaysiaNow().date.slice(0,7);
    if(!["teacher","class","student","class_students","substitute_roster"].includes(type))return Response.json({error:"Invalid report request."},{status:400});
    if(type==="substitute_roster"){
      const duty=await db.prepare(`SELECT li.id,li.class_id,li.teacher_id,li.substitute_teacher_id,li.lesson_date,li.start_time,li.end_time,li.type,li.status,c.name AS class_name,c.subject,
        original_teacher.english_name AS original_teacher_name,substitute.english_name AS substitute_teacher_name,ats.id AS session_id,ats.status AS attendance_status
        FROM lesson_instances li JOIN classes c ON c.id=li.class_id
        LEFT JOIN teachers original_teacher ON original_teacher.id=li.teacher_id LEFT JOIN teachers substitute ON substitute.id=li.substitute_teacher_id
        LEFT JOIN attendance_sessions ats ON ats.lesson_instance_id=li.id
        WHERE li.id=? AND li.substitute_teacher_id IS NOT NULL AND (?='MAIN_ADMIN' OR li.substitute_teacher_id=?) LIMIT 1`).bind(id,user.role,user.teacherId).first<Record<string,unknown>>();
      if(!duty)return Response.json({error:"Substitute lesson not found or access denied."},{status:403});
      const completed=duty.attendance_status==="CLOSED";
      const roster=completed
        ?await db.prepare("SELECT student_id,student_name_snapshot AS student_name,status FROM attendance_records WHERE attendance_session_id=? ORDER BY student_name_snapshot,student_id").bind(duty.session_id).all<Record<string,unknown>>()
        :await db.prepare("SELECT s.id AS student_id,s.english_full_name AS student_name,NULL AS status FROM enrolments e JOIN students s ON s.id=e.student_id WHERE e.class_id=? AND e.status='ACTIVE' AND s.status='ACTIVE' ORDER BY s.english_full_name,s.id").bind(duty.class_id).all<Record<string,unknown>>();
      const unique=Array.from(new Map(roster.results.map(row=>[String(row.student_id),row])).values());const exported=malaysiaNow();
      const sections:Section[]=[{heading:`${String(duty.class_name)} - ${String(duty.lesson_date)} ${String(duty.start_time).slice(0,5)}-${String(duty.end_time).slice(0,5)}`,meta:[`Subject: ${String(duty.subject)}`,`Original Teacher: ${String(duty.original_teacher_name??"Unassigned")}`,`Substitute Teacher: ${String(duty.substitute_teacher_name)}`,completed?"Roster source: finalized Attendance snapshot":"Roster source: current active enrolment",`Exported in Malaysia: ${exported.date} ${exported.time}`],headers:completed?["No.","Full Name","Attendance"]:["No.","Full Name"],rows:unique.length?unique.map((student,index)=>completed?[String(index+1),String(student.student_name),String(student.status)]:[String(index+1),String(student.student_name)]):completed?[["","No students recorded",""]]:[["","No enrolled students"]],widths:completed?[42,349,120]:[42,469]}];
      const pdf=makeReportPdf("Substitute Lesson Roster",[`Exact occurrence: ${id}`],sections);
      return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-substitute-roster-${reportSlug(String(duty.class_name))}-${String(duty.lesson_date)}.pdf"`,"Cache-Control":"private, no-store"}});
    }
    if(type==="class_students"){
      const monthWindow=reportMonthWindow(month);if(!monthWindow)return Response.json({error:"Invalid report month."},{status:400});
      const {start:monthStart,end:monthEnd,label:selectedMonthLabel}=monthWindow;
      const access=user.role==="MAIN_ADMIN"?"":` AND (c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers access_team WHERE access_team.class_id=c.id AND access_team.teacher_id=?) OR EXISTS (SELECT 1 FROM class_weekly_slots access_slot JOIN class_slot_teachers access_slot_teacher ON access_slot_teacher.slot_id=access_slot.id WHERE access_slot.class_id=c.id AND access_slot_teacher.teacher_id=?))`;
      const accessValues=user.role==="MAIN_ADMIN"?[]:[user.teacherId,user.teacherId,user.teacherId];
      const selected=id==="all"?"":" AND c.id=?";
      const classes=await db.prepare(`SELECT c.id,c.name,c.subject FROM classes c WHERE c.status='ACTIVE'${access}${selected} ORDER BY c.name,c.id`).bind(...accessValues,...(id==="all"?[]:[id])).all<Record<string,unknown>>();
      if(id!=="all"&&!classes.results.length)return Response.json({error:"Class not found or access denied."},{status:403});
      const classIds=classes.results.map(row=>String(row.id));
      const details=classIds.length?await Promise.all([
        db.prepare(`SELECT ct.class_id,t.english_name FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id IN (${classIds.map(()=>"?").join(",")}) ORDER BY ct.class_id,t.english_name`).bind(...classIds).all<Record<string,unknown>>(),
        db.prepare(`SELECT ws.id,ws.class_id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,ws.assignment_mode,ws.platform_type,ws.platform_other_name,t.english_name AS teacher_name FROM class_weekly_slots ws LEFT JOIN class_slot_teachers cst ON cst.slot_id=ws.id LEFT JOIN teachers t ON t.id=cst.teacher_id WHERE ws.status='ACTIVE' AND ws.start_date<=? AND ws.class_id IN (${classIds.map(()=>"?").join(",")}) ORDER BY ws.class_id,ws.weekday,ws.start_time,ws.id`).bind(monthEnd,...classIds).all<Record<string,unknown>>(),
        db.prepare(`SELECT e.class_id,s.id,s.english_full_name FROM enrolments e JOIN students s ON s.id=e.student_id WHERE e.status='ACTIVE' AND s.status='ACTIVE' AND e.class_id IN (${classIds.map(()=>"?").join(",")}) ORDER BY e.class_id,s.english_full_name,s.id`).bind(...classIds).all<Record<string,unknown>>(),
      ]):[{results:[]},{results:[]},{results:[]}];
      const [teams,slots,enrolments]=details;const days=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];const exported=malaysiaNow();
      const sections=classes.results.map((classRow,index):Section=>{const classId=String(classRow.id);const team=teams.results.filter(row=>String(row.class_id)===classId).map(row=>String(row.english_name));const schedules=slots.results.filter(row=>String(row.class_id)===classId&&slotOccursInReportMonth(row,monthStart,monthEnd)).map(row=>`${days[Number(row.weekday)]} ${String(row.start_time).slice(0,5)}-${String(row.end_time).slice(0,5)} · ${row.assignment_mode==="TEAM"?"Teaching Team":String(row.teacher_name??"Unassigned")} · ${String(row.platform_type)==="OTHER"?String(row.platform_other_name??"Other"):String(row.platform_type).replaceAll("_"," ")}`);const uniqueStudents=Array.from(new Map(enrolments.results.filter(row=>String(row.class_id)===classId).map(row=>[String(row.id),row])).values());return{heading:String(classRow.name),meta:[`Subject: ${String(classRow.subject)}`,`Teaching Team: ${team.join(", ")||"Unassigned"}`,`Weekly Schedules (${selectedMonthLabel}): ${schedules.join("; ")||"No active Weekly Schedules"}`,`Active students: ${uniqueStudents.length}`],headers:["No.","Student Number","Full Name"],rows:uniqueStudents.length?uniqueStudents.map((student,studentIndex)=>[String(studentIndex+1),"-",String(student.english_full_name)]):[["","","No enrolled students"]],widths:[42,110,359],newPage:index>0}});
      const subject=id==="all"?(user.role==="TEACHER"?"All My Classes":"All Classes"):String(classes.results[0]?.name??"Class");
      const pdf=makeReportPdf(`Class Student List · ${selectedMonthLabel}`,[`Scope: ${subject}`,`Schedule month: ${selectedMonthLabel} · Current roster · Exported in Malaysia: ${exported.date} ${exported.time}`],sections.length?sections:[{heading:"No active Classes",headers:["No.","Student Number","Full Name"],rows:[],widths:[42,110,359]}]);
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
    const today=malaysiaNow().date;
    const conditions=["s.status='CLOSED'","li.lesson_date>=?","li.lesson_date<=?","li.lesson_date<=?","li.status NOT IN ('CANCELLED','REPLACED')","li.type IN ('REGULAR','EXTRA','REPLACEMENT')"],values:unknown[]=[start,end,today];
    // Class ownership is the authority for both a Teacher account and Main Admin's
    // effective Teacher View. Do not rely on the historical session snapshot.
    if(user.role==="TEACHER"){conditions.push("c.teacher_id=?");values.push(String(user.teacherId))}
    if(id!=="all"){conditions.push(type==="class"?"s.class_id=?":"ar.student_id=?");values.push(id)}
    const result=await db.prepare(`SELECT s.id session_id,s.class_id,ar.student_id,li.lesson_date,li.start_time,li.end_time,s.lesson_note,c.name class_name,t.english_name teacher_name,ar.student_name_snapshot student_name,ar.status FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id LEFT JOIN teachers t ON t.id=s.teacher_id WHERE ${conditions.join(" AND ")} ORDER BY c.name,ar.student_name_snapshot,li.lesson_date`).bind(...values).all<AttendanceRow>();
    const rows=result.results, sections:Section[]=[];
    if(type==="class"){
      const groups=id==="all"?Array.from(new Map(rows.map(row=>[row.class_id,{name:row.class_name,teacher:row.teacher_name,rows:rows.filter(item=>item.class_id===row.class_id)}])).values()):[{name:rows[0]?.class_name??"Class",teacher:rows[0]?.teacher_name,rows}];
      groups.forEach((group,index)=>{const summary=Array.from(group.rows.reduce((map,row)=>{const value=map.get(row.student_id)??[row.student_name,"0","0","0"];if(["PRESENT","LATE"].includes(row.status))value[1]=String(+value[1]+1);else if(row.status==="ABSENT")value[2]=String(+value[2]+1);else if(row.status==="LEAVE")value[3]=String(+value[3]+1);map.set(row.student_id,value);return map},new Map<string,string[]>()).values());sections.push({heading:`${group.name} - ${group.teacher??"Unassigned"}`,headers:["Student","Present","Absent","Leave"],rows:summary,widths:[300,70,70,71],newPage:index>0});const lessons=Array.from(new Map(group.rows.map(row=>[row.session_id,row])).values());sections.push({heading:"Attendance by Lesson",headers:["Date","P","A","L","Lesson Note"],rows:lessons.map(lesson=>{const own=group.rows.filter(row=>row.session_id===lesson.session_id);return[lesson.lesson_date,String(own.filter(row=>["PRESENT","LATE"].includes(row.status)).length),String(own.filter(row=>row.status==="ABSENT").length),String(own.filter(row=>row.status==="LEAVE").length),lesson.lesson_note??"-"]}),widths:[75,35,35,35,331]})});
    } else {
      const summary=buildStudentAttendanceSummary(rows);
      sections.push({heading:"ATTENDANCE SUMMARY",headers:["Student","Total Lessons","Present","Absent","Leave","Attendance Rate"],rows:summary.map(row=>[row.name,String(row.totalLessons),String(row.present),String(row.absent),String(row.leave),formatAttendanceRate(row.attendanceRate)]),widths:[181,72,55,52,45,106]});
      sections.push({heading:"DETAILED ATTENDANCE",headers:["Student","Date","Class","Status"],rows:rows.map(row=>[row.student_name,row.lesson_date,row.class_name,row.status]),widths:[140,80,211,80]});
    }
    const subject=id==="all"?`All ${type[0].toUpperCase()+type.slice(1)}s`:type==="class"?rows[0]?.class_name:rows[0]?.student_name; const title=`${type[0].toUpperCase()+type.slice(1)} Attendance Report`;
    const pdf=makeReportPdf(title,[`${type[0].toUpperCase()+type.slice(1)}: ${subject??"No records"}`,`Period: ${start} - ${end}`],sections.length?sections:[{heading:"No attendance records",headers:type==="student"&&id==="all"?["Student","Date","Class","Status"]:["Date","Class","Status"],rows:[],widths:type==="student"&&id==="all"?[140,80,211,80]:[100,310,101]}]);
    return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-${type}-${reportSlug(String(subject??"all"))}-${start.slice(0,7)}.pdf"`,"Cache-Control":"private, no-store"}});
  } catch(error){if(error instanceof Response)return error;return Response.json({error:"Unable to generate this PDF report."},{status:500})}
  finally{console.info("brightpath_operation_timing",{operation:"pdf_export",total_ms:Math.round(performance.now()-startedAt)})}
}
