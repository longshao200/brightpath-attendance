import { finalizeAttendanceStatements } from "@/lib/attendance-finalization";
import { getDb, normalizeStudentName, sha256 } from "@/lib/server-auth";
import { findQrLesson, qrLessonEligible, qrWindow, qrPolicyTeacherSql, qrIdentityLessonSql } from "@/lib/lesson-qr";

async function selectionValue(token: string, occurrenceId: unknown, studentId: unknown) {
  return sha256(`qr-choice:${token}:${String(occurrenceId)}:${String(studentId)}`);
}
function unavailable(row: Record<string, unknown> | null) {
  // A temporary rejection must not survive the effective lesson starting (or a
  // Regular identity moving to its Replacement). HTTP 410 is cacheable by default.
  if (!row) return Response.json({error:"This QR attendance link is invalid."},{status:404,headers:{"cache-control":"no-store"}});
  if (row.revoked || row.qr_active_lesson_id !== row.id || row.credential_revision !== row.qr_revision || !qrLessonEligible(row) || !qrWindow(row).active) return Response.json({error:Date.now()<qrWindow(row).start?"This lesson has not started yet. QR attendance is not available.":"This QR attendance link is closed or expired. Ask your teacher for help."},{status:410,headers:{"cache-control":"no-store"}});
  // Deactivated QR: same credential, check-in paused. 410 keeps the existing student client behaviour; never cached.
  if (row.qr_deactivated) return Response.json({error:"This QR attendance link is temporarily deactivated. Ask your teacher for help."},{status:410,headers:{"cache-control":"no-store"}});
  return null;
}
async function roster(classId: unknown) {
  return getDb().prepare(`SELECT st.id,st.english_full_name,st.normalized_english_name FROM students st JOIN enrolments e ON e.student_id=st.id
    WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' ORDER BY st.english_full_name,st.id`).bind(classId).all<Record<string,unknown>>();
}
export async function GET(request: Request) {
  try {
    const token=new URL(request.url).searchParams.get("token")??"";
    const lesson=await findQrLesson(token);const rejected=unavailable(lesson);if(rejected)return rejected;
    const row=lesson!;const students=await roster(row.class_id);
    return Response.json({students:await Promise.all(students.results.map(async st=>({englishFullName:st.english_full_name,selection:await selectionValue(token,row.id,st.id)}))),session:{className:row.class_name,subject:row.subject,lessonDate:row.lesson_date,startTime:row.start_time,endTime:row.end_time,type:row.type}},{headers:{"cache-control":"no-store"}});
  } catch { return Response.json({error:"Unable to load this attendance session."},{status:500,headers:{"cache-control":"no-store"}}); }
}
export async function POST(request: Request) {
  const startedAt=performance.now();
  let submittedToken="";
  try {
    const body=await request.json() as {token?:string;selection?:string;englishFullName?:string};
    const token=typeof body.token==='string'?body.token:"";
    submittedToken=token;
    const entered=typeof body.englishFullName==='string'?body.englishFullName.trim():"";
    if(!body.selection&&!entered)return Response.json({error:"Please select your name. If unsure, ask your teacher to record attendance."},{status:400});
    const lesson=await findQrLesson(token);const rejected=unavailable(lesson);if(rejected)return rejected;
    const row=lesson!;const students=await roster(row.class_id);
    const candidates=body.selection?(await Promise.all(students.results.map(async student=>({student,selection:await selectionValue(token,row.id,student.id)})))).filter(st=>st.selection===body.selection).map(st=>st.student):students.results.filter(st=>st.normalized_english_name===normalizeStudentName(entered));
    if(candidates.length!==1)return Response.json({error:"Your selected name could not be confirmed. Please select your name again, or ask your teacher to record attendance manually.",code:"NAME_SELECTION_REQUIRED"},{status:409});
    const student=candidates[0];const db=getDb();
    const now=new Date().toISOString();const window=qrWindow(row,new Date(now).getTime());
    if(!window.active)return unavailable(row)!;
    const tokenHash=await sha256(token);const sessionId=crypto.randomUUID();const recordId=crypto.randomUUID();
    // Every write repeats the authoritative credential, exact revision, class,
    // current student/enrolment and timer guard. The first UPDATE serializes
    // simultaneous first POSTs on PostgreSQL; db.batch is one transaction.
    const guard=`EXISTS(SELECT 1 FROM lesson_qr_credentials q JOIN lesson_instances li ON li.id=COALESCE(q.active_lesson_instance_id,q.lesson_instance_id) JOIN classes c ON c.id=li.class_id
      WHERE q.lesson_instance_id=? AND q.token_hash=? AND q.revoked=0 AND q.revision=li.qr_revision AND li.qr_revision=?
      AND NOT EXISTS(SELECT 1 FROM audit_logs qd WHERE qd.id='qr-deactivated:'||q.lesson_instance_id||':'||CAST(li.qr_revision AS TEXT))
      AND li.id=? AND (${qrIdentityLessonSql})=q.lesson_instance_id AND li.status='ACTIVE' AND c.status='ACTIVE' AND (q.qr_expires_at IS NULL OR q.qr_expires_at>?)
      AND strftime('%Y-%m-%dT%H:%M:%fZ','now') /* qr-clock */ >= ?
      AND strftime('%Y-%m-%dT%H:%M:%fZ','now') /* qr-clock */ < ?
      AND (q.qr_expires_at IS NULL OR q.qr_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') /* qr-clock */) )
      AND EXISTS(SELECT 1 FROM students st JOIN enrolments e ON e.student_id=st.id WHERE st.id=? AND st.status='ACTIVE' AND e.class_id=? AND e.status='ACTIVE')`;
    const bindings=[row.qr_identity_id,tokenHash,row.qr_revision,row.id,now,new Date(window.start).toISOString(),new Date(window.cutoff).toISOString(),student.id,row.class_id];
    const policy=`(SELECT COALESCE(t.qr_expiry_minutes,0) FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN teachers t ON t.id=${qrPolicyTeacherSql} WHERE li.id=COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id))`;
    const deadline=(minutes:number)=>new Date(Math.min(window.cutoff,new Date(now).getTime()+minutes*60_000)).toISOString();
    const writes=await db.batch([
      // Shared parent/roster locks prevent cancellation, archival, reassignment
      // or enrolment removal between validation and the committed QR Present.
      // D1 serializes the batch; PostgreSQL locks the exact lessons exclusively
      // and shares parent/roster locks, matching Finalize lock order.
      db.prepare("SELECT id FROM classes WHERE id=? /* qr-lock */").bind(row.class_id),
      db.prepare("SELECT id FROM lesson_instances WHERE id IN (?,?) ORDER BY id /* attendance-lock */").bind(row.qr_identity_id,row.id),
      db.prepare("SELECT id FROM students WHERE id=? /* qr-lock */").bind(student.id),
      db.prepare("SELECT id FROM enrolments WHERE class_id=? AND student_id=? /* qr-lock */").bind(row.class_id,student.id),
      db.prepare(`UPDATE lesson_qr_credentials SET lock_version=lock_version+1 WHERE lesson_instance_id=? AND token_hash=?`).bind(row.qr_identity_id,tokenHash),
      db.prepare(`INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,expires_at)
        SELECT ?,li.id,li.class_id,${qrPolicyTeacherSql},?,?,'OPEN',? FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.id=? AND ${guard}
        ON CONFLICT(lesson_instance_id) DO NOTHING`).bind(sessionId,tokenHash,token,new Date(window.cutoff).toISOString(),row.id,...bindings),
      db.prepare("UPDATE attendance_sessions SET status=status WHERE lesson_instance_id=? AND status='OPEN'").bind(row.id),
      db.prepare(`INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method,check_in_time)
        SELECT ?,s.id,st.id,s.class_id,st.english_full_name,'PRESENT','QR',? FROM attendance_sessions s JOIN students st ON st.id=?
        WHERE s.lesson_instance_id=? AND s.status='OPEN' AND ${guard}
        ON CONFLICT(attendance_session_id,student_id) DO UPDATE SET status='PRESENT',method='QR',check_in_time=excluded.check_in_time
        WHERE attendance_records.status='PENDING' AND attendance_records.method IS NULL AND attendance_records.check_in_time IS NULL`).bind(recordId,now,student.id,row.id,...bindings),
      db.prepare(`UPDATE lesson_qr_credentials SET first_check_in_at=?,duration_minutes=${policy},
        qr_expires_at=CASE WHEN qr_expires_at IS NOT NULL AND qr_expires_at < (CASE ${policy} WHEN 0 THEN ? WHEN 5 THEN ? WHEN 10 THEN ? WHEN 20 THEN ? WHEN 30 THEN ? WHEN 15 THEN ? ELSE qr_expires_at END) THEN qr_expires_at
          ELSE CASE ${policy} WHEN 0 THEN ? WHEN 5 THEN ? WHEN 10 THEN ? WHEN 20 THEN ? WHEN 30 THEN ? WHEN 15 THEN ? ELSE qr_expires_at END END
        WHERE lesson_instance_id=? AND first_check_in_at IS NULL AND EXISTS(SELECT 1 FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id
          WHERE s.lesson_instance_id=COALESCE(lesson_qr_credentials.active_lesson_instance_id,lesson_qr_credentials.lesson_instance_id) AND ar.student_id=? AND ar.method='QR' AND ar.check_in_time=?)`)
        .bind(now,...[0,5,10,20,30,15,0,5,10,20,30,15].map(minutes=>minutes===0?new Date(window.cutoff).toISOString():deadline(minutes)),row.qr_identity_id,student.id,now),
      db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
        SELECT ?,NULL,'ATTENDANCE_OPENED','ATTENDANCE_SESSION',?,? WHERE EXISTS(SELECT 1 FROM attendance_sessions WHERE id=?)`)
        .bind(crypto.randomUUID(),sessionId,JSON.stringify({source:"QR_AUTOMATIC",occurrenceId:row.id,scheduledTeacherId:row.policy_teacher_id}),sessionId),
      db.prepare(`UPDATE lesson_qr_credentials SET lock_version=-1 WHERE lesson_instance_id=?
        AND EXISTS(SELECT 1 FROM attendance_sessions WHERE id=?)
        AND NOT EXISTS(SELECT 1 FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id WHERE s.id=? AND ar.student_id=? AND ar.method='QR' AND ar.check_in_time=?)`)
        .bind(row.qr_identity_id,sessionId,sessionId,student.id,now),
      ...finalizeAttendanceStatements(db,{lessonId:String(row.id),automatic:true,cutoff:new Date(window.cutoff).toISOString(),schedule:row}),
    ]);
    // Acceptance is decided by the committed transaction. A teacher may close
    // the Session immediately afterwards; that cannot undo this valid Present.
    if(writes[7].meta.changes)return Response.json({success:true,studentName:student.english_full_name,className:row.class_name,checkInTime:now},{status:201});
    const current=await findQrLesson(token);
    if(!current||current.revoked||current.qr_active_lesson_id!==current.id||current.credential_revision!==current.qr_revision||current.qr_deactivated||!qrLessonEligible(current)||!qrWindow(current).active)return Response.json({error:"This QR attendance link is closed or expired."},{status:410});
    const existing=await db.prepare(`SELECT ar.status,ar.check_in_time FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id WHERE s.lesson_instance_id=? AND ar.student_id=? AND s.status='OPEN' AND ${guard}`).bind(row.id,student.id,...bindings).first<Record<string,unknown>>();
    if(!existing)return Response.json({error:"This QR attendance link is closed or expired."},{status:410});
    return Response.json({success:true,alreadyRecorded:true,studentName:student.english_full_name,className:row.class_name,checkInTime:existing.check_in_time,status:existing.status});
  } catch {
    // A cutoff crossed while waiting for a database lock is an expired QR,
    // including when the completion constraint rolled back a partial attempt.
    if(submittedToken)try{const rejected=unavailable(await findQrLesson(submittedToken));if(rejected)return rejected;}catch{/* retain a genuine database failure below */}
    return Response.json({error:"Unable to record attendance. Please try again or ask your teacher for help."},{status:500});
  }
  finally{console.info("brightpath_operation_timing",{operation:"qr_checkin",total_ms:Math.round(performance.now()-startedAt)});}
}
