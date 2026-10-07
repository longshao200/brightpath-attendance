import { getDb, requireUser } from "@/lib/server-auth";
import { buildTeacherReport, type TeacherReportClass, type TeacherReportInstance, type TeacherReportSession } from "@/lib/teacher-report-model";
import { buildStudentAttendanceSummary, formatAttendanceRate } from "@/lib/attendance-report-summary";

type AttendanceRow = { session_id:string; class_id:string; student_id:string; lesson_date:string; start_time:string; end_time:string; lesson_note:string|null; class_name:string; teacher_name:string|null; student_name:string; status:string };
type Section = { heading:string; headers:string[]; rows:string[][]; widths:number[]; newPage?:boolean; meta?:string[] };

// Class exports retain the "Student attendance summary" and "Recent completed lessons" concepts, rendered as per-Class summary and Attendance by Lesson.

function safe(value:unknown) { return String(value ?? "").replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1"); }
function utf16Hex(value:unknown) { return `FEFF${Array.from(String(value??"")).map(character=>character.charCodeAt(0).toString(16).padStart(4,"0")).join("")}`.toUpperCase(); }
function slug(value:string) { return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,60)||"all"; }
function wrap(value:unknown,width=34) { const words=String(value??"").split(/\s+/); const lines:string[]=[]; let line=""; for(const word of words){if((line+" "+word).trim().length>width&&line){lines.push(line);line=word}else line=(line+" "+word).trim()} if(line)lines.push(line); return lines.length?lines:[""]; }

