import {buildStudentAttendanceSummary} from './attendance-report-summary';
import type {ReportGroup} from './reports-v2-model';

export const HEALTH_LEVELS = ['Healthy', 'Watch', 'At Risk'] as const;
export type HealthLevel = typeof HEALTH_LEVELS[number] | 'Insufficient Data';
export type HealthFilter = 'all' | 'healthy' | 'watch' | 'at-risk';
export type HealthRecord = {number:number;date:string;time:string;status:'P'|'A'};
export type HealthStudent = {
  studentId:string;name:string;classId:string;className:string;
  present:number;total:number;percentage:number|null;level:HealthLevel;
  consecutiveAbsences:number;records:HealthRecord[];
};
export type AttendanceHealth = {
  students:HealthStudent[];
  distribution:{level:typeof HEALTH_LEVELS[number];count:number}[];
  insufficient:number;
};
export type HealthRanking = 'lowest'|'highest'|'consecutive';
export function healthLevel(present:number,total:number):HealthLevel {
  if(!total)return 'Insufficient Data';
  // Classify the actual ratio, never a rounded display percentage.
  return present*100>=total*80?'Healthy':present*100>=total*60?'Watch':'At Risk';
}
export function matchesHealth(level:HealthLevel,filter:HealthFilter){
  return filter==='all'||level.toLowerCase().replaceAll(' ','-')===filter;
}
export function rankHealthStudents(students:HealthStudent[],ranking:HealthRanking){
  return [...students].sort((a,b)=>{
    if(a.percentage===null||b.percentage===null){if(a.percentage!==b.percentage)return a.percentage===null?1:-1;}
    const rate=(a.present/(a.total||1))-(b.present/(b.total||1));
    return (ranking==='consecutive'?b.consecutiveAbsences-a.consecutiveAbsences||rate:ranking==='highest'?-rate:rate)
      ||a.name.localeCompare(b.name,'en')||a.className.localeCompare(b.className,'en')||a.studentId.localeCompare(b.studentId)||a.classId.localeCompare(b.classId);
  });
}
export function buildAttendanceHealth(groups:ReportGroup[],filter:HealthFilter='all'):AttendanceHealth {
  const students:HealthStudent[]=[],combined=new Map<string,{present:number;total:number}>();
  for(const group of groups){
    const matrix=group.matrix!;
    for(const row of matrix.rows){
      const records:HealthRecord[]=row.cells.flatMap((cell,index)=>{
        if(cell.value!=='P'&&cell.value!=='A')return [];
        const lesson=matrix.lessonTimes.find(l=>l.number===index+1)!;
        return [{number:index+1,date:lesson.date,time:lesson.time,status:cell.value as 'P'|'A'}];
      });
      const summary=buildStudentAttendanceSummary(records.map(r=>({student_id:row.id,student_name:row.name,status:r.status==='P'?'PRESENT':'ABSENT'})))[0];
      const present=summary?.present??0,total=summary?.totalLessons??0;
      let streak=0,longest=0;
      for(const record of records){streak=record.status==='A'?streak+1:0;longest=Math.max(longest,streak);}
      students.push({studentId:row.id,name:row.name,classId:group.id,className:group.name,present,total,percentage:total?summary.attendanceRate:null,level:healthLevel(present,total),consecutiveAbsences:longest,records});
      const existing=combined.get(row.id)??{present:0,total:0};
      existing.present+=present;existing.total+=total;combined.set(row.id,existing);
    }
  }
  const levels=[...combined.values()].map(s=>healthLevel(s.present,s.total));
  return {
    students:rankHealthStudents(students.filter(s=>matchesHealth(s.level,filter)),'lowest'),
    distribution:HEALTH_LEVELS.map(level=>({level,count:matchesHealth(level,filter)?levels.filter(l=>l===level).length:0})),
    insufficient:filter==='all'?levels.filter(l=>l==='Insufficient Data').length:0,
  };
}
