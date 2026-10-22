import {buildAttendanceHealth, type AttendanceHealth, type HealthFilter} from './attendance-health';
import { attendanceMarker } from './attendance-status.mjs';
import { reportMonthWindow } from './report-month.mjs';
export type TeacherView = 'completed'|'review'|'all';
export type ReportSchedule = {weekday:number;start:string;end:string};
export type ReportKind = 'class_students'|'student'|'class'|'teacher'|'health';
export type ReportConfig = {type:ReportKind;month:string;classId:string;studentId:string;teacherId:string;q:string;healthStatus?:HealthFilter;teacherView?:TeacherView};
export type ReportEntity = {id:string;name:string;status?:string;preferredName?:string;schedule?:ReportSchedule[]};
export type ReportOptions = {user:{id:string;role:string;teacherId?:string|null};classes:ReportEntity[];students:ReportEntity[];teachers:ReportEntity[]};
export type ReportRow = Record<string,unknown>;
export type ReportMatrix = {id:string;name:string;days:string[];dates:string[];rows:{id:string;name:string;cells:{value:string;detail:string;marks:{number:number;status:string}[]}[]}[];lessonTimes:{date:string;number:number;className:string;time:string}[];notes:{date:string;note:string}[];times:string};
export type TeachingRecord = {id:string;classId:string;className:string;date:string;number:number;reference:string;regularId:string;start:string;end:string;type:string;status:string;minutes:number;completed:boolean};
export type ReportGroup = ReportEntity & {students?:ReportEntity[];matrix?:ReportMatrix;calendar?:ReportMatrix;lessonNotes?:{id:string;date:string;type:string;note:string}[];records?:TeachingRecord[];summary?:{completed:number;minutes:number;classes:number}};
export type ReportSnapshot = {config:ReportConfig;title:string;monthLabel:string;filterSummary:string;groups:ReportGroup[];disclaimer:string;health?:AttendanceHealth};
export const REPORT_TITLES = {class_students:'Student List',student:'Student Attendance',class:'Class Attendance',teacher:'Teacher Attendance',health:'Attendance Health'};
export function malaysiaReportMonth(now=new Date()){const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit'}).formatToParts(now);return `${p.find(v=>v.type==='year')!.value}-${p.find(v=>v.type==='month')!.value}`;}
export function reportConfig(p:URLSearchParams):ReportConfig {
 const type=p.get('type')??'class_students';
 if(!['class_students','student','class','teacher','health'].includes(type))throw Response.json({error:'Invalid report type.'},{status:400});
 const month=p.get('month')??malaysiaReportMonth();
 if(!reportMonthWindow(month))throw Response.json({error:'Select a valid report month.'},{status:400});
 const healthStatus=p.get('healthStatus')??'all';
 if(type==='health'&&!['all','healthy','watch','at-risk'].includes(healthStatus))throw Response.json({error:'Select a valid health status.'},{status:400});
 const teacherView=p.get('teacherView')??'completed';
 if(type==='teacher'&&!['completed','review','all'].includes(teacherView))throw Response.json({error:'Select a valid teaching report view.'},{status:400});
 return {...(type==='teacher'?{teacherView:teacherView as TeacherView}:{}),...(type==='health'?{healthStatus:healthStatus as HealthFilter}:{}),type:type as ReportKind,month,classId:p.get('classId')??'all',studentId:p.get('studentId')??'all',teacherId:p.get('teacherId')??'all',q:(p.get('q')??'').trim().slice(0,200)};
}
export function reportParams(c:ReportConfig){return new URLSearchParams(Object.entries(c).filter(([,value])=>value!==undefined));}
const value=(r:ReportRow,k:string)=>{const text=String(r[k]??'');return ['lesson_date','regular_date'].includes(k)?text.slice(0,10):text;};
const compare=(a:ReportEntity,b:ReportEntity)=>a.name.localeCompare(b.name,'en')||a.id.localeCompare(b.id,'en');
const time=(r:ReportRow,k:string)=>value(r,k).slice(0,5);
const stamp=(r:ReportRow)=>`${value(r,'lesson_date')}:${time(r,'start_time')}:${time(r,'end_time')}:${value(r,'class_slot_id')}:${value(r,'id')}`;
const validType=(r:ReportRow)=>['REGULAR','REPLACEMENT','EXTRA'].includes(value(r,'type'));
const cancelled=(r:ReportRow)=>['CANCELLED','REPLACED','REJECTED'].includes(value(r,'status'));
const canonical=(r:ReportRow)=>value(r,'type')==='REPLACEMENT'&&r.regular_reference?value(r,'regular_reference'):value(r,'id');
const eligible=(r:ReportRow,now:Date)=>validType(r)&&!cancelled(r)&&r.session_status==='CLOSED'&&Date.parse(`${value(r,'lesson_date')}T${time(r,'start_time')}:00+08:00`)<=now.getTime();
export function scheduledMinutes(start:string,end:string){const mins=(v:string)=>Number(v.slice(0,2))*60+Number(v.slice(3,5));const n=(mins(end)-mins(start)+1440)%1440;return Number.isFinite(n)?n:0;}
export function reportDisplayDate(date:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date.slice(0,10)))return '—';
 return new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(`${date.slice(0,10)}T00:00:00Z`));
}
export function reportDisplayTime(time:string){const [hour,minute]=time.slice(0,5).split(':').map(Number);return Number.isInteger(hour)&&Number.isInteger(minute)?`${hour%12||12}:${String(minute).padStart(2,'0')} ${hour<12?'AM':'PM'}`:'—';}
export function teachingRecords(records:TeachingRecord[],view:TeacherView='completed'){
 return records.filter(r=>view==='all'||(view==='completed'?r.completed:['CANCELLED','REPLACED','REJECTED','Open','Unrecorded'].includes(r.status)));
}
export function teachingType(record:TeachingRecord){const label=record.type==='REPLACEMENT'?'Replacement':record.type==='EXTRA'?'Extra':'Regular';return record.type==='REPLACEMENT'&&record.reference?`${label} · Original ${reportDisplayDate(record.reference.replace(/^Regular /,''))}`:label;}
export function teachingStatus(status:string){return ({CANCELLED:'Cancelled',REPLACED:'Replaced',REJECTED:'Rejected'} as Record<string,string>)[status]??status;}
export function buildReportsV2(options:ReportOptions,config:ReportConfig,lessons:ReportRow[],records:ReportRow[],rosters:{id:string;name:string;students:ReportEntity[]}[],now=new Date()):ReportSnapshot {
 const window=reportMonthWindow(config.month)!;
 const classes=options.classes.filter(c=>config.classId==='all'||c.id===config.classId);
 const ids=new Set(classes.map(c=>c.id));
 const own=lessons.filter(l=>ids.has(value(l,'class_id'))&&validType(l)&&value(l,'lesson_date')>=window.start&&value(l,'lesson_date')<=window.end).sort((a,b)=>stamp(a).localeCompare(stamp(b),'en'));
 const winners=new Map<string,ReportRow>();
 // An exact source relationship, never date/name similarity, defines fulfilment.
 // A completed replacement outside this month is signalled by the scoped SQL read.
 for(const l of own.filter(l=>!cancelled(l)&&!l.superseded_by_completed)){
  const key=`${value(l,'class_id')}:${canonical(l)}`,old=winners.get(key);
  if(!old||eligible(l,now)&&(!eligible(old,now)||l.type==='REPLACEMENT'))winners.set(key,l);
 }
 const effective=[...winners.values()].sort((a,b)=>stamp(a).localeCompare(stamp(b),'en'));
 const numbers=new Map<string,number>();
 for(const c of classes)effective.filter(l=>value(l,'class_id')===c.id).forEach((l,i)=>numbers.set(value(l,'id'),i+1));
 const chosen=new Set(effective.filter(l=>eligible(l,now)).map(l=>value(l,'session_id')));
 const marks=new Map<string,string>();
 for(const r of records)if(chosen.has(value(r,'session_id'))){const mark=attendanceMarker(r.status);if(mark)marks.set(`${value(r,'session_id')}:${value(r,'student_id')}`,mark);}
 const rosterByClass=new Map(rosters.map(c=>[c.id,c.students]));
 const matrix=(id:string,name:string,kind:'class'|'student',calendar=config.type==='class'):ReportMatrix=>{
  const relevant=kind==='class'?effective.filter(l=>value(l,'class_id')===id):effective;
  const classIds=kind==='class'?[id]:classes.filter(c=>(rosterByClass.get(c.id)??[]).some(s=>s.id===id)||records.some(r=>value(r,'class_id')===c.id&&value(r,'student_id')===id)).map(c=>c.id);
  const visible=relevant.filter(l=>classIds.includes(value(l,'class_id')));
  const entities=kind==='class'?[...new Map([...(rosterByClass.get(id)??[]),...records.filter(r=>value(r,'class_id')===id&&chosen.has(value(r,'session_id'))).map(r=>({id:value(r,'student_id'),name:value(r,'student_name')}))].map(e=>[e.id,e])).values()].sort(compare):classes.filter(c=>classIds.includes(c.id));
  // Screen calendars and existing PDF projections share the same eligible marks.
  const count=calendar?Number(window.end.slice(8,10)):Math.max(0,...visible.map(l=>numbers.get(value(l,'id'))??0));
  const days=Array.from({length:count},(_,i)=>String(i+1));
  const dates=days.map(n=>calendar?`${config.month}-${n.padStart(2,'0')}`:`Lesson ${n}`);
  return {id,name,days,dates,rows:entities.map(e=>({id:e.id,name:e.name,cells:days.map((n,index)=>{
   const matching=visible.filter(l=>(calendar?value(l,'lesson_date')===dates[index]:numbers.get(value(l,'id'))===Number(n))&&(kind==='class'||value(l,'class_id')===e.id));
   const entries=matching.flatMap(lesson=>{
    const mark=marks.get(`${value(lesson,'session_id')}:${kind==='class'?e.id:id}`);
    return mark?[{number:numbers.get(value(lesson,'id'))!,status:mark}]:[];
   });
   return {value:entries.map(mark=>mark.status).join(' / '),marks:entries,detail:matching.map(lesson=>{
    const mark=marks.get(`${value(lesson,'session_id')}:${kind==='class'?e.id:id}`);
    return `${value(lesson,'lesson_date')} · ${time(lesson,'start_time')}–${time(lesson,'end_time')} · ${value(lesson,'type').toLowerCase()}${calendar&&mark?` · ${mark}`:''}`;
   }).join('\n')};
  })})),lessonTimes:visible.map(l=>({date:value(l,'lesson_date'),number:numbers.get(value(l,'id'))!,className:value(l,'class_name'),time:`${time(l,'start_time')}–${time(l,'end_time')} · ${value(l,'type').toLowerCase()}${l.regular_date?` · linked Regular ${value(l,'regular_date')}`:''}`})),notes:[],times:visible.length?'MYT':''};
 };
 let groups:ReportGroup[]=[];
 if(config.type==='class_students')groups=rosters.filter(c=>ids.has(c.id)).map(c=>({...c,students:c.students.filter(s=>s.name.toLocaleLowerCase('en').includes(config.q.toLocaleLowerCase('en')))})).filter(c=>!config.q||c.students.length>0);
 if(config.type==='class'||config.type==='health')groups=classes.map(c=>({...c,matrix:matrix(c.id,c.name,'class'),...(config.type==='class'?{lessonNotes:[...new Map(effective.filter(l=>value(l,'class_id')===c.id&&eligible(l,now)&&l.session_id).map(l=>[value(l,'session_id'),{id:value(l,'session_id'),date:value(l,'lesson_date'),type:value(l,'type'),note:value(l,'lesson_note')}])).values()]}:{})}));
 if(config.type==='student')groups=options.students.filter(s=>config.studentId==='all'||s.id===config.studentId).map(s=>({...s,matrix:matrix(s.id,s.name,'student'),calendar:matrix(s.id,s.name,'student',true)})).filter(s=>s.matrix!.rows.length>0);
 if(config.type==='teacher'){
  const teachers=options.teachers.filter(t=>config.teacherId==='all'||t.id===config.teacherId);
  groups=teachers.map(t=>{
   const details=own.filter(l=>value(l,'actual_teacher_id')===t.id).map(l=>{
    const counted=eligible(l,now)&&chosen.has(value(l,'session_id'));
    const status=cancelled(l)?value(l,'status'):l.session_status==='CLOSED'?(counted?'Completed':'Completed · excluded from totals'):l.session_status==='OPEN'?'Open':Date.parse(`${value(l,'lesson_date')}T${time(l,'start_time')}:00+08:00`)>now.getTime()?'Upcoming':'Unrecorded';
    return {id:value(l,'id'),classId:value(l,'class_id'),className:value(l,'class_name'),date:value(l,'lesson_date'),number:numbers.get(value(l,'id'))??0,reference:l.regular_date?`Regular ${value(l,'regular_date')}`:'',regularId:canonical(l),start:time(l,'start_time'),end:time(l,'end_time'),type:value(l,'type'),status,minutes:scheduledMinutes(time(l,'start_time'),time(l,'end_time')),completed:counted};
   });
   const completed=details.filter(r=>r.completed);
   return {...t,records:details,summary:{completed:completed.length,minutes:completed.reduce((n,r)=>n+r.minutes,0),classes:new Set(completed.map(r=>r.classId)).size}};
  });
 }
 const classLabel=config.classId==='all'?(options.user.role==='TEACHER'?'All My Classes':'All Classes'):classes[0]?.name??'Class';
 const selected= config.type==='student'?(config.studentId==='all'?'All Students':options.students.find(s=>s.id===config.studentId)?.name):config.type==='teacher'?(config.teacherId==='all'?'All Teachers':options.teachers.find(t=>t.id===config.teacherId)?.name):null;
 const health=config.type==='health'?buildAttendanceHealth(groups,config.healthStatus??'all'):undefined;
 return {...(health?{health}:{}),config,title:REPORT_TITLES[config.type],monthLabel:window.label,filterSummary:[selected,config.type!=='teacher'?classLabel:null,config.type==='class_students'&&config.q?`Student search: ${config.q}`:config.type==='health'?`Health: ${config.healthStatus==='all'||!config.healthStatus?'All':config.healthStatus==='at-risk'?'At Risk':config.healthStatus==='healthy'?'Healthy':'Watch'}`:null].filter(Boolean).join(' · '),groups:health?[]:groups,disclaimer:config.type==='health'?'Completed monthly P/A records only, using Malaysia time (MYT). Late/Leave retain existing report semantics. No reliable records means Insufficient Data.':config.type==='class_students'?'':config.type==='teacher'?'Teaching hours are scheduled duration of completed occurrences, not verified payroll or clock-in hours.':config.type==='class'?'P = Present · A = Absent · Blank = no recorded mark. Malaysia (MYT).':'P = Present · A = Absent · Blank = no recorded mark. Lesson numbers are scoped to each Class. Malaysia (MYT).'};
}
export function reportsV2PdfSections(report:ReportSnapshot){
 const sections:{heading:string;headers:string[];rows:string[][];widths:number[];newPage?:boolean;meta?:string[];calendar?:boolean}[]=[];
 for(const [index,g] of report.groups.entries()){
  if(report.config.type==='class_students'){sections.push({heading:g.name,newPage:index>0,headers:['No.','Student Name'],rows:g.students!.length?g.students!.map((s,i)=>[String(i+1),s.name]):[['','No enrolled students']],widths:[45,466]});continue;}
  if(report.config.type==='teacher'){
   const s=g.summary!,records=teachingRecords(g.records!,report.config.teacherView),view=report.config.teacherView??'completed';
   sections.push({heading:g.name,newPage:index>0,meta:[`Completed Lessons: ${s.completed} · Teaching Hours: ${(s.minutes/60).toFixed(2)} · Classes Taught: ${s.classes}`,`View: ${view==='completed'?'Completed':view==='review'?'Needs Review':'All Records'}`],headers:['Date','Class','Time (MYT)','Type','Status','Duration'],widths:[85,170,130,160,140,73],rows:records.length?records.map(r=>[reportDisplayDate(r.date),r.className,`${reportDisplayTime(r.start)} – ${reportDisplayTime(r.end)}`,teachingType(r),teachingStatus(r.status),`${r.minutes} min`]):[['No records in this view.','','','','','']]});continue;
  }
  // PDF-only calendar projection; the interactive Student lesson matrix is unchanged.
  const m=report.config.type==='student'?g.calendar!:g.matrix!;
  const schedule=(g.schedule??[]).map(s=>`${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][s.weekday]}, ${s.start}–${s.end}`).join('; ');
  const heading=report.config.type==='class'?`${g.name} | Regular: ${schedule||'Not available'} | ${report.monthLabel}`:`${g.name} | ${report.monthLabel}`;
  sections.push({heading,calendar:true,newPage:index>0,headers:[report.config.type==='class'?'Student Name':'Class Name',...m.days],widths:m.days.length?[190,...m.days.map(()=> (758-190)/m.days.length)]:[758],rows:m.rows.map(r=>[r.name,...r.cells.map(c=>c.marks.map(mark=>mark.status).join('\n'))]),meta:index===0?['P = Present; A = Absent; blank = no recorded mark. Same-day marks: chronological, top to bottom (MYT).']:[]});
 }
 return sections.length?sections:[{heading:'No matching records',headers:['Report'],rows:[['No records match these filters.']],widths:[report.config.type==='class_students'?511:758]}];
}
