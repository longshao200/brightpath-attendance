import { getDb, type AppUser } from '@/lib/server-auth';
import { currentMalaysiaDate, deterministicRegularLessonId, futureRegularDates } from '@/lib/regular-lesson-dates.mjs';
import { qrLessonSql, qrLessonEligible, qrWindow } from '@/lib/lesson-qr';

export async function upcomingQrLessons(user: AppUser, classId: string) {
  const db=getDb();
  const classRow=await db.prepare("SELECT * FROM classes WHERE id=? AND status='ACTIVE'").bind(classId).first<Record<string,unknown>>();
  if(!classRow)return [];
  const membership=await db.prepare(`SELECT c.id FROM classes c WHERE c.id=? AND
    (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))`)
    .bind(classId,user.role,user.teacherId,user.teacherId).first();
  const rows=(await db.prepare(`${qrLessonSql} WHERE li.class_id=? ORDER BY li.lesson_date,li.start_time,li.id`).bind(classId).all<Record<string,unknown>>()).results;
  const eligible=rows.filter(row=>(membership||row.substitute_teacher_id===user.teacherId)&&qrLessonEligible(row)&&qrWindow(row).downloadable);
  if(membership){
    const slots=(await db.prepare(`SELECT s.id,s.assignment_mode,s.weekday AS weekly_day,COALESCE(s.start_date,c.start_date) AS start_date,s.end_date,s.start_time,s.end_time,
      CASE WHEN s.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT st.teacher_id FROM class_slot_teachers st WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1),CASE WHEN s.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id
      FROM class_weekly_slots s JOIN classes c ON c.id=s.class_id WHERE s.class_id=? AND s.status='ACTIVE' ORDER BY s.id`).bind(classId).all<Record<string,unknown>>()).results;
    const rules:Record<string,unknown>[]=slots.length?slots:[{...classRow,id:null}];
    for(const rule of rules){
      const suppressed=new Set(rows.filter(row=>row.type==='REGULAR'&&String(row.class_slot_id??'')===String(rule.id??''))
        .flatMap(row=>[String(row.lesson_date),String(row.original_occurrence_date??row.lesson_date)]));
      for(const date of futureRegularDates(rule,currentMalaysiaDate(),30,suppressed)){
        const id=deterministicRegularLessonId(classId,date,rule.id?String(rule.id):null);
        eligible.push({id,class_id:classId,class_slot_id:rule.id,teacher_id:rule.teacher_id,lesson_date:date,start_time:rule.start_time,end_time:rule.end_time,type:'REGULAR',status:'ACTIVE',projected:true});
      }
    }
  }
  return eligible.sort((a,b)=>`${a.lesson_date} ${a.start_time} ${a.id}`.localeCompare(`${b.lesson_date} ${b.start_time} ${b.id}`)).slice(0,30);
}

// Re-read the server's projection and condition the INSERT on the schedule and
// permission snapshot. Never accept client dates/teachers or revive tombstones.
export async function resolveDownloadQrLessons(user:AppUser,classId:string,ids:string[]) {
  const rows=await upcomingQrLessons(user,classId);const db=getDb();
  for(const id of ids){
    const row=rows.find(row=>row.id===id);if(!row?.projected)continue;
    const slotId=row.class_slot_id??null;
    await db.batch([
      db.prepare('SELECT id FROM classes WHERE id=? /* qr-lock */').bind(classId),
      ...(slotId?[db.prepare('SELECT id FROM class_weekly_slots WHERE id=? /* qr-lock */').bind(slotId)]:[]),
      db.prepare(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,lesson_date,start_time,end_time)
        SELECT ?,c.id,?,?,'REGULAR',?,?,? FROM classes c WHERE c.id=? AND c.status='ACTIVE'
        AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
        AND ((? IS NULL AND NOT EXISTS(SELECT 1 FROM class_weekly_slots s WHERE s.class_id=c.id AND s.status='ACTIVE')
          AND c.start_date<=? AND c.weekly_day=? AND c.start_time=? AND c.end_time=? AND COALESCE(c.teacher_id,'')=?)
          OR EXISTS(SELECT 1 FROM class_weekly_slots s WHERE s.id=? AND s.class_id=c.id AND s.status='ACTIVE'
            AND COALESCE(s.start_date,c.start_date)<=? AND (s.end_date IS NULL OR s.end_date>=?) AND s.weekday=? AND s.start_time=? AND s.end_time=?
            AND COALESCE(CASE WHEN s.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT st.teacher_id FROM class_slot_teachers st WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1),CASE WHEN s.assignment_mode='LEGACY' THEN c.teacher_id END) END,'')=?))
        AND NOT EXISTS(SELECT 1 FROM lesson_instances li WHERE li.class_id=c.id AND li.type='REGULAR'
          AND COALESCE(li.class_slot_id,'')=COALESCE(?,'') AND (li.lesson_date=? OR li.original_occurrence_date=?))
        ON CONFLICT(id) DO NOTHING`).bind(id,slotId,row.teacher_id,row.lesson_date,row.start_time,row.end_time,classId,user.role,user.teacherId,user.teacherId,
          slotId,row.lesson_date,new Date(`${row.lesson_date}T00:00:00Z`).getUTCDay(),row.start_time,row.end_time,row.teacher_id??'',
          slotId,row.lesson_date,row.lesson_date,new Date(`${row.lesson_date}T00:00:00Z`).getUTCDay(),row.start_time,row.end_time,row.teacher_id??'',slotId,row.lesson_date,row.lesson_date),
    ]);
  }
}
