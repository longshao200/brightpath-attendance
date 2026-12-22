import type { ApplicationDatabase } from "@/lib/database";
import { getDb } from "@/lib/server-auth";
import { replacementCancellationIdentity } from "@/lib/zoom-replacement-cancellation";
import { malaysiaLessonTiming } from "@/lib/lesson-time";
import { restoreZoomClassOccurrence } from "@/lib/zoom-class-sync";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";

type Row = Record<string, unknown>;

/** Attendance protection for cancelling or restoring a lesson (moved unchanged from the app route). */
export async function lessonCancellationConflict(lessonInstanceId: string) {
  const activity = await getDb()
    .prepare(
      `SELECT s.id, s.status,
      SUM(CASE WHEN ar.status!='PENDING' OR ar.method IS NOT NULL OR ar.check_in_time IS NOT NULL THEN 1 ELSE 0 END) AS meaningful_count,
      SUM(CASE WHEN ar.method='QR' AND ar.check_in_time IS NOT NULL THEN 1 ELSE 0 END) AS qr_checkins,
      SUM(CASE WHEN ar.method LIKE 'MANUAL%' THEN 1 ELSE 0 END) AS manual_records
      FROM attendance_sessions s
      LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id
      WHERE s.lesson_instance_id=?
      GROUP BY s.id
      LIMIT 1`,
    )
    .bind(lessonInstanceId)
    .first<Record<string, unknown>>();
  if (!activity) return null;
  const meaningfulCount = Number(activity.meaningful_count ?? 0);
  const qrCheckins = Number(activity.qr_checkins ?? 0);
  const manualRecords = Number(activity.manual_records ?? 0);
  const finalized = activity.status === "CLOSED";
  if (activity.status === "VOID") return null;
  if (activity.status === "OPEN") return {
    error: meaningfulCount
      ? `Attendance is already open for this Lesson (${qrCheckins} QR check-in${qrCheckins === 1 ? "" : "s"}, ${manualRecords} Manual record${manualRecords === 1 ? "" : "s"}). Continue or finalize Attendance before cancelling.`
      : "Attendance is already open for this Lesson. Continue or finalize Attendance before cancelling.",
    attendanceConflict: true,
    sessionId: activity.id,
    sessionStatus: activity.status,
    meaningfulCount,
    qrCheckins,
    manualRecords,
  };
  return {
    error: `This Lesson already contains meaningful Attendance (${qrCheckins} QR check-in${qrCheckins === 1 ? "" : "s"}, ${manualRecords} Manual record${manualRecords === 1 ? "" : "s"}${finalized ? ", finalized Session" : ""}) and cannot be cancelled. View the Attendance Session instead.`,
    attendanceConflict: true,
    sessionId: activity.id,
    sessionStatus: activity.status,
    meaningfulCount,
    qrCheckins,
    manualRecords,
  };
}

export type ReplacementSourceRecoveryDeps = {
  /** Throws when the actor may not restore this exact original (Teachers). Omitted for Main Admin and the worker. */
  authorize?: (lessonId: string) => Promise<void>;
  /** The caller's Attendance protection check; a result with `error` blocks recovery. */
  attendanceConflict: (lessonId: string) => Promise<object | null | undefined>;
  /** Called once the original Regular is ACTIVE again (Google Calendar follow-up). */
  onRestored: (lessonId: string) => void;
  defer?: (work: Promise<unknown>) => void;
};

/** Restores the exact original Zoom Regular of a cancelled Zoom Replacement. Shared by Cancel / "Retry original
 * Regular recovery" (route) and the worker's automatic retry, so both follow one implementation. The caller has
 * already confirmed the Replacement's Zoom cancellation (operationId) and that the Replacement is Zoom-sourced. */
