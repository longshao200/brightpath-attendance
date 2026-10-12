import { applyAttendanceFinalization } from './attendance-occurrence.mjs';
export function applySharedSessions(data,result){
 let next=data;
 const missing=new Set((result.missingSessionIds??[]).map(String));
 next={...next,sessions:next.sessions.filter(row=>!missing.has(String(row.id)))};
 for(const saved of result.sessions??[]){
  if(saved.status==='CLOSED')next=applyAttendanceFinalization(next,{session:saved,records:(result.records??[]).filter(row=>String(row.session_id)===String(saved.id))});
  else if(saved.status==='OPEN'){
   const current=next.sessions.find(row=>String(row.id)===String(saved.id));
   const session={...current,...saved};
   next={...next,sessions:[session,...next.sessions.filter(row=>String(row.id)!==String(saved.id))],attendanceLessons:next.attendanceLessons.map(row=>String(row.occurrence_id??row.id)===String(saved.lesson_instance_id)?{...row,attendance_state:'OPEN',session_id:saved.id,session}:row)};
  }else next={...next,sessions:next.sessions.filter(row=>String(row.id)!==String(saved.id))};
 }
 if('attendanceRate' in result)next={...next,summary:{...next.summary,attendanceRate:result.attendanceRate}};
 return next;
}
