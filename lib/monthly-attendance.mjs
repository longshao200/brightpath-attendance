import { attendanceMarker } from './attendance-status.mjs';
import { reportMonthWindow } from './report-month.mjs';
const compare = (a,b) => String(a).localeCompare(String(b), 'en');
export function effectiveAttendance(rows, start, end, today) {
  const unique = new Map();
  for (const row of rows) {
    const date = String(row.lesson_date);
    if (date < start || date > end || date > today ||
        (row.session_status && row.session_status !== 'CLOSED') ||
        ['CANCELLED','REPLACED'].includes(String(row.lesson_status ?? row.occurrence_status)) ||
        !attendanceMarker(row.status)) continue;
    unique.set(`${row.session_id}:${row.student_id}`, row);
  }
  return [...unique.values()].sort((a,b) => compare(a.lesson_date,b.lesson_date) || compare(a.start_time,b.start_time) || compare(a.end_time,b.end_time) || compare(a.occurrence_id ?? a.session_id,b.occurrence_id ?? b.session_id) || compare(a.student_id,b.student_id));
}
export function monthlyAttendance(rows, kind, month, today, entities = [], lessons = []) {
  const window = reportMonthWindow(month);
  if (!window) return [];
  const records = effectiveAttendance(rows, window.start, window.end, today);
  const days = Array.from({length: Number(window.end.slice(8))}, (_,i)=>String(i+1));
  const opposite = kind === 'class' ? 'student' : 'class';
  const groups = new Map(entities.map(entity=>[String(entity.id), {id:String(entity.id),name:String(entity.name),records:[]} ]));
  for (const row of records) {
    const id = String(row[`${kind}_id`]);
    const group = groups.get(id) ?? {id,name:String(row[`${kind}_name`]),records:[]};
    group.records.push(row); groups.set(id,group);
  }
  const noteLessons=lessons.filter(row=>String(row.lesson_date)>=window.start && String(row.lesson_date)<=window.end && String(row.lesson_date)<=today && (row.status==='CLOSED'||row.session_status==='CLOSED') && !['CANCELLED','REPLACED'].includes(String(row.lesson_status)));
  if(kind==='class')for(const row of noteLessons){const id=String(row.class_id);if(!groups.has(id))groups.set(id,{id,name:String(row.class_name),records:[]});}
  return [...groups.values()].sort((a,b)=>compare(a.name,b.name)||compare(a.id,b.id)).map(group=>{
    const sessions = [...new Map([...group.records,...(kind==='class'?noteLessons.filter(row=>String(row.class_id)===group.id).map(row=>({...row,session_id:row.session_id??row.id})):[])].map(row=>[String(row.session_id),row])).values()].sort((a,b)=>compare(a.lesson_date,b.lesson_date)||compare(a.start_time,b.start_time)||compare(a.end_time,b.end_time)||compare(a.occurrence_id??a.session_id,b.occurrence_id??b.session_id));
    const labels = new Map();
    for (const row of sessions) {
      const peers = sessions.filter(peer=>peer.lesson_date===row.lesson_date && peer.start_time===row.start_time && peer.class_id===row.class_id);
      labels.set(String(row.session_id), `${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)}${peers.length>1?` · Lesson ${peers.findIndex(peer=>peer.session_id===row.session_id)+1}`:''}`);
    }
    const numbered = new Map();
    const daily = new Map();
    for (const row of sessions) {
      const date = String(row.lesson_date), number = (daily.get(date) ?? 0) + 1;
      daily.set(date, number);
      numbered.set(String(row.session_id), {date, number, className:String(row.class_name ?? group.name), time:labels.get(String(row.session_id))});
    }
    const identities = [...new Map(group.records.map(row=>[String(row[`${opposite}_id`]),String(row[`${opposite}_name`])])).entries()].sort((a,b)=>compare(a[1],b[1])||compare(a[0],b[0]));
    return {id:group.id,name:group.name,days,rows:identities.map(([id,name])=>({id,name,cells:days.map(day=>{
      const own = group.records.filter(row=>String(row[`${opposite}_id`])===id && String(row.lesson_date).slice(8)===day.padStart(2,'0'));
      return {value:own.map(row=>attendanceMarker(row.status)).join(' / '),marks:own.map(row=>({number:numbered.get(String(row.session_id)).number,status:attendanceMarker(row.status)})),detail:own.map(row=>`#${numbered.get(String(row.session_id)).number} · ${labels.get(String(row.session_id))}: ${attendanceMarker(row.status)}`).join('\n')};
    })})),lessonTimes:[...numbered.values()],notes:kind==='class'?sessions.filter(row=>row.lesson_note).map(row=>({date:String(row.lesson_date),note:`${labels.get(String(row.session_id))} · ${row.lesson_note}`})):[],times:sessions.map(row=>`${String(row.lesson_date).slice(8)}${kind==='student'?` ${row.class_name}`:''}: ${labels.get(String(row.session_id))}`).join('; ')};
  });
}
export function monthlyPdfSections(groups, kind) {
  return groups.flatMap((group,index)=>[
    {heading:group.name,newPage:index>0,headers:[kind==='class'?'Student':'Class',...group.days],widths:[180,...group.days.map(()=> (1107-180)/group.days.length)],rows:group.rows.map(row=>[row.name,...row.cells.map(cell=>cell.marks.map(mark=>`#${mark.number} ${mark.status}`).join('\n'))]),meta:['P = Present · A = Absent · # = lesson number for that date · Malaysia (MYT)']},
    ...(group.times?[{heading:`${group.name} · Lesson times`,headers:['Date / Lesson','Class','Lesson time (MYT)'],widths:[150,627,330],rows:group.lessonTimes.map(lesson=>[`${lesson.date} · #${lesson.number}`,lesson.className,lesson.time])}]:[]),
    ...(group.notes.length?[{heading:`${group.name} · Lesson Notes`,headers:['Date','Note'],widths:[110,997],rows:group.notes.map(note=>[note.date,note.note])}]:[]),
  ]);
}