export async function recoverReplacedZoomRegular(db: ApplicationDatabase, classId: string, replacement: Row, operationId: string, actorId: string, deps: ReplacementSourceRecoveryDeps) {
  const original = await db.prepare(`SELECT li.*,COALESCE(ws.platform_type,c.platform_type) AS platform_type,
    ot.english_name AS teacher_name,c.name AS class_name,c.subject,ws.id AS owned_slot_id,ws.status AS slot_status,CAST(COALESCE(ws.start_date,c.start_date) AS TEXT) AS schedule_start_date,CAST(ws.end_date AS TEXT) AS schedule_end_date,
    COALESCE(ws.weekday,c.weekly_day) AS schedule_weekday,COALESCE(ws.start_time,c.start_time) AS schedule_start_time,
    COALESCE(ws.end_time,c.end_time) AS schedule_end_time FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=c.id
    LEFT JOIN teachers ot ON ot.id=li.teacher_id
    WHERE li.id=? AND li.class_id=? AND li.type='REGULAR'`).bind(replacement.replaces_lesson_id,classId).first<Record<string,unknown>>();
  if (original?.platform_type !== "ZOOM") return {originalRestoreStatus:'BLOCKED',originalRestoreWarning:'Replacement cancelled. The exact original Zoom Regular is unavailable; review Class Detail.',reactivatedOccurrence:null,partialSuccess:true};
  if(deps.authorize)try{await deps.authorize(String(original.id));}catch{return {originalRestoreStatus:'BLOCKED',originalRestoreWarning:'Replacement cancelled. You are not authorized to restore the exact original Regular.',reactivatedOccurrence:null,partialSuccess:true};}
  let failure = "The original Regular no longer matches an eligible future slot. Review Class Detail before retrying Restore.";
  const conflict = await deps.attendanceConflict(String(original.id));
  const eligible = ["REPLACED","ACTIVE"].includes(String(original.status))
    && (!original.class_slot_id || (original.owned_slot_id && original.slot_status === "ACTIVE"))
    && String(original.lesson_date) >= String(original.schedule_start_date)
    && (!original.schedule_end_date || String(original.lesson_date) <= String(original.schedule_end_date).slice(0,10))
    && weekdayFromCalendarDate(String(original.lesson_date)) === Number(original.schedule_weekday)
    && String(original.start_time).slice(0,5) === String(original.schedule_start_time).slice(0,5)
    && String(original.end_time).slice(0,5) === String(original.schedule_end_time).slice(0,5)
    && Date.parse(`${String(original.lesson_date)}T${String(original.start_time).slice(0,5)}:00+08:00`)>=Date.now()
    && !malaysiaLessonTiming(String(original.lesson_date),String(original.start_time),String(original.end_time)).ended
    && !(conflict && "error" in conflict);
  let verified = false;
  let providerIdentity: Record<string,unknown> = {};
  if (eligible) {
    const work=restoreZoomClassOccurrence(classId,String(original.lesson_date),String(original.start_time),(original.class_slot_id?String(original.class_slot_id):'')||undefined,String(original.end_time),String(original.id),actorId,{replacementId:String(replacement.id),operationId});
    deps.defer?.(work.then(()=>undefined,()=>undefined));
    const result = await work;
    verified = result.status === "MATCHED";
    if (result.status === "MATCHED" && "providerAccountKey" in result) providerIdentity = {provider_account_key:result.providerAccountKey,zoom_meeting_id:result.zoomMeetingId,zoom_host_id:result.zoomHostId,zoom_join_url:result.joinUrl,zoom_start_time:result.startTime,zoom_duration:result.duration,zoom_timezone:result.timezone};
    failure = ("error" in result ? result.error : undefined) ?? "Zoom could not verify the original Regular. Retry Restore from Class Detail after checking the original occurrence.";
  }
  if(verified&&deps.authorize)try{await deps.authorize(String(original.id));}catch{verified=false;failure='You are no longer authorized to restore the exact original Regular.';}
  if (verified) {
    await db.prepare(`UPDATE lesson_instances SET status='ACTIVE',reason=NULL,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND class_id=? AND status='REPLACED' AND COALESCE(teacher_id,'')=? AND COALESCE(class_slot_id,'')=? AND lesson_date=? AND start_time=? AND end_time=?
      AND EXISTS(SELECT 1 FROM lesson_instances target WHERE target.id=? AND target.status='CANCELLED' AND target.replaces_lesson_id=lesson_instances.id)
      AND EXISTS(SELECT 1 FROM classes c WHERE c.id=lesson_instances.class_id AND c.status='ACTIVE')
      AND (class_slot_id IS NULL OR EXISTS(SELECT 1 FROM class_weekly_slots ws WHERE ws.id=lesson_instances.class_slot_id AND ws.class_id=lesson_instances.class_id AND ws.status='ACTIVE' AND (ws.end_date IS NULL OR ws.end_date>=lesson_instances.lesson_date)
        AND (CAST(ws.start_time AS TEXT)=CAST(lesson_instances.start_time AS TEXT) OR CAST(ws.start_time AS TEXT)||':00'=CAST(lesson_instances.start_time AS TEXT) OR CAST(ws.start_time AS TEXT)=CAST(lesson_instances.start_time AS TEXT)||':00') AND (CAST(ws.end_time AS TEXT)=CAST(lesson_instances.end_time AS TEXT) OR CAST(ws.end_time AS TEXT)||':00'=CAST(lesson_instances.end_time AS TEXT) OR CAST(ws.end_time AS TEXT)=CAST(lesson_instances.end_time AS TEXT)||':00') AND COALESCE(ws.start_date,(SELECT start_date FROM classes WHERE id=ws.class_id))<=lesson_instances.lesson_date AND ws.weekday=?))
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=lesson_instances.id AND status IN ('OPEN','CLOSED'))
      AND NOT EXISTS(SELECT 1 FROM lesson_instances competing WHERE competing.replaces_lesson_id=lesson_instances.id AND competing.status!='CANCELLED')`)
      .bind(original.id,classId,original.teacher_id??"",original.class_slot_id??"",original.lesson_date,original.start_time,original.end_time,replacement.id,weekdayFromCalendarDate(String(original.lesson_date))).run();
    const current = await db.prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=?").bind(original.id,classId).first<Record<string,unknown>>();
    const currentConflict = await deps.attendanceConflict(String(original.id));
    if (current?.status === "ACTIVE" && !(currentConflict && "error" in currentConflict)
      && ["class_slot_id","teacher_id","lesson_date","start_time","end_time"].every(key => String(current[key]??"") === String(original[key]??""))) {
      await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'REPLACEMENT_SOURCE_RESTORED','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO NOTHING")
        .bind(`replacement-source-restored:${operationId}`,actorId,original.id,JSON.stringify({replacementId:replacement.id,scheduledTeacherId:original.teacher_id,providerVerified:true,operationId:operationId})).run();
      deps.onRestored(String(original.id));
      return {originalRestoreStatus:"RESTORED",sourceRecoveryOperationId:operationId,partialSuccess:false,reactivatedOccurrence:{...original,...current,...providerIdentity,occurrence_id:current.id}};
    }
    failure = "The original Regular changed during recovery. Refresh Class Detail before retrying Restore.";
  }
  await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'REPLACEMENT_SOURCE_RESTORE_BLOCKED','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata")
    .bind(`replacement-source-blocked:${operationId}`,actorId,original.id,JSON.stringify({replacementId:replacement.id,providerVerified:verified,reason:failure,operationId:operationId})).run();
  const pending=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${String(original.id)}`).first<Record<string,unknown>>();
  const phase=pending?JSON.parse(String(pending.metadata)).phase:null;
  const sourceStatus=['CREATING','CREATED'].includes(phase)?'UNCONFIRMED':'BLOCKED';
  return {originalRestoreStatus:sourceStatus,sourceRecoveryOperationId:operationId,partialSuccess:true,originalRestoreWarning:`Replacement cancelled. Original Regular recovery ${sourceStatus==='UNCONFIRMED'?'pending verification':'blocked'}: ${failure} Retry original Regular recovery from the cancelled Replacement.`,originalLessonId:original.id,reactivatedOccurrence:null};
}

// The job runs every 5 minutes; a slightly shorter gap keeps clock jitter from skipping a run.
const AUTO_RETRY_EVERY_MS = 4 * 60_000;
const AUTO_RETRY_BATCH = 5;

/** Worker follow-up (owner decision 2026-12-22): a cancelled Zoom Replacement whose exact original Regular is still
 * REPLACED is retried automatically, every few minutes, until it is restored or the original lesson can no longer
 * be restored (it started, Attendance began, its slot changed). Only originals whose Replacement cancellation is
 * CONFIRMED at Zoom are eligible, and recovery runs through the same function as the manual retry button. */
export async function retryBlockedReplacementSources(db: ApplicationDatabase, deps: Pick<ReplacementSourceRecoveryDeps,'attendanceConflict'|'onRestored'|'defer'>, now = Date.now()) {
  const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  // Step 1 reads lesson rows only (usually none). Receipts are then read by their exact primary key.
  const candidates = await db.prepare(`SELECT r.*,retry.metadata AS retry_state
      FROM lesson_instances r
      JOIN lesson_instances o ON o.id=r.replaces_lesson_id AND o.class_id=r.class_id AND o.type='REGULAR' AND o.status='REPLACED'
      JOIN classes c ON c.id=r.class_id AND c.status='ACTIVE'
      LEFT JOIN audit_logs retry ON retry.id='replacement-source-auto-retry:'||r.id AND retry.action='REPLACEMENT_SOURCE_AUTO_RETRY'
      WHERE r.type='REPLACEMENT' AND r.status='CANCELLED' AND o.lesson_date>=?
        AND NOT EXISTS(SELECT 1 FROM lesson_instances other WHERE other.replaces_lesson_id=o.id AND other.type='REPLACEMENT' AND other.status!='CANCELLED')
      ORDER BY o.lesson_date,o.start_time,r.id LIMIT 50`).bind(today).all<Row>();
  const results: {replacementId: string; classId: string; status: unknown}[] = [];
  for (const row of candidates.results) {
    if (results.length >= AUTO_RETRY_BATCH) break;
    let retry: Row;
    try { retry = row.retry_state ? JSON.parse(String(row.retry_state)) : {}; } catch { continue; }
    if (now - Number(retry.lastAt ?? 0) < AUTO_RETRY_EVERY_MS) continue;
    const identity = await replacementCancellationIdentity(db, row).catch(() => null);
    const receiptRow = identity ? await db.prepare("SELECT account_id,metadata FROM audit_logs WHERE id=? AND action='ZOOM_REPLACEMENT_CANCEL'").bind(identity.key).first<Row>() : null;
    if (!receiptRow) continue;
    const receipt = JSON.parse(String(receiptRow.metadata)) as Row;
    if (receipt.phase !== 'CONFIRMED' || typeof receipt.operationId !== 'string' || receipt.originalLessonId !== row.replaces_lesson_id) continue;
    row.cancelled_by = receiptRow.account_id;
    const replacementId = String(row.id), key = `replacement-source-auto-retry:${replacementId}`;
    const next = JSON.stringify({attempts: Number(retry.attempts ?? 0) + 1, lastAt: now});
    // Claim this attempt first (compare-and-set), so overlapping worker runs never retry the same original twice.
    const claim = row.retry_state
      ? await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='REPLACEMENT_SOURCE_AUTO_RETRY' AND metadata=?").bind(next, key, String(row.retry_state)).run()
      : await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'REPLACEMENT_SOURCE_AUTO_RETRY','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO NOTHING").bind(key, row.cancelled_by ?? null, replacementId, next).run();
    if (Number(claim.meta.changes) !== 1) continue;
    const outcome = await recoverReplacedZoomRegular(db, String(row.class_id), row, String(receipt.operationId), String(row.cancelled_by ?? ''), deps)
      .catch(() => ({originalRestoreStatus: 'UNCONFIRMED'}));
    results.push({replacementId, classId: String(row.class_id), status: (outcome as Row).originalRestoreStatus});
  }
  if (results.length) console.info('brightpath_replacement_source_auto_retry', {results});
  return results;
}
