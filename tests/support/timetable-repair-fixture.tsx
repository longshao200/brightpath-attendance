import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {TeacherTimetable} from '../../components/teacher-timetable';
import {TeacherWeeklyBoard} from '../../components/teacher-weekly-board';
const mode=new URLSearchParams(location.search).get('mode')||'normal';
const count=mode==='dense'?12:mode==='stabilization'?2:1;
const role=new URLSearchParams(location.search).get('role')==='MAIN_ADMIN'?'MAIN_ADMIN':'TEACHER';
const rows=Array.from({length:7*count},(_,i)=>({occurrence_key:`qa-${i}`,class_id:`qa-${i}`,class_name:mode==='short'?`QA ${i} 长课程名称 Mathematics enrichment`:`QA ${i} 数学`,subject:'Fixture mathematics',teacher_id:'qa',teacher_name:'QA Teacher',lesson_date:`2026-10-${String(5+Math.floor(i/count)).padStart(2,'0')}`,start_time:mode==='wide'?(i===0?'01:00':'23:00'):'14:00',end_time:mode==='wide'?(i===0?'02:00':'23:59'):mode==='short'?'14:30':'15:00',platform_type:'OTHER',type:mode==='stabilization'?['REGULAR','REPLACEMENT','EXTRA'][i%3]:'REGULAR',status:mode==='stabilization'&&i%5===4?'CANCELLED':'ACTIVE'}));
function App(){const [week,setWeek]=useState('2026-10-05');return mode==='dashboard'?<TeacherWeeklyBoard teacherId="qa" teachers={[]} classes={[]} upcoming={rows} attendanceLessons={[]} weekStart={week} setWeekStart={setWeek} openClass={()=>{}} openLesson={async()=>false}/>:<TeacherTimetable role={role} effectiveTeacherId="qa" setTeacherId={()=>{}} teachers={[{id:'qa',english_name:'QA Teacher'}]} classes={[]} upcoming={rows} attendanceLessons={[]} weekStart={week} setWeekStart={setWeek}/>}
createRoot(document.getElementById('root')!).render(<App/>);
