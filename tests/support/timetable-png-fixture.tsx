import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {TeacherTimetable} from '../../components/teacher-timetable';
const params=new URLSearchParams(location.search),role=params.get('role')==='MAIN_ADMIN'?'MAIN_ADMIN':'TEACHER',mode=params.get('mode')??'normal';
const count=mode==='dense'?8:2;
const teachers=[{id:'alice',english_name:'Alice'},{id:'bob',english_name:'Bob'}];
const classes=[{id:'shared',name:'Shared Mathematics 数学',teacher_id:'alice',teaching_team_ids:['alice','bob']},{id:'private',name:'Bob Science',teacher_id:'bob',teaching_team_ids:['bob']}];
const rows=mode==='empty'?[]:Array.from({length:7*count},(_,i)=>({occurrence_key:`lesson-${i}`,class_id:i%4===3?'private':'shared',class_slot_id:`slot-${i%2}`,subject:i%4===3?'Science':'Mathematics',teacher_id:i%2?'bob':'alice',teacher_name:i%2?'Bob':'Alice',lesson_date:`2026-10-${String(5+Math.floor(i/count)).padStart(2,'0')}`,start_time:mode==='wide'?(i===0?'01:00':'23:00'):'14:00',end_time:mode==='wide'?(i===0?'02:00':'23:59'):mode==='short'?'14:30':'16:00',platform_type:i%3===0?'ZOOM':'OTHER',type:['REGULAR','EXTRA','REPLACEMENT'][i%3],occurrence_status:i%5===4?'CANCELLED':'ACTIVE',substitute_teacher_id:i===0?'bob':null}));
function App(){const [week,setWeek]=useState('2026-10-05'),[teacher,setTeacher]=useState(role==='MAIN_ADMIN'?'ALL':'alice');return <TeacherTimetable role={role} effectiveTeacherId={teacher} setTeacherId={setTeacher} teachers={teachers} classes={classes} upcoming={rows} attendanceLessons={[]} weekStart={week} setWeekStart={setWeek}/>;}
createRoot(document.getElementById('root')!).render(<App/>);
