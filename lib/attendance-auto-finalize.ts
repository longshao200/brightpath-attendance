import type { ApplicationDatabase } from "@/lib/database";
import { finalizeAttendanceStatements } from "@/lib/attendance-finalization";
import { qrLessonSql, qrIdentityLessonSql, qrPolicyTeacherSql, qrWindow, qrTargetAlignmentStatement } from "@/lib/lesson-qr";

/** The existing cron catches deadlines without relying on a browser or QR GET. */
export async function finalizeDueQrAttendance(db: ApplicationDatabase, now = Date.now(), onFinalized?: (classId:string) => Promise<void>) {
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const rows = await db.prepare(`${qrLessonSql} WHERE li.status='ACTIVE' AND c.status='ACTIVE' AND (li.lesson_date<=? OR q.manual_activated_at IS NOT NULL)
    AND (s.status='OPEN' OR (s.id IS NULL AND q.access_code IS NOT NULL AND q.revoked=0 AND q.revision=li.qr_revision)) ORDER BY li.lesson_date,li.start_time,li.id`).bind(today).all<Record<string,unknown>>();
  let finalized=0, failed=0;
  const changed=new Set<string>();
  for(const row of rows.results.filter(row=>qrWindow(row,now).expiry<=now
    || (row.all_marked_at && new Date(String(row.all_marked_at)).getTime()+5*60_000<=now)).slice(0,200)) {
    try {
    const cutoff=new Date(qrWindow(row,now).cutoff).toISOString();
    const statements=[];
    if(!row.session_id && row.qr_identity_id) {
      // Same lock order as QR POST. A printed Regular can follow its exact
      // Replacement even when nobody has opened/scanned that printed QR yet.
      statements.push(
        db.prepare('SELECT id FROM classes WHERE id=? /* qr-lock */').bind(row.class_id),
        db.prepare('SELECT id FROM lesson_instances WHERE id IN (?,?) ORDER BY id /* attendance-lock */').bind(row.qr_identity_id,row.id),
        qrTargetAlignmentStatement(db,row,String(row.token_hash)),
        db.prepare(`INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,expires_at)
          SELECT ?,li.id,li.class_id,${qrPolicyTeacherSql},q.token_hash,q.access_code,'OPEN',? FROM lesson_instances li JOIN classes c ON c.id=li.class_id
          JOIN lesson_qr_credentials q ON q.lesson_instance_id=(${qrIdentityLessonSql})
          WHERE li.id=? AND li.status='ACTIVE' AND c.status='ACTIVE' AND q.revoked=0 AND q.revision=li.qr_revision
          AND COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=li.id AND li.lesson_date=? AND li.start_time=? AND li.end_time=?
          AND ?<=strftime('%Y-%m-%dT%H:%M:%fZ','now') /* qr-clock */ ON CONFLICT(lesson_instance_id) DO NOTHING`)
          .bind(crypto.randomUUID(),cutoff,row.id,row.lesson_date,row.start_time,row.end_time,cutoff),
      );
    }
    const results=await db.batch([...statements,...finalizeAttendanceStatements(db,{lessonId:String(row.id),automatic:true,cutoff,schedule:row})]);
    if(results.at(-1)?.meta.changes) {finalized++;changed.add(String(row.class_id));}
    } catch { failed++; }
  }
  // A failed notification cannot undo a committed Finalize or cause a resend.
  if(onFinalized) await Promise.allSettled([...changed].map(onFinalized));
  if(failed) throw new Error(`Attendance finalization needs retry for ${failed} lesson(s).`);
  return {finalized};
}