function makePdf(title:string, meta:string[], sections:Section[]) {
  let y=806; const pages:string[][]=[[]]; let current=pages[0];
  // Whole strings plus an absolute text matrix prevent inherited/per-character spacing.
  const text=(value:unknown,x:number,size=9,bold=false)=>{const unicode=/[^\x20-\x7E]/.test(String(value??""));current.push(`BT /${unicode?"F3":bold?"F2":"F1"} ${size} Tf 0 Tc 0 Tw 1 0 0 1 ${x} ${y} Tm ${unicode?`<${utf16Hex(value)}>`:`(${safe(value)})`} Tj ET`)};
  const newPage=()=>{current=[];pages.push(current);y=806;text("BrightPath Tuition Centre",42,14,true);y-=24};
  text("BrightPath Tuition Centre",42,14,true); y-=25; text(title,42,16,true); y-=22;
  for(const line of meta){text(line,42,10);y-=15} y-=8;
  for(const section of sections){
    if(section.newPage && current.length) newPage(); else if(y<100)newPage();
    text(section.heading,42,11,true); y-=18;
    for(const detail of section.meta??[]){for(const line of wrap(detail,88)){text(line,42,8);y-=12}}if(section.meta?.length)y-=4;
    const header=()=>{current.push(`0.92 g 42 ${y-4} 511 18 re f 0 g`);let x=46;section.headers.forEach((h,i)=>{text(h,x,8,true);x+=section.widths[i]});y-=22};
    header();
    for(const row of section.rows){const wrapped=row.map((cell,i)=>wrap(cell,Math.max(8,Math.floor(section.widths[i]/5.1))));const height=Math.max(...wrapped.map(v=>v.length))*12+8;if(y-height<42){newPage();text(section.heading+" (continued)",42,10,true);y-=18;header()}current.push(`0.8 G 42 ${y-height+6} 511 ${height} re S`);let x=46;wrapped.forEach((lines,i)=>{lines.forEach((line,n)=>{const saved=y;y-=n*12;text(line,x,8);y=saved});x+=section.widths[i]});y-=height}
  }
  const objects:string[]=[]; const pageIds=pages.map((_,i)=>6+i*2);
  objects[1]="<< /Type /Catalog /Pages 2 0 R >>"; objects[2]=`<< /Type /Pages /Kids [${pageIds.map(id=>`${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  objects[3]="<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"; objects[4]="<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  objects[5]="<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>] >>";
  pages.forEach((page,i)=>{const pid=pageIds[i],cid=pid+1,stream=page.join("\n");objects[pid]=`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${cid} 0 R >>`;objects[cid]=`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`});
  let pdf="%PDF-1.4\n";const offsets=[0];for(let i=1;i<objects.length;i++){offsets[i]=pdf.length;pdf+=`${i} 0 obj\n${objects[i]}\nendobj\n`}const xref=pdf.length;pdf+=`xref\n0 ${objects.length}\n0000000000 65535 f \n`;for(let i=1;i<objects.length;i++)pdf+=`${String(offsets[i]).padStart(10,"0")} 00000 n \n`;pdf+=`trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;return new TextEncoder().encode(pdf);
}

function malaysiaNow(){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kuala_Lumpur",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date());const part=(key:string)=>parts.find(value=>value.type===key)?.value??"00";return{date:`${part("year")}-${part("month")}-${part("day")}`,time:`${part("hour")}:${part("minute")}`}}

export async function GET(request:Request) {
  const startedAt=performance.now();
  try {
    const user=await requireUser(request); const db=getDb(); const p=new URL(request.url).searchParams; const type=p.get("type")??"class",id=p.get("id")??"all",start=p.get("start"),end=p.get("end"),month=p.get("month");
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
      const pdf=makePdf("Substitute Lesson Roster",[`Exact occurrence: ${id}`],sections);
      return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-substitute-roster-${slug(String(duty.class_name))}-${String(duty.lesson_date)}.pdf"`,"Cache-Control":"private, no-store"}});
    }
    if(type==="class_students"){
      if(!month||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return Response.json({error:"Select a valid roster month."},{status:400});
      const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate();
      const scheduleEnd=`${month}-${String(monthEnd).padStart(2,"0")}`;
      const monthLabel=new Intl.DateTimeFormat("en-MY",{month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(`${month}-01T00:00:00Z`));
      const access=user.role==="MAIN_ADMIN"?"":` AND (c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers access_team WHERE access_team.class_id=c.id AND access_team.teacher_id=?) OR EXISTS (SELECT 1 FROM class_weekly_slots access_slot JOIN class_slot_teachers access_slot_teacher ON access_slot_teacher.slot_id=access_slot.id WHERE access_slot.class_id=c.id AND access_slot_teacher.teacher_id=?))`;
      const accessValues=user.role==="MAIN_ADMIN"?[]:[user.teacherId,user.teacherId,user.teacherId];
      const selected=id==="all"?"":" AND c.id=?";
      const classes=await db.prepare(`SELECT c.id,c.name,c.subject FROM classes c WHERE c.status='ACTIVE' AND ((EXISTS (SELECT 1 FROM class_weekly_slots applicable WHERE applicable.class_id=c.id AND applicable.status='ACTIVE' AND COALESCE(applicable.start_date,c.start_date)<=?)) OR (NOT EXISTS (SELECT 1 FROM class_weekly_slots any_slot WHERE any_slot.class_id=c.id AND any_slot.status='ACTIVE') AND c.start_date<=?))${access}${selected} ORDER BY c.name,c.id`).bind(scheduleEnd,scheduleEnd,...accessValues,...(id==="all"?[]:[id])).all<Record<string,unknown>>();
      if(id!=="all"&&!classes.results.length)return Response.json({error:"Class not found or access denied."},{status:403});
      const classIds=classes.results.map(row=>String(row.id));
      const details=classIds.length?await Promise.all([
        db.prepare(`SELECT ct.class_id,t.english_name FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id IN (${classIds.map(()=>"?").join(",")}) ORDER BY ct.class_id,t.english_name`).bind(...classIds).all<Record<string,unknown>>(),
        db.prepare(`SELECT ws.id,ws.class_id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,ws.assignment_mode,ws.platform_type,ws.platform_other_name,t.english_name AS teacher_name FROM class_weekly_slots ws LEFT JOIN class_slot_teachers cst ON cst.slot_id=ws.id LEFT JOIN teachers t ON t.id=cst.teacher_id WHERE ws.status='ACTIVE' AND ws.start_date<=? AND ws.class_id IN (${classIds.map(()=>"?").join(",")}) ORDER BY ws.class_id,ws.weekday,ws.start_time,ws.id`).bind(scheduleEnd,...classIds).all<Record<string,unknown>>(),
        db.prepare(`SELECT e.class_id,s.id,s.english_full_name FROM enrolments e JOIN students s ON s.id=e.student_id WHERE e.status='ACTIVE' AND s.status='ACTIVE' AND e.class_id IN (${classIds.map(()=>"?").join(",")}) ORDER BY e.class_id,s.english_full_name,s.id`).bind(...classIds).all<Record<string,unknown>>(),
      ]):[{results:[]},{results:[]},{results:[]}];
      const [teams,slots,enrolments]=details;const days=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];const exported=malaysiaNow();
      const sections=classes.results.map((classRow,index):Section=>{const classId=String(classRow.id);const team=teams.results.filter(row=>String(row.class_id)===classId).map(row=>String(row.english_name));const schedules=slots.results.filter(row=>String(row.class_id)===classId).map(row=>`${days[Number(row.weekday)]} ${String(row.start_time).slice(0,5)}-${String(row.end_time).slice(0,5)} · ${row.assignment_mode==="TEAM"?"Teaching Team":String(row.teacher_name??"Legacy assignment")} · ${String(row.platform_type)==="OTHER"?String(row.platform_other_name??"Other"):String(row.platform_type).replaceAll("_"," ")}`);const uniqueStudents=Array.from(new Map(enrolments.results.filter(row=>String(row.class_id)===classId).map(row=>[String(row.id),row])).values());return{heading:String(classRow.name),meta:[`Subject: ${String(classRow.subject)}`,`Roster: Current roster (not a historical snapshot)`,`Month: ${monthLabel}`,`Teaching Team: ${team.join(", ")||"Unassigned"}`,`Weekly Schedules: ${schedules.join("; ")||"No active Weekly Schedules in this month"}`,`Active students: ${uniqueStudents.length}`,`Exported in Malaysia: ${exported.date} ${exported.time}`],headers:["No.","Student Number","Full Name"],rows:uniqueStudents.length?uniqueStudents.map((student,studentIndex)=>[String(studentIndex+1),"-",String(student.english_full_name)]):[["","","No enrolled students"]],widths:[42,110,359],newPage:index>0}});
      const subject=id==="all"?(user.role==="TEACHER"?"All My Classes":"All Classes"):String(classes.results[0]?.name??"Class");
      const pdf=makePdf(`Class Student List - ${monthLabel}`,[`Scope: ${subject}`,`Current roster · Selected month: ${monthLabel} · Exported in Malaysia: ${exported.date} ${exported.time}`],sections.length?sections:[{heading:"No applicable Classes",headers:["No.","Student Number","Full Name"],rows:[],widths:[42,110,359]}]);
      return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-class-student-list-${slug(subject)}-${month}.pdf"`,"Cache-Control":"private, no-store"}});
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
      const subject=id==="all"?"All Teachers":groups[0]?.name??"Teacher"; const pdf=makePdf("Teacher Attendance Report",[`Teacher: ${subject}`,`Period: ${start} - ${end}`],sections.length?sections:[{heading:"No lessons",headers:["Class","Lessons","Completed","Not Completed"],rows:[],widths:[270,80,85,76]}]);
      return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-teacher-${slug(subject)}-${start.slice(0,7)}.pdf"`,"Cache-Control":"private, no-store"}});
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
    const pdf=makePdf(title,[`${type[0].toUpperCase()+type.slice(1)}: ${subject??"No records"}`,`Period: ${start} - ${end}`],sections.length?sections:[{heading:"No attendance records",headers:type==="student"&&id==="all"?["Student","Date","Class","Status"]:["Date","Class","Status"],rows:[],widths:type==="student"&&id==="all"?[140,80,211,80]:[100,310,101]}]);
    return new Response(pdf,{headers:{"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="brightpath-${type}-${slug(String(subject??"all"))}-${start.slice(0,7)}.pdf"`,"Cache-Control":"private, no-store"}});
  } catch(error){if(error instanceof Response)return error;return Response.json({error:"Unable to generate this PDF report."},{status:500})}
  finally{console.info("brightpath_operation_timing",{operation:"pdf_export",total_ms:Math.round(performance.now()-startedAt)})}
}
