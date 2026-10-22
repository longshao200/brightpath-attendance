import {model} from './reports-v2-runtime.mjs';
export function sample(role='MAIN_ADMIN',count=3,kind='class'){
 const students=Array.from({length:count},(_,i)=>({id:`student-${i}`,name:i<2?'Same Name':`Student ${i}`}));
 const cls={id:'class',name:'Multi-slot Mathematics',schedule:[{weekday:1,start:'09:00',end:'10:00'},{weekday:4,start:'14:00',end:'15:00'}]};
 const lessons=Array.from({length:5},(_,i)=>({id:`lesson-${i}`,class_id:cls.id,class_name:cls.name,lesson_date:i<4?'2026-10-01':'2026-10-31',start_time:`${String(9+i).padStart(2,'0')}:00`,end_time:`${String(10+i).padStart(2,'0')}:00`,type:i===2?'EXTRA':'REGULAR',status:'COMPLETED',session_id:`session-${i}`,session_status:'CLOSED'}));
 const records=lessons.flatMap((l,i)=>students.flatMap((s,j)=>i===3&&j===1?[]:[{session_id:l.session_id,class_id:cls.id,student_id:s.id,student_name:s.name,status:['PRESENT','ABSENT','LATE','LEAVE'][ (i+j)%4]}]));
 const classes=kind==='student'?[cls,{id:'science',name:'Science 科学'}]:[cls];
 if(kind==='student'){lessons.push({...lessons[0],id:'science-lesson',class_id:'science',class_name:'Science 科学',lesson_date:'2026-10-15',session_id:'science-session'});records.push(...students.map(s=>({session_id:'science-session',class_id:'science',student_id:s.id,student_name:s.name,status:'PRESENT'})));}
 const report=model.buildReportsV2({user:{id:'actor',role},classes,students,teachers:[]},{type:kind,month:'2026-10',classId:'all',studentId:'all',teacherId:'all',q:''},lessons,records,classes.map(c=>({...c,students})),new Date('2026-11-01T00:00:00Z'));
 return {report,sections:model.reportsV2PdfSections(report)};
}
