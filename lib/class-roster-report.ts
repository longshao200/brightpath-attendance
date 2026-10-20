import {classRosterStudents} from "./class-roster-order.mjs";
import { getDb } from './server-auth';
export type RosterClass = {id:string;name:string;students:{id:string;name:string}[]};
export async function classRosterReport(db:ReturnType<typeof getDb>, user:{role:string;teacherId?:string|null}, id:string,includePreferredNames=false):Promise<RosterClass[]> {
  const access=user.role==='MAIN_ADMIN'?'':` AND (c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))`;
  const values=user.role==='MAIN_ADMIN'?[]:[user.teacherId,user.teacherId];
  const classes=await db.prepare(`SELECT c.id,c.name FROM classes c WHERE c.status='ACTIVE'${access}${id==='all'?'':' AND c.id=?'} ORDER BY c.name,c.id`).bind(...values,...(id==='all'?[]:[id])).all<{id:string;name:string}>();
  if(id!=='all'&&!classes.results.length)throw Response.json({error:'Class not found or access denied.'},{status:403});
  // Same identity and deterministic ordering for page, PDF and workbook.
  const enrolments=await db.prepare(`SELECT DISTINCT e.class_id,s.id,s.english_full_name AS name${includePreferredNames?',s.preferred_name':''} FROM enrolments e JOIN students s ON s.id=e.student_id JOIN classes c ON c.id=e.class_id WHERE e.status='ACTIVE' AND s.status='ACTIVE' AND c.status='ACTIVE'${access}${id==='all'?'':' AND c.id=?'} ORDER BY s.english_full_name,s.id`).bind(...values,...(id==='all'?[]:[id])).all<{class_id:string;id:string;name:string;preferred_name?:string|null}>();
  return classes.results.sort((a,b)=>a.name.localeCompare(b.name,"en")||a.id.localeCompare(b.id,"en")).map(row=>({...row,students:classRosterStudents(enrolments.results.filter(student=>student.class_id===row.id).map(student=>({...student,name:includePreferredNames&&student.preferred_name?.trim()?`${student.name} · ${student.preferred_name.trim()}`:student.name})))}));
}
