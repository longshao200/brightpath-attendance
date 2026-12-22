import { orderUpdate } from "@/lib/class-teacher-order";
import { retireAutoArchiveStatement } from "@/lib/class-auto-archive";
import { createZoomSoftReplacement, removeZoomSoftReplacement, zoomSoftReplacementFor } from '@/lib/zoom-lifecycle-v3';
import { activateLessonQr, deactivateLessonQr, resetLessonQr } from "@/lib/qr-reset";
import { zoomImportOwnershipSelect, zoomImportDisposition } from "@/lib/zoom-import.mjs";
import { finalizeAttendanceStatements } from "@/lib/attendance-finalization";
import { issueLessonQr, qrWindow } from "@/lib/lesson-qr";
import { zoomV3LessonAction, zoomRegularSoftAction } from '@/lib/zoom-lifecycle-v3';
import { zoomLifecycleV3Enabled } from '@/lib/zoom-api';
import {confirmZoomReplacementCancellation} from "@/lib/zoom-replacement-cancellation";
import {cancelRestoredZoomProvider,restoredZoomLessonProjection} from "@/lib/zoom-restore-provider";
import { studentBulkOperation } from "@/lib/student-bulk-operations";
import { classRestoreFailureMessage } from "@/lib/class-lifecycle-feedback.mjs";
import { sharedSessionProjection } from "@/lib/shared-session-projection";
import { bulkPermanentlyRemoveStudents, studentRemovalStatus, studentRemovalSupersessionStatus, StudentRemovalError } from "@/lib/student-bulk-removal";
import { lessonCalendarState, classCalendarStatus } from "@/lib/lesson-calendar-state.mjs";
import { getDb, normalizeStudentName, randomToken, requireUser, sha256 } from "@/lib/server-auth";
import { addIsoDays as addDays, malaysiaLessonTiming, malaysiaLessonWindow } from "@/lib/lesson-time";
import { env, waitUntil } from "cloudflare:workers";
import { stagingEmailConfiguration } from "@/lib/email-notifications";
import { previewTeacherRemoval, permanentlyRemoveTeacher, TeacherRemovalError } from "@/lib/teacher-permanent-removal";
import { restoreTeacherAccess, sendTeacherAccessEmail, TeacherEmailError } from "@/lib/teacher-access-email";
import { deleteFutureRegularGoogleEvent, deleteOwnedFutureGoogleEvent, deleteOwnedGoogleEventMapping, syncLessonToGoogle, type SyncResult } from "@/lib/google-calendar-sync";
import { normalizePlatform } from "@/lib/platform.mjs";
import { lessonPlatformTypeSql, lessonPlatformOtherNameSql, requestedLessonPlatform } from "@/lib/lesson-platform.mjs";
import { deterministicRegularLessonId } from "@/lib/regular-lesson-dates.mjs";
import { materializeFutureRegularLessons, syncRegularLessons } from "@/lib/regular-lesson-materialization";
import { createClassRecoverySnapshot, createStudentRecoverySnapshot, markDeleteFailed } from "@/lib/recovery";
import { prepareZoomClassImport, syncZoomClassMeetingNames, inspectZoomClassMeeting, inspectZoomSlotSeriesExpiry, reconcileZoomClassSlots, removeZoomClassOccurrence, restoreZoomClassOccurrence, safeReconcileZoomClassMeeting, verifyZoomClassRestore, commitZoomClassRestore } from "@/lib/zoom-class-sync";
import { lessonCalendarSyncRequested } from "@/lib/lesson-calendar-preference.mjs";
import { removeZoomBookingMeeting } from "@/lib/zoom-one-off-booking";
import { cancelUnpublishedExtra, recurringExtraIdentity, verifyRecurringExtraProvider, withRecurringExtraLock, recurringExtraTimeBusy, recurringExtraCommitGuard, returnCancelledExtraLoan } from "@/lib/zoom-extra-booking-lifecycle";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";
import { attendanceSessionForOccurrence } from "@/lib/attendance-occurrence.mjs";
import { ZOOM_PROVIDER_ACCOUNTS, zoomAccountRequiresHostIdentity } from "@/lib/zoom-provider-accounts.mjs";
import { planZoomAccountMigrations, ZOOM_ACCOUNT_MIGRATION_ACTION } from "@/lib/zoom-account-migration.mjs";
import { withTeacherLabelColor } from "@/lib/teacher-label-colors.server";

type Payload = Record<string, unknown> & { action?: string };

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
function required(value: unknown, label: string) {
  const result = text(value);
  if (!result) throw new Error(`${label} is required.`);
  return result;
}
function id() {
  return crypto.randomUUID();
}

type WeeklySlotInput = { id: string; weekday: number; startDate: string; endDate: string | null; startTime: string; endTime: string; platformType: string; platformOtherName: string | null; providerAccountKey: string | null; status: "ACTIVE" | "DISABLED"; teacherIds: string[]; assignmentMode: "FIXED" | "TEAM"; legacyMappingSource?: boolean };

function stringIds(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : [];
}

function weeklySlotInputs(value: unknown, editing = false): WeeklySlotInput[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length === 0) throw new Error("At least one Weekly Slot is required when using the V2 schedule.");
  const seen = new Set<string>();
  const signatures = new Map<string, { account: string | null; start: string; end: string | null }[]>();
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object") throw new Error(`Weekly Slot ${index + 1} is invalid.`);
    const source = raw as Record<string, unknown>;
    const slotId = text(source.id) || id();
    if (seen.has(slotId)) throw new Error("Weekly Slot IDs must be unique.");
    seen.add(slotId);
    const startDate = required(source.startDate, `Weekly Schedule ${index + 1} Start Date`);
    const weekday = deriveClassWeekday(startDate);
    // Optional, inclusive End Date. Empty keeps the slot open-ended.
    const endDate = text(source.endDate) || null;
    if (endDate) { try { weekdayFromCalendarDate(endDate); } catch { throw new Error(`Weekly Schedule ${index + 1} End Date must be a valid date.`); } }
    if (endDate && endDate < startDate) throw new Error(`Weekly Schedule ${index + 1} End Date cannot be earlier than its Start Date.`);
    const startTime = required(source.startTime, `Weekly Slot ${index + 1} Start Time`);
    const endTime = required(source.endTime, `Weekly Slot ${index + 1} End Time`);
    if (endTime <= startTime) throw new Error(`Weekly Slot ${index + 1} must end after it starts.`);
    const platform = normalizePlatform(source.platformType, source.platformOtherName);
    const teacherIds = stringIds(source.teacherIds);
    if (Array.isArray(source.teacherIds) && source.teacherIds.map(text).filter(Boolean).length !== teacherIds.length) throw new Error(`Weekly Schedule ${index + 1} contains a duplicate Teacher.`);
    if (teacherIds.length > 1) throw new Error(`Weekly Schedule ${index + 1} supports one Teacher.`);
    if (source.assignmentMode != null && !["FIXED", "TEAM"].includes(String(source.assignmentMode))) throw new Error("Invalid Weekly Schedule assignment mode.");
    const assignmentMode = source.assignmentMode === "TEAM" ? "TEAM" : "FIXED";
    if (assignmentMode === "FIXED" && teacherIds.length !== 1) throw new Error(`Weekly Schedule ${index + 1} must select a Teacher or Teaching Team.`);
    if (assignmentMode === "TEAM" && teacherIds.length) throw new Error(`Weekly Schedule ${index + 1} cannot combine Teaching Team with a fixed Teacher.`);
    const providerAccountKey = platform.platformType === "ZOOM" ? required(source.providerAccountKey, `Weekly Schedule ${index + 1} Zoom Account`) : null;
    if (providerAccountKey && !ZOOM_PROVIDER_ACCOUNTS.some((account) => account.key === providerAccountKey)) throw new Error(`Weekly Schedule ${index + 1} has an invalid Zoom Account.`);
    const signature = `${weekday}:${startTime}:${endTime}:${platform.platformType}:${platform.platformOtherName ?? ""}`;
    const prior = signatures.get(signature) ?? [];
    if (prior.some(row => !editing || !providerAccountKey || row.account !== providerAccountKey ||
      !((row.end && row.end < startDate) || (endDate && endDate < row.start)))) {
      throw new Error("Duplicate identical Weekly Slots are not allowed.");
    }
    prior.push({ account: providerAccountKey, start: startDate, end: endDate });
    signatures.set(signature, prior);
    return { id: slotId, weekday, startDate, endDate, startTime, endTime, platformType: platform.platformType, platformOtherName: platform.platformOtherName, providerAccountKey, status: source.status === "DISABLED" ? "DISABLED" : "ACTIVE", teacherIds, assignmentMode, legacyMappingSource: source.legacyMappingSource === true };
  });
}

function v2RelationshipStatements(db: ReturnType<typeof getDb>, classId: string, teacherIds: string[], slots: WeeklySlotInput[], replace: boolean) {
  const statements = replace ? [
    db.prepare("DELETE FROM class_teachers WHERE class_id=?").bind(classId),
    db.prepare("UPDATE class_weekly_slots SET status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE class_id=?").bind(classId),
  ] : [];
  for (const teacherId of teacherIds) statements.push(db.prepare("INSERT INTO class_teachers (class_id,teacher_id) VALUES (?,?) ON CONFLICT(class_id,teacher_id) DO NOTHING").bind(classId, teacherId));
  for (const slot of slots) {
    if (slot.assignmentMode === "TEAM") statements.push(db.prepare(`UPDATE lesson_instances SET teacher_id=NULL,updated_at=CURRENT_TIMESTAMP
      WHERE class_id=? AND class_slot_id=? AND type='REGULAR' AND status='ACTIVE' AND lesson_date>=?
        AND substitute_teacher_id IS NULL
        AND EXISTS (SELECT 1 FROM class_weekly_slots ws WHERE ws.id=lesson_instances.class_slot_id AND ws.assignment_mode!='TEAM')
        AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))`)
      .bind(classId,slot.id,malaysiaNow().date));
    statements.push(db.prepare(`INSERT INTO class_weekly_slots (id,class_id,weekday,start_date,end_date,start_time,end_time,assignment_mode,platform_type,platform_other_name,status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET weekday=excluded.weekday,start_date=excluded.start_date,end_date=excluded.end_date,start_time=excluded.start_time,end_time=excluded.end_time,assignment_mode=excluded.assignment_mode,
      platform_type=excluded.platform_type,platform_other_name=excluded.platform_other_name,status=excluded.status,updated_at=CURRENT_TIMESTAMP
      WHERE class_weekly_slots.class_id=excluded.class_id`).bind(slot.id,classId,slot.weekday,slot.startDate,slot.endDate,slot.startTime,slot.endTime,slot.assignmentMode,slot.platformType,slot.platformOtherName,slot.status));
    statements.push(db.prepare("DELETE FROM class_slot_teachers WHERE slot_id=?").bind(slot.id));
    for (const teacherId of slot.teacherIds) statements.push(db.prepare(`INSERT INTO class_slot_teachers (slot_id,teacher_id)
      SELECT ?,? WHERE EXISTS (SELECT 1 FROM class_teachers WHERE class_id=? AND teacher_id=?)
      ON CONFLICT(slot_id,teacher_id) DO NOTHING`).bind(slot.id,teacherId,classId,teacherId));
    if (slot.platformType === "ZOOM" && slot.providerAccountKey) statements.push(db.prepare(`INSERT INTO class_slot_provider_mappings (id,slot_id,provider,provider_account_key,external_resource_id,status)
      VALUES (?,?, 'ZOOM', ?, ?, 'DISABLED')
      ON CONFLICT(slot_id,provider) DO UPDATE SET provider_account_key=excluded.provider_account_key,
      status=CASE WHEN class_slot_provider_mappings.provider_account_key=excluded.provider_account_key THEN class_slot_provider_mappings.status ELSE 'DISABLED' END,
      updated_at=CURRENT_TIMESTAMP`).bind(id(),slot.id,slot.providerAccountKey,`slot:${slot.id}`));
  }
  if (replace) statements.push(db.prepare(`UPDATE class_slot_provider_mappings SET status='DISABLED',updated_at=CURRENT_TIMESTAMP
    WHERE provider='ZOOM' AND slot_id IN (SELECT id FROM class_weekly_slots WHERE class_id=? AND (status!='ACTIVE' OR platform_type!='ZOOM'))`).bind(classId));
  return statements;
}

async function validateTeachingTeam(db: ReturnType<typeof getDb>, rawTeacherIds: unknown, team: string[], slots: WeeklySlotInput[] | null) {
  const submitted = Array.isArray(rawTeacherIds) ? rawTeacherIds.map(text).filter(Boolean) : [];
  if (submitted.length !== new Set(submitted).size) throw new Error("A Teacher cannot be added to the Teaching Team twice.");
  const slotIds = slots?.flatMap((slot) => slot.teacherIds) ?? [];
  if (slotIds.some((teacherId) => !team.includes(teacherId))) throw new Error("Every Weekly Schedule Teacher must belong to the Teaching Team.");
  if (!team.length && slots?.some((slot) => slot.assignmentMode === "TEAM")) throw new Error("A shared Weekly Schedule requires a Teaching Team.");
  if (!team.length) return;
  const placeholders = team.map(() => "?").join(",");
  const active = await db.prepare(`SELECT id FROM teachers WHERE status='ACTIVE' AND id IN (${placeholders})`).bind(...team).all<Record<string, unknown>>();
  const activeIds = new Set(active.results.map((row) => String(row.id)));
  if (team.some((teacherId) => !activeIds.has(teacherId))) throw new Response(JSON.stringify({ error: "The Teaching Team contains an inactive or unauthorized Teacher." }), { status: 403 });
}

/**
 * Zoom sync detail for Class Save and Retry. Account switches (zoomMigrations,
 * each with its own status, failureReason and non-blocking scheduleWarning)
 * are reported apart from the schedule sync of every other Weekly Schedule
 * (zoomScheduleSync), so a committed switch is never shown as a sync failure.
 */
function zoomSyncDetail(zoomSync: { status: string; migrations?: unknown[]; scheduleSync?: string; scheduleFailureReason?: string; failureReason?: string }) {
  return {
    ...(zoomSync.migrations?.length ? { zoomMigrations: zoomSync.migrations } : {}),
    ...(zoomSync.scheduleSync ? { zoomScheduleSync: zoomSync.scheduleSync } : {}),
    ...(zoomSync.scheduleFailureReason ? { zoomScheduleFailureReason: zoomSync.scheduleFailureReason } : {}),
    ...(zoomSync.failureReason ? { zoomFailureReason: zoomSync.failureReason } : {}),
  };
}

function calendarSyncFeedback(result: Awaited<ReturnType<typeof syncLessonToGoogle>>) {
  if(result.errorCode === "PARTIAL_FAILURE") return {calendarSync:"PARTIAL_FAILED",calendarRecipients:result.recipients,calendarMessage:"Lesson saved. Calendar partially failed; retry the failed recipients."};
  return result.status === "SYNCED"
    ? { calendarSync: "SYNCED", calendarMessage: "Google Calendar synced" }
    : result.status === "FAILED"
      ? result.errorCode === "GOOGLE_SCOPE_REQUIRED"
        ? { calendarSync: "FAILED", calendarReconnectRequired: true, calendarMessage: "Lesson saved, but Google Calendar permission is missing. Reconnect Google Calendar in Settings." }
        : { calendarSync: "FAILED", calendarMessage: "Lesson saved, but Google Calendar sync failed." }
      : { calendarSync: "SKIPPED" };
}

function calendarCleanupFeedback(result: SyncResult, message: string) {
  return result.status === "FAILED"
    ? { calendarCleanupStatus: "FAILED", calendarCleanupWarning: message, calendarReconnectRequired: result.errorCode === "GOOGLE_SCOPE_REQUIRED" }
    : { calendarCleanupStatus: result.status };
}

async function runBoundedCalendarCleanup<T>(items: T[], cleanup: (item: T) => Promise<SyncResult>, concurrency = 5) {
  const results: SyncResult[] = [];
  for (let offset = 0; offset < items.length; offset += concurrency) {
    results.push(...await Promise.all(items.slice(offset, offset + concurrency).map(cleanup)));
  }
  const failed = results.filter((result) => result.status === "FAILED").length;
  return { results, failed, status: !items.length ? "NOT_REQUIRED" : failed === 0 ? "SUCCESS" : failed === items.length ? "FAILED" : "PARTIAL" };
}


function deferClassCalendarSync(lessonIds: string[], operation: "add_class" | "edit_class", resetIds: string[] = []) {
  const uniqueIds = [...new Set(lessonIds)];
  const uniqueResetIds = [...new Set(resetIds)];
  if (!uniqueIds.length && !uniqueResetIds.length) return;
  const startedAt = performance.now();
  waitUntil(Promise.all(uniqueResetIds.map(async (lessonId) => ({ lessonId, result: await deleteFutureRegularGoogleEvent(lessonId, "0000-01-01") })))
    .then(async (cleanupResults) => {
      const failedResetIds = new Set(cleanupResults.filter(({ result }) => result.status === "FAILED").map(({ lessonId }) => lessonId));
      const summary = await syncRegularLessons(uniqueIds.filter((lessonId) => !failedResetIds.has(lessonId)));
      return { ...summary, cleanupFailed: failedResetIds.size };
    }).then((summary) => {
    console.info("brightpath_deferred_calendar_sync", { operation, lessons: uniqueIds.length, elapsed_ms: Math.round(performance.now() - startedAt), ...summary });
  }).catch(() => {
    console.warn("brightpath_deferred_calendar_sync_failed", { operation, lessons: uniqueIds.length, elapsed_ms: Math.round(performance.now() - startedAt) });
  }));
}

function deferLifecycleCalendarSync(lessonIds: string[], operation: "restore_class" | "restore_lesson") {
  const uniqueIds = [...new Set(lessonIds)];
  if (!uniqueIds.length) return;
  waitUntil(runBoundedCalendarCleanup(uniqueIds, (lessonId) => syncLessonToGoogle(lessonId, { operation })).then((summary) => {
    console.info("brightpath_deferred_calendar_lifecycle_sync", { operation, lessons: uniqueIds.length, ...summary });
    if (summary.results.some((result) => result.errorCode === "GOOGLE_SCOPE_REQUIRED")) {
      console.warn("brightpath_calendar_reconnect_required", { operation });
    }
  }).catch(() => {
    console.warn("brightpath_deferred_calendar_lifecycle_sync_failed", { operation, lessons: uniqueIds.length });
  }));
}

// Connection presence is separate from the Class/lesson auto-sync preference.
async function lifecycleCalendarFeedback(lessonIds: string[]) {
  const ids=[...new Set(lessonIds)];
  const recipients: Array<{teacherId:string;calendarId:string|null;status:string;errorCode:unknown}> = [];
  for(const lessonId of ids) {
    const lesson=await getDb().prepare(`SELECT li.*,c.calendar_sync_enabled AS class_calendar_sync_enabled,ws.assignment_mode
      FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id
      WHERE li.id=? AND c.status='ACTIVE' AND li.status='ACTIVE'`).bind(lessonId).first<Record<string,unknown>>();
    if(!lesson) continue;
    const team=await getDb().prepare(`SELECT ct.class_id,ct.teacher_id,t.status AS teacher_status FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=?`).bind(lesson.class_id).all<Record<string,unknown>>();
    const connections=await getDb().prepare("SELECT teacher_id,calendar_id,calendar_sync_default_enabled FROM teacher_calendar_connections WHERE provider='GOOGLE'").all<Record<string,unknown>>();
    recipients.push(...lessonCalendarState(lesson,{calendar_sync_enabled:lesson.class_calendar_sync_enabled},{assignment_mode:lesson.assignment_mode},team.results,connections.results,[]).calendar_recipients);
  }
  const pending=recipients.some((recipient)=>recipient.status === "PENDING");
  const missing=recipients.some((recipient)=>recipient.status === "NOT_CONNECTED");
  return {calendarSync:pending?"PENDING":missing?"NOT_CONNECTED":"SKIPPED",calendarNotConnected:missing,calendarRecipients:recipients};
}

export function deriveClassWeekday(startDate: string) {
  return weekdayFromCalendarDate(startDate);
}

function operationAudit(db: ReturnType<typeof getDb>, user: Awaited<ReturnType<typeof requireUser>>, action: string, entityId: string, metadata: Record<string, unknown>) {
  return db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES(?,?,?,'LESSON_INSTANCE',?,?)")
    .bind(id(),user.id,action,entityId,JSON.stringify({...metadata,operatorTeacherId:user.teacherId ?? null}));
}

async function ensureClassAccess(user: Awaited<ReturnType<typeof requireUser>>, classId: string) {
  const row = await getDb().prepare(`SELECT * FROM classes c WHERE c.id = ? AND c.status = 'ACTIVE'
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)) LIMIT 1`)
    .bind(classId, user.role, user.teacherId, user.teacherId, user.teacherId).first<Record<string, unknown>>();
  if (!row) throw new Response(JSON.stringify({ error: "Class not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  return row;
}

async function ensureLessonAttendanceAccess(user: Awaited<ReturnType<typeof requireUser>>, lessonInstanceId: string) {
  const row = await getDb().prepare(`SELECT li.*, c.teacher_id AS class_teacher_id, c.name AS class_name, c.subject AS class_subject
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    WHERE li.id=? AND c.status='ACTIVE' LIMIT 1`).bind(lessonInstanceId).first<Record<string, unknown>>();
  if (!row) {
    throw new Response(JSON.stringify({ error: "Lesson not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  await ensureClassAccess(user, String(row.class_id));
  return row;
}

async function ensureClassLifecycleAccess(user: Awaited<ReturnType<typeof requireUser>>, classId: string) {
  const row = await getDb().prepare(`SELECT * FROM classes c WHERE c.id=? AND c.status IN ('ACTIVE','REMOVED','ARCHIVED')
    AND NOT EXISTS (SELECT 1 FROM recovery_snapshots r WHERE r.entity_type='CLASS' AND r.entity_id=c.id
      AND r.snapshot_version=3 AND r.restore_status IN ('AVAILABLE','RESTORING') AND c.status='ARCHIVED')
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)) LIMIT 1`)
    .bind(classId,user.role,user.teacherId,user.teacherId).first<Record<string, unknown>>();
  if (!row) {
    throw new Response(JSON.stringify({ error: "Class not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  return row;
}

async function ensureStudentAccess(user: Awaited<ReturnType<typeof requireUser>>, studentId: string) {
  const row = await getDb()
    .prepare(
      `SELECT s.id, s.status FROM students s
    WHERE s.id=? LIMIT 1`,
    )
    .bind(studentId)
    .first<Record<string, unknown>>();
  if (!row) throw new Response(JSON.stringify({ error: "Student not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  return row;
}

function studentMembershipStatement(db: ReturnType<typeof getDb>, studentId: string) {
  return db.prepare(`SELECT st.id, GROUP_CONCAT(DISTINCT c.name) AS classes,
    (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=st.id AND ae.status='ACTIVE') AS active_enrolment_count
    FROM students st LEFT JOIN enrolments e ON e.student_id=st.id AND e.status='ACTIVE'
    LEFT JOIN classes c ON c.id=e.class_id AND c.status='ACTIVE' WHERE st.id=? GROUP BY st.id`).bind(studentId);
}

async function loadActiveClassRoster(
  db: ReturnType<typeof getDb>,
  user: Awaited<ReturnType<typeof requireUser>>,
  classId?: string,
) {
  return db
    .prepare(
      `SELECT e.class_id, e.student_id, e.status AS enrolment_status, e.enrolled_at, e.ended_at,
      st.status AS student_status, st.english_full_name, st.preferred_name, st.level
      FROM enrolments e
      JOIN students st ON st.id=e.student_id
      JOIN classes c ON c.id=e.class_id
      WHERE e.status='ACTIVE' AND st.status='ACTIVE'
      AND (? IS NULL OR e.class_id=?)
      AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
      ORDER BY st.english_full_name`,
    )
    .bind(classId ?? null, classId ?? null, user.role, user.teacherId, user.teacherId)
    .all<Record<string, unknown>>();
}

function loadAuthorizedOccurrenceRoster(db: ReturnType<typeof getDb>, classId: string) {
  return db.prepare(`SELECT e.class_id,e.student_id,e.status AS enrolment_status,e.enrolled_at,e.ended_at,
    st.status AS student_status,st.english_full_name,st.preferred_name,st.level
    FROM enrolments e JOIN students st ON st.id=e.student_id
    WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE'
    ORDER BY st.english_full_name`).bind(classId).all<Record<string, unknown>>();
}

const sessionRosterSql = `SELECT s.id AS session_id, s.class_id, s.lesson_note,
  (SELECT q.manual_activated_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS manual_activated_at,
  (SELECT q.manual_cutoff_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS manual_cutoff_at,
  (SELECT q.qr_expires_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_expires_at,
  (SELECT CASE WHEN EXISTS(SELECT 1 FROM audit_logs qd JOIN lesson_instances qli ON qli.id=s.lesson_instance_id WHERE qd.id='qr-deactivated:'||q.lesson_instance_id||':'||CAST(qli.qr_revision AS TEXT)) THEN 1 ELSE 0 END FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_deactivated,
  st.id AS student_id, st.english_full_name,
  CASE WHEN ar.status='LEAVE' THEN 'ABSENT' WHEN ar.status='LATE' THEN 'PRESENT' ELSE ar.status END AS attendance_status, ar.status AS raw_status, ar.method, ar.check_in_time,
  EXISTS(SELECT 1 FROM audit_logs correction WHERE correction.entity_id=ar.id
    AND correction.entity_type='ATTENDANCE_RECORD' AND correction.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected
  FROM attendance_sessions s
  JOIN classes c ON c.id=s.class_id AND c.status='ACTIVE'
  LEFT JOIN enrolments e ON e.class_id=s.class_id AND e.status='ACTIVE'
  LEFT JOIN students st ON st.id=e.student_id AND st.status='ACTIVE'
  LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id AND ar.student_id=st.id
  WHERE s.id=? AND s.status='OPEN'
  AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers operator_team WHERE operator_team.class_id=c.id AND operator_team.teacher_id=?) OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
  ORDER BY st.english_full_name`;

function sessionRosterStatement(db: ReturnType<typeof getDb>, user: Awaited<ReturnType<typeof requireUser>>, sessionId: string) {
  return db.prepare(sessionRosterSql).bind(sessionId, user.role, user.teacherId, user.teacherId, user.teacherId);
}

function projectSessionRoster(rows: Record<string, unknown>[]) {
  return rows.filter((row) => row.student_id).map((row) => ({
    id: row.student_id,
    english_full_name: row.english_full_name,
    status: row.attendance_status ?? "PENDING",
    method: row.method ?? null,
    check_in_time: row.check_in_time ?? null,
    manually_corrected: row.manually_corrected ?? 0,
  }));
}

function attendanceCorrectionAudit(db: ReturnType<typeof getDb>, user: Awaited<ReturnType<typeof requireUser>>, sessionId: string, studentId: string, status: string) {
  // Keep QR method/time immutable for provenance and the existing QR counters.
  // The audit row records the later correction in the same transaction as the status write.
  return db.prepare(`INSERT INTO audit_logs (id,account_id,action,entity_type,entity_id,metadata)
    SELECT ?,?,'ATTENDANCE_MANUAL_CORRECTION','ATTENDANCE_RECORD',ar.id,?
    FROM attendance_records ar JOIN attendance_sessions ats ON ats.id=ar.attendance_session_id
    JOIN classes c ON c.id=ats.class_id
    WHERE ats.id=? AND ar.student_id=? AND ar.method='QR' AND ar.status!=?
      AND (ats.status='CLOSED' OR (ats.status='OPEN' AND c.status='ACTIVE'
        AND EXISTS(SELECT 1 FROM enrolments e JOIN students st ON st.id=e.student_id
          WHERE e.class_id=ats.class_id AND e.student_id=ar.student_id AND e.status='ACTIVE' AND st.status='ACTIVE')))
      AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
        OR EXISTS(SELECT 1 FROM class_teachers ct2 WHERE ct2.class_id=c.id AND ct2.teacher_id=?))`)
    .bind(id(), user.id, JSON.stringify({ sessionId, studentId, status }), sessionId, studentId, status, user.role, user.teacherId, user.teacherId, user.teacherId);
}

function closedAttendanceProjection(db: ReturnType<typeof getDb>, sessionId: string) {
  return [
    db.prepare(`SELECT s.id, s.class_id, s.lesson_instance_id, s.teacher_id, s.status, s.lesson_note, s.closed_at,
      li.id AS occurrence_id, li.status AS lesson_status, li.class_slot_id, li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name, t.english_name AS teacher_name,
      SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present_count,
      SUM(CASE WHEN ar.status IN ('ABSENT','LEAVE') THEN 1 ELSE 0 END) AS absent_count,
      SUM(CASE WHEN ar.status='LEAVE' THEN 1 ELSE 0 END) AS leave_count,
      SUM(CASE WHEN ar.status='LATE' THEN 1 ELSE 0 END) AS late_count,
      COUNT(ar.id) AS total_count
      FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id
      JOIN classes c ON c.id=s.class_id LEFT JOIN teachers t ON t.id=s.teacher_id
      LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id
      WHERE s.id=? GROUP BY s.id,li.id,c.id,t.id`).bind(sessionId),
    db.prepare(`SELECT ar.id,ar.attendance_session_id AS session_id,ar.student_id,ar.student_name_snapshot AS student_name,
      CASE WHEN ar.status='LEAVE' THEN 'ABSENT' WHEN ar.status='LATE' THEN 'PRESENT' ELSE ar.status END AS status,ar.status AS raw_status,ar.method,ar.check_in_time,ar.updated_at,s.class_id,s.teacher_id,s.lesson_note,
      li.id AS occurrence_id,li.lesson_date,li.start_time,li.end_time,li.type,li.status AS lesson_status,c.name AS class_name,t.english_name AS teacher_name,
      EXISTS(SELECT 1 FROM audit_logs correction WHERE correction.entity_id=ar.id
        AND correction.entity_type='ATTENDANCE_RECORD' AND correction.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected
      FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id
      JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
      LEFT JOIN teachers t ON t.id=s.teacher_id
      WHERE ar.attendance_session_id=? ORDER BY ar.student_name_snapshot`).bind(sessionId),
  ];
}

async function classDeletionMemberships(snapshot: Record<string, unknown>) {
  const students = [...new Set(((snapshot.enrolments ?? []) as Record<string,unknown>[]).map(row => String(row.student_id)))];
  if (!students.length) return [];
  const selector = typeof env !== "undefined" && env.BRIGHTPATH_DATABASE === "postgres" ? "SELECT jsonb_array_elements_text(CAST(? AS jsonb))" : "SELECT value FROM json_each(?)";
  const rows = await getDb().prepare(`SELECT s.id,GROUP_CONCAT(DISTINCT c.name) AS classes,
    (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=s.id AND ae.status='ACTIVE') AS active_enrolment_count,
    (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=s.id) AS total_enrolment_count
    FROM students s LEFT JOIN enrolments e ON e.student_id=s.id AND e.status='ACTIVE'
    LEFT JOIN classes c ON c.id=e.class_id AND c.status='ACTIVE'
    WHERE s.id IN (${selector}) GROUP BY s.id`).bind(JSON.stringify(students)).all<Record<string,unknown>>();
  return rows.results;
}

async function lessonCancellationConflict(lessonInstanceId: string) {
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

function malaysiaNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

function buildEffectiveOccurrences(classRows: Record<string, unknown>[], instanceRows: Record<string, unknown>[], slotRows: Record<string, unknown>[], today: string, selectedWeekStart: string, selectedWeekEnd: string) {
  const rangeStart = selectedWeekStart < addDays(today, -14) ? selectedWeekStart : addDays(today, -14);
  const rangeEnd = selectedWeekEnd > addDays(today, 70) ? selectedWeekEnd : addDays(today, 70);
  const generated = classRows.flatMap((classRow) => {
    const classId = String(classRow.id);
    const classInstances = instanceRows.filter((row) => String(row.class_id) === classId);
    const instances = classInstances.filter((row) => String(row.lesson_date) >= rangeStart && String(row.lesson_date) <= rangeEnd);
    const regularKeys = new Set(instances.filter((row) => row.type === "REGULAR").map((row) => `${String(row.class_slot_id ?? "legacy")}:${String(row.lesson_date)}`));
    if(typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled())for(const row of classInstances)if(row.type==='REGULAR'&&row.original_occurrence_date)regularKeys.add(`${String(row.class_slot_id??'legacy')}:${String(row.original_occurrence_date)}`);
    const regularById = new Map(classInstances.filter((row) => row.type === "REGULAR").map((row) => [String(row.id), row]));
    const replacementKeys = new Set(classInstances.filter((row) => row.type === "REPLACEMENT" && row.status !== "CANCELLED").map((row) => {
      const original = regularById.get(String(row.replaces_lesson_id ?? ""));
      return `${String(original?.class_slot_id ?? "legacy")}:${String(original?.lesson_date ?? row.original_occurrence_date)}`;
    }));
    const occurrences: Record<string, unknown>[] = instances.map((row) => ({
      ...row,
      occurrence_id: row.id,
      occurrence_key: `instance:${row.id}`,
      occurrence_status: row.status,
    }));
    const activeSlots = slotRows.filter((slot) => String(slot.class_id) === classId && slot.status === "ACTIVE");
    const rules = activeSlots.length ? activeSlots : [{ id: null, weekday: classRow.weekly_day, start_time: classRow.start_time, end_time: classRow.end_time, teacher_id: classRow.teacher_id, teacher_name: classRow.teacher_name }];
    for (const rule of rules) for (let date = rangeStart; date <= rangeEnd; date = addDays(date, 1)) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      const slotId = rule.id ? String(rule.id) : null;
      const recurrenceKey = `${slotId ?? "legacy"}:${date}`;
      if (date < String(rule.start_date ?? classRow.start_date) || (rule.end_date && date > String(rule.end_date).slice(0, 10)) || weekday !== Number(rule.weekday) || regularKeys.has(recurrenceKey)) continue;
      occurrences.push({
        occurrence_id: null,
        occurrence_key: `${replacementKeys.has(recurrenceKey) ? "replaced" : "regular"}:${classId}:${slotId ?? "legacy"}:${date}`,
        class_id: classId,
        class_slot_id: slotId,
        class_name: classRow.name,
        platform_type: rule.platform_type ?? rule.platformType ?? classRow.platform_type,
        platform_other_name: rule.platform_other_name ?? rule.platformOtherName ?? classRow.platform_other_name,
        teacher_id: slotId ? rule.teacher_id ?? null : classRow.teacher_id,
        teacher_name: slotId ? rule.teacher_name ?? null : classRow.teacher_name,
        type: "REGULAR",
        status: replacementKeys.has(recurrenceKey) ? "REPLACED" : "ACTIVE",
        occurrence_status: replacementKeys.has(recurrenceKey) ? "REPLACED" : "ACTIVE",
        lesson_date: date,
        start_time: rule.start_time,
        end_time: rule.end_time,
        calendar_sync_enabled: classRow.calendar_sync_enabled,
        reason: replacementKeys.has(recurrenceKey) ? "Replacement scheduled" : null,
      });
    }
    return occurrences;
  });
  const included = new Set(generated.map((row) => String(row.id ?? row.occurrence_id ?? "" )).filter(Boolean));
  for (const row of instanceRows) if (!included.has(String(row.id))) generated.push({ ...row, occurrence_id: row.id, occurrence_key: `instance:${row.id}`, occurrence_status: row.status });
  return generated.sort((a, b) => `${a.lesson_date} ${a.start_time}`.localeCompare(`${b.lesson_date} ${b.start_time}`));
}

function buildAttendanceLessons(effectiveOccurrences: Record<string, unknown>[], today: string, now: number, sessionRows: Record<string, unknown>[], historyRows: Record<string, unknown>[], selectedWeekStart: string, selectedWeekEnd: string) {
  const allSessions = [...sessionRows, ...historyRows];
  const rangeStart = selectedWeekStart < addDays(today, -14) ? selectedWeekStart : addDays(today, -14);
  const rangeEnd = selectedWeekEnd > today ? selectedWeekEnd : today;
  return effectiveOccurrences
    .filter((row) => (String(row.lesson_date) >= rangeStart && String(row.lesson_date) <= rangeEnd)
      || (String(row.lesson_date) >= today && Boolean(attendanceSessionForOccurrence(row, allSessions))))
    .map((row): Record<string, unknown> => {
      const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
      if (occurrenceStatus === "CANCELLED" || occurrenceStatus === "REPLACED") return { ...row, attendance_state: occurrenceStatus, attendance_started: false, session_id: null, session: null };
      const session = attendanceSessionForOccurrence(row, allSessions);
      const timing = malaysiaLessonTiming(String(row.lesson_date), String(row.start_time), String(row.end_time), now);
      const attendanceState = session?.status === "CLOSED" ? "CLOSED" : timing.ended ? "NOT_RECORDED" : session?.status === "OPEN" ? "OPEN" : timing.active ? "AVAILABLE" : "UPCOMING";
      return { ...row, attendance_state: attendanceState, attendance_started: !timing.before, crosses_midnight: timing.crossesMidnight, session_id: session?.id ?? null, session };
    })
    .sort((a, b) => `${b.lesson_date} ${b.start_time}`.localeCompare(`${a.lesson_date} ${a.start_time}`));
}

export async function GET(request: Request) {
  const getStartedAt = performance.now();
  try {
    const user = await requireUser(request);
    const db = getDb();
    if (user.role === "TEACHER" && user.teacherId) {
      await db.batch([
        db.prepare("UPDATE teachers SET status='ACTIVE', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING_ACTIVATION'").bind(user.teacherId),
        db
          .prepare(
            `UPDATE classes SET teacher_id=?, previous_teacher_id=NULL, updated_at=CURRENT_TIMESTAMP
          WHERE status='ACTIVE' AND teacher_id IS NULL AND previous_teacher_id=?`,
          )
          .bind(user.teacherId, user.teacherId),
        db
          .prepare(
            `UPDATE classes SET teacher_id=?, updated_at=CURRENT_TIMESTAMP
          WHERE status='ACTIVE' AND teacher_id IS NULL AND previous_teacher_id IS NULL
          AND updated_at < (SELECT updated_at FROM accounts WHERE teacher_id=? LIMIT 1)
          AND EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.class_id=classes.id AND s.teacher_id=?)`,
          )
          .bind(user.teacherId, user.teacherId, user.teacherId),
      ]);
    }
    const teacherFilter = user.role === "TEACHER" ? ` AND (c.teacher_id=?
      OR EXISTS (SELECT 1 FROM class_teachers ct_access WHERE ct_access.class_id=c.id AND ct_access.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_teachers ct_access2 WHERE ct_access2.class_id=c.id AND ct_access2.teacher_id=?))` : "";
    const lessonTeacherFilter = user.role === "TEACHER" ? ` AND (c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers team_access WHERE team_access.class_id=c.id AND team_access.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_teachers ct_access WHERE ct_access.class_id=c.id AND ct_access.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_teachers ct_access2 WHERE ct_access2.class_id=c.id AND ct_access2.teacher_id=?))` : "";
    const sessionTeacherFilter = user.role === "TEACHER" ? ` AND (c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct_access2 WHERE ct_access2.class_id=c.id AND ct_access2.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_teachers ct_access WHERE ct_access.class_id=c.id AND ct_access.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_teachers ct_access2 WHERE ct_access2.class_id=c.id AND ct_access2.teacher_id=?))` : "";
    const accessBind = user.role === "TEACHER" ? [user.teacherId, user.teacherId, user.teacherId] : [];
    const sessionAccessBind = user.role === "TEACHER" ? [user.teacherId,user.teacherId,user.teacherId,user.teacherId] : [];
    const malaysia = malaysiaNow();
    const today = malaysia.date;
    const requestedWeekStart = new URL(request.url).searchParams.get("weekStart") ?? today;
    const requestedTime = /^\d{4}-\d{2}-\d{2}$/.test(requestedWeekStart) ? Date.parse(`${requestedWeekStart}T00:00:00Z`) : Number.NaN;
    const todayTime = Date.parse(`${today}T00:00:00Z`);
    const boundedDate = Number.isFinite(requestedTime) && Math.abs(requestedTime - todayTime) <= 730 * 86400000 ? requestedWeekStart : today;
    const requestedWeekday = new Date(`${boundedDate}T00:00:00Z`).getUTCDay();
    const selectedWeekStart = addDays(boundedDate, -((requestedWeekday + 6) % 7));
    const selectedWeekEnd = addDays(selectedWeekStart, 6);
    const occurrenceRangeStart = selectedWeekStart < addDays(today, -14) ? selectedWeekStart : addDays(today, -14);
    const [studentCount, teacherCount, classCount, attendance, teachers, students, classes, removedClasses, sessions, history, historyRecords, classStudents, upcomingInstances] = await Promise.all([
      db.prepare("SELECT COUNT(*) AS count FROM students WHERE status='ACTIVE'").first<Record<string, unknown>>(),
      db.prepare("SELECT COUNT(*) AS count FROM teachers WHERE status != 'DISABLED'").first<Record<string, unknown>>(),
      db
        .prepare(`SELECT COUNT(*) AS count FROM classes c WHERE c.status='ACTIVE'${teacherFilter}`)
        .bind(...accessBind)
        .first<Record<string, unknown>>(),
      db
        .prepare(`SELECT SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total
          FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
          WHERE s.status='CLOSED' AND ar.status IN ('PRESENT','LATE','ABSENT','LEAVE') AND li.status NOT IN ('CANCELLED','REPLACED') AND li.lesson_date<=?${user.role === "TEACHER" ? " AND (c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))" : ""}`)
        .bind(today,...(user.role === "TEACHER" ? [user.teacherId,user.teacherId] : []))
        .first<Record<string, unknown>>(),
      user.role === "MAIN_ADMIN" ? db.prepare(`SELECT t.id, t.english_name, t.chinese_name, t.email, t.phone, t.status, t.created_at, t.zoom_scheduling_enabled,
        t.last_login_at,
        a.username, a.status AS account_status,
        (SELECT COUNT(*) FROM classes c WHERE c.teacher_id=t.id AND c.status='ACTIVE') AS class_count,
        (SELECT COUNT(*) FROM classes c WHERE c.teacher_id=t.id OR c.previous_teacher_id=t.id) AS related_class_count,
        (SELECT COUNT(*) FROM attendance_sessions s WHERE s.teacher_id=t.id) AS attendance_session_count,
        (SELECT COUNT(*) FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id WHERE s.teacher_id=t.id) AS attendance_record_count,
        (SELECT COUNT(*) FROM lesson_instances li WHERE li.teacher_id=t.id) AS lesson_count
        ,EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=t.id) AS calendar_connected
        ,COALESCE((SELECT tc.calendar_sync_default_enabled FROM teacher_calendar_connections tc WHERE tc.teacher_id=t.id LIMIT 1),0) AS calendar_sync_default_enabled
        FROM teachers t LEFT JOIN accounts a ON a.teacher_id=t.id
        ORDER BY CASE WHEN t.status='DISABLED' THEN 1 ELSE 0 END, t.created_at DESC`).all() : db.prepare(`SELECT id,english_name,chinese_name,email,phone,status,created_at,zoom_scheduling_enabled,EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=teachers.id) AS calendar_connected,COALESCE((SELECT tc.calendar_sync_default_enabled FROM teacher_calendar_connections tc WHERE tc.teacher_id=teachers.id),0) AS calendar_sync_default_enabled,(SELECT a.username FROM accounts a WHERE a.teacher_id=teachers.id LIMIT 1) AS label_username
          FROM teachers WHERE status='ACTIVE' ORDER BY english_name`).all(),
      user.role === "MAIN_ADMIN"
        ? db.prepare(`SELECT s.*, GROUP_CONCAT(c.name, ', ') AS classes,
          (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=s.id AND ae.status='ACTIVE') AS active_enrolment_count,
          (SELECT COUNT(*) FROM enrolments he WHERE he.student_id=s.id) AS total_enrolment_count,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.student_id=s.id) AS attendance_record_count
          FROM students s
          LEFT JOIN enrolments e ON e.student_id=s.id AND e.status='ACTIVE'
          LEFT JOIN classes c ON c.id=e.class_id AND c.status='ACTIVE'
          GROUP BY s.id ORDER BY LOWER(s.english_full_name), s.id`).all()
        : db.prepare(
          `SELECT s.*, GROUP_CONCAT(DISTINCT c.name) AS classes,
          (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=s.id AND ae.status='ACTIVE') AS active_enrolment_count,
          (SELECT COUNT(*) FROM enrolments he WHERE he.student_id=s.id) AS total_enrolment_count,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.student_id=s.id) AS attendance_record_count
          FROM students s
          LEFT JOIN enrolments e ON e.student_id=s.id AND e.status='ACTIVE'
          LEFT JOIN classes c ON c.id=e.class_id AND c.status='ACTIVE'
          WHERE s.status='ACTIVE'
          GROUP BY s.id ORDER BY LOWER(s.english_full_name), s.id`,
        ).all(),
      db
        .prepare(`SELECT c.*, t.english_name AS teacher_name,
        EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE') AS teacher_calendar_connected,
        COALESCE((SELECT tc.calendar_sync_default_enabled FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE' LIMIT 1),0) AS teacher_calendar_sync_default_enabled,
        (SELECT m.zoom_meeting_id FROM zoom_class_mappings m WHERE m.class_id=c.id AND m.disposition='LINKED' LIMIT 1) AS zoom_meeting_id,
        (SELECT m.reconciliation_state FROM zoom_class_mappings m WHERE m.class_id=c.id AND m.disposition='LINKED' LIMIT 1) AS zoom_reconciliation_state,
        CASE WHEN c.calendar_sync_enabled=0 THEN 'CALENDAR_OFF'
          WHEN c.teacher_id IS NULL OR NOT EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE') THEN 'NOT_CONNECTED'
          WHEN EXISTS(SELECT 1 FROM lesson_instances li JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id WHERE li.class_id=c.id AND li.lesson_date>=CURRENT_DATE AND li.status='ACTIVE' AND l.sync_status='FAILED') THEN 'SYNC_FAILED'
          WHEN EXISTS(SELECT 1 FROM lesson_instances li LEFT JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id WHERE li.class_id=c.id AND li.lesson_date>=CURRENT_DATE AND li.status='ACTIVE' AND li.calendar_sync_enabled=1 AND (l.id IS NULL OR l.sync_status='PENDING')) THEN 'SYNCING'
          ELSE 'CALENDAR_ON' END AS calendar_status,
        COUNT(DISTINCT CASE WHEN e.status='ACTIVE' AND st.status='ACTIVE' THEN e.student_id END) AS student_count,
        COUNT(DISTINCT CASE WHEN e.status='ACTIVE' AND st.status='ACTIVE' THEN e.id END) AS active_enrolment_count,
        COUNT(DISTINCT e.student_id) AS total_student_count,
        (SELECT COUNT(*) FROM attendance_sessions ats WHERE ats.class_id=c.id) AS session_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.class_id=c.id) AS record_count,
        (SELECT COUNT(*) FROM attendance_sessions os WHERE os.class_id=c.id AND os.status='OPEN') AS open_session_count
        FROM classes c LEFT JOIN teachers t ON t.id=c.teacher_id LEFT JOIN enrolments e ON e.class_id=c.id LEFT JOIN students st ON st.id=e.student_id
        WHERE c.status='ACTIVE'${teacherFilter} GROUP BY c.id, t.english_name ORDER BY c.name`)
        .bind(...accessBind)
        .all(),
      db
        .prepare(
          `SELECT c.*, CASE WHEN c.status IN ('ARCHIVED','REMOVED') THEN 'ARCHIVED' ELSE c.status END AS status,
            EXISTS(SELECT 1 FROM audit_logs aa WHERE aa.entity_type='CLASS' AND aa.entity_id=c.id AND aa.action IN ('CLASS_AUTO_ARCHIVED','CLASS_AUTO_ARCHIVED_DONE')) AS auto_archived,
            t.english_name AS teacher_name,
            EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE') AS teacher_calendar_connected,
            COALESCE((SELECT tc.calendar_sync_default_enabled FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE' LIMIT 1),0) AS teacher_calendar_sync_default_enabled,
            (SELECT m.zoom_meeting_id FROM zoom_class_mappings m WHERE m.class_id=c.id AND m.disposition='LINKED' LIMIT 1) AS zoom_meeting_id,
            (SELECT m.reconciliation_state FROM zoom_class_mappings m WHERE m.class_id=c.id AND m.disposition='LINKED' LIMIT 1) AS zoom_reconciliation_state,
            CASE WHEN c.calendar_sync_enabled=0 THEN 'CALENDAR_OFF'
              WHEN c.teacher_id IS NULL OR NOT EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE') THEN 'NOT_CONNECTED'
              WHEN EXISTS(SELECT 1 FROM lesson_instances li JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id WHERE li.class_id=c.id AND li.lesson_date>=CURRENT_DATE AND li.status='ACTIVE' AND l.sync_status='FAILED') THEN 'SYNC_FAILED'
              WHEN EXISTS(SELECT 1 FROM lesson_instances li LEFT JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id WHERE li.class_id=c.id AND li.lesson_date>=CURRENT_DATE AND li.status='ACTIVE' AND li.calendar_sync_enabled=1 AND (l.id IS NULL OR l.sync_status='PENDING')) THEN 'SYNCING'
              ELSE 'CALENDAR_ON' END AS calendar_status,
            COUNT(DISTINCT CASE WHEN e.status='ACTIVE' AND st.status='ACTIVE' THEN e.student_id END) AS student_count,
            COUNT(DISTINCT CASE WHEN e.status='ACTIVE' AND st.status='ACTIVE' THEN e.id END) AS active_enrolment_count,
            COUNT(DISTINCT e.student_id) AS total_student_count,
            (SELECT COUNT(*) FROM attendance_sessions ats WHERE ats.class_id=c.id) AS session_count,
            (SELECT COUNT(*) FROM attendance_records ar WHERE ar.class_id=c.id) AS record_count,
            (SELECT COUNT(*) FROM attendance_sessions os WHERE os.class_id=c.id AND os.status='OPEN') AS open_session_count
            FROM classes c
            LEFT JOIN teachers t ON t.id=c.teacher_id
            LEFT JOIN enrolments e ON e.class_id=c.id
            LEFT JOIN students st ON st.id=e.student_id
            WHERE c.status IN ('REMOVED','ARCHIVED')${teacherFilter}
              AND NOT EXISTS (SELECT 1 FROM recovery_snapshots r WHERE r.entity_type='CLASS' AND r.entity_id=c.id
                AND r.snapshot_version=3 AND r.restore_status IN ('AVAILABLE','RESTORING'))
            GROUP BY c.id, t.english_name ORDER BY c.updated_at DESC, c.name`,
        )
        .bind(...accessBind)
        .all(),
      db
        .prepare(
          `SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status, s.opened_at, s.expires_at, COALESCE((SELECT q.access_code FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id AND q.revoked=0),s.qr_access_code) AS qr_access_code,
        li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name, c.subject, t.english_name AS teacher_name,
        s.status AS display_status,
        (SELECT CASE WHEN q.revoked=1 OR q.revision<>li.qr_revision THEN 1 ELSE 0 END FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_revoked,
        (SELECT CASE WHEN EXISTS(SELECT 1 FROM audit_logs qd WHERE qd.id='qr-deactivated:'||q.lesson_instance_id||':'||CAST(li.qr_revision AS TEXT)) THEN 1 ELSE 0 END FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_deactivated,
        (SELECT q.manual_activated_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS manual_activated_at,
        (SELECT q.manual_cutoff_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS manual_cutoff_at,
        (SELECT q.qr_expires_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_expires_at,
        CASE WHEN COALESCE((SELECT q.qr_expires_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id),s.expires_at) > CURRENT_TIMESTAMP THEN 1 ELSE 0 END AS qr_available,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.attendance_session_id=s.id AND ar.status IN ('PRESENT','LATE')) AS present_count,
        (SELECT COUNT(*) FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=s.class_id AND e.status='ACTIVE' AND st.status='ACTIVE') AS roster_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.attendance_session_id=s.id AND (ar.status!='PENDING' OR ar.method IS NOT NULL OR ar.check_in_time IS NOT NULL)) AS meaningful_count
        FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id LEFT JOIN teachers t ON t.id=s.teacher_id
        WHERE s.status='OPEN' AND c.status='ACTIVE'${sessionTeacherFilter} ORDER BY s.opened_at DESC`,
        )
        .bind(...sessionAccessBind)
        .all(),
      db
        .prepare(
          `SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status, s.closed_at, s.lesson_note, li.id AS occurrence_id, li.status AS lesson_status, li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name, t.english_name AS teacher_name,
        SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present_count,
        SUM(CASE WHEN ar.status IN ('ABSENT','LEAVE') THEN 1 ELSE 0 END) AS absent_count,
        SUM(CASE WHEN ar.status='LEAVE' THEN 1 ELSE 0 END) AS leave_count,
        SUM(CASE WHEN ar.status='LATE' THEN 1 ELSE 0 END) AS late_count,
        COUNT(ar.id) AS total_count
        FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
        LEFT JOIN teachers t ON t.id=s.teacher_id LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id
        WHERE s.status='CLOSED'${sessionTeacherFilter}
        GROUP BY s.id, li.id, li.type, li.lesson_date, li.start_time, li.end_time, c.name, t.english_name
        ORDER BY s.closed_at DESC`,
        )
        .bind(...sessionAccessBind)
        .all(),
      db
        .prepare(
          `SELECT ar.id, ar.attendance_session_id AS session_id, ar.student_id, ar.student_name_snapshot AS student_name,
        CASE WHEN ar.status='LEAVE' THEN 'ABSENT' WHEN ar.status='LATE' THEN 'PRESENT' ELSE ar.status END AS status, ar.status AS raw_status, ar.method, ar.check_in_time, ar.updated_at, s.class_id, s.teacher_id, s.lesson_note,
        EXISTS(SELECT 1 FROM audit_logs correction WHERE correction.entity_id=ar.id
          AND correction.entity_type='ATTENDANCE_RECORD' AND correction.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected,
        li.id AS occurrence_id, li.lesson_date, li.start_time, li.end_time, li.type, li.status AS lesson_status, c.name AS class_name, t.english_name AS teacher_name
        FROM attendance_records ar
        JOIN attendance_sessions s ON s.id=ar.attendance_session_id
        JOIN lesson_instances li ON li.id=s.lesson_instance_id
        JOIN classes c ON c.id=s.class_id
        LEFT JOIN teachers t ON t.id=s.teacher_id
        WHERE s.status='CLOSED'${sessionTeacherFilter}
        ORDER BY li.lesson_date DESC, c.name, ar.student_name_snapshot`,
        )
        .bind(...sessionAccessBind)
        .all(),
      loadActiveClassRoster(db, user),
      db
        .prepare(
          `SELECT li.id, li.class_id, li.class_slot_id, li.teacher_id, li.substitute_teacher_id, li.substitute_reason, li.type, li.status, li.lesson_date, li.start_time, li.end_time, li.original_occurrence_date, li.replaces_lesson_id, li.reason, li.calendar_sync_enabled,
        (SELECT z.status FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS zoom_booking_status,
        (SELECT z.provider_status FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS zoom_provider_status,
        (SELECT z.provider_meeting_id FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS provider_meeting_id,
        (SELECT z.provider_account_key FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS provider_account_key,
        (SELECT z.id FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS booking_id,
        c.name AS class_name, c.subject, ${lessonPlatformTypeSql()} AS platform_type, ${lessonPlatformOtherNameSql()} AS platform_other_name, li.platform_type AS lesson_platform_type, CASE WHEN li.type='REPLACEMENT' AND EXISTS(SELECT 1 FROM audit_logs soft WHERE soft.id='zoom-soft-replace:'||li.id AND soft.action='ZOOM_SOFT_REPLACE') THEN 1 ELSE 0 END AS zoom_soft_replacement, CASE WHEN li.type='EXTRA' AND li.status='CANCELLED' AND EXISTS(SELECT 1 FROM zoom_booking_requests rz WHERE rz.approved_lesson_id=li.id AND rz.lesson_type='EXTRA' AND rz.provider_meeting_kind='RECURRING' AND rz.status='BOOKED') THEN 1 ELSE 0 END AS zoom_soft_cancelled, CASE WHEN li.type='EXTRA' AND EXISTS(SELECT 1 FROM zoom_booking_requests rz WHERE rz.approved_lesson_id=li.id AND rz.lesson_type='EXTRA' AND rz.provider_meeting_kind='RECURRING' AND rz.status='BOOKED') THEN 1 ELSE 0 END AS zoom_extra_recurring, t.english_name AS teacher_name, st.english_name AS substitute_teacher_name
        FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN teachers t ON t.id=li.teacher_id LEFT JOIN teachers st ON st.id=li.substitute_teacher_id
        LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=li.class_id
        WHERE c.status='ACTIVE' AND li.lesson_date>=?${lessonTeacherFilter}
        ORDER BY li.lesson_date, li.start_time`,
        )
        .bind(occurrenceRangeStart, ...(user.role === "TEACHER" ? [user.teacherId, user.teacherId, user.teacherId, user.teacherId] : []))
        .all(),
    ]);
    const baseQueriesCompletedAt = performance.now();
    const classStudentRows = classStudents.results as Record<string, unknown>[];
    const activeRosterByClass = new Map<string, Set<string>>();
    for (const row of classStudentRows) {
      const classId = String(row.class_id);
      const roster = activeRosterByClass.get(classId) ?? new Set<string>();
      roster.add(String(row.student_id));
      activeRosterByClass.set(classId, roster);
    }
    const syncActiveRosterCount = (rows: Record<string, unknown>[]): Record<string, unknown>[] => rows.map((row) => {
      const count = activeRosterByClass.get(String(row.id))?.size ?? 0;
      return { ...row, student_count: count, active_enrolment_count: count };
    });
    const now = Date.now();
    const sessionRows = (sessions.results as Record<string, unknown>[]).map((row) => ({
      ...row,
      qr_available: qrWindow(row, now).active && !Number(row.qr_deactivated ?? 0) ? 1 : 0,
    }));
    const authorizedClassIds = (classes.results as Record<string, unknown>[]).map((row) => String(row.id));
    // Calendar metadata depends on the authorized Classes, not on the other
    // relationship reads. Keep all existing queries in one read-only phase.
    const [accessibleSlots, accessibleClassTeachers, accessibleSlotTeachers, accessibleSlotProviderMappings, accessibleLegacyZoomMappings, teacherZoomAccess, substituteDuties, calendarLinks, calendarConnections] = await Promise.all([
      db.prepare(`SELECT s.*,
      CASE WHEN s.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT st.teacher_id FROM class_slot_teachers st WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1),CASE WHEN s.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id,
      CASE WHEN s.assignment_mode='TEAM' THEN 'Teaching Team' ELSE COALESCE((SELECT t.english_name FROM class_slot_teachers st JOIN teachers t ON t.id=st.teacher_id WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1),CASE WHEN s.assignment_mode='LEGACY' THEN ct.english_name END) END AS teacher_name
      FROM class_weekly_slots s JOIN classes c ON c.id=s.class_id LEFT JOIN teachers ct ON ct.id=c.teacher_id
      WHERE c.status='ACTIVE' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?) OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?))
      ORDER BY s.class_id,s.created_at,s.id`).bind(user.role,user.teacherId,user.teacherId,user.teacherId).all<Record<string, unknown>>(),
      db.prepare(`SELECT ct.class_id,ct.teacher_id,t.english_name AS teacher_name,t.status AS teacher_status,ct.display_order
      FROM class_teachers ct JOIN classes c ON c.id=ct.class_id JOIN teachers t ON t.id=ct.teacher_id
      WHERE (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?))
      ORDER BY ct.class_id,ct.created_at,ct.teacher_id`).bind(user.role,user.teacherId,user.teacherId).all<Record<string, unknown>>(),
      db.prepare(`SELECT st.slot_id,st.teacher_id,t.english_name AS teacher_name
      FROM class_slot_teachers st JOIN class_weekly_slots s ON s.id=st.slot_id JOIN classes c ON c.id=s.class_id JOIN teachers t ON t.id=st.teacher_id
      WHERE (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?))
      ORDER BY st.slot_id,st.created_at,st.teacher_id`).bind(user.role,user.teacherId,user.teacherId).all<Record<string, unknown>>(),
      db.prepare(`SELECT s.id AS slot_id,'ZOOM' AS provider,
        COALESCE(pm.provider_account_key,zcm.provider_account_key) AS provider_account_key,
        COALESCE(zcm.zoom_meeting_id,pm.external_resource_id) AS external_resource_id,
        COALESCE(pm.status,'ACTIVE') AS status,zcm.zoom_topic_snapshot
      FROM class_weekly_slots s JOIN classes c ON c.id=s.class_id
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=s.id AND pm.provider='ZOOM'
      LEFT JOIN zoom_class_mappings zcm ON zcm.class_id=s.class_id AND zcm.disposition='LINKED'
        AND ((zcm.provider_account_key=pm.provider_account_key AND (zcm.zoom_meeting_id=pm.external_resource_id OR pm.external_resource_id='zoom-series:'||zcm.zoom_meeting_id||':slot:'||s.id)) OR (zcm.class_slot_id=s.id AND (pm.external_resource_id IS NULL OR pm.external_resource_id='slot:'||s.id)))
      WHERE (pm.slot_id IS NOT NULL OR zcm.zoom_meeting_id IS NOT NULL)
        AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?))
      ORDER BY s.id`).bind(user.role,user.teacherId,user.teacherId).all<Record<string, unknown>>(),
      db.prepare(`SELECT m.class_id,m.provider_account_key,COUNT(*) AS mapping_count
      FROM zoom_class_mappings m JOIN classes c ON c.id=m.class_id
      WHERE c.platform_type='ZOOM' AND m.disposition='LINKED' AND m.class_slot_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM class_weekly_slots s WHERE s.class_id=c.id)
        AND (SELECT COUNT(*) FROM zoom_class_mappings unique_mapping WHERE unique_mapping.class_id=m.class_id AND unique_mapping.disposition='LINKED')=1
        AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?))
      GROUP BY m.class_id,m.provider_account_key`).bind(user.role,user.teacherId,user.teacherId).all<Record<string, unknown>>(),
      user.role === "MAIN_ADMIN" || !user.teacherId
        ? Promise.resolve(null)
        : db.prepare("SELECT zoom_scheduling_enabled FROM teachers WHERE id=? LIMIT 1").bind(user.teacherId).first<Record<string, unknown>>(),
      Promise.resolve({ results: [] }),
      authorizedClassIds.length ? db.prepare(`SELECT l.lesson_instance_id,l.teacher_id,l.google_calendar_id,l.google_event_id,l.sync_status,l.last_error_code,l.updated_at
        FROM lesson_calendar_links l JOIN lesson_instances li ON li.id=l.lesson_instance_id WHERE li.class_id IN (${authorizedClassIds.map(()=>"?").join(",")})`)
        .bind(...authorizedClassIds).all<Record<string,unknown>>() : Promise.resolve({results:[]}),
      db.prepare("SELECT teacher_id,calendar_id,calendar_sync_default_enabled FROM teacher_calendar_connections WHERE provider='GOOGLE'").all<Record<string,unknown>>(),
    ]);
    const relationshipQueriesCompletedAt = performance.now();
    const rawOccurrences = buildEffectiveOccurrences(classes.results as Record<string, unknown>[], upcomingInstances.results as Record<string, unknown>[], accessibleSlots.results, today, selectedWeekStart, selectedWeekEnd);
    const effectiveOccurrences: Record<string,unknown>[] = (await restoredZoomLessonProjection(rawOccurrences)).map((lesson) => ({...lesson, ...lessonCalendarState(lesson,
      (classes.results as Record<string,unknown>[]).find((row)=>row.id===lesson.class_id) ?? {},
      accessibleSlots.results.find((row)=>row.id===lesson.class_slot_id), accessibleClassTeachers.results,
      calendarConnections.results, calendarLinks.results)}));
    const upcoming = effectiveOccurrences.filter((row) => String(row.lesson_date) >= today);
    const attendanceLessons = buildAttendanceLessons(effectiveOccurrences, today, now, sessionRows, history.results as Record<string, unknown>[], selectedWeekStart, selectedWeekEnd);
    const zoomAccess = user.role === "MAIN_ADMIN" ? true : Boolean(user.teacherId && (Number(teacherZoomAccess?.zoom_scheduling_enabled) === 1));
    return Response.json(
      {
        user: { ...user, zoomSchedulingEnabled: zoomAccess },
        summary: {
          students: Number(studentCount?.count ?? 0),
          teachers: user.role === "MAIN_ADMIN" ? Number(teacherCount?.count ?? 0) : undefined,
          classes: Number(classCount?.count ?? 0),
          attendanceRate: Number(attendance?.total ?? 0) ? Math.round((Number(attendance?.present ?? 0) / Number(attendance?.total)) * 100) : null,
        },
        teachers: (teachers.results as Record<string, unknown>[]).map(({ label_username, ...row }) => withTeacherLabelColor(row, label_username ?? row.username)),
        students: students.results,
        classes: syncActiveRosterCount(classes.results as Record<string, unknown>[]).map((row) => ({...row,
          calendar_sync_status: classCalendarStatus(row.calendar_sync_enabled,effectiveOccurrences.filter((lesson)=>lesson.class_id===row.id && String(lesson.lesson_date)>=today)), shared_teacher_view: user.role === "TEACHER", teaching_team_ids: accessibleClassTeachers.results.filter((member) => member.class_id === row.id).map((member) => String(member.teacher_id))})),
        removedClasses: syncActiveRosterCount(removedClasses.results as Record<string, unknown>[]),
        classStudents: classStudentRows,
        classTeachers: accessibleClassTeachers.results,
        weeklySlots: accessibleSlots.results,
        slotTeachers: accessibleSlotTeachers.results,
        slotProviderMappings: accessibleSlotProviderMappings.results,
        legacyZoomMappings: accessibleLegacyZoomMappings.results,
        substituteDuties: substituteDuties.results,
        upcoming,
        attendanceLessons,
        sessions: sessionRows,
        history: history.results,
        historyRecords: historyRecords.results,
      },
      { headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "Server-Timing": `base;dur=${Math.round(baseQueriesCompletedAt - getStartedAt)}, relationships;dur=${Math.round(relationshipQueriesCompletedAt - baseQueriesCompletedAt)}, projection;dur=${Math.round(performance.now() - relationshipQueriesCompletedAt)}`,
      } },
    );
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      {
        error: error instanceof Error ? error.message : "Unable to load BrightPath data.",
      },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const startedAt = performance.now();
  let operation = "unknown";
  let studentOperationId: string | undefined;
  let authMs = 0;
  function cancellationResponse(result: Record<string, unknown>, lifecycleStarted: number, lifecycleCompleted: number) {
    const finished = performance.now();
    const phases = { auth: authMs, preflight: lifecycleStarted - startedAt - authMs,
      lifecycle: lifecycleCompleted - lifecycleStarted, calendar_cleanup: finished - lifecycleCompleted, total: finished - startedAt };
    console.info("brightpath_cancel_lesson_stages", { operation, ...Object.fromEntries(Object.entries(phases).map(([key, value]) => [`${key}_ms`, Math.round(value)])) });
    return Response.json(result, { headers: { "Server-Timing": Object.entries(phases).map(([key, value]) => `${key};dur=${Math.max(0, value).toFixed(1)}`).join(", ") } });
  }

  try {
    const authStartedAt = performance.now();
    const user = await requireUser(request);
    authMs = performance.now() - authStartedAt;
    const body = (await request.json()) as Payload;
    operation = String(body.action ?? "unknown");
    studentOperationId=typeof body.operationId==="string"?body.operationId.slice(0,64):undefined;
    const db = getDb();
    switch (body.action) {
      case "add_student": {
        const studentId = id();
        const name = required(body.englishFullName, "English Full Name");
        const phone = text(body.phone);
        const guardianContact = text(body.guardianContact);
        const classId = text(body.classId);
        if (user.role === "TEACHER" && classId) await ensureClassAccess(user, classId);
        const statements = [db.prepare("INSERT INTO students (id, english_full_name, normalized_english_name, preferred_name, phone, guardian_name, guardian_contact, school, level, notes, created_by_account_id, father_phone, mother_phone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(studentId, name, normalizeStudentName(name), text(body.preferredName) || null, phone || null, text(body.guardianName) || null, guardianContact || null, text(body.school) || null, text(body.level) || null, text(body.notes) || null, user.id, text(body.fatherPhone) || null, text(body.motherPhone) || null)];
        if (classId) statements.push(db.prepare("INSERT INTO enrolments (id, class_id, student_id, status) VALUES (?, ?, ?, 'ACTIVE') ON CONFLICT(class_id, student_id) DO UPDATE SET status='ACTIVE', ended_at=NULL").bind(id(), classId, studentId));
        statements.push(db.prepare("SELECT * FROM students WHERE id=? LIMIT 1").bind(studentId));
        if (classId) statements.push(db.prepare(`SELECT e.class_id, e.student_id, e.status AS enrolment_status, e.enrolled_at, e.ended_at,
          st.status AS student_status, st.english_full_name, st.preferred_name, st.level
          FROM enrolments e JOIN students st ON st.id=e.student_id
          WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' ORDER BY st.english_full_name`).bind(classId));
        const results = await db.batch(statements);
        const studentResultIndex = classId ? 2 : 1;
        const student = results[studentResultIndex].results[0];
        const roster = classId ? results[3].results : undefined;
        return Response.json({ ok: true, id: studentId, student, classId: classId || null, roster, rosterCount: roster?.length }, { status: 201 });
      }
      case "archive_student": {
        const studentId = required(body.studentId, "Student");
        await ensureStudentAccess(user, studentId);
        const nextStatus = body.status === "ACTIVE" ? "ACTIVE" : "ARCHIVED";
        const statements = [db.prepare("UPDATE students SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(nextStatus, studentId)];
        if (nextStatus === "ARCHIVED") {
          statements.push(db.prepare("UPDATE enrolments SET status='INACTIVE', ended_at=COALESCE(ended_at, CURRENT_TIMESTAMP) WHERE student_id=? AND status='ACTIVE'").bind(studentId));
          statements.push(db.prepare("DELETE FROM attendance_records WHERE student_id=? AND status='PENDING' AND method IS NULL AND check_in_time IS NULL AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN')").bind(studentId));
        }
        await db.batch(statements);
        return Response.json({ ok: true, studentId, status: nextStatus });
      }
      case "bulk_students":
      case "student_bulk_status": {
        const work=studentBulkOperation(db, user, body, env.BRIGHTPATH_DATABASE === "postgres", body.action === "student_bulk_status");
        if(typeof waitUntil==="function")waitUntil(work.then(()=>undefined,()=>undefined));
        const result=await work;
        if(body.action==="student_bulk_status"&&"accepted" in result&&result.accepted&&typeof waitUntil==="function")waitUntil(studentBulkOperation(db,user,body,env.BRIGHTPATH_DATABASE==="postgres",false).then(()=>undefined,()=>undefined));
        return Response.json(result);
      }
      case "bulk_permanent_remove_students": {
        const work=bulkPermanentlyRemoveStudents(db, user, body.operationId, body.studentIds, env.BRIGHTPATH_DATABASE === "postgres", body.compact === true);
        if(typeof waitUntil==="function")waitUntil(work.then(()=>undefined,()=>undefined));
        return Response.json(await work);
      }
      case "student_removal_supersession_status": {
        return Response.json(await studentRemovalSupersessionStatus(db, user, body.operationId, body.studentIds, env.BRIGHTPATH_DATABASE === "postgres", body.observedAt));
      }
      case "student_removal_status": {
        const work=studentRemovalStatus(db, user, body.operationId, body.studentIds, env.BRIGHTPATH_DATABASE === "postgres", body.compact === true, body.receiptVersion === 1);
        if(typeof waitUntil==="function")waitUntil(work.then(()=>undefined,()=>undefined));
        const result=await work;
        console.info("brightpath_student_removal_status",{operation_id:studentOperationId,http_status:200,outcome:result.outcome,total_ms:Math.round(performance.now()-startedAt)});
        return Response.json(result);
      }
      case "permanent_delete_student": {
        const studentId = required(body.studentId, "Student");
        await ensureStudentAccess(user, studentId);
        const student = await db.prepare("SELECT id, english_full_name, created_by_account_id FROM students WHERE id=? LIMIT 1").bind(studentId).first<Record<string, unknown>>();
        if (!student) return Response.json({ error: "Student not found." }, { status: 404 });
        let snapshotId: string;
        try { snapshotId = (await createStudentRecoverySnapshot(studentId, { id: user.id, role: user.role })).snapshotId; }
        catch { return Response.json({ error: "Recovery snapshot creation failed. The Student was not deleted." }, { status: 503 }); }
        try { await db.batch([
          db.prepare("DELETE FROM attendance_records WHERE student_id=?").bind(studentId),
          db.prepare("DELETE FROM enrolments WHERE student_id=?").bind(studentId),
          db.prepare("DELETE FROM students WHERE id=?").bind(studentId),
        ]); } catch (error) { await markDeleteFailed(snapshotId); throw error; }
        return Response.json({ ok: true, studentPermanentlyDeleted: true, recoverySnapshotId: snapshotId });
      }
      case "edit_student": {
        const studentId = required(body.studentId, "Student");
        const current = await ensureStudentAccess(user, studentId);
        const name = required(body.englishFullName, "English Full Name");
        const phone = text(body.phone);
        const guardianContact = text(body.guardianContact) || null;
        const nextStatus = body.status === "ARCHIVED" ? "ARCHIVED" : body.status === "ACTIVE" ? "ACTIVE" : String(current.status);
        const statements = [db
          .prepare(`UPDATE students SET english_full_name=?, normalized_english_name=?, preferred_name=?, phone=?, guardian_name=CASE WHEN ?=1 THEN ? ELSE guardian_name END, guardian_contact=CASE WHEN ?=1 THEN ? ELSE guardian_contact END, father_phone=CASE WHEN ?=1 THEN ? ELSE father_phone END, mother_phone=CASE WHEN ?=1 THEN ? ELSE mother_phone END, school=?, level=?, notes=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
          .bind(name, normalizeStudentName(name), text(body.preferredName) || null, phone || null, Object.hasOwn(body,'guardianName')?1:0, text(body.guardianName) || null, Object.hasOwn(body,'guardianContact')?1:0, guardianContact, Object.hasOwn(body,'fatherPhone')?1:0, text(body.fatherPhone) || null, Object.hasOwn(body,'motherPhone')?1:0, text(body.motherPhone) || null, text(body.school) || null, text(body.level) || null, text(body.notes) || null, nextStatus, studentId)];
        if (nextStatus === "ARCHIVED" && current.status !== "ARCHIVED") {
          statements.push(db.prepare("UPDATE enrolments SET status='INACTIVE', ended_at=COALESCE(ended_at, CURRENT_TIMESTAMP) WHERE student_id=? AND status='ACTIVE'").bind(studentId));
          statements.push(db.prepare("DELETE FROM attendance_records WHERE student_id=? AND status='PENDING' AND method IS NULL AND check_in_time IS NULL AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN')").bind(studentId));
        }
        const results = await db.batch([...statements, db.prepare("SELECT * FROM students WHERE id=? LIMIT 1").bind(studentId)]);
        return Response.json({ ok: true, id: studentId, student: results.at(-1)?.results[0] });
      }
      case "add_teacher": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const email = required(body.email, "Email").toLowerCase();
        const existing = await db.prepare("SELECT id, english_name, chinese_name, email, phone, status FROM teachers WHERE email=? LIMIT 1").bind(email).first<Record<string, unknown>>();
        if (existing)
          return Response.json(
            {
              error: existing.status === "DISABLED" ? "This teacher previously existed in BrightPath." : "A teacher with this email already exists.",
              code: existing.status === "DISABLED" ? "TEACHER_INACTIVE" : "TEACHER_EXISTS",
              teacher: existing,
            },
            { status: 409 },
          );
        const teacherId = id();
        await db.prepare("INSERT INTO teachers (id, english_name, chinese_name, email, phone, status) VALUES (?, ?, ?, ?, ?, 'PENDING_ACTIVATION')").bind(teacherId, required(body.englishName, "English Name"), text(body.chineseName) || null, email, text(body.phone) || null).run();
        try {
          const delivery = await sendTeacherAccessEmail(db, env as unknown as Record<string, unknown>, teacherId);
          return Response.json({ ...delivery, teacherId }, { status: 201 });
        } catch (error) {
          // Creation is durable. Retry the existing Teacher; never create another identity.
          return Response.json({ ok: true, teacherId, activationEmailSent: false, emailAccepted: false,
            emailError: error instanceof Error ? error.message : "Email sending failed.",
            emailErrorCode: error instanceof TeacherEmailError ? error.code : "TEACHER_EMAIL_SEND_FAILED" }, { status: 201 });
        }
      }
      case "copy_activation_link": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        const teacher = await db.prepare("SELECT id, status FROM teachers WHERE id=? LIMIT 1").bind(teacherId).first<Record<string, unknown>>();
        if (!teacher) return Response.json({ error: "Teacher not found." }, { status: 404 });
        if (teacher.status !== "PENDING_ACTIVATION" && teacher.status !== "PENDING") return Response.json({ error: "Activation links are available only for Teachers pending activation." }, { status: 409 });
        const account = await db.prepare("SELECT id FROM accounts WHERE teacher_id=? LIMIT 1").bind(teacherId).first();
        if (account) return Response.json({ error: "This Teacher already has a login account. Restore access instead of generating an activation link." }, { status: 409 });
        const configuration = stagingEmailConfiguration(env as unknown as Record<string, unknown>);
        const token = randomToken();
        const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await db.batch([
          db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND used_at IS NULL").bind(teacherId),
          db.prepare("INSERT INTO activation_tokens (id, teacher_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(id(), teacherId, await sha256(token), expires),
        ]);
        return Response.json({ ok: true, activationUrl: new URL(`/activate?token=${encodeURIComponent(token)}`, configuration.baseUrl).href, activationRecovered: true });
      }
      case "resend_activation_email": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        return Response.json(await sendTeacherAccessEmail(db, env as unknown as Record<string, unknown>, teacherId));
      }
      case "reset_teacher_password": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        const teacher = await db.prepare("SELECT id, status FROM teachers WHERE id=? LIMIT 1").bind(teacherId).first<Record<string, unknown>>();
        if (!teacher) return Response.json({ error: "Teacher not found." }, { status: 404 });
        if (teacher.status !== "ACTIVE") return Response.json({ error: "Password reset is available only for Active Teachers." }, { status: 409 });
        const account = await db.prepare("SELECT id FROM accounts WHERE teacher_id=? AND role='TEACHER' AND status='ACTIVE' LIMIT 1").bind(teacherId).first();
        if (!account) return Response.json({ error: "This Teacher does not have an active account." }, { status: 409 });
        const token = randomToken();
        const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await db.batch([
          db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND used_at IS NULL").bind(teacherId),
          db.prepare("INSERT INTO activation_tokens (id, teacher_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(id(), teacherId, await sha256(token), expires),
        ]);
        const url = new URL(request.url);
        return Response.json({ ok: true, passwordResetUrl: `${url.origin}/reset-teacher?token=${token}` });
      }
      case "edit_teacher": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        const email = required(body.email, "Email").toLowerCase();
        const conflict = await db.prepare("SELECT id, english_name, status FROM teachers WHERE email=? AND id!=? LIMIT 1").bind(email, teacherId).first<Record<string, unknown>>();
        if (conflict)
          return Response.json(
            {
              error: conflict.status === "DISABLED" ? `This email belongs to removed Teacher ${String(conflict.english_name)}. Restore that identity instead of merging Teachers.` : `This email is already used by active Teacher ${String(conflict.english_name)}.`,
            },
            { status: 409 },
          );
        await db
          .prepare("UPDATE teachers SET english_name=?, chinese_name=?, email=?, phone=?, zoom_scheduling_enabled=?, updated_at=CURRENT_TIMESTAMP WHERE id=?")
          .bind(required(body.englishName, "English Name"), text(body.chineseName) || null, email, text(body.phone) || null, body.zoomSchedulingEnabled === "on" || body.zoomSchedulingEnabled === true ? 1 : 0, teacherId)
          .run();
        return Response.json({ ok: true });
      }
      case "restore_teacher": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        return Response.json(await restoreTeacherAccess(db, teacherId));
      }
      case "delete_teacher": // Legacy client compatibility. New clients use remove_teacher.
      case "remove_teacher": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        const assigned = await db.prepare("SELECT COUNT(*) AS count FROM classes WHERE teacher_id=? AND status='ACTIVE'").bind(teacherId).first<Record<string, unknown>>();
        if (Number(assigned?.count ?? 0) && body.confirmed !== true)
          return Response.json(
            {
              error: "This Teacher still has active Classes. Confirm removal to unassign those Classes while preserving Attendance History.",
              requiresConfirmation: true,
              classCount: Number(assigned?.count ?? 0),
            },
            { status: 409 },
          );
        await db.batch([db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND used_at IS NULL").bind(teacherId), db.prepare("DELETE FROM auth_sessions WHERE account_id IN (SELECT id FROM accounts WHERE teacher_id=?)").bind(teacherId), db.prepare("UPDATE accounts SET status='DISABLED', session_version=session_version+1, updated_at=CURRENT_TIMESTAMP WHERE teacher_id=?").bind(teacherId), db.prepare("UPDATE teachers SET status='DISABLED', updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(teacherId), db.prepare("UPDATE classes SET previous_teacher_id=teacher_id, teacher_id=NULL, updated_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND status='ACTIVE'").bind(teacherId)]);
        return Response.json({ ok: true, teacherRemoved: true });
      }
      case "preview_permanent_delete_teacher": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        return Response.json({ ok: true, preview: await previewTeacherRemoval(db, teacherId, env.BRIGHTPATH_DATABASE === "postgres") });
      }
      case "permanent_delete_teacher": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        return Response.json(await permanentlyRemoveTeacher(db, teacherId, body.confirmed === true, text(body.previewToken), env.BRIGHTPATH_DATABASE === "postgres"));
      }
      case "add_class": {
        const classSaveStartedAt = performance.now();
        const mutationId = text(body.mutationId);
        const classId = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(mutationId) ? mutationId : id();
        const slots = weeklySlotInputs(body.weeklySlots);
        const requestedTeam = stringIds(body.teacherIds);
        const assignedTeacherId = user.role === "TEACHER" ? user.teacherId : text(body.teacherId) || requestedTeam[0] || slots?.flatMap((slot) => slot.teacherIds)[0] || null;
        if (user.role === "TEACHER" && !assignedTeacherId) throw new Response(JSON.stringify({ error: "Your Teacher profile is not active." }), { status: 403 });
        const className = required(body.name, "Class Name");
        const subject = required(body.subject, "Subject");
        const startDate = required(body.startDate, "Start Date");
        const firstSlot = slots?.find((slot) => slot.status === "ACTIVE") ?? slots?.[0];
        const startTime = firstSlot?.startTime ?? required(body.startTime, "Start Time");
        const endTime = firstSlot?.endTime ?? required(body.endTime, "End Time");
        const weeklyDay = firstSlot?.weekday ?? deriveClassWeekday(startDate);
        const platform = firstSlot ? { platformType: firstSlot.platformType, platformOtherName: firstSlot.platformOtherName } : normalizePlatform(body.platformType, body.platformOtherName);
        const importSource = body.importSource && typeof body.importSource === "object" ? body.importSource as Record<string, unknown> : null;
        const importedProviderAccountKey = importSource ? text(importSource.providerAccountKey) : "";
        const importedMeetingId = importSource ? text(importSource.meetingId) : "";
        if (importSource && user.role !== "MAIN_ADMIN" && (user.role !== "TEACHER" || !user.teacherId)) throw new Response(JSON.stringify({ error: "Zoom Import requires an active Teacher or Main Admin account." }), { status: 403 });
        if (importSource && user.role === "TEACHER") {
          const teacherAccess = await db.prepare("SELECT zoom_scheduling_enabled FROM teachers WHERE id=? AND status='ACTIVE' LIMIT 1").bind(user.teacherId).first<Record<string, unknown>>();
          if (!teacherAccess || Number(teacherAccess.zoom_scheduling_enabled) !== 1) return Response.json({ error: "Zoom Schedule access denied." }, { status: 403 });
        }
        const importedSlot = importSource ? slots?.find((slot) => slot.status === "ACTIVE" && slot.platformType === "ZOOM" && slot.providerAccountKey === importedProviderAccountKey) : null;
        if (importSource && (!importedSlot || !ZOOM_PROVIDER_ACCOUNTS.some((account) => !account.hidden && account.key === importedProviderAccountKey) || !/^\d+$/.test(importedMeetingId))) {
          throw new Response(JSON.stringify({ error: "The imported Zoom meeting identity no longer matches an active Zoom Weekly Schedule. Review the Zoom Account and try again." }), { status: 400, headers: { "content-type": "application/json" } });
        }
        const usesImportedMeeting = Boolean(importSource && importedSlot);
        const importingExistingZoomMeeting = usesImportedMeeting;
        const team = [...new Set([...(assignedTeacherId ? [assignedTeacherId] : []), ...requestedTeam])];
        await validateTeachingTeam(db, body.teacherIds, team, slots);
        const retried = await db.prepare("SELECT id FROM classes WHERE id=? LIMIT 1").bind(classId).first<Record<string, unknown>>();
        if (retried) {
          const existing = await ensureClassAccess(user, classId);
          if (importingExistingZoomMeeting) {
            const linkedSource = await db.prepare(`${zoomImportOwnershipSelect} WHERE m.class_id=? AND m.provider_account_key=? AND m.zoom_meeting_id=? AND m.disposition='LINKED' LIMIT 1`)
              .bind(classId, importedProviderAccountKey, importedMeetingId).first<Record<string, unknown>>();
            if (!linkedSource || (zoomAccountRequiresHostIdentity(importedProviderAccountKey) && (!text(importSource?.hostId) || text(importSource?.hostId) !== linkedSource.zoom_host_id))) return Response.json({ error: "This Class mutation ID belongs to a different imported Zoom meeting.", code: "ZOOM_IMPORT_SOURCE_CHANGED" }, { status: 409 });
            if (zoomImportDisposition(linkedSource) !== "LINKED") return Response.json({ error: "This Zoom meeting mapping needs review before importing. No ownership was changed.", code: "ZOOM_IMPORT_MAPPING_REVIEW_REQUIRED" }, { status: 409 });
            const nameSync = await syncZoomClassMeetingNames(classId, user.id);
            return Response.json({ ok: true, classSaved: true, id: classId, classId, class: { ...existing, zoom_meeting_id: importedMeetingId }, retried: true, zoomSync: nameSync.status });
          }
          const slotSync = await reconcileZoomClassSlots(classId, user.id);
          const zoomSync = slotSync.status !== "SKIPPED" ? slotSync : await safeReconcileZoomClassMeeting(classId, user.id);
          return Response.json({ ok: true, id: classId, class: { ...existing, zoom_meeting_id: zoomSync.meetingId ?? null }, retried: true, zoomSync: zoomSync.status });
        }
        for (const slot of slots ?? []) {
          const collision = await db.prepare("SELECT class_id FROM class_weekly_slots WHERE id=? LIMIT 1").bind(slot.id).first<Record<string, unknown>>();
          if (collision) throw new Error("A Weekly Slot ID is already in use.");
        }
        let reimportingRemovedZoomMeeting = false;
        if (importingExistingZoomMeeting && importedSlot) {
          const used = await db.prepare(`${zoomImportOwnershipSelect} WHERE m.provider_account_key=? AND m.zoom_meeting_id=? LIMIT 1`).bind(importedProviderAccountKey, importedMeetingId).first<Record<string, unknown>>();
          reimportingRemovedZoomMeeting = Boolean(used && zoomImportDisposition(used) === "UNLINKED");
          if (used && zoomImportDisposition(used) === "REVIEW_REQUIRED") return Response.json({ error: "This Zoom meeting mapping needs review before importing. No ownership was changed.", code: "ZOOM_IMPORT_MAPPING_REVIEW_REQUIRED" }, { status: 409 });
          if (used && zoomImportDisposition(used) !== "UNLINKED") return Response.json({ error: "This Zoom meeting is already used by BrightPath.", code: "ZOOM_MEETING_ALREADY_USED", ...(user.role === "MAIN_ADMIN" ? { classId: used.class_id ?? null } : {}) }, { status: 409 });
        }
        let calendarSyncEnabled = body.calendarSyncEnabled === true || body.calendarSyncEnabled === "true" || body.calendarSyncEnabled === "on";
        if (body.calendarSyncEnabled === undefined && assignedTeacherId) {
          const preference = await db.prepare("SELECT calendar_sync_default_enabled FROM teacher_calendar_connections WHERE teacher_id=? LIMIT 1").bind(assignedTeacherId).first<Record<string, unknown>>();
          calendarSyncEnabled = Boolean(preference?.calendar_sync_default_enabled);
        }
        const duplicate = await db.prepare(`SELECT id, name FROM classes WHERE status='ACTIVE' AND lower(name)=lower(?) AND lower(subject)=lower(?) AND COALESCE(teacher_id,'')=COALESCE(?,'') AND start_date=? AND weekly_day=? AND start_time=? AND end_time=? LIMIT 1`).bind(className, subject, assignedTeacherId, startDate, weeklyDay, startTime, endTime).first<Record<string, unknown>>();
        // An imported Zoom Class is identified by its exact provider Account + Meeting ID, not by its display name or timetable.
        // The provider mapping uniqueness check above remains authoritative for imports.
        if (!importingExistingZoomMeeting && duplicate && body.allowDuplicate !== true) return Response.json({ error: "An identical active Class already exists.", code: "EXACT_DUPLICATE_CLASS", existingClass: duplicate }, { status: 409 });
        const insertClass = db.prepare("INSERT INTO classes (id, name, subject, teacher_id, weekly_day, start_date, start_time, end_time, location, platform_type, platform_other_name, calendar_sync_enabled, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(classId, className, subject, assignedTeacherId, weeklyDay, startDate, startTime, endTime, platform.platformOtherName ?? platform.platformType, platform.platformType, platform.platformOtherName, calendarSyncEnabled ? 1 : 0, text(body.notes) || null);
        const dbStartedAt = performance.now();
        const relationshipWrites = slots ? v2RelationshipStatements(db, classId, team, slots, false) : [];
        if (slots && team.length && body.saveTeacherOrder === true) {
          const order = [...new Set([...requestedTeam, ...team])];
          const update = orderUpdate(classId, order);
          relationshipWrites.push(db.prepare(update.sql).bind(...update.args));
        }
        const importPlan = importingExistingZoomMeeting && importSource
          ? await prepareZoomClassImport(importSource, slots ?? []) : null;
        const importWrites = importingExistingZoomMeeting && importPlan ? [
          db.prepare(`INSERT INTO zoom_class_mappings (provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,?,?,'LINKED','MATCHED',?)
            ON CONFLICT(provider_account_key,zoom_meeting_id) DO UPDATE SET
              class_id=excluded.class_id,class_slot_id=excluded.class_slot_id,zoom_host_id=excluded.zoom_host_id,
              zoom_topic_snapshot=excluded.zoom_topic_snapshot,disposition='LINKED',reconciliation_state='MATCHED',
              acted_by_account_id=excluded.acted_by_account_id,updated_at=CURRENT_TIMESTAMP
            WHERE EXISTS (SELECT 1 FROM classes old_class JOIN recovery_snapshots r ON r.entity_id=old_class.id
              WHERE old_class.id=zoom_class_mappings.class_id AND old_class.status='ARCHIVED'
                AND r.entity_type='CLASS' AND r.snapshot_version=3 AND r.restore_status='AVAILABLE')`)
            .bind(importPlan.account, importPlan.meetingId, classId, importPlan.slots[0].id, importPlan.meeting.host_id, importPlan.meeting.topic, user.id),
          ...importPlan.slots.map((slot, index) => db.prepare("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=?")
            .bind(index === 0 && !reimportingRemovedZoomMeeting ? importPlan.meetingId : `zoom-series:${importPlan.meetingId}:slot:${String(slot.id)}`, slot.id, importPlan.account)),
          db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,CASE WHEN EXISTS (SELECT 1 FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? AND class_slot_id=? AND disposition='LINKED') THEN 'ZOOM_CLASS_IMPORT' ELSE NULL END,'CLASS',?,?)")
            .bind(`zoom-class-import:${classId}`, user.id, importPlan.account, importPlan.meetingId, classId, importPlan.slots[0].id, classId, JSON.stringify({providerAccountKey: importPlan.account, meetingId: importPlan.meetingId, slotIds: importPlan.slots.map(slot => slot.id)})),
        ] : [];
        await db.batch([insertClass, ...relationshipWrites, ...importWrites]);
        const dbCompletedAt = performance.now();
        const malaysia = malaysiaNow();
        const materialized = await materializeFutureRegularLessons(db, classId, malaysia.date, 8);
        const materializationCompletedAt = performance.now();
        if (calendarSyncEnabled) deferClassCalendarSync(materialized.createdIds, "add_class");
        const teacher = assignedTeacherId ? await db.prepare(`SELECT t.english_name,
          EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=t.id AND tc.provider='GOOGLE') AS calendar_connected,
          COALESCE((SELECT tc.calendar_sync_default_enabled FROM teacher_calendar_connections tc WHERE tc.teacher_id=t.id AND tc.provider='GOOGLE' LIMIT 1),0) AS calendar_sync_default_enabled
          FROM teachers t WHERE t.id=? LIMIT 1`).bind(assignedTeacherId).first<Record<string, unknown>>() : null;
        const hasV2ZoomSlots = Boolean(slots?.some((slot) => slot.platformType === "ZOOM"));
        const providerStartedAt = performance.now();
        const zoomSync = importingExistingZoomMeeting
          ? await syncZoomClassMeetingNames(classId, user.id)
          : hasV2ZoomSlots
          ? await reconcileZoomClassSlots(classId, user.id)
          : platform.platformType === "ZOOM"
            ? await safeReconcileZoomClassMeeting(classId, user.id)
            : { status: "SKIPPED" as const };
        const providerCompletedAt = performance.now();
        const createdClass = { id: classId, name: className, subject, teacher_id: assignedTeacherId, teacher_name: teacher?.english_name ?? null, teacher_ids: team, weekly_slots: slots ?? [], teacher_calendar_connected: Boolean(teacher?.calendar_connected), teacher_calendar_sync_default_enabled: Boolean(teacher?.calendar_sync_default_enabled), weekly_day: weeklyDay, start_date: startDate, start_time: startTime, end_time: endTime, location: platform.platformOtherName ?? platform.platformType, platform_type: platform.platformType, platform_other_name: platform.platformOtherName, calendar_sync_enabled: calendarSyncEnabled ? 1 : 0, notes: text(body.notes) || null, status: "ACTIVE", student_count: 0, active_enrolment_count: 0, zoom_meeting_id: zoomSync.meetingId ?? null };
        // add_class is reconciled locally by the client rather than following the
        // mutation with the expensive whole-app query. Return the same effective
        // occurrences used by GET so a class beginning today is immediately
        // visible in Class Detail, Dashboard and the Start QR path.
        const weekday = new Date(`${malaysia.date}T00:00:00Z`).getUTCDay();
        const weekStart = addDays(malaysia.date, -((weekday + 6) % 7));
        const weekEnd = addDays(weekStart, 6);
        const instanceRows = await db.prepare("SELECT * FROM lesson_instances WHERE class_id=? AND lesson_date>=? ORDER BY lesson_date").bind(classId, malaysia.date).all<Record<string, unknown>>();
        const occurrences = buildEffectiveOccurrences([createdClass], instanceRows.results, (slots ?? []).map((slot) => ({ ...slot, class_id: classId, start_date: slot.startDate, start_time: slot.startTime, end_time: slot.endTime, platform_type: slot.platformType, platform_other_name: slot.platformOtherName, teacher_id: slot.teacherIds[0] ?? assignedTeacherId })), malaysia.date, weekStart, weekEnd);
        const attendanceLessons = buildAttendanceLessons(occurrences, malaysia.date, Date.now(), [], [], weekStart, weekEnd);
        const response = Response.json({ ok: true, classSaved: true, classId, id: classId, class: createdClass, occurrences, attendanceLessons, calendarSync: calendarSyncEnabled ? "PENDING" : "SKIPPED", zoomSync: zoomSync.status }, { status: 201 });
        const responseCompletedAt = performance.now();
        console.info("brightpath_class_save_stages", { operation: "add_class", class_id: classId, db_ms: Math.round(dbCompletedAt - dbStartedAt), materialization_ms: Math.round(materializationCompletedAt - dbCompletedAt), response_lookup_ms: Math.round(providerStartedAt - materializationCompletedAt), provider_ms: Math.round(providerCompletedAt - providerStartedAt), response_ms: Math.round(responseCompletedAt - providerCompletedAt), total_ms: Math.round(responseCompletedAt - classSaveStartedAt), provider_requests: "providerRequests" in zoomSync ? zoomSync.providerRequests : null, zoom_status: zoomSync.status, calendar_deferred: calendarSyncEnabled });
        return response;
      }
      case "reorder_class_teachers": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const ids = stringIds(body.teacherIds);
        if (!ids.length || !Array.isArray(body.teacherIds) || ids.length !== body.teacherIds.length)
          return Response.json({ error: "Invalid teacher order." }, { status: 400 });
        const update = orderUpdate(classId, ids);
        const result = await db.prepare(update.sql).bind(...update.args).run();
        if (Number(result.meta.changes) !== ids.length)
          return Response.json({ error: "Teaching team changed. Refresh Class Detail and retry." }, { status: 409 });
        return Response.json({ ok: true });
      }
      case "edit_class": {
        const classSaveStartedAt = performance.now();
        const classId = required(body.classId, "Class");
        const currentClass = await ensureClassAccess(user, classId);
        const slots = weeklySlotInputs(body.weeklySlots, true);
        const requestedTeam = stringIds(body.teacherIds);
        const retainedTeacher = body.saveTeacherOrder === true && requestedTeam.includes(text(currentClass.teacher_id))
          ? text(currentClass.teacher_id) : null;
        const assignedTeacherId = user.role === "TEACHER" ? text(currentClass.teacher_id) || requestedTeam[0] || null : body.teacherId === "__unassigned" ? null : text(body.teacherId) || retainedTeacher || requestedTeam[0] || null;
        const startDate = required(body.startDate, "Start Date");
        const firstSlot = slots?.find((slot) => slot.status === "ACTIVE") ?? slots?.[0];
        const weeklyDay = firstSlot?.weekday ?? deriveClassWeekday(startDate);
        const platform = firstSlot ? { platformType: firstSlot.platformType, platformOtherName: firstSlot.platformOtherName } : normalizePlatform(body.platformType, body.platformOtherName);
        const team = [...new Set([...(assignedTeacherId ? [assignedTeacherId] : []), ...requestedTeam])];
        await validateTeachingTeam(db, body.teacherIds, team, slots);
        const newSlotIds = new Set<string>();
        for (const slot of slots ?? []) {
          const owner = await db.prepare("SELECT class_id FROM class_weekly_slots WHERE id=? LIMIT 1").bind(slot.id).first<Record<string, unknown>>();
          if (!owner) newSlotIds.add(slot.id);
          if (owner && String(owner.class_id) !== classId) throw new Response(JSON.stringify({ error: "Weekly Slot not found for this Class." }), { status: 403 });
        }
        const legacySourceSlots = (slots ?? []).filter((slot) => slot.legacyMappingSource && slot.platformType === "ZOOM");
        let legacyZoomMapping: Record<string, unknown> | null = null;
        if (legacySourceSlots.length) {
          if (legacySourceSlots.length !== 1 || currentClass.platform_type !== "ZOOM" || legacySourceSlots[0].platformType !== "ZOOM") return Response.json({ error: "The legacy Zoom meeting could not be matched to one original schedule. Refresh Class details before saving." }, { status: 409 });
          legacyZoomMapping = await db.prepare(`SELECT mapping.provider_account_key,mapping.zoom_meeting_id
            FROM zoom_class_mappings mapping
            WHERE mapping.class_id=? AND mapping.disposition='LINKED' AND mapping.class_slot_id IS NULL
              AND (SELECT COUNT(*) FROM zoom_class_mappings unique_mapping WHERE unique_mapping.class_id=mapping.class_id AND unique_mapping.disposition='LINKED')=1
              AND NOT EXISTS (SELECT 1 FROM class_weekly_slots existing_slot WHERE existing_slot.class_id=mapping.class_id)
            LIMIT 1`).bind(classId).first<Record<string, unknown>>();
          if (!legacyZoomMapping || String(legacyZoomMapping.provider_account_key) !== String(legacySourceSlots[0].providerAccountKey)) return Response.json({ error: "The legacy Zoom meeting changed. Refresh Class details before saving." }, { status: 409 });
        }
        const calendarSyncEnabled = body.calendarSyncEnabled === true || body.calendarSyncEnabled === "true" || body.calendarSyncEnabled === "on";
        const updateClass = db.prepare("UPDATE classes SET name=?, subject=?, teacher_id=?, previous_teacher_id=NULL, weekly_day=?, start_date=?, start_time=?, end_time=?, location=?, platform_type=?, platform_other_name=?, calendar_sync_enabled=?, notes=?, updated_at=CURRENT_TIMESTAMP WHERE id=?")
          .bind(required(body.name, "Class Name"), required(body.subject, "Subject"), assignedTeacherId ?? currentClass.teacher_id ?? null, weeklyDay, startDate, firstSlot?.startTime ?? required(body.startTime, "Start Time"), firstSlot?.endTime ?? required(body.endTime, "End Time"), platform.platformOtherName ?? platform.platformType, platform.platformType, platform.platformOtherName, calendarSyncEnabled ? 1 : 0, text(body.notes) || null, classId);
        const dbStartedAt = performance.now();
        const previousSlots = slots ? (await db.prepare(`SELECT ws.id,ws.weekday,ws.start_date,ws.end_date,ws.start_time,ws.end_time,ws.platform_type,ws.platform_other_name,pm.provider_account_key,pm.external_resource_id
          FROM class_weekly_slots ws LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
          WHERE ws.class_id=? AND ws.status='ACTIVE'`).bind(classId).all<Record<string, unknown>>()).results : [];
        const previousById = new Map(previousSlots.map((slot) => [String(slot.id), slot]));
        // A slot that shares its Zoom meeting with another slot follows its own
        // End Date on Zoom too, so an End Date change there is a Zoom change.
        const meetingOf = (row: Record<string, unknown>) => {
          const reference = String(row.external_resource_id ?? "");
          const series = /^zoom-series:(\d+):slot:/.exec(reference);
          return row.platform_type === "ZOOM" ? `${String(row.provider_account_key)}:${series ? series[1] : /^\d+$/.test(reference) ? reference : `slot:${String(row.id)}`}` : null;
        };
        const sharesMeeting = (row: Record<string, unknown>) => String(row.external_resource_id ?? "").startsWith("zoom-series:")
          || previousSlots.some(other => String(other.id) !== String(row.id) && meetingOf(other) !== null && meetingOf(other) === meetingOf(row));
        const changedZoomSlotIds = (slots ?? []).filter((slot) => {
          if (slot.status !== "ACTIVE" || slot.platformType !== "ZOOM") return false;
          const previous = previousById.get(slot.id);
          return !previous
            || (sharesMeeting(previous) && String(previous.end_date ?? "").slice(0, 10) !== String(slot.endDate ?? ""))
            || Number(previous.weekday) !== slot.weekday
            || String(previous.start_date) !== slot.startDate
            || String(previous.start_time).slice(0, 5) !== slot.startTime.slice(0, 5)
            || String(previous.end_time).slice(0, 5) !== slot.endTime.slice(0, 5)
            || String(previous.platform_type) !== slot.platformType
            || String(previous.provider_account_key ?? "") !== String(slot.providerAccountKey ?? "");
        }).map((slot) => slot.id);
        // For a slot with its own Zoom meeting, End Date governs BrightPath's
        // Regular lesson window only: a save whose sole change is such an End
        // Date never reaches the Zoom provider. (A shared slot's End Date change
        // is counted in changedZoomSlotIds above.)
        const endDateOnlyChange = Boolean(slots) && changedZoomSlotIds.length === 0
          && text(body.name) === String(currentClass.name ?? "") && text(body.subject) === String(currentClass.subject ?? "")
          && (slots ?? []).length === previousSlots.length
          && (slots ?? []).every((slot) => {
            const previous = previousById.get(slot.id);
            return Boolean(previous) && slot.status === "ACTIVE"
              && Number(previous?.weekday) === slot.weekday
              && String(previous?.start_date) === slot.startDate
              && String(previous?.start_time).slice(0, 5) === slot.startTime.slice(0, 5)
              && String(previous?.end_time).slice(0, 5) === slot.endTime.slice(0, 5)
              && String(previous?.platform_type) === slot.platformType
              && String(previous?.platform_other_name ?? "") === String(slot.platformOtherName ?? "")
              && String(previous?.provider_account_key ?? "") === String(slot.providerAccountKey ?? "");
          })
          && (slots ?? []).some((slot) => String(previousById.get(slot.id)?.end_date ?? "").slice(0, 10) !== String(slot.endDate ?? ""));
        // A new slot can opt into a proven existing series automatically. A
        // pending marker is not a provider link: only Zoom read-back activates it.
        // Existing/unmapped/re-enabled slots and mixed account/schedule edits
        // retain their original reconciliation paths.
        // A pending shared addition that never reached Zoom (no extension
        // receipt) is only a marker: re-evaluate it like a new slot on every
        // save, so it can be edited or removed freely. Only an extension whose
        // PATCH outcome is still unknown blocks Weekly Schedule changes.
        const pendingShares = previousSlots.filter(previous => String(previous.external_resource_id).startsWith("zoom-share:"));
        let uncertainShare = false;
        for (const previous of pendingShares) {
          const share = /^zoom-share:(\d+):slot:/.exec(String(previous.external_resource_id));
          if (share && await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_SHARE_EXTENSION'")
            .bind(`zoom-share-plan:${String(previous.provider_account_key)}:${share[1]}`).first()) uncertainShare = true;
        }
        if (slots && uncertainShare && (changedZoomSlotIds.length || previousSlots.some(previous => !slots.some(slot => slot.id === String(previous.id) && slot.status === "ACTIVE")))) {
          return Response.json({ error: "A Zoom update for the shared meeting is still being confirmed. Retry Zoom setup first, then change Weekly Schedules." }, { status: 409 });
        }
        const resetPendingIds = new Set(slots && !uncertainShare ? pendingShares.map(previous => String(previous.id)).filter(slotId => slots.some(slot => slot.id === slotId && slot.status === "ACTIVE")) : []);
        const sharedAdditions = new Map<string, string>();
        if (slots && (newSlotIds.size || resetPendingIds.size)) {
          const eligible = slots.filter(slot => (newSlotIds.has(slot.id) || resetPendingIds.has(slot.id)) && slot.status === "ACTIVE" && slot.platformType === "ZOOM");
          const unchanged = previousSlots.filter(previous => !resetPendingIds.has(String(previous.id))).every(previous => {
            const submitted = slots.find(slot => slot.id === String(previous.id));
            return submitted?.status === "ACTIVE" && !changedZoomSlotIds.includes(submitted.id)
              && submitted.platformType === previous.platform_type;
          });
          // A new slot joins the class's one Zoom meeting even at another time
          // (Zoom keeps one series time and the slot's occurrences are moved one
          // by one) and even on a weekday the meeting already has, when the dates
          // do not overlap (a teacher handoff). Overlapping dates on one weekday,
          // or a class with several meetings, still get their own meeting.
          if (eligible.length && unchanged && previousSlots.some(previous => eligible.some(slot =>
            previous.platform_type === "ZOOM" && previous.provider_account_key === slot.providerAccountKey))) {
            const linked = (await db.prepare("SELECT provider_account_key,zoom_meeting_id,class_slot_id,zoom_host_id,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' AND class_slot_id IS NOT NULL").bind(classId).all<Record<string, unknown>>()).results;
            for (const slot of eligible) {
              const sameDay = previousSlots.filter(row => !resetPendingIds.has(String(row.id))
                && row.provider_account_key === slot.providerAccountKey && Number(row.weekday) === slot.weekday
                && String(row.start_time).slice(0,5) === slot.startTime.slice(0,5)
                && String(row.end_time).slice(0,5) === slot.endTime.slice(0,5));
              const matches = linked.filter(mapping => {
                if (mapping.provider_account_key !== slot.providerAccountKey || mapping.reconciliation_state !== "MATCHED"
                  || !mapping.zoom_host_id || !/^\d+$/.test(String(mapping.zoom_meeting_id))) return false;
                const members = previousSlots.filter(previous => previous.provider_account_key === mapping.provider_account_key
                  && (String(previous.external_resource_id) === String(mapping.zoom_meeting_id)
                    || previous.external_resource_id === `zoom-series:${String(mapping.zoom_meeting_id)}:slot:${String(previous.id)}`));
                return sameDay.every(row => members.includes(row)) && members.length > 0 && members.some(member => String(member.id) === String(mapping.class_slot_id))
                  && members.every(member => Number(member.weekday) !== slot.weekday || slots.some(saved =>
                    saved.id === String(member.id) && ((saved.endDate && saved.endDate < slot.startDate) || (slot.endDate && slot.endDate < saved.startDate))));
              });
              if (matches.length === 1) sharedAdditions.set(slot.id, `zoom-share:${String(matches[0].zoom_meeting_id)}:slot:${slot.id}`);
            }
          }
          for (const slot of eligible) {
            if (!sharedAdditions.has(slot.id) && slots.some(other => other.id !== slot.id && other.status === "ACTIVE"
              && other.platformType === "ZOOM" && other.providerAccountKey === slot.providerAccountKey
              && other.weekday === slot.weekday && other.startTime === slot.startTime && other.endTime === slot.endTime)) {
              return Response.json({ error: "Unable to identify one shared Zoom meeting. Save the original schedule separately before adding this time." }, { status: 409 });
            }
          }
        }
        // Zoom cross-account moves are recorded as durable migration requests in
        // the same batch as the save; the provider work runs in the Zoom sync step.
        const accountChanged = (slots ?? []).some((slot) => slot.platformType === "ZOOM" && previousById.has(slot.id)
          && String(previousById.get(slot.id)?.platform_type) === "ZOOM" && String(previousById.get(slot.id)?.provider_account_key ?? "") !== String(slot.providerAccountKey ?? ""));
        const migrationPlan = slots && accountChanged ? planZoomAccountMigrations({
          classId, actorId: user.id, actorIsMainAdmin: user.role === "MAIN_ADMIN",
          previousSlots: previousSlots.filter((slot) => slot.platform_type === "ZOOM"), submittedSlots: slots,
          mappings: (await db.prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED'").bind(classId).all<Record<string, unknown>>()).results,
          receipts: (await db.prepare("SELECT id,metadata FROM audit_logs WHERE action=? AND entity_type='CLASS' AND entity_id=?").bind(ZOOM_ACCOUNT_MIGRATION_ACTION, classId).all<Record<string, unknown>>()).results.map((row) => ({ id: String(row.id), state: JSON.parse(String(row.metadata)) })),
        }) : { inserts: [], updates: [] };
        if (migrationPlan.error) return Response.json({ error: migrationPlan.error.message }, { status: migrationPlan.error.status });
        const relationshipWrites = slots ? v2RelationshipStatements(db, classId, team, slots, true) : [];
        if (slots && team.length && body.saveTeacherOrder === true) {
          const order = [...new Set([...requestedTeam, ...team])];
          const update = orderUpdate(classId, order);
          relationshipWrites.push(db.prepare(update.sql).bind(...update.args));
        }
        for (const slotId of resetPendingIds) relationshipWrites.push(db.prepare(
          "UPDATE class_slot_provider_mappings SET external_resource_id=?,status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND external_resource_id LIKE 'zoom-share:%'")
          .bind(`slot:${slotId}`, slotId));
        for (const [slotId, reference] of sharedAdditions) relationshipWrites.push(db.prepare(
          "UPDATE class_slot_provider_mappings SET external_resource_id=?,status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND external_resource_id=?")
          .bind(reference, slotId, `slot:${slotId}`));
        for (const receipt of migrationPlan.inserts ?? []) relationshipWrites.push(db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,?,'CLASS',?,?) ON CONFLICT(id) DO NOTHING")
          .bind(receipt.id, user.id, ZOOM_ACCOUNT_MIGRATION_ACTION, classId, JSON.stringify(receipt.state)));
        for (const receipt of migrationPlan.updates ?? []) relationshipWrites.push(db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action=? AND metadata=?")
          .bind(JSON.stringify(receipt.state), receipt.id, ZOOM_ACCOUNT_MIGRATION_ACTION, JSON.stringify(receipt.before)));
        // Retain provider identities while making unsynced changes retryable even
        // if the browser closes before the separate projection request starts.
        for (const slotId of changedZoomSlotIds) relationshipWrites.push(
          db.prepare("UPDATE class_slot_provider_mappings SET status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'").bind(slotId));

        if (legacyZoomMapping && legacySourceSlots[0]) relationshipWrites.push(db.prepare(`UPDATE zoom_class_mappings SET class_slot_id=?,updated_at=CURRENT_TIMESTAMP
          WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND class_slot_id IS NULL AND disposition='LINKED'`)
          .bind(legacySourceSlots[0].id, classId, legacyZoomMapping.provider_account_key, legacyZoomMapping.zoom_meeting_id));
        await db.batch([updateClass, ...relationshipWrites]);
        const dbCompletedAt = performance.now();
        console.info("brightpath_class_write_committed", { path: "/api/app", operation: "edit_class", class_id: classId, class_saved: true, weekly_slot_ids: slots?.map((slot) => slot.id) ?? [] });
        const materialized = await materializeFutureRegularLessons(db, classId, malaysiaNow().date, 8);
        const materializationCompletedAt = performance.now();
        // Calendar is an external projection, not part of the authoritative Class write.
        deferClassCalendarSync(calendarSyncEnabled ? materialized.lessonIds : [], "edit_class", calendarSyncEnabled ? materialized.removedIds : materialized.lessonIds);
        const savedClass = await db.prepare(`SELECT c.*, t.english_name AS teacher_name,
          EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE') AS teacher_calendar_connected,
          COALESCE((SELECT tc.calendar_sync_default_enabled FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE' LIMIT 1),0) AS teacher_calendar_sync_default_enabled,
          (SELECT COUNT(*) FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=c.id AND e.status='ACTIVE' AND st.status='ACTIVE') AS student_count
          FROM classes c LEFT JOIN teachers t ON t.id=c.teacher_id WHERE c.id=? LIMIT 1`).bind(classId).first<Record<string, unknown>>();
        // The authoritative write is complete. Provider I/O belongs to a separate
        // request so a gateway/provider 502 cannot hide this committed save.
        const zoomSyncRequired = !endDateOnlyChange && (Boolean(slots) || platform.platformType === "ZOOM");
        const response = Response.json({ ok: true, classSaved: true, classId,
          class: savedClass, changedZoomSlotIds, ...(endDateOnlyChange ? { zoomUnchanged: true } : {}),
          calendarSync: calendarSyncEnabled ? savedClass?.teacher_calendar_connected ? "PENDING" : "NOT_CONNECTED" : "SKIPPED",
          zoomSync: zoomSyncRequired ? "PENDING" : "SKIPPED" });
        console.info("brightpath_class_save_stages", { operation: "edit_class", class_id: classId, class_saved: true, db_ms: Math.round(dbCompletedAt - dbStartedAt), materialization_ms: Math.round(materializationCompletedAt - dbCompletedAt), response_lookup_ms: Math.round(performance.now() - materializationCompletedAt), provider_ms: 0, provider_requests: 0, total_ms: Math.round(performance.now() - classSaveStartedAt), zoom_status: zoomSyncRequired ? "PENDING" : "SKIPPED", calendar_deferred: true });
        return response;
      }
      case "sync_saved_class_zoom": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassAccess(user, classId);
        if (classRow.status !== "ACTIVE") return Response.json({ error: "This Class is no longer active." }, { status: 409 });
        const changedZoomSlotIds = Array.isArray(body.changedZoomSlotIds) ? stringIds(body.changedZoomSlotIds) : undefined;
        const hasSlots = await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? LIMIT 1").bind(classId).first();
        const zoomSync = hasSlots
          ? await reconcileZoomClassSlots(classId, user.id, changedZoomSlotIds)
          : classRow.platform_type === "ZOOM"
            ? await safeReconcileZoomClassMeeting(classId, user.id)
            : { status: "SKIPPED" as const };
        console.info("brightpath_class_projection_result", { operation: "sync_saved_class_zoom", class_id: classId, class_saved: true, zoom_status: zoomSync.status });
        return Response.json({ ok: zoomSync.status !== "FAILED", classSaved: true, classId, zoomSync: zoomSync.status, zoomMeetingId: zoomSync.meetingId ?? null, ...zoomSyncDetail(zoomSync), ...(zoomSync.status === "FAILED" ? { error: "Class saved. Zoom update is incomplete. Retry Zoom setup from Class details." } : {}) }, { status: zoomSync.status === "FAILED" ? 502 : 200 });
      }
      case "retry_zoom_class_setup": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassAccess(user, classId);
        const hasZoomSlot = await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' AND platform_type='ZOOM' LIMIT 1").bind(classId).first();
        if (classRow.platform_type !== "ZOOM" && !hasZoomSlot) return Response.json({ error: "Only Classes with an active Zoom schedule can create a Zoom meeting." }, { status: 400 });
        const requestedHostId = text(body.zoomHostId);
        if (requestedHostId && user.role !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can select a Zoom host." }, { status: 403 });
        const slotSync = await reconcileZoomClassSlots(classId, user.id, []);
        const zoomSync = slotSync.status !== "SKIPPED" ? slotSync : await safeReconcileZoomClassMeeting(classId, user.id);
        return Response.json({ ok: zoomSync.status !== "FAILED", classId, zoomSync: zoomSync.status, zoomMeetingId: zoomSync.meetingId ?? null, ...zoomSyncDetail(zoomSync), ...(zoomSync.status === "FAILED" ? { error: "failureReason" in zoomSync && zoomSync.failureReason ? zoomSync.failureReason : "Zoom setup is unconfirmed. The original association is retained. Review the saved meeting and account before retrying." } : {}) }, { status: zoomSync.status === "FAILED" ? 502 : 200 });
      }
      case "inspect_zoom_slot_expiry": {
        // Main Admin only. Read-only Zoom GET per exact linked account + meeting ID;
        // never creates, updates or deletes a meeting and writes nothing locally.
        if (user.role !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can check Zoom recurrence expiry." }, { status: 403 });
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const slots = await inspectZoomSlotSeriesExpiry(classId);
        // Read-only preview for a RELIABLE expiry: how many already-materialized future
        // Regular lessons of that exact slot the existing End Date retirement would
        // cancel on Save (strictly after the inclusive date; OPEN/CLOSED Attendance and
        // Zoom V3-protected lessons are never retired). Nothing is written here.
        const today = malaysiaNow().date;
        const v3Protected = typeof zoomLifecycleV3Enabled === "function" && zoomLifecycleV3Enabled()
          ? " AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.entity_id=li.id AND a.id='zoom-v3-resource:' || li.id AND a.action='ZOOM_LIFECYCLE_V3')" : "";
        const previews: (number | null)[] = [];
        for (const slot of slots) {
          if (slot.status !== "RELIABLE" || !slot.expiryDate) { previews.push(null); continue; }
          const row = await db.prepare(`SELECT COUNT(*) AS count FROM lesson_instances li
            WHERE li.class_id=? AND li.class_slot_id=? AND li.type='REGULAR' AND li.status='ACTIVE' AND li.lesson_date>=? AND li.lesson_date>?
            AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status IN ('OPEN','CLOSED'))${v3Protected}`)
            .bind(classId, slot.classSlotId, today, slot.expiryDate).first<Record<string, unknown>>();
          previews.push(Number(row?.count ?? 0));
        }
        return Response.json({ ok: true, classId, slots: slots.map(({ meetingId, ...slot }, index) => ({ ...slot, meetingIdSuffix: meetingId ? meetingId.slice(-4) : null, futureLessonsAfterExpiry: previews[index] })) });
      }
      case "reconcile_zoom_class_provider": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassAccess(user, classId);
        if (classRow.platform_type !== "ZOOM") return Response.json({ error: "Only Zoom Classes can be checked." }, { status: 400 });
        const inspection = await inspectZoomClassMeeting(classId, user.id);
        return Response.json({ ok: inspection.status === "MATCHED", classId, zoomProviderStatus: inspection.status, zoomMeetingId: inspection.meetingId ?? null, occurrenceCount: inspection.occurrenceCount ?? null }, { status: inspection.status === "FAILED" ? 502 : 200 });
      }
      case "void_empty_class_sessions": {
        const classId = required(body.classId, "Class");
        await ensureClassLifecycleAccess(user, classId);
        await db.prepare("UPDATE enrolments SET status='INACTIVE', ended_at=COALESCE(ended_at, CURRENT_TIMESTAMP) WHERE class_id=? AND status='ACTIVE' AND NOT EXISTS (SELECT 1 FROM students st WHERE st.id=enrolments.student_id AND st.status='ACTIVE')").bind(classId).run();
        const activeRoster = await db.prepare("SELECT COUNT(*) AS count FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE'").bind(classId).first<Record<string, unknown>>();
        if (Number(activeRoster?.count ?? 0)) return Response.json({ error: `This Class still has ${Number(activeRoster?.count ?? 0)} active Student${Number(activeRoster?.count ?? 0) === 1 ? "" : "s"}. Remove them before voiding an Attendance Session.` }, { status: 409 });
        const meaningful = await db.prepare(`SELECT COUNT(*) AS count FROM attendance_records ar JOIN attendance_sessions ats ON ats.id=ar.attendance_session_id WHERE ats.class_id=? AND ats.status='OPEN' AND (ar.status!='PENDING' OR ar.method IS NOT NULL OR ar.check_in_time IS NOT NULL)`).bind(classId).first<Record<string, unknown>>();
        if (Number(meaningful?.count ?? 0)) return Response.json({ error: "The OPEN Attendance Session contains meaningful Attendance. Close it through Live Attendance instead of voiding it." }, { status: 409 });
        const openSessions = await db.prepare("SELECT id, lesson_instance_id FROM attendance_sessions WHERE class_id=? AND status='OPEN'").bind(classId).all<Record<string, unknown>>();
        if (!openSessions.results.length) return Response.json({ ok: true, unchanged: true, voidedSessions: 0 });
        const statements = [db.prepare("UPDATE attendance_sessions SET status='VOID', lesson_note=COALESCE(lesson_note, 'Voided empty Attendance Session'), closed_at=CURRENT_TIMESTAMP WHERE class_id=? AND status='OPEN'").bind(classId)];
        for (const session of openSessions.results) statements.push(db.prepare("UPDATE lesson_instances SET status='CANCELLED', reason=COALESCE(reason, 'Empty Attendance Session voided'), updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'").bind(session.lesson_instance_id));
        await db.batch(statements);
        return Response.json({ ok: true, voidedSessions: openSessions.results.length });
      }
      case "class_lifecycle_status": {
        const classId = required(body.classId, "Class");
        // Read-only reconciliation also accepts the retained Recovery anchor.
        // Recheck current membership; the deleted Class is never made editable.
        const row = await db.prepare(`SELECT * FROM classes c WHERE c.id=?
          AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)) LIMIT 1`)
          .bind(classId,user.role,user.teacherId,user.teacherId).first<Record<string,unknown>>();
        if (!row) return Response.json({error:"Class not found or access denied."},{status:403});
        const snapshot = await db.prepare(`SELECT id,calendar_cleanup_status,snapshot_json FROM recovery_snapshots WHERE entity_type='CLASS' AND entity_id=?
          AND snapshot_version=3 AND restore_status IN ('AVAILABLE','RESTORING') ORDER BY expires_at DESC LIMIT 1`).bind(classId).first<Record<string,unknown>>();
        if (body.lifecycleAction === "permanent_delete_class" && row.status === "ARCHIVED" && snapshot) return Response.json({ok:true,classId,permanentlyDeleted:true,recoverySnapshotId:snapshot.id,
          calendarCleanupStatus:snapshot.calendar_cleanup_status, studentMemberships:await classDeletionMemberships(typeof snapshot.snapshot_json === "object" && snapshot.snapshot_json !== null ? snapshot.snapshot_json as Record<string,unknown> : JSON.parse(String(snapshot.snapshot_json))),
          ...(snapshot.calendar_cleanup_status !== "NOT_REQUIRED" && snapshot.calendar_cleanup_status !== "SUCCESS" ? {calendarCleanupWarning:"Calendar cleanup is incomplete. Ask the Main Admin to review it."} : {})});
        if (body.lifecycleAction === "restore_class" && row.status === "ACTIVE") return Response.json({ok:true,classId,restored:true});
        if (body.lifecycleAction === "remove_class" && row.status === "ARCHIVED" && !snapshot) return Response.json({ok:true,classId,removed:true});
        return Response.json({ok:false,classId,outcome:"UNCONFIRMED",classStatus:row.status});
      }
      case "remove_class": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassLifecycleAccess(user, classId);
        // Class lifecycle is local. Provider mappings and receipts remain truthful.
        const newlyRemoved = classRow.status === "ACTIVE";
        if (newlyRemoved) {
          try { await db.prepare("UPDATE classes SET status='ARCHIVED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'").bind(classId).run(); }
          catch { return Response.json({error:"The local Archive could not be confirmed. Check the Class state before retrying; Zoom was not changed.",code:"CLASS_ARCHIVE_COMMIT_UNCONFIRMED"},{status:503}); }
        }
        const mappedLessons = await db.prepare(`SELECT li.id FROM lesson_instances li
          JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id AND l.provider='GOOGLE'
          WHERE li.class_id=? AND li.lesson_date>=? AND li.status!='COMPLETED' AND l.google_event_id IS NOT NULL`)
          .bind(classId, malaysiaNow().date).all<Record<string, unknown>>();
        const cleanup = await runBoundedCalendarCleanup(mappedLessons.results.map((row) => String(row.id)),
          (lessonId) => deleteOwnedFutureGoogleEvent(lessonId, malaysiaNow().date));
        return Response.json({ ok: true, removed: true, ...(newlyRemoved ? {} : { unchanged: true }), calendarCleanupStatus: cleanup.status, zoomCleanup: "PRESERVED",
          ...(cleanup.failed ? { calendarCleanupWarning: "Class archived. Some future Google Calendar events could not be removed." } : {}) });
      }
      case "restore_class": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassLifecycleAccess(user, classId);
        const alreadyActive = classRow.status === "ACTIVE";
        const hasZoomSlots = await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' AND platform_type='ZOOM' LIMIT 1").bind(classId).first();
        const zoomSync = hasZoomSlots || classRow.platform_type === "ZOOM" ? await verifyZoomClassRestore(classId, user.id) : { status: "SKIPPED" as const, failures: [] };
        if (zoomSync.status === "FAILED" || zoomSync.status === "BLOCKED") {
          const state = alreadyActive ? "active" : "archived";
          return Response.json({ error: classRestoreFailureMessage(zoomSync.failures.slice(0,1), state), classMutationCommitted: false,
            code: zoomSync.status === "BLOCKED" ? "ZOOM_RESTORE_BLOCKED" : "ZOOM_RESTORE_INCOMPLETE", zoomSync: zoomSync.status, zoomFailures: zoomSync.failures }, { status: zoomSync.status === "BLOCKED" ? 409 : 502 });
        }
        await ensureClassLifecycleAccess(user,classId);
        if (!alreadyActive && 'prepared' in zoomSync && zoomSync.prepared) {
          try { await commitZoomClassRestore(classId,user.id,zoomSync.prepared); }
          catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
            const sqliteCode = error && typeof error==='object' && 'errcode' in error ? Number(error.errcode) : 0;
            const rolledBack = /^(23|40)/.test(code) || code === 'P0001' || (sqliteCode & 255) === 19 || (error instanceof Error && /constraint/i.test(error.message));
            return Response.json({error:"The local Restore could not be confirmed. No Zoom resource was changed. Check the Class state before retrying.",code:rolledBack?'ZOOM_RESTORE_SAVE_FAILED':'ZOOM_RESTORE_SAVE_UNCONFIRMED',...(rolledBack?{classMutationCommitted:false}:{})},{status:503});
          }
        } else if (!alreadyActive) await db.batch([db.prepare("UPDATE classes SET status='ACTIVE', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('REMOVED','ARCHIVED')").bind(classId), retireAutoArchiveStatement(db,classId)]);
        try {
          // Archived Classes are excluded from the rolling materializer. Rebuild
          // their current window before selecting lessons for provider restore.
          await materializeFutureRegularLessons(db, classId, malaysiaNow().date, 8);
          const futureLessons = await db.prepare(`SELECT id FROM lesson_instances
            WHERE class_id=? AND lesson_date>=? AND status='ACTIVE'
              AND type IN ('REGULAR','EXTRA','REPLACEMENT') AND calendar_sync_enabled=1
              AND (type!='REGULAR' OR ?=1)
            ORDER BY lesson_date,id`).bind(classId, malaysiaNow().date, Number(Boolean(classRow.calendar_sync_enabled))).all<Record<string, unknown>>();
          const lessonIds = futureLessons.results.map((row) => String(row.id));
          if (!lessonIds.length) return Response.json({ok:true,restored:true,calendarSync:"SKIPPED",zoomSync:zoomSync.status,...(alreadyActive ? {unchanged:true} : {})});
          const calendarFeedback = await lifecycleCalendarFeedback(lessonIds);
          deferLifecycleCalendarSync(lessonIds, "restore_class");
          return Response.json({ ok: true, restored: true, ...(alreadyActive ? { unchanged: true } : {}), ...calendarFeedback, zoomSync: zoomSync.status });
        } catch {
          return Response.json({ok:true,restored:true,refreshWarning:"Class restored. Timetable or Calendar feedback could not be refreshed; use Refresh."});
        }
      }
      case "set_lesson_calendar_sync": {
        const classId=required(body.classId,"Class");await ensureClassAccess(user,classId);
        const occurrenceId=required(body.occurrenceId,"Lesson occurrence");
        const lesson=await ensureLessonAttendanceAccess(user,occurrenceId);
        if(String(lesson.class_id)!==classId || lesson.status!=="ACTIVE" || malaysiaLessonTiming(String(lesson.lesson_date),String(lesson.start_time),String(lesson.end_time)).ended) return Response.json({error:"Select an eligible active lesson."},{status:409});
        const locked=await db.prepare("SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED')").bind(occurrenceId).first();
        if(locked) return Response.json({error:"OPEN/CLOSED Attendance is protected."},{status:409});
        const enabled=lessonCalendarSyncRequested(body.enabled);
        const result=await db.prepare(`UPDATE lesson_instances SET calendar_sync_enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'
          AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))`).bind(enabled?1:0,occurrenceId).run();
        if(Number(result.meta.changes)!==1)return Response.json({error:"Lesson changed. Refresh before retrying."},{status:409});
        await operationAudit(db,user,"LESSON_CALENDAR_PREFERENCE",occurrenceId,{enabled}).run();
        waitUntil(syncLessonToGoogle(occurrenceId,{operation:"lesson_calendar_preference"}).then(()=>undefined));
        return Response.json({ok:true,...await lifecycleCalendarFeedback([occurrenceId])});
      }
      case "retry_calendar_sync": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const occurrenceId = text(body.occurrenceId);
        if (occurrenceId) {
          const occurrence = await ensureLessonAttendanceAccess(user, occurrenceId);
          if (String(occurrence.class_id) !== classId || occurrence.status !== "ACTIVE"
            || String(occurrence.lesson_date) < malaysiaNow().date
            || malaysiaLessonTiming(String(occurrence.lesson_date),String(occurrence.start_time),String(occurrence.end_time)).ended)
            return Response.json({ error: "Select the exact future active lesson for Calendar retry." }, { status: 409 });
        }
        const lessons = await db.prepare(`SELECT id,start_time,end_time,lesson_date FROM lesson_instances
          WHERE class_id=? AND status='ACTIVE' AND lesson_date>=? AND (?!='' OR type='REGULAR')
            AND (?='' OR id=?) ORDER BY lesson_date,id`).bind(classId,malaysiaNow().date,occurrenceId,occurrenceId,occurrenceId).all<Record<string, unknown>>();
        const lessonIds = lessons.results.filter((row) => !malaysiaLessonTiming(String(row.lesson_date),String(row.start_time),String(row.end_time)).ended).map((row) => String(row.id));
        const feedback = await lifecycleCalendarFeedback(lessonIds);
        await operationAudit(db,user,"LESSON_CALENDAR_RETRY",occurrenceId || classId,{lessonIds}).run();
        const summary = await runBoundedCalendarCleanup(lessonIds, (lessonId) => syncLessonToGoogle(lessonId, { operation: "retry_calendar_sync" }));
        return Response.json({ ok: true, ...feedback, calendarRecipients:summary.results.flatMap(result=>result.recipients ?? []), calendarSync: summary.failed ? summary.results.some(result=>result.recipients?.some(recipient=>recipient.status === "SYNCED")) ? "PARTIAL_FAILED" : "FAILED" : summary.results.some((result) => result.status === "SYNCED") ? "SYNCED" : feedback.calendarSync === "NOT_CONNECTED" ? "NOT_CONNECTED" : "SKIPPED",
          calendarReconnectRequired: summary.results.some((result) => ["GOOGLE_SCOPE_REQUIRED","TOKEN_UNAVAILABLE","TOKEN_REFRESH_FAILED"].includes(result.errorCode ?? "")) });
      }
      case "permanent_delete_class": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassLifecycleAccess(user, classId);
        if (!["ACTIVE", "REMOVED", "ARCHIVED"].includes(String(classRow.status))) return Response.json({ error: "This Class cannot be permanently deleted from its current state." }, { status: 409 });
        let recovery: Awaited<ReturnType<typeof createClassRecoverySnapshot>>;
        try { recovery = await createClassRecoverySnapshot(classId, { id: user.id, role: user.role }); }
        catch { return Response.json({ error: "Recovery snapshot creation failed. The Class was not deleted.", classMutationCommitted: false }, { status: 503 }); }
        // No Zoom provider operation: retain series, slot, booking and restore identities.
        const ownedMappings = recovery.calendarMappings.filter((row) => row.google_event_id);
        try { await db.batch([
          retireAutoArchiveStatement(db,classId),
          db.prepare("DELETE FROM lesson_calendar_links WHERE lesson_instance_id IN (SELECT id FROM lesson_instances WHERE class_id=?)").bind(classId),
          // Attendance stays attached to its original Class/slot/occurrence/session.
          // Retain the FK parents as an inaccessible archived recovery anchor.
          db.prepare("DELETE FROM enrolments WHERE class_id=?").bind(classId),
          db.prepare("UPDATE classes SET status='ARCHIVED',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(classId),
          db.prepare("UPDATE recovery_snapshots SET restore_status='AVAILABLE' WHERE id=? AND restore_status='DELETE_FAILED'").bind(recovery.snapshotId),
        ]); } catch (error) { await markDeleteFailed(recovery.snapshotId); throw error; }
        const cleanup = await runBoundedCalendarCleanup(ownedMappings, deleteOwnedGoogleEventMapping).catch(() => ({results:[] as SyncResult[],failed:ownedMappings.length || 1,status:"FAILED"}));
        const diagnosticSnapshot = {
          ...recovery.snapshot,
          calendarCleanupResults: ownedMappings.map((mapping, index) => ({
            mapping,
            status: cleanup.results[index]?.status ?? "FAILED",
            errorCode: cleanup.results[index]?.errorCode ?? null,
          })),
        };
        let diagnosticsSaved = true;
        await db.prepare("UPDATE recovery_snapshots SET calendar_cleanup_status=?, snapshot_json=? WHERE id=?")
          .bind(cleanup.status, JSON.stringify(diagnosticSnapshot), recovery.snapshotId).run().catch(() => { diagnosticsSaved = false; });
        const studentMemberships = await classDeletionMemberships(recovery.snapshot).catch(() => []);
        return Response.json({ ok: true, permanentlyDeleted: true, studentMemberships, recoverySnapshotId: recovery.snapshotId, calendarCleanupStatus: cleanup.status,
          ...(cleanup.failed || !diagnosticsSaved ? { calendarCleanupWarning: "Calendar cleanup is incomplete. Ask the Main Admin to review it." } : {}) });
      }
      case "enrol_student": {
        const stageStartedAt = performance.now();
        const calendarMs = 0;
        let writeMs = 0;
        let lookupMs = 0;
        const measureLookup = async <T,>(lookup: () => Promise<T>) => {
          const lookupStartedAt = performance.now();
          try { return await lookup(); }
          finally { lookupMs += performance.now() - lookupStartedAt; }
        };
        const respond = (value: unknown, init?: ResponseInit) => {
          const responseStartedAt = performance.now();
          const response = Response.json(value, init);
          console.info("brightpath_mutation_stages", { operation: "enrol_student", attendance_mode: body.attendanceMode ?? null, pre_response_ms: Math.round(responseStartedAt - stageStartedAt), db_write_ms: Math.round(writeMs), db_lookup_ms: Math.round(lookupMs), calendar_ms: Math.round(calendarMs), response_ms: Math.round(performance.now() - responseStartedAt), status: response.status });
          return response;
        };
        const classId = required(body.classId, "Class");
        const studentId = required(body.studentId, "Student");
        await measureLookup(() => ensureClassAccess(user, classId));
        const student = await measureLookup(() => db.prepare("SELECT id FROM students WHERE id=? AND status='ACTIVE'").bind(studentId).first());
        if (!student) return respond({ error: "Active Student not found. Refresh the Student list and retry." }, { status: 404 });
        const writeStartedAt = performance.now();
        const results = await db.batch([
          db.prepare(`INSERT INTO enrolments (id, class_id, student_id, status)
            SELECT ?, c.id, st.id, 'ACTIVE' FROM classes c JOIN students st ON st.id=? AND st.status='ACTIVE'
            WHERE c.id=? AND c.status='ACTIVE' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
            ON CONFLICT(class_id, student_id) DO UPDATE SET status='ACTIVE', ended_at=NULL`).bind(id(), studentId, classId, user.role, user.teacherId, user.teacherId),
          db.prepare(`SELECT e.class_id, e.student_id, e.status AS enrolment_status, e.enrolled_at, e.ended_at,
            st.status AS student_status, st.english_full_name, st.preferred_name, st.level
            FROM enrolments e JOIN students st ON st.id=e.student_id
            WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' ORDER BY st.english_full_name`).bind(classId),
          studentMembershipStatement(db, studentId),
        ]);
        writeMs = performance.now() - writeStartedAt;
        if (results[0].meta.changes !== 1) return respond({error:"Class access or Student status changed. Refresh and retry."}, {status:409});
        return respond({ ok: true, roster: results[1].results, rosterCount: results[1].results.length, studentMemberships: results[2].results });
      }
      case "remove_enrolment": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const studentId = required(body.studentId, "Student");
        const results = await db.batch([
          db.prepare("UPDATE enrolments SET status='INACTIVE', ended_at=COALESCE(ended_at, CURRENT_TIMESTAMP) WHERE class_id=? AND student_id=? AND status='ACTIVE'").bind(classId, studentId),
          db.prepare("DELETE FROM attendance_records WHERE class_id=? AND student_id=? AND status='PENDING' AND method IS NULL AND check_in_time IS NULL AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN')").bind(classId, studentId),
          db.prepare(`SELECT e.class_id, e.student_id, e.status AS enrolment_status, e.enrolled_at, e.ended_at,
            st.status AS student_status, st.english_full_name, st.preferred_name, st.level
            FROM enrolments e JOIN students st ON st.id=e.student_id
            WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' ORDER BY st.english_full_name`).bind(classId),
          studentMembershipStatement(db, studentId),
        ]);
        return Response.json({ ok: true, roster: results[2].results, rosterCount: results[2].results.length, studentMemberships: results[3].results });
      }
      case "class_roster": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const occurrenceId = text(body.occurrenceId);
        const roster = occurrenceId ? await loadAuthorizedOccurrenceRoster(db,classId) : await loadActiveClassRoster(db, user, classId);
        return Response.json(
          { roster: roster.results },
          { headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      case "search_students": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const query = text(body.query);
        const studentSearch = `SELECT s.id, s.english_full_name, s.preferred_name, s.level
          FROM students s
          WHERE s.status='ACTIVE'
          AND (?='' OR s.normalized_english_name LIKE ? OR s.phone=?)
          ORDER BY s.english_full_name LIMIT 100`;
        const rows = await db.prepare(studentSearch).bind(query, `%${normalizeStudentName(query)}%`, query).all();
        return Response.json({ students: rows.results });
      }
      case "schedule_lesson": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassAccess(user, classId);
        const teacherId = required(body.teacherId, "Teacher");
        const selectedTeacher = await db.prepare(`SELECT t.id FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
          WHERE ct.class_id=? AND ct.teacher_id=? AND t.status='ACTIVE' LIMIT 1`).bind(classId, teacherId).first();
        if (!selectedTeacher) return Response.json({ error: "Select an active saved Teaching Team member.", code: "LESSON_TEACHER_NOT_IN_TEAM" }, { status: 400 });
        // Lesson-level Platform (Replacement / Extra only). Absent = legacy client: inherit Class / Weekly Slot.
        let lessonPlatform: { platformType: string; platformOtherName: string | null } | null;
        try { lessonPlatform = requestedLessonPlatform(body); } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Select a valid Platform.", code: "INVALID_LESSON_PLATFORM" }, { status: 400 }); }
        if (lessonPlatform?.platformType === "ZOOM") return Response.json({error:"Use Zoom Slot Request to book a Zoom lesson.",code:"ZOOM_BOOKING_REQUIRED"},{status:409});
        if (!lessonPlatform && classRow.platform_type === "ZOOM") return Response.json({error:"Use Zoom Schedule to book this lesson.",code:"ZOOM_BOOKING_REQUIRED"},{status:409});
        const type = String(body.type);
        if (!["REPLACEMENT", "EXTRA"].includes(type)) return Response.json({ error: "Lesson type must be Replacement or Extra." }, { status: 400 });
        const lessonDate = required(body.lessonDate, "Lesson Date");
        const originalDate = type === "REPLACEMENT" ? required(body.originalOccurrenceDate, "Original Lesson Date") : null;
        const requestedOriginalId = type === "REPLACEMENT" ? text(body.originalOccurrenceId) : "";
        const startTime = required(body.startTime, "Start Time");
        const endTime = required(body.endTime, "End Time");
        const reason = text(body.reason) || null;
        const exactDuplicate = await db.prepare("SELECT id, lesson_date, start_time, end_time, type FROM lesson_instances WHERE class_id=? AND type=? AND lesson_date=? AND start_time=? AND end_time=? AND status!='CANCELLED' LIMIT 1").bind(classId, type, lessonDate, startTime, endTime).first<Record<string, unknown>>();
        if (exactDuplicate) return Response.json({ error: "An exact duplicate Lesson already exists.", code: "EXACT_DUPLICATE_LESSON", existingLesson: exactDuplicate }, { status: 409 });
        const similarLesson = await db.prepare("SELECT id, lesson_date, start_time, end_time, type FROM lesson_instances WHERE class_id=? AND lesson_date=? AND status!='CANCELLED' LIMIT 1").bind(classId, lessonDate).first<Record<string, unknown>>();
        const regularOnDate = lessonDate >= String(classRow.start_date) && new Date(`${lessonDate}T00:00:00Z`).getUTCDay() === Number(classRow.weekly_day)
          ? { type: "REGULAR", lesson_date: lessonDate, start_time: classRow.start_time, end_time: classRow.end_time }
          : null;
        if ((similarLesson || regularOnDate) && body.allowSimilar !== true) return Response.json({ error: "Another lesson already exists on this date.", code: "SIMILAR_LESSON", existingLesson: similarLesson ?? regularOnDate }, { status: 409 });
        if (type === "EXTRA") {
          const lessonId = id();
          const calendarSyncEnabled = lessonCalendarSyncRequested(body.calendarSyncEnabled);
          const inserted = await db.batch([db.prepare("UPDATE classes SET id=id WHERE id=? AND status='ACTIVE'").bind(classId),db.prepare(`INSERT INTO lesson_instances (id,class_id,teacher_id,type,lesson_date,start_time,end_time,reason,calendar_sync_enabled,platform_type,platform_other_name)
            SELECT ?,?,?,'EXTRA',?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM lesson_instances WHERE class_id=? AND type='EXTRA' AND lesson_date=? AND start_time=? AND end_time=? AND status!='CANCELLED')
            AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=? AND ct.teacher_id=? AND t.status='ACTIVE')`)
            .bind(lessonId,classId,teacherId,lessonDate,startTime,endTime,reason,calendarSyncEnabled ? 1 : 0,lessonPlatform?.platformType ?? null,lessonPlatform?.platformOtherName ?? null,classId,lessonDate,startTime,endTime,classId,teacherId),
            db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'LESSON_SCHEDULED','LESSON_INSTANCE',?,? WHERE EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)")
              .bind(id(),user.id,lessonId,JSON.stringify({scheduledTeacherId:teacherId,operatorTeacherId:user.teacherId ?? null}),lessonId)]);
          if(Number(inserted[1].meta.changes)!==1)return Response.json({error:"An exact duplicate Lesson already exists.",code:"EXACT_DUPLICATE_LESSON"},{status:409});
          // Keep the external write alive after the durable lesson response is sent.
          // An unregistered promise may be cancelled by the Workers runtime, leaving
          // the reserved link without a confirmed Google event.
          if (calendarSyncEnabled) waitUntil(syncLessonToGoogle(lessonId, { operation: "schedule_extra" }).then(() => undefined));
          return Response.json({ ok: true, calendarSync: calendarSyncEnabled ? "PENDING" : "SKIPPED" }, { status: 201 });
        }
        const hasV2Schedule = Boolean(await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' LIMIT 1").bind(classId).first());
        if (hasV2Schedule && !requestedOriginalId) return Response.json({ error: "Select the exact Regular lesson occurrence being replaced." }, { status: 400 });
        const selectedOriginal = requestedOriginalId
          ? await db.prepare(`SELECT li.id,li.class_slot_id,li.status,li.lesson_date,li.start_time,li.end_time,li.teacher_id,${lessonPlatformTypeSql()} AS platform_type FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id WHERE li.id=? AND li.class_id=? AND li.type='REGULAR' LIMIT 1`).bind(requestedOriginalId, classId).first<Record<string, unknown>>()
          : await db.prepare("SELECT id,class_slot_id,status,lesson_date,start_time,end_time,teacher_id FROM lesson_instances WHERE class_id=? AND type='REGULAR' AND lesson_date=? AND class_slot_id IS NULL LIMIT 1").bind(classId, originalDate).first<Record<string, unknown>>();
        if (requestedOriginalId && (!selectedOriginal || String(selectedOriginal.lesson_date) !== originalDate)) return Response.json({ error: "Select a valid Regular lesson occurrence for this Class." }, { status: 400 });
        const weekday = new Date(`${originalDate}T00:00:00Z`).getUTCDay();
        if (!selectedOriginal && (String(originalDate) < String(classRow.start_date) || weekday !== Number(classRow.weekly_day))) return Response.json({ error: "Select a valid Regular lesson occurrence for this Class." }, { status: 400 });
        const existingReplacement = selectedOriginal
          ? await db.prepare("SELECT id FROM lesson_instances WHERE replaces_lesson_id=? AND type='REPLACEMENT' AND status!='CANCELLED' LIMIT 1").bind(selectedOriginal.id).first()
          : await db.prepare("SELECT id FROM lesson_instances WHERE class_id=? AND type='REPLACEMENT' AND original_occurrence_date=? AND replaces_lesson_id IS NULL AND status!='CANCELLED' LIMIT 1").bind(classId, originalDate).first();
        if (existingReplacement) return Response.json({ error: "This Regular lesson already has a Replacement." }, { status: 409 });
        const original = selectedOriginal;
        if(original && malaysiaLessonTiming(String(original.lesson_date),String(original.start_time),String(original.end_time)).ended) return Response.json({error:"The original Regular lesson has ended."},{status:409});
        if(original?.platform_type === "ZOOM" && !lessonPlatform) return Response.json({error:"Use Zoom Schedule for this exact Replacement.",code:"ZOOM_BOOKING_REQUIRED"},{status:409});
        if (!original && classRow.platform_type === "ZOOM") return Response.json({ error: "Select the exact Regular lesson occurrence being replaced." }, { status: 400 });
        if (original?.status === "COMPLETED") return Response.json({ error: "Completed historical Attendance cannot be replaced." }, { status: 409 });
        if (original) {
          const session = await db.prepare("SELECT id FROM attendance_sessions WHERE lesson_instance_id=? LIMIT 1").bind(original.id).first();
          if (session) return Response.json({ error: "This lesson already has an Attendance Session and cannot be replaced." }, { status: 409 });
          const reserved = await db.prepare("SELECT id FROM zoom_booking_requests WHERE class_id=? AND lesson_type='REPLACEMENT' AND status IN ('PENDING','BOOKED') AND original_lesson_id=? LIMIT 1").bind(classId, original.id).first();
          if (reserved) return Response.json({ error: "A Zoom Slot Request already reserves this Regular lesson.", code: "REPLACEMENT_SOURCE_RESERVED" }, { status: 409 });
        }
        const originalId = original ? String(original.id) : id();
        const replacementId = id();
        const calendarSyncEnabled = lessonCalendarSyncRequested(body.calendarSyncEnabled);
        if (original?.platform_type === "ZOOM" && lessonPlatform) {
          // Zoom Regular -> non-Zoom Replacement: original Zoom meeting, Meeting ID and account
          // mapping stay unchanged in Zoom. Only the exact original occurrence becomes REPLACED.
          try {
            await createZoomSoftReplacement({ originalLessonId: originalId, classId, replacementId, teacherId, lessonDate, startTime, endTime,
              platformType: lessonPlatform.platformType, platformOtherName: lessonPlatform.platformOtherName, calendarSyncEnabled, actorId: user.id, operatorTeacherId: user.teacherId ?? null });
          } catch (error) {
            const code = error instanceof Error && "code" in error ? String((error as { code: unknown }).code) : "";
            if (code === "ZOOM_V3_BLOCKED") return Response.json({ error: (error as Error).message, code: "ZOOM_SOFT_REPLACEMENT_BLOCKED" }, { status: 409 });
            return Response.json({ error: "The original Zoom occurrence could not be verified. Nothing changed; retry safely.", code: "ZOOM_SOFT_REPLACEMENT_UNVERIFIED" }, { status: 502 });
          }
          waitUntil(deleteOwnedFutureGoogleEvent(originalId, String(originalDate)).then((cleanup) => cleanup.status === "FAILED"
            ? cleanup
            : calendarSyncEnabled ? syncLessonToGoogle(replacementId, { operation: "schedule_replacement" }) : { status: "SKIPPED" as const }).catch(() => ({ status: "FAILED" as const })));
          return Response.json({ ok: true, lessonId: replacementId, calendarSync: calendarSyncEnabled ? "PENDING" : "SKIPPED", zoomProviderMutation: "NONE", originalZoomRetained: true, zoomOriginalNotice: "Replacement scheduled. The original Zoom meeting stays scheduled in Zoom; its time is released in BrightPath." }, { status: 201 });
        }
        const statements = [db.prepare("UPDATE classes SET id=id WHERE id=? AND status='ACTIVE'").bind(classId)];
        if (original) statements.push(db.prepare("UPDATE lesson_instances SET status='REPLACED', reason=COALESCE(?, reason), updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('ACTIVE','CANCELLED') AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))").bind(reason, originalId));
        else statements.push(db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, status, lesson_date, start_time, end_time, reason) VALUES (?, ?, ?, 'REGULAR', 'REPLACED', ?, ?, ?, ?)").bind(originalId, classId, classRow.teacher_id, originalDate, classRow.start_time, classRow.end_time, reason));
        const replacementInsert = db.prepare(`INSERT INTO lesson_instances(id,class_id,teacher_id,class_slot_id,type,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled,platform_type,platform_other_name)
          SELECT ?,?,?,?,'REPLACEMENT',?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM lesson_instances source WHERE source.id=? AND source.status='REPLACED'
            AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=source.id AND ats.status IN ('OPEN','CLOSED')))
          AND NOT EXISTS(SELECT 1 FROM lesson_instances WHERE replaces_lesson_id=? AND type='REPLACEMENT' AND status!='CANCELLED')
          AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=? AND ct.teacher_id=? AND t.status='ACTIVE')`)
          .bind(replacementId,classId,teacherId,original?.class_slot_id ?? null,lessonDate,startTime,endTime,originalDate,originalId,reason,calendarSyncEnabled ? 1 : 0,lessonPlatform?.platformType ?? null,lessonPlatform?.platformOtherName ?? null,originalId,originalId,classId,teacherId);
        statements.push(replacementInsert);
        statements.push(db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'LESSON_SCHEDULED','LESSON_INSTANCE',?,? WHERE EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)").bind(id(),user.id,replacementId,JSON.stringify({scheduledTeacherId:teacherId,originalLessonId:originalId,operatorTeacherId:user.teacherId ?? null}),replacementId));
        const scheduled=await db.batch(statements);
        if(Number(scheduled[statements.indexOf(replacementInsert)].meta.changes)!==1)return Response.json({error:"The original lesson or Teaching Team changed. Refresh before retrying."},{status:409});
        waitUntil(deleteOwnedFutureGoogleEvent(originalId, String(originalDate)).then((cleanup) => cleanup.status === "FAILED"
          ? cleanup
          : calendarSyncEnabled ? syncLessonToGoogle(replacementId, { operation: "schedule_replacement" }) : { status: "SKIPPED" as const }).catch(() => ({ status: "FAILED" as const })));
        return Response.json({ ok: true, calendarSync: calendarSyncEnabled ? "PENDING" : "SKIPPED" }, { status: 201 });
      }
      case "edit_scheduled_lesson": {
        if(typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled()){
          const classId=required(body.classId,'Class'),occurrenceId=required(body.occurrenceId,'Lesson occurrence');
          await ensureClassAccess(user,classId);
          if(user.role==='TEACHER')await ensureLessonAttendanceAccess(user,occurrenceId);
          const occurrence=await db.prepare(`SELECT li.* FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id WHERE li.id=? AND li.class_id=? AND ${lessonPlatformTypeSql()}='ZOOM'`).bind(occurrenceId,classId).first<Record<string,unknown>>();
          if(!occurrence)return Response.json({error:'Exact Zoom lesson not found.',code:'ZOOM_V3_BLOCKED'},{status:409});
          const authorized=async()=>{try{await ensureClassAccess(user,classId);if(user.role==='TEACHER')await ensureLessonAttendanceAccess(user,occurrenceId);return true;}catch{return false;}};
          try{
            const result=await zoomV3LessonAction('EDIT',occurrence,body,user.id,authorized);
            waitUntil(syncLessonToGoogle(occurrenceId,{operation:'edit_scheduled_lesson'}).then(()=>undefined));
            return Response.json(result);
          }catch(error){return Response.json({error:error instanceof Error?error.message:'Occurrence edit is unverified.',code:'ZOOM_V3_BLOCKED'},{status:409});}
        }
        return Response.json({ error: "Cancel the eligible lesson, then add a new schedule.", code: "MANUAL_REBOOKING_REQUIRED" }, { status: 409 });
      }
      case "reschedule_replacement": {
        // Cancel dialog → Reschedule: move the exact Zoom V3 Replacement in place (also after its start).
        const classId=required(body.classId,'Class'),occurrenceId=required(body.occurrenceId,'Lesson occurrence');
        await ensureClassAccess(user,classId);
        if(user.role==='TEACHER')await ensureLessonAttendanceAccess(user,occurrenceId);
        const occurrence=await db.prepare("SELECT li.* FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.id=? AND li.class_id=? AND li.type='REPLACEMENT' AND c.status='ACTIVE'").bind(occurrenceId,classId).first<Record<string,unknown>>();
        if(!occurrence)return Response.json({error:'Exact Replacement not found for this Class.'},{status:404});
        if(!await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(`zoom-v3-resource:${occurrenceId}`).first())return Response.json({error:'Only a Zoom Schedule Replacement can be rescheduled here. Cancel it and schedule a new Replacement instead.',code:'RESCHEDULE_UNSUPPORTED'},{status:409});
        // The dialog must act on the schedule the Teacher saw.
        if(String(occurrence.status)!=='ACTIVE'||String(occurrence.lesson_date).slice(0,10)!==text(body.currentLessonDate)||String(occurrence.start_time).slice(0,5)!==text(body.currentStartTime).slice(0,5)||String(occurrence.end_time).slice(0,5)!==text(body.currentEndTime).slice(0,5))
          return Response.json({error:'This lesson changed. Refresh before rescheduling.',code:'ZOOM_V3_BLOCKED'},{status:409});
        const protectedAttendance=await lessonCancellationConflict(occurrenceId);
        if(protectedAttendance&&'error' in protectedAttendance)return Response.json(protectedAttendance,{status:409});
        const authorized=async()=>{try{await ensureClassAccess(user,classId);if(user.role==='TEACHER'){await ensureLessonAttendanceAccess(user,occurrenceId);if(occurrence.replaces_lesson_id)await ensureLessonAttendanceAccess(user,String(occurrence.replaces_lesson_id));}return true;}catch{return false;}};
        try{
          const result=await zoomV3LessonAction('EDIT',occurrence,{operationId:required(body.operationId,'Operation ID'),expected:occurrence,lessonDate:required(body.lessonDate,'Lesson Date'),startTime:required(body.startTime,'Start Time'),endTime:required(body.endTime,'End Time')},user.id,authorized,{replacementReschedule:true});
          waitUntil(syncLessonToGoogle(occurrenceId,{operation:'edit_scheduled_lesson'}).then(()=>undefined));
          return Response.json(result);
        }catch(error){return Response.json({error:error instanceof Error?error.message:'Replacement reschedule is unverified.',code:'ZOOM_V3_BLOCKED'},{status:409});}
      }
      case "ensure_regular_occurrence": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const classSlotId = required(body.classSlotId, "Weekly Slot");
        const lessonDate = required(body.lessonDate, "Lesson Date");
        const slot = await db.prepare(`SELECT ws.id,ws.class_id,ws.weekday,ws.start_date,ws.end_date,ws.start_time,ws.end_time,
          CASE WHEN ws.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT cst.teacher_id FROM class_slot_teachers cst WHERE cst.slot_id=ws.id LIMIT 1),CASE WHEN ws.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id
          FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
          WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' LIMIT 1`).bind(classSlotId, classId).first<Record<string, unknown>>();
        if (!slot || lessonDate < String(slot.start_date) || (slot.end_date && lessonDate > String(slot.end_date).slice(0, 10)) || new Date(`${lessonDate}T00:00:00Z`).getUTCDay() !== Number(slot.weekday)) return Response.json({ error: "The selected Weekly Slot occurrence is no longer valid.", code: "OCCURRENCE_IDENTITY_INVALID" }, { status: 409 });
        const existing = await db.prepare("SELECT * FROM lesson_instances WHERE class_id=? AND class_slot_id=? AND type='REGULAR' AND lesson_date=? LIMIT 1").bind(classId, classSlotId, lessonDate).first<Record<string, unknown>>();
        if (existing) return Response.json({ ok: true, occurrence: existing, unchanged: true });
        const occurrenceId = deterministicRegularLessonId(classId,lessonDate,classSlotId);
        await db.prepare("INSERT INTO lesson_instances (id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES (?,?,?,?,'REGULAR','ACTIVE',?,?,?) ON CONFLICT(id) DO NOTHING")
          .bind(occurrenceId, classId, classSlotId, slot.teacher_id ?? null, lessonDate, slot.start_time, slot.end_time).run();
        const occurrence = await db.prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=? LIMIT 1").bind(occurrenceId, classId).first<Record<string, unknown>>();
        return Response.json({ ok: true, occurrence }, { status: 201 });
      }
      case "lesson_cancellation_state": {
        const classId=required(body.classId,"Class");await ensureClassAccess(user,classId);
        const occurrenceId=required(body.occurrenceId,"Lesson occurrence");
        const lesson=await db.prepare("SELECT id,status,type FROM lesson_instances WHERE id=? AND class_id=?").bind(occurrenceId,classId).first<Record<string,unknown>>();
        if(!lesson)return Response.json({error:"Recovery source not found; retain the draft evidence."},{status:404});
        const booking=await db.prepare("SELECT id,status,provider_status FROM zoom_booking_requests WHERE approved_lesson_id=? AND id=?").bind(occurrenceId,text(body.bookingId)).first<Record<string,unknown>>();
        const confirmed=lesson.status === "CANCELLED" && !!booking && booking.status === "CANCELLED" && booking.provider_status === "CANCELLED";
        return Response.json({ok:true,cancellationConfirmed:confirmed,occurrenceStatus:lesson.status,providerStatus:booking?.provider_status ?? "UNKNOWN"});
      }
      case "cancel_lesson": {
        async function isZoomSourceReplacement(replacementId: string) {
          const row = await getDb().prepare(`SELECT li.platform_type AS lesson_platform_type, c.platform_type AS class_platform_type, ws.platform_type AS slot_platform_type,
              EXISTS(SELECT 1 FROM zoom_booking_requests b WHERE b.approved_lesson_id=li.id AND b.provider_account_key IS NOT NULL) AS has_zoom_booking,
              (SELECT b.original_platform_type FROM zoom_booking_requests b WHERE b.approved_lesson_id=li.id AND b.original_platform_type IS NOT NULL LIMIT 1) AS booking_original_platform
            FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id
            WHERE li.id=? AND li.type='REPLACEMENT' LIMIT 1`).bind(replacementId).first<Record<string, unknown>>();
          if (!row) return false;
          if (row.lesson_platform_type && row.lesson_platform_type !== "ZOOM") return false;
          if (row.booking_original_platform && row.booking_original_platform !== "ZOOM") return false;
          return row.class_platform_type === "ZOOM" || row.slot_platform_type === "ZOOM" || Boolean(row.has_zoom_booking);
        }

        const classId = required(body.classId, "Class");
        const lessonDate = required(body.lessonDate, "Lesson Date");
        if (lessonDate < malaysiaNow().date && !await db.prepare("SELECT 1 FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id WHERE li.id=? AND li.class_id=? AND li.type='REPLACEMENT' AND li.status='CANCELLED' AND (c.platform_type='ZOOM' OR ws.platform_type='ZOOM' OR EXISTS(SELECT 1 FROM zoom_booking_requests b WHERE b.approved_lesson_id=li.id AND b.provider_account_key IS NOT NULL))").bind(text(body.occurrenceId),classId).first()
          && !await db.prepare("SELECT 1 FROM lesson_instances WHERE id=? AND class_id=? AND type='REPLACEMENT' AND status='ACTIVE'").bind(text(body.occurrenceId),classId).first()) return Response.json({ error: "Past lesson occurrences cannot be cancelled from this workflow." }, { status: 409 });
        const enteredReason = text(body.reason);
        const reason = enteredReason === "Class schedule changed" ? `Cancelled by Teacher: ${enteredReason}` : enteredReason || "Cancelled by Teacher";
        let occurrenceId = text(body.occurrenceId);
        const classRow = await ensureClassAccess(user,classId);
        if(!occurrenceId){
          if(await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE'").bind(classId).first()) return Response.json({error:"Select the exact Weekly Slot occurrence to cancel."},{status:400});
          if(lessonDate < String(classRow.start_date) || new Date(`${lessonDate}T00:00:00Z`).getUTCDay()!==Number(classRow.weekly_day)) return Response.json({error:"This date is not a valid Regular lesson occurrence."},{status:400});
          const existing=await db.prepare("SELECT id FROM lesson_instances WHERE class_id=? AND class_slot_id IS NULL AND type='REGULAR' AND lesson_date=? LIMIT 1").bind(classId,lessonDate).first<Record<string,unknown>>();
          occurrenceId=existing ? String(existing.id) : deterministicRegularLessonId(classId,lessonDate);
          if(!existing) await db.prepare(`INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time)
            VALUES(?,?,?,'REGULAR','ACTIVE',?,?,?) ON CONFLICT(id) DO NOTHING`).bind(occurrenceId,classId,classRow.teacher_id,lessonDate,classRow.start_time,classRow.end_time).run();
        }
        let replacementCancellation: {operationId:string;cancellationStatus:string}|null=null;
        // Cancellation commits independently. A failed source verification must
        // never turn a successfully cancelled Replacement back into ACTIVE.
        async function recoverZoomReplacementSource(replacement: Record<string, unknown>) {
          if (replacement.type !== "REPLACEMENT") return {};
          const zoomReplacement=await isZoomSourceReplacement(String(replacement.id));
          if(!zoomReplacement)return {};
          if(!replacement.replaces_lesson_id)return {originalRestoreStatus:'BLOCKED',originalRestoreWarning:'Replacement cancelled. Its exact original Regular linkage is missing; no source was restored.',reactivatedOccurrence:null,partialSuccess:true};
          if(!replacementCancellation)return {originalRestoreStatus:'UNCONFIRMED',originalRestoreWarning:'Replacement cancellation is not confirmed; original Regular recovery has not started.',reactivatedOccurrence:null};
          const original = await db.prepare(`SELECT li.*,COALESCE(ws.platform_type,c.platform_type) AS platform_type,
            ot.english_name AS teacher_name,c.name AS class_name,c.subject,ws.id AS owned_slot_id,ws.status AS slot_status,CAST(COALESCE(ws.start_date,c.start_date) AS TEXT) AS schedule_start_date,CAST(ws.end_date AS TEXT) AS schedule_end_date,
            COALESCE(ws.weekday,c.weekly_day) AS schedule_weekday,COALESCE(ws.start_time,c.start_time) AS schedule_start_time,
            COALESCE(ws.end_time,c.end_time) AS schedule_end_time FROM lesson_instances li JOIN classes c ON c.id=li.class_id
            LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=c.id
            LEFT JOIN teachers ot ON ot.id=li.teacher_id
            WHERE li.id=? AND li.class_id=? AND li.type='REGULAR'`).bind(replacement.replaces_lesson_id,classId).first<Record<string,unknown>>();
          if (original?.platform_type !== "ZOOM") return {originalRestoreStatus:'BLOCKED',originalRestoreWarning:'Replacement cancelled. The exact original Zoom Regular is unavailable; review Class Detail.',reactivatedOccurrence:null,partialSuccess:true};
          if(user.role==='TEACHER')try{await ensureLessonAttendanceAccess(user,String(original.id));}catch{return {originalRestoreStatus:'BLOCKED',originalRestoreWarning:'Replacement cancelled. You are not authorized to restore the exact original Regular.',reactivatedOccurrence:null,partialSuccess:true};}
          let failure = "The original Regular no longer matches an eligible future slot. Review Class Detail before retrying Restore.";
          const conflict = await lessonCancellationConflict(String(original.id));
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
            const work=restoreZoomClassOccurrence(classId,String(original.lesson_date),String(original.start_time),text(original.class_slot_id)||undefined,String(original.end_time),String(original.id),user.id,{replacementId:String(replacement.id),operationId:replacementCancellation.operationId});
            if(typeof waitUntil==='function')waitUntil(work.then(()=>undefined,()=>undefined));
            const result = await work;
            verified = result.status === "MATCHED";
            if (result.status === "MATCHED" && "providerAccountKey" in result) providerIdentity = {provider_account_key:result.providerAccountKey,zoom_meeting_id:result.zoomMeetingId,zoom_host_id:result.zoomHostId,zoom_join_url:result.joinUrl,zoom_start_time:result.startTime,zoom_duration:result.duration,zoom_timezone:result.timezone};
            failure = ("error" in result ? result.error : undefined) ?? "Zoom could not verify the original Regular. Retry Restore from Class Detail after checking the original occurrence.";
          }
          if(verified&&user.role==='TEACHER')try{await ensureLessonAttendanceAccess(user,String(original.id));}catch{verified=false;failure='You are no longer authorized to restore the exact original Regular.';}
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
            const currentConflict = await lessonCancellationConflict(String(original.id));
            if (current?.status === "ACTIVE" && !(currentConflict && "error" in currentConflict)
              && ["class_slot_id","teacher_id","lesson_date","start_time","end_time"].every(key => String(current[key]??"") === String(original[key]??""))) {
              await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'REPLACEMENT_SOURCE_RESTORED','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO NOTHING")
                .bind(`replacement-source-restored:${replacementCancellation.operationId}`,user.id,original.id,JSON.stringify({replacementId:replacement.id,scheduledTeacherId:original.teacher_id,providerVerified:true,operationId:replacementCancellation.operationId})).run();
              deferLifecycleCalendarSync([String(original.id)],"restore_lesson");
              return {originalRestoreStatus:"RESTORED",sourceRecoveryOperationId:replacementCancellation.operationId,partialSuccess:false,reactivatedOccurrence:{...original,...current,...providerIdentity,occurrence_id:current.id}};
            }
            failure = "The original Regular changed during recovery. Refresh Class Detail before retrying Restore.";
          }
          await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'REPLACEMENT_SOURCE_RESTORE_BLOCKED','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata")
            .bind(`replacement-source-blocked:${replacementCancellation.operationId}`,user.id,original.id,JSON.stringify({replacementId:replacement.id,providerVerified:verified,reason:failure,operationId:replacementCancellation.operationId})).run();
          const pending=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${String(original.id)}`).first<Record<string,unknown>>();
          const phase=pending?JSON.parse(String(pending.metadata)).phase:null;
          const sourceStatus=['CREATING','CREATED'].includes(phase)?'UNCONFIRMED':'BLOCKED';
          return {originalRestoreStatus:sourceStatus,sourceRecoveryOperationId:replacementCancellation.operationId,partialSuccess:true,originalRestoreWarning:`Replacement cancelled. Original Regular recovery ${sourceStatus==='UNCONFIRMED'?'pending verification':'blocked'}: ${failure} Retry original Regular recovery from the cancelled Replacement.`,originalLessonId:original.id,reactivatedOccurrence:null};
        }
        const requestedOccurrence = occurrenceId ? await db.prepare("SELECT id,class_id,class_slot_id,teacher_id,substitute_teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id FROM lesson_instances WHERE id=? LIMIT 1").bind(occurrenceId).first<Record<string,unknown>>() : null;
        if (occurrenceId) {
          if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user,occurrenceId);
          const occurrence = requestedOccurrence;
          if (!occurrence || String(occurrence.class_id) !== classId) return Response.json({ error: "Lesson occurrence not found for this Class." }, { status: 404 });
          if (occurrence.type === "EXTRA") {
            // Recurring Zoom Extra: commit a Soft Cancel of this exact lesson first. A future
            // Regular loan is returned separately after the series lock is released; permanent
            // reuse, the Class parent, booking and QR credential remain untouched.
            const extra = await recurringExtraIdentity(db, occurrence);
            if (extra.kind === "BLOCKED") return Response.json({ error: extra.message, code: "ZOOM_EXTRA_CANCEL_BLOCKED" }, { status: 409 });
            if (extra.kind === "UNPUBLISHED") {
              // Approved in BrightPath, no Zoom meeting attached yet: cancel the lesson and its booking. No provider call.
              if (occurrence.status !== "ACTIVE") return Response.json({ error: "This historical lesson state cannot be cancelled." }, { status: 409 });
              if (malaysiaLessonTiming(String(occurrence.lesson_date), String(occurrence.start_time), String(occurrence.end_time)).ended) return Response.json({ error: "This Lesson has ended and can no longer be cancelled. Record or finalize Attendance instead.", code: "LESSON_ALREADY_ENDED" }, { status: 409 });
              const pendingConflict = await lessonCancellationConflict(occurrenceId);
              if (pendingConflict && "error" in pendingConflict) return Response.json(pendingConflict, { status: 409 });
              const authorizedPending = async () => { try { await ensureClassAccess(user, classId); if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user, occurrenceId); return true; } catch { return false; } };
              let unchangedPending = false;
              try {
                unchangedPending = (await cancelUnpublishedExtra(db, extra, occurrence, user.id, { reason, operatorTeacherId: user.teacherId ?? null, authorized: authorizedPending })).unchanged;
              } catch (error) {
                const code = error instanceof Error && "code" in error ? String((error as { code: unknown }).code) : "";
                if (code === "SHARED_OCCURRENCE_CHANGED") return Response.json({ error: (error as Error).message, code }, { status: 409 });
                if (code === "ZOOM_V3_BLOCKED") return Response.json({ error: `${(error as Error).message} The lesson remains active.`, code: "ZOOM_EXTRA_CANCEL_BLOCKED" }, { status: 409 });
                return Response.json({ error: "The Extra could not be cancelled. The lesson remains active; retry Cancel.", code: "ZOOM_EXTRA_CANCEL_UNVERIFIED" }, { status: 502 });
              }
              const cleanup = await deleteOwnedFutureGoogleEvent(occurrenceId, malaysiaNow().date);
              return Response.json({ ok: true, ...(unchangedPending ? { unchanged: true } : {}), cancellationStatus: "CANCELLED", zoomCleanupStatus: "SKIPPED", cancelledOccurrence: { ...occurrence, status: "CANCELLED", ...(unchangedPending ? {} : { reason }), zoom_soft_cancelled: true }, reactivatedOccurrence: null, ...calendarCleanupFeedback(cleanup, "Lesson cancelled in BrightPath, but its Google Calendar event could not be removed.") });
            }
            if (extra.kind === "OK") {
              const queueLoanReturn = () => {
                if (extra.state.loan?.status !== "ON_LOAN") return;
                // Do not hold the soft-cancel lock during the return. Keep Cancel
                // committed even if Zoom fails; the scheduled worker will retry.
                waitUntil(returnCancelledExtraLoan(db, occurrenceId).catch(() => console.warn("brightpath_zoom_extra_cancel_return_pending")));
              };
              if (occurrence.status === "CANCELLED") {
                queueLoanReturn();
                const cleanup = await deleteOwnedFutureGoogleEvent(occurrenceId, malaysiaNow().date);
                return Response.json({ ok: cleanup.status !== "FAILED", unchanged: true, cancellationStatus: "CANCELLED", zoomCleanupStatus: "SKIPPED", cancelledOccurrence: { ...occurrence, status: "CANCELLED", zoom_soft_cancelled: true }, ...calendarCleanupFeedback(cleanup, "Lesson remains cancelled, but its Google Calendar event could not be removed.") }, { status: cleanup.status === "FAILED" ? 502 : 200 });
              }
              if (occurrence.status !== "ACTIVE") return Response.json({ error: "This historical lesson state cannot be cancelled." }, { status: 409 });
              if (malaysiaLessonTiming(String(occurrence.lesson_date), String(occurrence.start_time), String(occurrence.end_time)).ended) return Response.json({ error: "This Lesson has ended and can no longer be cancelled. Record or finalize Attendance instead.", code: "LESSON_ALREADY_ENDED" }, { status: 409 });
              const extraConflict = await lessonCancellationConflict(occurrenceId);
              if (extraConflict && "error" in extraConflict) return Response.json(extraConflict, { status: 409 });
              const authorized = async () => { try { await ensureClassAccess(user, classId); if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user, occurrenceId); return true; } catch { return false; } };
              const commit = recurringExtraCommitGuard(extra);
              const guard = `id=? AND class_id=? AND type='EXTRA' AND status='ACTIVE' AND COALESCE(teacher_id,'')=? AND COALESCE(substitute_teacher_id,'')=?
                AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id)
                AND ${commit.sql}`;
              const guardValues = [occurrenceId, classId, occurrence.teacher_id ?? "", occurrence.substitute_teacher_id ?? "", ...commit.values];
              let unchanged = false;
              try {
                // Same account-qualified Zoom series lock, read-only provider verification and commit-time
                // permission recheck as Regular Soft Cancel. Fail closed: nothing changes unless all hold.
                await withRecurringExtraLock(db, extra, user.id, async () => {
                  await verifyRecurringExtraProvider(db, extra);
                  if (!await authorized()) throw Object.assign(new Error("Current lesson permission denied."), { code: "ZOOM_V3_BLOCKED" });
                  // A status change makes the database bump qr_revision, which would stale the printed QR. The
                  // lesson identity is unchanged and a cancelled lesson cannot check in (status gate), so hand the
                  // revision back, but only if nothing else (e.g. a QR reset) moved it in the meantime.
                  const qrRevision = Number((await db.prepare("SELECT qr_revision FROM lesson_instances WHERE id=?").bind(occurrenceId).first<Record<string, unknown>>())?.qr_revision ?? 0);
                  // The audit row is written first, under the same guard, in the same batch: a losing concurrent
                  // Cancel sees a non-ACTIVE lesson and writes neither row.
                  const writes = await db.batch([
                    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'LESSON_CANCELLED','LESSON_INSTANCE',id,? FROM lesson_instances WHERE ${guard}`)
                      .bind(id(), user.id, JSON.stringify({ scheduledTeacherId: occurrence.teacher_id ?? null, operatorTeacherId: user.teacherId ?? null, zoomRecurringExtra: true, providerWrites: 0 }), ...guardValues),
                    db.prepare(`UPDATE lesson_instances SET status='CANCELLED',reason=?,updated_at=CURRENT_TIMESTAMP WHERE ${guard}`).bind(reason, ...guardValues),
                    db.prepare("UPDATE lesson_instances SET qr_revision=? WHERE id=? AND class_id=? AND type='EXTRA' AND status='CANCELLED' AND qr_revision=?").bind(qrRevision, occurrenceId, classId, qrRevision + 1),
                  ]);
                  if (Number(writes[1].meta.changes) !== 1) {
                    const current = await db.prepare("SELECT status FROM lesson_instances WHERE id=? AND class_id=?").bind(occurrenceId, classId).first<Record<string, unknown>>();
                    if (current?.status !== "CANCELLED") throw Object.assign(new Error("This lesson changed during cancellation. Refresh the exact lesson before retrying."), { code: "SHARED_OCCURRENCE_CHANGED" });
                    unchanged = true;
                  }
                });
              } catch (error) {
                const code = error instanceof Error && "code" in error ? String((error as { code: unknown }).code) : "";
                if (code === "SHARED_OCCURRENCE_CHANGED") return Response.json({ error: (error as Error).message, code }, { status: 409 });
                if (code === "ZOOM_V3_BLOCKED") return Response.json({ error: `${(error as Error).message} The lesson remains active.`, code: "ZOOM_EXTRA_CANCEL_BLOCKED" }, { status: 409 });
                return Response.json({ error: "The Zoom occurrence could not be verified. The lesson remains active; retry Cancel.", code: "ZOOM_EXTRA_CANCEL_UNVERIFIED" }, { status: 502 });
              }
              queueLoanReturn();
              const cleanup = await deleteOwnedFutureGoogleEvent(occurrenceId, malaysiaNow().date);
              return Response.json({ ok: true, ...(unchanged ? { unchanged: true } : {}), cancellationStatus: "CANCELLED", zoomCleanupStatus: "SKIPPED", cancelledOccurrence: { ...occurrence, status: "CANCELLED", ...(unchanged ? {} : { reason }), zoom_soft_cancelled: true }, reactivatedOccurrence: null, ...calendarCleanupFeedback(cleanup, "Lesson cancelled in BrightPath, but its Google Calendar event could not be removed.") });
            }
          }
          // Remove a non-Zoom Replacement of a Zoom Regular: restore the exact original with its
          // existing Zoom mapping. Read-only provider verification; never a Zoom write or new meeting.
          if(occurrence.type==='REPLACEMENT'&&await zoomSoftReplacementFor(occurrence)){
            if(occurrence.status==='ACTIVE'){
              if(malaysiaLessonTiming(String(occurrence.lesson_date),String(occurrence.start_time),String(occurrence.end_time)).ended)return Response.json({error:'This Lesson has ended and can no longer be cancelled.',code:'LESSON_ALREADY_ENDED'},{status:409});
              const protectedAttendance=await lessonCancellationConflict(occurrenceId);
              if(protectedAttendance&&'error' in protectedAttendance)return Response.json(protectedAttendance,{status:409});
            }
            const authorized=async()=>{try{await ensureClassAccess(user,classId);if(user.role==='TEACHER'){await ensureLessonAttendanceAccess(user,occurrenceId);if(occurrence.replaces_lesson_id)await ensureLessonAttendanceAccess(user,String(occurrence.replaces_lesson_id));}return true;}catch{return false;}};
            try{
              const result=await removeZoomSoftReplacement(occurrenceId,user.id,authorized,{cancelReason:reason,operatorTeacherId:user.teacherId??null});
              const cleanup = result?.cancellationStatus === 'CANCELLED' ? await deleteOwnedFutureGoogleEvent(occurrenceId,malaysiaNow().date) : {status:'SKIPPED' as const};
              const restoredId=result?.originalRestoreStatus==='RESTORED'&&!result.unchanged?String(occurrence.replaces_lesson_id):'';
              const calendarFeedback=restoredId?await lifecycleCalendarFeedback([restoredId]):{};
              if(restoredId)deferLifecycleCalendarSync([restoredId],'restore_lesson');
              return Response.json({...result,...calendarFeedback,...calendarCleanupFeedback(cleanup,"Lesson cancelled, but its Google Calendar event could not be removed.")});
            }catch(error){
              const code=error instanceof Error&&'code' in error?String((error as {code:unknown}).code):'';
              if(code==='ZOOM_SOFT_REPLACEMENT_TIME_BUSY')return Response.json({error:(error as Error).message,code,cancellationStatus:'NOT_STARTED',originalRestoreStatus:'BLOCKED'},{status:409});
              if(code==='ZOOM_V3_BLOCKED')return Response.json({error:(error as Error).message,code:'ZOOM_SOFT_REPLACEMENT_BLOCKED',cancellationStatus:'NOT_STARTED'},{status:409});
              return Response.json({error:'The original Zoom occurrence could not be verified. Nothing changed; retry Remove Replacement.',code:'ZOOM_SOFT_REPLACEMENT_UNVERIFIED',cancellationStatus:'NOT_STARTED'},{status:502});
            }
          }
          if(occurrence.type==='REGULAR'&&(await db.prepare("SELECT 1 FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id WHERE li.id=? AND COALESCE(ws.platform_type,c.platform_type)='ZOOM'").bind(occurrenceId).first()||await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(`zoom-v3-resource:${occurrenceId}`).first())){
            const authorized=async()=>{try{await ensureClassAccess(user,classId);if(user.role==='TEACHER')await ensureLessonAttendanceAccess(user,occurrenceId);return true;}catch{return false;}};
            try{
              const lifecycleStarted=performance.now();
              const work=zoomRegularSoftAction('CANCEL',occurrence,{...body,reason},user.id,authorized);
              waitUntil(work.then(()=>undefined,()=>undefined));
              const result=await work;
              const lifecycleCompleted=performance.now();
              const cleanup=await deleteOwnedFutureGoogleEvent(occurrenceId,malaysiaNow().date);
              return cancellationResponse({...result,...calendarCleanupFeedback(cleanup,'Lesson cancelled in BrightPath, but its Google Calendar event could not be removed.')},lifecycleStarted,lifecycleCompleted);
            }catch(error){return Response.json({error:error instanceof Error?error.message:'Soft Cancel is blocked.',code:'ZOOM_SOFT_CANCEL_BLOCKED'},{status:409});}
          }
          const replacementIsZoom=occurrence.type==='REPLACEMENT'&&await isZoomSourceReplacement(occurrenceId);
          if(occurrence.type!=='EXTRA'&&((typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled())||(replacementIsZoom&&await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(`zoom-v3-resource:${occurrenceId}`).first()))){
            const zoom=occurrence.type==='REPLACEMENT'?false:await db.prepare(`SELECT 1 FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id WHERE li.id=? AND ${lessonPlatformTypeSql()}='ZOOM'`).bind(occurrenceId).first();
            if(zoom||replacementIsZoom){
              const authorized=async()=>{try{await ensureClassAccess(user,classId);if(user.role==='TEACHER'){await ensureLessonAttendanceAccess(user,occurrenceId);if(occurrence.replaces_lesson_id)await ensureLessonAttendanceAccess(user,String(occurrence.replaces_lesson_id));}return true;}catch{return false;}};
              if(occurrence.type==='REPLACEMENT'&&occurrence.status==='ACTIVE'){
                const protectedAttendance=await lessonCancellationConflict(occurrenceId);
                if(protectedAttendance&&'error' in protectedAttendance)return Response.json(protectedAttendance,{status:409});
              }
              try{
                const lifecycleStarted=performance.now();
                const work=zoomV3LessonAction(occurrence.type==='REPLACEMENT'?'CANCEL_REPLACEMENT':'CANCEL',occurrence,body,user.id,authorized);
                waitUntil(work.then(()=>undefined,()=>undefined));
                const result=await work;
                const lifecycleCompleted=performance.now();
                const cleanup=await deleteOwnedFutureGoogleEvent(occurrenceId,malaysiaNow().date);
                if(result.reactivatedOccurrence)deferLifecycleCalendarSync([String(result.reactivatedOccurrence.id)],'restore_lesson');
                return cancellationResponse({...result,...calendarCleanupFeedback(cleanup,'Lesson cancelled, but its Google Calendar event could not be removed.')},lifecycleStarted,lifecycleCompleted);
              }catch(error){return Response.json({error:error instanceof Error?error.message:'Occurrence cancellation is unverified.',code:'ZOOM_V3_BLOCKED',originalRestoreStatus:'BLOCKED'},{status:409});}
            }
          }

          if (["COMPLETED", "REPLACED"].includes(String(occurrence.status))) return Response.json({ error: "This historical lesson state cannot be cancelled." }, { status: 409 });
          if(replacementIsZoom){
            if(occurrence.status!=='CANCELLED'){
              if(malaysiaLessonTiming(String(occurrence.lesson_date),String(occurrence.start_time),String(occurrence.end_time)).ended)return Response.json({error:'This Lesson has ended and can no longer be cancelled.',code:'LESSON_ALREADY_ENDED'},{status:409});
              const protectedAttendance=await lessonCancellationConflict(occurrenceId);
              if(protectedAttendance&&'error' in protectedAttendance)return Response.json(protectedAttendance,{status:409});
            }
            try{const work=confirmZoomReplacementCancellation(occurrence,user.id);if(typeof waitUntil==='function')waitUntil(work.then(()=>undefined,()=>undefined));replacementCancellation=await work;}
            catch(error){return Response.json({error:error instanceof Error?error.message:'Replacement provider cancellation remains unconfirmed.',code:'ZOOM_BOOKING_CANCEL_FAILED',cancellationStatus:'UNCONFIRMED',originalRestoreStatus:'NOT_STARTED'},{status:502});}
          }
          if (occurrence.status === "CANCELLED") {
            if(replacementIsZoom)await db.prepare("UPDATE zoom_booking_requests SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE approved_lesson_id=? AND class_id=? AND status IN ('PENDING','BOOKED') AND provider_status='CANCELLED'").bind(occurrenceId,classId).run();
            let restoredProviderCleanup;
            try{restoredProviderCleanup=await cancelRestoredZoomProvider(occurrenceId);}catch{return Response.json({error:'The restored Zoom meeting cancellation remains unconfirmed.',code:'ZOOM_OCCURRENCE_CANCEL_FAILED'},{status:502});}
            const providerStartedAt = performance.now();
            const zoomOccurrenceCleanup = occurrence.type === "REGULAR"&&restoredProviderCleanup.status==='SKIPPED'
              ? await removeZoomClassOccurrence(classId, String(occurrence.lesson_date), String(occurrence.start_time), text(occurrence.class_slot_id) || undefined)
              : { status: "SKIPPED" as const };
            console.info("brightpath_cancel_lesson_provider_timing", { occurrence_id: occurrenceId, provider_ms: Math.round(performance.now() - providerStartedAt), status: zoomOccurrenceCleanup.status });
            if(["EXTRA","REPLACEMENT"].includes(String(occurrence.type))){
              const booking=await db.prepare("SELECT id,provider_account_key,provider_meeting_id,provider_status FROM zoom_booking_requests WHERE approved_lesson_id=? AND provider_meeting_id IS NOT NULL AND provider_status!='CANCELLED' LIMIT 1").bind(occurrenceId).first<Record<string,unknown>>();
              if(booking)try{await removeZoomBookingMeeting(booking);}catch{return Response.json({error:"Exact Zoom cleanup remains unconfirmed; retry cancellation.",code:"ZOOM_BOOKING_CANCEL_FAILED"},{status:502});}
            }
            const cleanup = await deleteOwnedFutureGoogleEvent(occurrenceId, malaysiaNow().date);
            // Retry only the exact source that the first Remove restored. Never
            // materialize sibling Slots or reactivate a cancelled source here.
            const restoredOriginal = occurrence.type === "REPLACEMENT" && !replacementIsZoom && occurrence.replaces_lesson_id
              ? await db.prepare("SELECT id,lesson_date,start_time,end_time FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR' AND status='ACTIVE' LIMIT 1").bind(occurrence.replaces_lesson_id,classId).first<Record<string, unknown>>() : null;
            const restoreIds = restoredOriginal && !malaysiaLessonTiming(String(restoredOriginal.lesson_date),String(restoredOriginal.start_time),String(restoredOriginal.end_time)).ended ? [String(restoredOriginal.id)] : [];
            const calendarFeedback = restoreIds.length ? await lifecycleCalendarFeedback(restoreIds) : {};
            if (restoreIds.length) deferLifecycleCalendarSync(restoreIds, "restore_lesson");
            const originalRecovery = await recoverZoomReplacementSource(occurrence).catch(() => ({originalRestoreStatus:"UNCONFIRMED",partialSuccess:true,sourceRecoveryOperationId:replacementCancellation?.operationId,reactivatedOccurrence:null,originalRestoreWarning:"Replacement cancelled. Original Regular recovery could not finish. Retry original Regular recovery; confirmed cancellation and the meeting operation are retained."}));
            return Response.json({ ok: zoomOccurrenceCleanup.status !== "FAILED" && cleanup.status !== "FAILED", unchanged: true, ...calendarFeedback, ...originalRecovery, cancellationStatus: "CANCELLED", calendarRestoredLessonId: restoreIds[0] ?? null, cancelledOccurrence: { ...occurrence, status: "CANCELLED" }, zoomCleanupStatus: zoomOccurrenceCleanup.status, ...calendarCleanupFeedback(cleanup, "Lesson remains cancelled, but its Google Calendar event could not be removed.") }, { status: zoomOccurrenceCleanup.status === "FAILED" || cleanup.status === "FAILED" ? 502 : 200 });
          }
          if (!(occurrence.type === "REPLACEMENT" && !replacementIsZoom) && malaysiaLessonTiming(String(occurrence.lesson_date), String(occurrence.start_time), String(occurrence.end_time)).ended) return Response.json({ error: "This Lesson has ended and can no longer be cancelled. Record or finalize Attendance instead.", code: "LESSON_ALREADY_ENDED" }, { status: 409 });
          const attendanceConflict = await lessonCancellationConflict(occurrenceId);
          if (attendanceConflict && "error" in attendanceConflict) return Response.json(attendanceConflict, { status: 409 });
          const cancellationStatement = db.prepare(`UPDATE lesson_instances SET status='CANCELLED',reason=?,updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND status='ACTIVE' AND COALESCE(teacher_id,'')=? AND COALESCE(substitute_teacher_id,'')=?
              AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))
              AND (?=0 OR (class_id=? AND COALESCE(class_slot_id,'')=? AND COALESCE(replaces_lesson_id,'')=? AND lesson_date=? AND start_time=? AND end_time=?))`)
            .bind(reason,occurrenceId,occurrence.teacher_id ?? "",occurrence.substitute_teacher_id ?? "",replacementIsZoom?1:0,classId,occurrence.class_slot_id??'',occurrence.replaces_lesson_id??'',occurrence.lesson_date,occurrence.start_time,occurrence.end_time);
          const statements = [cancellationStatement];
          let restoredProviderCleanup;
          try{restoredProviderCleanup=await cancelRestoredZoomProvider(occurrenceId);}catch{return Response.json({error:'The restored Zoom meeting could not be cancelled. The lesson remains active.',code:'ZOOM_OCCURRENCE_CANCEL_FAILED'},{status:502});}
          const originalToReactivate = occurrence.type === "REPLACEMENT" && !replacementIsZoom && occurrence.replaces_lesson_id
            ? await db.prepare("SELECT li.id,li.lesson_date,li.start_time,li.end_time,COALESCE(ws.platform_type,c.platform_type) AS platform_type FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id WHERE li.id=? AND li.class_id=? AND li.type='REGULAR' LIMIT 1").bind(occurrence.replaces_lesson_id, classId).first<Record<string, unknown>>()
            : null;
          const reactivateOriginal = Boolean(originalToReactivate && originalToReactivate.platform_type !== "ZOOM" && !malaysiaLessonTiming(String(originalToReactivate.lesson_date), String(originalToReactivate.start_time), String(originalToReactivate.end_time)).ended);
          const cleanup = await deleteOwnedFutureGoogleEvent(occurrenceId, malaysiaNow().date);
          if (cleanup.status === "FAILED") return Response.json({error:"Calendar cleanup failed. The lesson remains active; retry cancellation.",code:"CALENDAR_CLEANUP_FAILED",...calendarCleanupFeedback(cleanup,"Calendar cleanup failed; cancellation is retryable.")},{status:502});
          let providerRequestMs = 0;
          let clearOriginalZoomReason = false;
          if (["EXTRA", "REPLACEMENT"].includes(String(occurrence.type))) {
            const zoomBooking = await db.prepare("SELECT id,provider_account_key,provider_meeting_id,provider_status FROM zoom_booking_requests WHERE approved_lesson_id=? AND status='BOOKED' LIMIT 1").bind(occurrenceId).first<Record<string, unknown>>();
            clearOriginalZoomReason = occurrence.type === "REPLACEMENT" && Boolean(zoomBooking);
            if (zoomBooking?.provider_meeting_id) {
              const providerStartedAt = performance.now();
              try { await removeZoomBookingMeeting(zoomBooking); }
              catch {
                providerRequestMs += performance.now() - providerStartedAt;
                console.info("brightpath_cancel_lesson_provider_timing", { occurrence_id: occurrenceId, provider_ms: Math.round(providerRequestMs), status: "FAILED" });
                return Response.json({ error: "The Zoom meeting could not be removed. The lesson remains active." }, { status: 502 });
              }
              providerRequestMs += performance.now() - providerStartedAt;
            }
          }
          let zoomOccurrenceCleanup: { status: string } = { status: "SKIPPED" };
          if (occurrence.type === "REGULAR"&&restoredProviderCleanup.status==='SKIPPED') {
            const providerStartedAt = performance.now();
            zoomOccurrenceCleanup = await removeZoomClassOccurrence(classId, String(occurrence.lesson_date), String(occurrence.start_time), text(occurrence.class_slot_id) || undefined);
            providerRequestMs += performance.now() - providerStartedAt;
          }
          if (zoomOccurrenceCleanup.status === "FAILED") return Response.json({ error: "The exact Zoom occurrence could not be removed. The lesson remains active; retry safely.", code: "ZOOM_OCCURRENCE_CANCEL_FAILED" }, { status: 502 });
          if (reactivateOriginal) statements.push(db.prepare("UPDATE lesson_instances SET status='ACTIVE', reason=CASE WHEN ?=1 THEN NULL ELSE reason END, updated_at=CURRENT_TIMESTAMP WHERE id=? AND class_id=? AND status='REPLACED' AND EXISTS(SELECT 1 FROM lesson_instances target WHERE target.id=? AND target.status='CANCELLED' AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=target.id AND ats.status IN ('OPEN','CLOSED')))").bind(clearOriginalZoomReason ? 1 : 0, occurrence.replaces_lesson_id, classId,occurrenceId));
          if (["EXTRA", "REPLACEMENT"].includes(String(occurrence.type))) statements.push(db.prepare(`UPDATE zoom_booking_requests SET status='CANCELLED',provider_status=CASE WHEN provider_meeting_id IS NULL THEN 'CANCELLED' ELSE provider_status END,updated_at=CURRENT_TIMESTAMP WHERE approved_lesson_id=? AND ${replacementIsZoom ? "status IN ('PENDING','BOOKED')" : "status='BOOKED'"} AND EXISTS(SELECT 1 FROM lesson_instances target WHERE target.id=zoom_booking_requests.approved_lesson_id AND target.status='CANCELLED')`).bind(occurrenceId));
          statements.push(db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'LESSON_CANCELLED','LESSON_INSTANCE',?,? WHERE EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND status='CANCELLED')")
            .bind(id(),user.id,occurrenceId,JSON.stringify({scheduledTeacherId:occurrence.teacher_id ?? null,operatorTeacherId:user.teacherId ?? null}),occurrenceId));
          // Soft Cancel keeps the exact lesson and its printed QR (all Platforms). The database bumps qr_revision on every
          // status change, which would stale the credential, so hand the revision back. Guarded on the exact new status and
          // the exact bumped value: a Reset QR or material change that moved the revision meanwhile is never undone.
          // Replacement cancel changes which lesson owns the QR and keeps its own rules.
          if (occurrence.type === "REGULAR" || occurrence.type === "EXTRA") {
            const qrRevision = Number((await db.prepare("SELECT qr_revision FROM lesson_instances WHERE id=?").bind(occurrenceId).first<Record<string, unknown>>())?.qr_revision ?? 0);
            statements.push(db.prepare("UPDATE lesson_instances SET qr_revision=? WHERE id=? AND status='CANCELLED' AND qr_revision=?").bind(qrRevision, occurrenceId, qrRevision + 1));
          }
          const cancelledWrites = await db.batch(statements);
          if (Number(cancelledWrites[statements.indexOf(cancellationStatement)].meta.changes) !== 1) return Response.json({ error: "This lesson changed during cancellation. Provider cleanup receipts are retained; refresh the exact lesson before retrying.", code: "SHARED_OCCURRENCE_CHANGED" }, { status: 409 });
          console.info("brightpath_cancel_lesson_provider_timing", { occurrence_id: occurrenceId, provider_ms: Math.round(providerRequestMs), status: zoomOccurrenceCleanup.status });
          const calendarFeedback = reactivateOriginal ? await lifecycleCalendarFeedback([String(occurrence.replaces_lesson_id)]) : {};
          if (reactivateOriginal) deferLifecycleCalendarSync([String(occurrence.replaces_lesson_id)], "restore_lesson");
          const originalRecovery = await recoverZoomReplacementSource(occurrence).catch(() => ({originalRestoreStatus:"UNCONFIRMED",partialSuccess:true,sourceRecoveryOperationId:replacementCancellation?.operationId,reactivatedOccurrence:null,originalRestoreWarning:"Replacement cancelled. Original Regular recovery could not finish. Retry original Regular recovery; confirmed cancellation and the meeting operation are retained."}));
          return Response.json({ ok: true, ...calendarFeedback, cancelledOccurrence: { ...occurrence, status: "CANCELLED", reason }, reactivatedOccurrence: reactivateOriginal ? { ...originalToReactivate, status: "ACTIVE", ...(clearOriginalZoomReason ? { reason: null } : {}) } : null, ...originalRecovery, cancellationStatus: "CANCELLED", zoomCleanupStatus: zoomOccurrenceCleanup.status, ...(zoomOccurrenceCleanup.status === "FAILED" ? { zoomCleanupWarning: "Lesson cancelled, but the exact Zoom occurrence could not be removed." } : {}), ...calendarCleanupFeedback(cleanup, "Lesson cancelled, but its Google Calendar event could not be removed.") });
        }
      }
      case "restore_lesson": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassAccess(user, classId);
        const occurrenceId = required(body.occurrenceId, "Lesson occurrence");
        if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user,occurrenceId);
        const occurrence = await db.prepare("SELECT id, class_id, class_slot_id, type, status, lesson_date, start_time, end_time, teacher_id, calendar_sync_enabled, replaces_lesson_id FROM lesson_instances WHERE id=? LIMIT 1").bind(occurrenceId).first<Record<string, unknown>>();
        if (!occurrence || String(occurrence.class_id) !== classId) return Response.json({ error: "Lesson occurrence not found for this Class." }, { status: 404 });
        const softReplacement = ["REPLACEMENT", "REGULAR"].includes(String(occurrence.type)) ? await zoomSoftReplacementFor(occurrence) : null;
        if (softReplacement && occurrence.type === "REPLACEMENT") return Response.json({ error: "A removed Replacement cannot be restored. Create a new Replacement from the original Regular lesson.", code: "SOFT_REPLACEMENT_RESTORE_UNSUPPORTED" }, { status: 409 });
        if (softReplacement && occurrence.status === "REPLACED" && softReplacement.phase === "REPLACEMENT_CANCELLED" && String(softReplacement.originalLessonId) === occurrenceId) {
          // Resume the exact original's recovery after a blocked Remove Replacement. Same Zoom mapping; no provider write.
          const authorized=async()=>{try{await ensureClassAccess(user,classId);if(user.role==='TEACHER'){await ensureLessonAttendanceAccess(user,occurrenceId);await ensureLessonAttendanceAccess(user,String(softReplacement.replacementId));}return true;}catch{return false;}};
          try {
            const result = await removeZoomSoftReplacement(String(softReplacement.replacementId), user.id, authorized, { operatorTeacherId: user.teacherId ?? null });
            if (result?.originalRestoreStatus !== "RESTORED") return Response.json({ ...result, error: result?.originalRestoreWarning ?? "The original Regular could not be restored.", code: "ZOOM_SOFT_REPLACEMENT_SOURCE_BLOCKED" }, { status: 409 });
            if (!result.unchanged) deferLifecycleCalendarSync([occurrenceId], "restore_lesson");
            return Response.json({ ...result, ok: true, restored: true });
          } catch (error) {
            const code=error instanceof Error&&'code' in error?String((error as {code:unknown}).code):'';
            return Response.json({ error: error instanceof Error ? error.message : "Original Zoom occurrence verification failed.", code: code==='ZOOM_SOFT_REPLACEMENT_TIME_BUSY'?code:'ZOOM_SOFT_REPLACEMENT_BLOCKED' }, { status: code==='ZOOM_SOFT_REPLACEMENT_TIME_BUSY'||code==='ZOOM_V3_BLOCKED' ? 409 : 502 });
          }
        }
        const platform = await db.prepare(`SELECT ${lessonPlatformTypeSql()} AS platform_type, ws.id AS class_slot_id FROM lesson_instances li
          JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=c.id WHERE li.id=?`).bind(occurrenceId).first<Record<string, unknown>>();
        if (occurrence.class_slot_id && !platform?.class_slot_id) return Response.json({error:"The lesson slot does not belong to this Class.",code:"LESSON_SLOT_MISMATCH"},{status:409});
        const isZoom = platform?.platform_type === "ZOOM"||Boolean(occurrence.type==='REPLACEMENT'&&await db.prepare("SELECT 1 FROM zoom_booking_requests WHERE approved_lesson_id=? AND class_id=? AND provider_account_key IS NOT NULL").bind(occurrenceId,classId).first());
        if(occurrence.type==='REGULAR'&&(isZoom||await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(`zoom-v3-resource:${occurrenceId}`).first())){
          const authorized=async()=>{try{await ensureClassAccess(user,classId);if(user.role==='TEACHER')await ensureLessonAttendanceAccess(user,occurrenceId);return true;}catch{return false;}};
          try{
            const work=zoomRegularSoftAction('RESTORE',occurrence,body,user.id,authorized);
            waitUntil(work.then(()=>undefined,()=>undefined));
            const result=await work;
            if(result){deferLifecycleCalendarSync([occurrenceId],'restore_lesson');return Response.json(result);}
          }catch(error){return Response.json({error:error instanceof Error?error.message:'Original Zoom occurrence verification failed.',code:'ZOOM_SOFT_RESTORE_BLOCKED'},{status:409});}
        }
        if(isZoom&&typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled()&&occurrence.type==='REGULAR'&&await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(`zoom-v3-resource:${occurrenceId}`).first()){
          const authorized=async()=>{try{await ensureClassAccess(user,classId);if(user.role==='TEACHER')await ensureLessonAttendanceAccess(user,occurrenceId);return true;}catch{return false;}};
          try{
            const result=await zoomV3LessonAction('RESTORE',occurrence,body,user.id,authorized);
            deferLifecycleCalendarSync([occurrenceId],'restore_lesson');
            return Response.json(result);
          }catch(error){return Response.json({error:error instanceof Error?error.message:'Exact original recovery is unsupported.',code:'ZOOM_V3_BLOCKED'},{status:409});}
        }
        if (occurrence.type === "EXTRA") {
          // Recurring Zoom Extra: restore the same lesson ID. Read-only provider verification (GET only);
          // never creates, patches, deletes or moves a Zoom resource, and never touches the QR credential or Attendance.
          const extra = await recurringExtraIdentity(db, occurrence);
          if (extra.kind === "BLOCKED") return Response.json({ error: `${extra.message} The lesson remains cancelled.`, code: "ZOOM_EXTRA_RESTORE_BLOCKED" }, { status: 409 });
          if (extra.kind === "UNPUBLISHED") return Response.json({ error: "Only a CANCELLED Lesson can be restored.", code: "ZOOM_EXTRA_RESTORE_BLOCKED" }, { status: 409 });
          if (extra.kind === "OK") {
            if (!["ACTIVE", "CANCELLED"].includes(String(occurrence.status))) return Response.json({ error: "Only a CANCELLED Lesson can be restored." }, { status: 409 });
            if (malaysiaLessonTiming(String(occurrence.lesson_date), String(occurrence.start_time), String(occurrence.end_time)).ended) return Response.json({ error: "This Zoom lesson has ended and cannot be restored.", code: "LESSON_ALREADY_ENDED" }, { status: 409 });
            const extraConflict = await lessonCancellationConflict(occurrenceId);
            if (extraConflict && "error" in extraConflict) return Response.json(extraConflict, { status: 409 });
            const reactivated = (row: Record<string, unknown>, unchanged: boolean, calendarSync = "SKIPPED") => Response.json({ ok: true, restored: true, ...(unchanged ? { unchanged: true } : {}), reactivatedOccurrence: { ...row, occurrence_id: occurrenceId, status: "ACTIVE", reason: extra.booking.notes ?? null, zoom_soft_cancelled: false }, calendarSync });
            if (occurrence.status === "ACTIVE") return reactivated(occurrence, true);
            const authorized = async () => { try { await ensureClassAccess(user, classId); if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user, occurrenceId); return true; } catch { return false; } };
            const commit = recurringExtraCommitGuard(extra, db);
            const guard = `id=? AND class_id=? AND type='EXTRA' AND status='CANCELLED' AND COALESCE(teacher_id,'')=? AND COALESCE(class_slot_id,'')=? AND lesson_date=? AND start_time=? AND end_time=?
              AND EXISTS(SELECT 1 FROM classes c WHERE c.id=lesson_instances.class_id AND c.status='ACTIVE')
              AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id)
              AND ${commit.sql}`;
            const guardValues = [occurrenceId, classId, occurrence.teacher_id ?? "", occurrence.class_slot_id ?? "", occurrence.lesson_date, occurrence.start_time, occurrence.end_time, ...commit.values];
            let changed = false;
            try {
              // Same account-qualified Zoom series lock, read-only provider verification (GET only), time-conflict
              // check and commit-time permission recheck as Regular Soft Restore. Never a Zoom write.
              await withRecurringExtraLock(db, extra, user.id, async () => {
                await verifyRecurringExtraProvider(db, extra);
                if (await recurringExtraTimeBusy(db, extra)) throw Object.assign(new Error("The Extra time is now booked on this Zoom account. Resolve the conflicting BrightPath booking before restoring it."), { code: "ZOOM_V3_BLOCKED" });
                if (!await authorized()) throw Object.assign(new Error("Current lesson permission denied."), { code: "ZOOM_V3_BLOCKED" });
                const qrRevision = Number((await db.prepare("SELECT qr_revision FROM lesson_instances WHERE id=?").bind(occurrenceId).first<Record<string, unknown>>())?.qr_revision ?? 0);
                const writes = await db.batch([
                  db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'LESSON_RESTORED','LESSON_INSTANCE',id,? FROM lesson_instances WHERE ${guard}`)
                    .bind(id(), user.id, JSON.stringify({ scheduledTeacherId: occurrence.teacher_id ?? null, operatorTeacherId: user.teacherId ?? null, zoomRecurringExtra: true, providerWrites: 0 }), ...guardValues),
                  db.prepare(`UPDATE lesson_instances SET status='ACTIVE',reason=?,updated_at=CURRENT_TIMESTAMP WHERE ${guard}`).bind(extra.booking.notes ?? null, ...guardValues),
                  db.prepare("UPDATE lesson_instances SET qr_revision=? WHERE id=? AND class_id=? AND type='EXTRA' AND status='ACTIVE' AND qr_revision=?").bind(qrRevision, occurrenceId, classId, qrRevision + 1),
                  ...commit.requeue,
                ]);
                changed = Number(writes[1].meta.changes) === 1;
              });
            } catch (error) {
              const blocked = error instanceof Error && "code" in error && (error as { code: unknown }).code === "ZOOM_V3_BLOCKED";
              return Response.json({ error: blocked ? `${(error as Error).message} The lesson remains cancelled.` : "The Zoom occurrence could not be verified. The lesson remains cancelled; retry Restore.", code: blocked ? "ZOOM_EXTRA_RESTORE_BLOCKED" : "ZOOM_EXTRA_RESTORE_UNVERIFIED" }, { status: blocked ? 409 : 502 });
            }
            const current = await db.prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=?").bind(occurrenceId, classId).first<Record<string, unknown>>();
            if (current?.status !== "ACTIVE") return Response.json({ error: "The lesson changed during Restore. Refresh before retrying.", code: "LESSON_RESTORE_CONFLICT" }, { status: 409 });
            const calendarEligible = changed && String(current.lesson_date) >= malaysiaNow().date && Boolean(current.calendar_sync_enabled);
            if (calendarEligible) deferLifecycleCalendarSync([occurrenceId], "restore_lesson");
            return reactivated(current, !changed, calendarEligible ? "PENDING" : "SKIPPED");
          }
        }
        if (isZoom && occurrence.type !== 'REGULAR') return Response.json({ error: "Only Zoom Regular lessons can be restored. Replacement and Extra lessons require a new booking.", code: "MANUAL_ZOOM_BOOKING_REQUIRED" }, { status: 409 });
        if (!['ACTIVE', 'CANCELLED'].includes(String(occurrence.status)) && !(isZoom && occurrence.type === 'REGULAR' && occurrence.status === 'REPLACED')) return Response.json({ error: "Only a CANCELLED Lesson can be restored." }, { status: 409 });
        if(isZoom&&malaysiaLessonTiming(String(occurrence.lesson_date),String(occurrence.start_time),String(occurrence.end_time)).ended)return Response.json({error:'This Zoom lesson has ended and cannot be restored.',code:'LESSON_ALREADY_ENDED'},{status:409});
        const alreadyActive = occurrence.status === "ACTIVE";
        let replacementRecovery: {replacementId:string;operationId:string}|undefined;
        if(isZoom&&occurrence.status==='REPLACED'){
          // Class Detail can retry the original after provider verification but
          // failed activation. Resume only its already-recorded recovery; never
          // choose another cancelled Replacement or start a new generation.
          const saved=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${occurrenceId}`).first<Record<string,unknown>>();
          const provider=saved?JSON.parse(String(saved.metadata)):null;
          if(provider?.classId===classId&&provider?.replacementRecoveryId&&['READY','CREATING','CREATED','VERIFIED'].includes(provider.phase)){
            const candidates=await db.prepare("SELECT li.id,a.metadata FROM lesson_instances li JOIN audit_logs a ON a.entity_id=li.id AND a.action='ZOOM_REPLACEMENT_CANCEL' WHERE li.class_id=? AND li.type='REPLACEMENT' AND li.status='CANCELLED' AND li.replaces_lesson_id=? AND NOT EXISTS(SELECT 1 FROM audit_logs completed WHERE completed.id=? AND completed.action='REPLACEMENT_SOURCE_RESTORED')").bind(classId,occurrenceId,`replacement-source-restored:${String(provider.replacementRecoveryId)}`).all<Record<string,unknown>>();
            const matches=candidates.results.filter(row=>{const receipt=JSON.parse(String(row.metadata));return receipt.phase==='CONFIRMED'&&receipt.classId===classId&&receipt.originalLessonId===occurrenceId&&receipt.replacementId===row.id&&receipt.operationId===provider.replacementRecoveryId;});
            if(matches.length===1){
              replacementRecovery={replacementId:String(matches[0].id),operationId:String(provider.replacementRecoveryId)};
              if(user.role==='TEACHER')await ensureLessonAttendanceAccess(user,replacementRecovery.replacementId);
            }
          }
        }
        if (alreadyActive) {
          const conflict = await lessonCancellationConflict(occurrenceId);
          if (conflict && "error" in conflict) return Response.json(conflict,{status:409});
        }
        let verifiedProviderIdentity: Record<string,unknown> = {};
        if (occurrence.type === "REGULAR") {
          const replacement = await db.prepare("SELECT id, lesson_date, start_time, end_time FROM lesson_instances WHERE class_id=? AND type='REPLACEMENT' AND status!='CANCELLED' AND (replaces_lesson_id=? OR (replaces_lesson_id IS NULL AND class_slot_id IS NULL AND ? IS NULL AND original_occurrence_date=?)) LIMIT 1").bind(classId, occurrenceId, occurrence.class_slot_id, occurrence.lesson_date).first<Record<string, unknown>>();
          if (replacement) return Response.json({ error: "This lesson already has a Replacement Lesson.", code: "LESSON_HAS_REPLACEMENT", replacement }, { status: 409 });
        }
        const restoreStatements = [];
        if (!alreadyActive) {
          const attendanceConflict = await lessonCancellationConflict(occurrenceId);
          if (attendanceConflict && "error" in attendanceConflict) return Response.json(attendanceConflict, { status: 409 });
          if (occurrence.type === "REPLACEMENT" && !isZoom) {
            const original = await db.prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR' AND status='ACTIVE' LIMIT 1").bind(occurrence.replaces_lesson_id, classId).first<Record<string, unknown>>();
            const competing = await db.prepare("SELECT id FROM lesson_instances WHERE replaces_lesson_id=? AND id!=? AND status!='CANCELLED' LIMIT 1").bind(occurrence.replaces_lesson_id,occurrenceId).first();
            const originalConflict = original ? await lessonCancellationConflict(String(original.id)) : null;
            if (!original || competing || (originalConflict && "error" in originalConflict)) return Response.json({ error: "The exact original Regular lesson is no longer eligible for this Replacement.", code: "REPLACEMENT_SOURCE_UNAVAILABLE" }, { status: 409 });
            restoreStatements.push(db.prepare("UPDATE lesson_instances SET status='REPLACED', reason='Replacement scheduled', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE' AND EXISTS (SELECT 1 FROM lesson_instances WHERE id=? AND status='ACTIVE')").bind(original.id,occurrenceId));
          }
        }
        if (isZoom) {
          const schedule = occurrence.class_slot_id
            ? await db.prepare("SELECT ws.*,COALESCE(ws.start_date,c.start_date) AS start_date FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'").bind(occurrence.class_slot_id,classId).first<Record<string,unknown>>()
            : { start_date: classRow.start_date, weekday: classRow.weekly_day, start_time: classRow.start_time, end_time: classRow.end_time };
          if (occurrence.type==='REGULAR'&&(!schedule || String(occurrence.lesson_date) < String(schedule.start_date) || (schedule.end_date && String(occurrence.lesson_date) > String(schedule.end_date).slice(0,10)) || weekdayFromCalendarDate(String(occurrence.lesson_date)) !== Number(schedule.weekday)
            || String(schedule.start_time).slice(0,5) !== String(occurrence.start_time).slice(0,5) || String(schedule.end_time).slice(0,5) !== String(occurrence.end_time).slice(0,5)
            || malaysiaLessonTiming(String(occurrence.lesson_date),String(occurrence.start_time),String(occurrence.end_time)).ended)) return Response.json({error:"This cancelled occurrence no longer matches an eligible future Zoom schedule.",code:"ZOOM_RESTORE_SCHEDULE_MISMATCH"},{status:409});
          const work=restoreZoomClassOccurrence(classId,String(occurrence.lesson_date),String(occurrence.start_time),text(occurrence.class_slot_id)||undefined,String(occurrence.end_time),occurrenceId,user.id,replacementRecovery);
          if(typeof waitUntil==='function')waitUntil(work.then(()=>undefined,()=>undefined));
          const zoomRestore=await work;
          if (zoomRestore.status === "MATCHED" && "providerAccountKey" in zoomRestore) verifiedProviderIdentity = {provider_account_key:zoomRestore.providerAccountKey,zoom_meeting_id:zoomRestore.zoomMeetingId,zoom_host_id:zoomRestore.zoomHostId,zoom_join_url:zoomRestore.joinUrl,zoom_start_time:zoomRestore.startTime,zoom_duration:zoomRestore.duration,zoom_timezone:zoomRestore.timezone};
          if (zoomRestore.status !== "MATCHED") return Response.json({ error: zoomRestore.error ?? "Zoom could not verify this exact occurrence. The lesson remains cancelled; retry safely using the recorded restore operation.", code: "code" in zoomRestore?zoomRestore.code:"ZOOM_OCCURRENCE_RESTORE_FAILED" }, { status: "code" in zoomRestore?409:502 });
          if(replacementRecovery&&user.role==='TEACHER'){
            await ensureLessonAttendanceAccess(user,occurrenceId);
            await ensureLessonAttendanceAccess(user,replacementRecovery.replacementId);
          }
        }
        if (!alreadyActive) {
          restoreStatements.unshift(db.prepare(`UPDATE lesson_instances SET status='ACTIVE', reason=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=? AND (status='CANCELLED' OR (type='REGULAR' AND status='REPLACED'))
            AND COALESCE(teacher_id,'')=? AND COALESCE(class_slot_id,'')=? AND type=? AND COALESCE(replaces_lesson_id,'')=? AND lesson_date=? AND start_time=? AND end_time=?
            AND EXISTS(SELECT 1 FROM classes c WHERE c.id=lesson_instances.class_id AND c.status='ACTIVE')
            AND (?='' OR EXISTS(SELECT 1 FROM lesson_instances target WHERE target.id=? AND target.class_id=lesson_instances.class_id AND target.type='REPLACEMENT' AND target.status='CANCELLED' AND target.replaces_lesson_id=lesson_instances.id AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=target.id AND s.status IN ('OPEN','CLOSED'))))
            AND (type!='REGULAR' OR class_slot_id IS NULL OR EXISTS(SELECT 1 FROM class_weekly_slots ws WHERE ws.id=lesson_instances.class_slot_id AND ws.class_id=lesson_instances.class_id AND ws.status='ACTIVE' AND (ws.end_date IS NULL OR ws.end_date>=lesson_instances.lesson_date) AND ${isZoom ? "(CAST(ws.start_time AS TEXT)=CAST(lesson_instances.start_time AS TEXT) OR CAST(ws.start_time AS TEXT)||':00'=CAST(lesson_instances.start_time AS TEXT) OR CAST(ws.start_time AS TEXT)=CAST(lesson_instances.start_time AS TEXT)||':00') AND (CAST(ws.end_time AS TEXT)=CAST(lesson_instances.end_time AS TEXT) OR CAST(ws.end_time AS TEXT)||':00'=CAST(lesson_instances.end_time AS TEXT) OR CAST(ws.end_time AS TEXT)=CAST(lesson_instances.end_time AS TEXT)||':00') AND COALESCE(ws.start_date,(SELECT start_date FROM classes WHERE id=ws.class_id))<=lesson_instances.lesson_date" : "ws.start_time=lesson_instances.start_time AND ws.end_time=lesson_instances.end_time AND ws.start_date<=lesson_instances.lesson_date"}))
            AND NOT EXISTS (SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED'))
            AND (type!='REGULAR' OR NOT EXISTS (SELECT 1 FROM lesson_instances replacement WHERE replacement.class_id=lesson_instances.class_id AND replacement.type='REPLACEMENT' AND replacement.status!='CANCELLED' AND (replacement.replaces_lesson_id=lesson_instances.id OR (replacement.replaces_lesson_id IS NULL AND replacement.class_slot_id IS NULL AND lesson_instances.class_slot_id IS NULL AND replacement.original_occurrence_date=lesson_instances.lesson_date))))
            AND (type!='REPLACEMENT' OR (EXISTS (SELECT 1 FROM lesson_instances original WHERE original.id=lesson_instances.replaces_lesson_id AND original.class_id=lesson_instances.class_id AND original.type='REGULAR' AND (original.status='ACTIVE' OR (?=1 AND original.status='REPLACED')))
              AND NOT EXISTS (SELECT 1 FROM lesson_instances competing WHERE competing.replaces_lesson_id=lesson_instances.replaces_lesson_id AND competing.id!=lesson_instances.id AND competing.status!='CANCELLED')
              AND NOT EXISTS (SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=lesson_instances.replaces_lesson_id AND status IN ('OPEN','CLOSED'))))`).bind(occurrenceId,occurrence.teacher_id ?? "",occurrence.class_slot_id??"",occurrence.type,occurrence.replaces_lesson_id??"",occurrence.lesson_date,occurrence.start_time,occurrence.end_time,replacementRecovery?.replacementId??'',replacementRecovery?.replacementId??'',occurrenceId,isZoom?1:0));
          // Restore reactivates the same QR credential: hand the revision back (same guard as Soft Cancel).
          if (occurrence.status === "CANCELLED" && (occurrence.type === "REGULAR" || occurrence.type === "EXTRA")) {
            const qrRevision = Number((await db.prepare("SELECT qr_revision FROM lesson_instances WHERE id=?").bind(occurrenceId).first<Record<string, unknown>>())?.qr_revision ?? 0);
            restoreStatements.splice(1, 0, db.prepare("UPDATE lesson_instances SET qr_revision=? WHERE id=? AND status='ACTIVE' AND qr_revision=?").bind(qrRevision, occurrenceId, qrRevision + 1));
          }
          await db.batch(restoreStatements);
          const restored = await db.prepare("SELECT status FROM lesson_instances WHERE id=? AND class_id=?").bind(occurrenceId,classId).first<Record<string,unknown>>();
          if (restored?.status !== "ACTIVE") return Response.json({error:"The lesson changed during Restore. Refresh before retrying.",code:"LESSON_RESTORE_CONFLICT"},{status:409});
        }
        const currentRestore = await db.prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=?").bind(occurrenceId,classId).first<Record<string,unknown>>();
        const currentConflict = await lessonCancellationConflict(occurrenceId);
        if (currentRestore?.status !== "ACTIVE" || (currentConflict && "error" in currentConflict)
          || ["class_slot_id","teacher_id","lesson_date","start_time","end_time"].some(key => String(currentRestore[key]??"") !== String(occurrence[key]??""))) return Response.json({error:"The lesson changed during Restore. Refresh before retrying.",code:"LESSON_RESTORE_CONFLICT"},{status:409});
        if(replacementRecovery)await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'REPLACEMENT_SOURCE_RESTORED','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO NOTHING")
          .bind(`replacement-source-restored:${replacementRecovery.operationId}`,user.id,occurrenceId,JSON.stringify({replacementId:replacementRecovery.replacementId,scheduledTeacherId:occurrence.teacher_id,providerVerified:true,operationId:replacementRecovery.operationId})).run();
        const calendarEligible = String(occurrence.lesson_date) >= malaysiaNow().date
          && Boolean(occurrence.calendar_sync_enabled)
          && (occurrence.type !== "REGULAR" || Boolean(classRow.calendar_sync_enabled));
        if (calendarEligible) deferLifecycleCalendarSync([occurrenceId], "restore_lesson");
        return Response.json({ ok: true, restored: true, ...(alreadyActive ? { unchanged: true } : {}), reactivatedOccurrence: { ...currentRestore, ...verifiedProviderIdentity, occurrence_id: occurrenceId, status: "ACTIVE", reason: null }, calendarSync: calendarEligible ? "PENDING" : "SKIPPED" });
      }
      case "start_session": {
        const stageStartedAt = performance.now();
        let calendarMs = 0;
        let writeMs = 0;
        let lookupMs = 0;
        const measureLookup = async <T,>(lookup: () => Promise<T>) => {
          const lookupStartedAt = performance.now();
          try { return await lookup(); }
          finally { lookupMs += performance.now() - lookupStartedAt; }
        };
        const respond = (value: unknown, init?: ResponseInit) => {
          const responseStartedAt = performance.now();
          const response = Response.json(value, init);
          console.info("brightpath_mutation_stages", { operation: "start_session", attendance_mode: body.attendanceMode ?? null, pre_response_ms: Math.round(responseStartedAt - stageStartedAt), db_write_ms: Math.round(writeMs), db_lookup_ms: Math.round(lookupMs), calendar_ms: Math.round(calendarMs), response_ms: Math.round(performance.now() - responseStartedAt), status: response.status });
          return response;
        };
        const attendanceMode = body.attendanceMode === "MANUAL" ? "MANUAL" : "QR";
        const occurrenceId = text(body.occurrenceId);
        let classId = required(body.classId, "Class");
        let lessonId = "";
        let lessonDate = required(body.lessonDate, "Lesson Date");
        let startTime = "";
        let endTime = "";
        let lessonType = "REGULAR";
        let createLesson = true;
        let classRow: Record<string, unknown>;
        if (occurrenceId) {
          const occurrence = await measureLookup(() => db.prepare("SELECT * FROM lesson_instances WHERE id=? AND status='ACTIVE' LIMIT 1").bind(occurrenceId).first<Record<string, unknown>>());
          if (!occurrence) return respond({ error: "This lesson occurrence is no longer available." }, { status: 404 });
          if (String(occurrence.class_id) !== classId || String(occurrence.lesson_date) !== lessonDate) return respond({ error: "Select the exact lesson occurrence for Attendance.", code: "OCCURRENCE_IDENTITY_INVALID" }, { status: 409 });
          classId = String(occurrence.class_id);
          classRow = await ensureLessonAttendanceAccess(user, occurrenceId);
          lessonId = occurrenceId;
          lessonDate = String(occurrence.lesson_date);
          startTime = String(occurrence.start_time);
          endTime = String(occurrence.end_time);
          lessonType = String(occurrence.type);
          createLesson = false;
        } else {
          classRow = await ensureClassAccess(user, classId);
          const schedule = classRow;
          if (await measureLookup(() => db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' LIMIT 1").bind(classId).first())) return respond({ error: "Select the exact Weekly Slot occurrence for Attendance." }, { status: 400 });
          if (lessonDate < String(schedule.start_date) || new Date(`${lessonDate}T00:00:00Z`).getUTCDay() !== Number(schedule.weekly_day)) return respond({ error: "This date is not a valid Regular lesson occurrence." }, { status: 400 });
          const replacement = await measureLookup(() => db.prepare("SELECT id FROM lesson_instances WHERE class_id=? AND type='REPLACEMENT' AND original_occurrence_date=? AND status='ACTIVE' LIMIT 1").bind(classId, lessonDate).first());
          if (replacement)
            return respond(
              {
                error: "This Regular lesson has been replaced. Open the Replacement occurrence instead.",
              },
              { status: 409 },
            );
          startTime = String(schedule.start_time);
          endTime = String(schedule.end_time);
          lessonId = id();
        }
        const timing = malaysiaLessonTiming(lessonDate, startTime, endTime);
        const duplicateSessionSql = `SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status, s.lesson_note, COALESCE((SELECT q.access_code FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id AND q.revoked=0),s.qr_access_code) AS qr_access_code, s.expires_at, s.closed_at,
          (SELECT q.manual_activated_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS manual_activated_at,
        (SELECT q.manual_cutoff_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS manual_cutoff_at,
        (SELECT q.qr_expires_at FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=s.lesson_instance_id) AS qr_expires_at,
          li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.attendance_session_id=s.id AND ar.status IN ('PRESENT','LATE')) AS present_count,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.attendance_session_id=s.id) AS total_count,
          (SELECT COUNT(*) FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=s.class_id AND e.status='ACTIVE' AND st.status='ACTIVE') AS roster_count
          FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
          WHERE s.lesson_instance_id=? LIMIT 1`;
        const duplicateSession = await measureLookup(() => db.prepare(duplicateSessionSql).bind(lessonId).first<Record<string, unknown>>());
        if (duplicateSession) {
          if (duplicateSession.status === "OPEN" && qrWindow(duplicateSession).downloadable) {
            const credential = await issueLessonQr(user,lessonId);
            duplicateSession.qr_access_code = credential.access_code;
            duplicateSession.qr_expires_at = credential.qr_expires_at;
          }
          return respond({
            ok: true,
            existing: true,
            session: {
              ...duplicateSession,
              display_status: duplicateSession.status,
              qr_available: duplicateSession.status === "OPEN" && qrWindow(duplicateSession).active ? 1 : 0,
            },
          });
        }
        if (attendanceMode === "QR" && !qrWindow({lesson_date:lessonDate,start_time:startTime,end_time:endTime}).active) {
          return respond(
            {
              error: timing.ended ? "This lesson has ended. Start Manual Attendance to complete the records." : "QR Attendance can be started during the effective lesson time (Malaysia time).",
            },
            { status: 400 },
          );
        }
        if (attendanceMode === "MANUAL" && !timing.ended) {
          return respond(
            {
              error: "Manual Attendance fallback is available after the effective lesson has ended.",
            },
            { status: 400 },
          );
        }
        const sessionId = id();
        const printable = occurrenceId && qrWindow({lesson_date:lessonDate,start_time:startTime,end_time:endTime}).downloadable ? await issueLessonQr(user, occurrenceId) : null;
        const qrToken = printable ? String(printable.access_code) : randomToken();
        const expiry = new Date(qrWindow({lesson_date:lessonDate,start_time:startTime,end_time:endTime}).cutoff).toISOString();
        const roster = occurrenceId ? await measureLookup(() => loadAuthorizedOccurrenceRoster(db,classId)) : await measureLookup(() => loadActiveClassRoster(db, user, classId));
        const actualTeacherId = classRow.teacher_id ?? user.teacherId ?? null;
        // The responsible Teacher may change while roster/token work is awaited.
        // Keep exact Attendance creation conditional on the authorized snapshot.
        const sessionInsert = occurrenceId
          ? db.prepare(`INSERT INTO attendance_sessions (id, lesson_instance_id, class_id, teacher_id, qr_token_hash, qr_access_code, status, expires_at)
              SELECT ?,?,?,?,?,?,'OPEN',? FROM lesson_instances li JOIN classes c ON c.id=li.class_id
              WHERE li.id=? AND li.class_id=? AND li.status='ACTIVE' AND c.status='ACTIVE'
                AND COALESCE(li.teacher_id,'')=? AND COALESCE(li.substitute_teacher_id,'')=?
                AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
              ON CONFLICT(lesson_instance_id) DO NOTHING`)
            .bind(sessionId, lessonId, classId, actualTeacherId, await sha256(qrToken), qrToken, expiry, lessonId, classId, classRow.teacher_id ?? "", classRow.substitute_teacher_id ?? "",user.role,user.teacherId,user.teacherId)
          : db.prepare("INSERT INTO attendance_sessions (id, lesson_instance_id, class_id, teacher_id, qr_token_hash, qr_access_code, status, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?)").bind(sessionId, lessonId, classId, actualTeacherId, await sha256(qrToken), qrToken, expiry);
        const statements = [sessionInsert,
          db.prepare(`INSERT INTO audit_logs (id,account_id,action,entity_type,entity_id,metadata)
            SELECT ?,?,'ATTENDANCE_OPENED','ATTENDANCE_SESSION',?,? WHERE EXISTS
              (SELECT 1 FROM attendance_sessions WHERE id=?)`)
            .bind(id(), user.id, sessionId, JSON.stringify({ occurrenceId: lessonId, scheduledTeacherId: classRow.teacher_id ?? null, operatorTeacherId: user.teacherId ?? null }), sessionId),
        ];
        if (createLesson) statements.unshift(db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, lesson_date, start_time, end_time) VALUES (?, ?, ?, 'REGULAR', ?, ?, ?)").bind(lessonId, classId, classRow.teacher_id, lessonDate, startTime, endTime));
        const writeStartedAt = performance.now();
        const writes = await db.batch(statements);
        writeMs += performance.now() - writeStartedAt;
        if (occurrenceId && Number(writes[0].meta.changes) !== 1) {
          if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user, lessonId);
          const existing = await measureLookup(() => db.prepare(duplicateSessionSql).bind(lessonId).first<Record<string, unknown>>());
          if (existing) return respond({ ok: true, existing: true, session: { ...existing, display_status: existing.status, qr_available: existing.status === "OPEN" && qrWindow(existing).active ? 1 : 0 } });
          return respond({ error: "This lesson assignment or state changed before Attendance opened. Refresh and try again.", code: "ATTENDANCE_OCCURRENCE_CHANGED" }, { status: 409 });
        }
        if (createLesson && qrWindow({lesson_date:lessonDate,start_time:startTime,end_time:endTime}).downloadable) await issueLessonQr(user,lessonId);
        const calendarStartedAt = performance.now();
        const sync = await syncLessonToGoogle(lessonId);
        calendarMs = performance.now() - calendarStartedAt;
        const url = new URL(request.url);
        const projectedRoster = roster.results.map((student) => ({ id: student.student_id, english_full_name: student.english_full_name, status: "PENDING", method: null, check_in_time: null }));
        return respond({ ok: true, ...calendarSyncFeedback(sync), sessionId, qrUrl: `${url.origin}/qr?token=${qrToken}`, roster: projectedRoster, session: { id: sessionId, lesson_instance_id: lessonId, class_id: classId, teacher_id: actualTeacherId, status: "OPEN", display_status: "OPEN", lesson_note: null, qr_access_code: qrToken, qr_available: attendanceMode === "QR" ? 1 : 0, class_name: classRow.class_name ?? classRow.name ?? "Class", type: lessonType, lesson_date: lessonDate, start_time: startTime, end_time: endTime, present_count: 0, roster_count: Number(roster.results.length), roster: projectedRoster } }, { status: 201 });
      }
      case "edit_session": {
        const sessionId = required(body.sessionId, "Session");
        const session = await db
          .prepare(
            `SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status, s.expires_at,
          li.type, li.status AS lesson_status, li.lesson_date, li.start_time, li.end_time
          FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id
          WHERE s.id=? LIMIT 1`,
          )
          .bind(sessionId)
          .first<Record<string, unknown>>();
        if (!session || session.status !== "OPEN")
          return Response.json(
            {
              error: "CLOSED Attendance Sessions are historical and cannot be edited.",
            },
            { status: 409 },
          );
        await ensureClassAccess(user, String(session.class_id));
        if (new Date(String(session.expires_at)).getTime() <= Date.now()) return Response.json({ error: "This Attendance Session has expired and is view-only." }, { status: 409 });
        const activity = await db
          .prepare(
            `SELECT COUNT(*) AS count FROM attendance_records
          WHERE attendance_session_id=? AND (status!='PENDING' OR method IS NOT NULL OR check_in_time IS NOT NULL)`,
          )
          .bind(sessionId)
          .first<Record<string, unknown>>();
        if (Number(activity?.count ?? 0) > 0)
          return Response.json(
            {
              error: "This attendance session already contains attendance activity. The class or lesson cannot be changed.",
              code: "ATTENDANCE_ACTIVITY_LOCKED",
            },
            { status: 409 },
          );

        const targetOccurrenceId = text(body.targetOccurrenceId);
        let targetClassId = required(body.targetClassId, "Class");
        let targetLessonId = targetOccurrenceId;
        let targetType = "REGULAR";
        let targetDate = required(body.targetLessonDate, "Lesson Date");
        let targetStart = "";
        let targetEnd = "";
        let createLesson = false;
        let targetClass: Record<string, unknown>;
        let targetTeacherId: string | null = null;
        if (targetOccurrenceId) {
          const occurrence = await db.prepare("SELECT id, class_id, teacher_id, type, lesson_date, start_time, end_time FROM lesson_instances WHERE id=? AND status='ACTIVE' LIMIT 1").bind(targetOccurrenceId).first<Record<string, unknown>>();
          if (!occurrence) return Response.json({ error: "This lesson occurrence is no longer available." }, { status: 404 });
          targetClassId = String(occurrence.class_id);
          targetClass = await ensureClassAccess(user, targetClassId);
          targetTeacherId = occurrence.teacher_id == null ? null : String(occurrence.teacher_id);
          targetType = String(occurrence.type);
          targetDate = String(occurrence.lesson_date);
          targetStart = String(occurrence.start_time);
          targetEnd = String(occurrence.end_time);
        } else {
          targetClass = await ensureClassAccess(user, targetClassId);
          const schedule = await db.prepare("SELECT weekly_day, start_date, start_time, end_time FROM classes WHERE id=? LIMIT 1").bind(targetClassId).first<Record<string, unknown>>();
          if (!schedule || targetDate < String(schedule.start_date) || new Date(`${targetDate}T00:00:00Z`).getUTCDay() !== Number(schedule.weekly_day))
            return Response.json(
              {
                error: "The selected date is not a valid Regular lesson occurrence.",
              },
              { status: 400 },
            );
          const replacement = await db.prepare("SELECT id FROM lesson_instances WHERE class_id=? AND type='REPLACEMENT' AND original_occurrence_date=? AND status='ACTIVE' LIMIT 1").bind(targetClassId, targetDate).first();
          if (replacement)
            return Response.json(
              {
                error: "This Regular lesson was replaced. Select the Replacement occurrence.",
              },
              { status: 409 },
            );
          targetTeacherId = targetClass.teacher_id == null ? null : String(targetClass.teacher_id);
          targetStart = String(schedule.start_time);
          targetEnd = String(schedule.end_time);
          targetLessonId = id();
          createLesson = true;
        }
        const targetTiming = malaysiaLessonTiming(targetDate, targetStart, targetEnd);
        if (!targetTiming.active)
          return Response.json(
            {
              error: "Select a valid lesson today before its effective end time.",
            },
            { status: 400 },
          );
        const unchanged = targetClassId === String(session.class_id) && targetType === String(session.type) && targetDate === String(session.lesson_date) && targetStart === String(session.start_time) && targetEnd === String(session.end_time);
        if (unchanged) return Response.json({ ok: true, unchanged: true });
        const duplicate = await db
          .prepare(
            `SELECT s.id FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id
          WHERE s.id!=? AND s.class_id=? AND li.lesson_date=? AND li.type=? LIMIT 1`,
          )
          .bind(sessionId, targetClassId, targetDate, targetType)
          .first();
        if (duplicate)
          return Response.json(
            {
              error: "An Attendance Session already exists for the selected lesson.",
            },
            { status: 409 },
          );

        const qrToken = randomToken();
        const expiry = malaysiaLessonWindow(targetDate, targetStart, targetEnd).end.toISOString();
        const statements = [];
        if (createLesson) statements.push(db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, lesson_date, start_time, end_time) VALUES (?, ?, ?, 'REGULAR', ?, ?, ?)").bind(targetLessonId, targetClassId, targetTeacherId, targetDate, targetStart, targetEnd));
        // Serialize against public QR and reject a check-in committed while the
        // retarget form was open. The constraint rolls the whole batch back.
        statements.push(db.prepare(`UPDATE lesson_qr_credentials SET lock_version=CASE WHEN EXISTS
          (SELECT 1 FROM attendance_records ar WHERE ar.attendance_session_id=? AND (ar.status!='PENDING' OR ar.method IS NOT NULL OR ar.check_in_time IS NOT NULL))
          THEN -1 ELSE lock_version+1 END WHERE COALESCE(active_lesson_instance_id,lesson_instance_id)=?`).bind(sessionId,session.lesson_instance_id));
        statements.push(db.prepare("UPDATE lesson_qr_credentials SET revoked=1 WHERE COALESCE(active_lesson_instance_id,lesson_instance_id)=?").bind(session.lesson_instance_id));
        statements.push(db.prepare("DELETE FROM attendance_records WHERE attendance_session_id=?").bind(sessionId));
        statements.push(
          db
            .prepare(
              `UPDATE attendance_sessions SET lesson_instance_id=?, class_id=?, teacher_id=?, qr_token_hash=?, qr_access_code=?, expires_at=?
          WHERE id=? AND status='OPEN'`,
            )
            .bind(targetLessonId, targetClassId, targetTeacherId ?? user.teacherId ?? null, await sha256(qrToken), qrToken, expiry, sessionId),
        );
        if (session.type === "REGULAR" && session.lesson_instance_id !== targetLessonId) statements.push(db.prepare("UPDATE lesson_instances SET status='CANCELLED', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'").bind(session.lesson_instance_id));
        statements.push(operationAudit(db,user,"ATTENDANCE_RETARGETED",sessionId,{targetLessonId,scheduledTeacherId:targetTeacherId}));
        await db.batch(statements);
        if (qrWindow({lesson_date:targetDate,start_time:targetStart,end_time:targetEnd}).downloadable) await issueLessonQr(user,targetLessonId);
        const sync = createLesson ? await syncLessonToGoogle(targetLessonId) : await syncLessonToGoogle(String(targetOccurrenceId));
        return Response.json({ ok: true, ...calendarSyncFeedback(sync), sessionId, qrTokenRegenerated: true });
      }
      case "refresh_shared_sessions": {
        const result = await sharedSessionProjection(db, user, body.sessionIds, env.BRIGHTPATH_DATABASE === "postgres");
        return Response.json(result.body, { status: result.status });
      }
      case "session_roster": {
        const sessionId = required(body.sessionId, "Session");
        const result = await sessionRosterStatement(db, user, sessionId).all<Record<string, unknown>>();
        if (!result.results.length) return Response.json({ error: "Open session not found or access denied." }, { status: 404 });
        return Response.json({ roster: projectSessionRoster(result.results), lessonNote: result.results[0].lesson_note ?? "", qrExpiresAt: result.results[0].qr_expires_at ?? null, qrDeactivated: Boolean(Number(result.results[0].qr_deactivated ?? 0)) });
      }
      // Three distinct QR operations: Deactivate pauses the same QR, Activate resumes it, Reset replaces it.
      case "deactivate_qr": {
        return Response.json(await deactivateLessonQr(user, required(body.occurrenceId, "Lesson"), typeof body.sessionId === "string" ? body.sessionId : undefined));
      }
      case "activate_qr": {
        return Response.json(await activateLessonQr(user, required(body.occurrenceId, "Lesson")));
      }
      case "reset_qr": {
        return Response.json(await resetLessonQr(user, required(body.occurrenceId, "Lesson"), required(body.sessionId, "Session")));
      }
      case "set_attendance": {
        const stageStartedAt = performance.now();
        const calendarMs = 0;
        let writeMs = 0;
        const lookupMs = 0;
        const respond = (value: unknown, init?: ResponseInit) => {
          const responseStartedAt = performance.now();
          const response = Response.json(value, init);
          console.info("brightpath_mutation_stages", { operation: "set_attendance", attendance_mode: body.attendanceMode ?? null, pre_response_ms: Math.round(responseStartedAt - stageStartedAt), db_write_ms: Math.round(writeMs), db_lookup_ms: Math.round(lookupMs), calendar_ms: Math.round(calendarMs), response_ms: Math.round(performance.now() - responseStartedAt), status: response.status });
          return response;
        };
        const sessionId = required(body.sessionId, "Session");
        const status = String(body.status);
        if (!["PRESENT", "ABSENT"].includes(status)) return Response.json({ error: "Choose Present or Absent." }, { status: 400 });
        const studentIds = Array.isArray(body.studentIds) ? body.studentIds.map(String) : [required(body.studentId, "Student")];
        const schedule = await db.prepare(`SELECT li.lesson_date,li.start_time,li.end_time FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id WHERE s.id=?`).bind(sessionId).first<Record<string,unknown>>();
        const cutoff = schedule ? new Date(qrWindow(schedule).cutoff).toISOString() : undefined;
        const expiryFinalization = finalizeAttendanceStatements(db, {sessionId,automatic:true,cutoff,authority:user,schedule:schedule??undefined});
        const statements = [...expiryFinalization, ...studentIds.flatMap((studentId) => [attendanceCorrectionAudit(db, user, sessionId, studentId, status), db.prepare(
          `INSERT INTO attendance_records (id, attendance_session_id, student_id, class_id, student_name_snapshot, status, method, check_in_time)
          SELECT ?, ats.id, st.id, ats.class_id, st.english_full_name, ?, 'MANUAL_CORRECTION',
            CASE WHEN ? IN ('PRESENT','LATE') THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END
          FROM attendance_sessions ats
          JOIN classes c ON c.id=ats.class_id AND c.status='ACTIVE'
          JOIN enrolments e ON e.class_id=ats.class_id AND e.student_id=? AND e.status='ACTIVE'
          JOIN students st ON st.id=e.student_id AND st.status='ACTIVE'
          WHERE ats.id=? AND ats.status='OPEN' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
          ON CONFLICT(attendance_session_id, student_id) DO UPDATE SET
            status=excluded.status,
            method=CASE WHEN attendance_records.method='QR' THEN attendance_records.method ELSE 'MANUAL_CORRECTION' END,
            check_in_time=CASE WHEN attendance_records.method='QR' THEN attendance_records.check_in_time ELSE excluded.check_in_time END,
            updated_at=CURRENT_TIMESTAMP`,
        ).bind(id(), status, status, studentId, sessionId, user.role, user.teacherId, user.teacherId)])];
        statements.push(...finalizeAttendanceStatements(db, {sessionId, automatic:true, cutoff, authority:user,schedule:schedule??undefined}));
        statements.push(sessionRosterStatement(db, user, sessionId));
        const writeStartedAt = performance.now();
        const results = await db.batch(statements);
        writeMs = performance.now() - writeStartedAt;
        const rosterRows = results.at(-1)?.results as Record<string, unknown>[];
        if (!rosterRows.length) {
          if (results[expiryFinalization.length-1].meta.changes || results.at(-2)?.meta.changes) return respond({ok:true,finalized:true});
          return respond({ error: "Open session not found or access denied." }, { status: 404 });
        }
        return respond({ ok: true, roster: projectSessionRoster(rosterRows) });
      }
      case "save_lesson_note": {
        const sessionId = required(body.sessionId, "Session");
        const note = text(body.lessonNote);
        const compare = typeof body.expectedLessonNote === "string";
        const updated = await db.prepare(`UPDATE attendance_sessions SET lesson_note=?
          WHERE id=? AND status='OPEN' AND EXISTS (
            SELECT 1 FROM classes c WHERE c.id=attendance_sessions.class_id AND c.status='ACTIVE'
            AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)))
          AND (?=0 OR COALESCE(lesson_note,'')=?)`).bind(note || null, sessionId, user.role, user.teacherId, user.teacherId, compare ? 1 : 0, compare ? body.expectedLessonNote : "").run();
        if (!updated.meta.changes) {
          const latest = await db.prepare(`SELECT s.status,s.lesson_note FROM attendance_sessions s JOIN classes c ON c.id=s.class_id WHERE s.id=? AND c.status='ACTIVE'
            AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))`).bind(sessionId,user.role,user.teacherId,user.teacherId).first<Record<string,unknown>>();
          if (!latest) return Response.json({ error: "Open session not found or access denied." }, { status: 404 });
          if (latest.status !== "OPEN") return Response.json({ error: "Attendance has been finalized. Your unsaved Note was kept locally.", code: "SESSION_FINALIZED" }, { status: 409 });
          if (String(latest.lesson_note ?? "") === note) return Response.json({ ok: true, lessonNote: note, unchanged: true });
          return Response.json({ error: "Lesson Note changed elsewhere. Your draft was kept; review the latest saved Note.", code: "LESSON_NOTE_CONFLICT", lessonNote: latest.lesson_note ?? "" }, { status: 409 });
        }
        await operationAudit(db,user,"LESSON_NOTE_SAVED",sessionId,{}).run();
        return Response.json({ ok: true, lessonNote: note });
      }
      case "edit_closed_attendance": {
        const sessionId = required(body.sessionId, "Session");
        const session = await db.prepare("SELECT id, class_id, status FROM attendance_sessions WHERE id=? LIMIT 1").bind(sessionId).first<Record<string, unknown>>();
        if (!session || session.status !== "CLOSED") return Response.json({ error: "Finalized Attendance was not found." }, { status: 404 });
        await ensureClassLifecycleAccess(user, String(session.class_id));
        const updates = Array.isArray(body.records) ? body.records as Record<string, unknown>[] : [];
        if (!Array.isArray(body.records)) return Response.json({ error: "Attendance records are required." }, { status: 400 });
        const validStatuses = new Set(["PRESENT", "ABSENT"]);
        if (updates.some((row) => !text(row.studentId) || !validStatuses.has(String(row.status)))) return Response.json({ error: "A Student attendance status is invalid." }, { status: 400 });
        const statements = updates.flatMap((row) => [
          attendanceCorrectionAudit(db, user, sessionId, String(row.studentId), String(row.status)),
          db.prepare(`UPDATE attendance_records SET status=?, method=CASE WHEN method='QR' THEN method ELSE 'MANUAL_CORRECTION' END, updated_at=CURRENT_TIMESTAMP
            WHERE attendance_session_id=? AND student_id=? AND status!=?`).bind(String(row.status), sessionId, String(row.studentId), String(row.status)),
        ]);
        statements.push(db.prepare("UPDATE attendance_sessions SET lesson_note=? WHERE id=? AND status='CLOSED'").bind(text(body.lessonNote) || null, sessionId));
        statements.push(...closedAttendanceProjection(db, sessionId));
        const results = await db.batch(statements);
        return Response.json({ ok: true, session: results.at(-2)?.results[0], records: results.at(-1)?.results });
      }
      case "close_session": {
        const sessionId = required(body.sessionId, "Session");
        const note = text(body.lessonNote);
        const session = await db.prepare("SELECT class_id, lesson_instance_id FROM attendance_sessions WHERE id=? AND status='OPEN'").bind(sessionId).first<Record<string, unknown>>();
        if (!session) return Response.json({ error: "Open session not found." }, { status: 404 });
        if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user, String(session.lesson_instance_id));
        else await ensureClassAccess(user, String(session.class_id));
        const results = await db.batch([
          ...finalizeAttendanceStatements(db, {sessionId, authority:user, note: body.lessonNote === undefined ? undefined : note || null, preserveSavedNote: body.preserveSavedLessonNote === true}),
          ...closedAttendanceProjection(db, sessionId),
        ]);
        if (results.at(-2)?.results[0]?.status !== "CLOSED") return Response.json({error:"Attendance changed or access was revoked. Refresh before finalizing."},{status:409});
        return Response.json({ ok: true, session: results.at(-2)?.results[0], records: results.at(-1)?.results, lessonNote: results.at(-2)?.results[0]?.lesson_note ?? note });
      }
      default:
        return Response.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof Response) return error;
    if (["bulk_students","student_bulk_status"].includes(operation)) {console.error("brightpath_student_bulk_failure",{operation,operation_id:studentOperationId,reason:error instanceof Error?error.message:"Database failure"});return Response.json({error:"Student operation status is temporarily unavailable. Automatic verification continues.",code:"STUDENT_BULK_UNCONFIRMED",outcome:"UNCONFIRMED"},{status:503});}
    if (["bulk_permanent_remove_students", "student_removal_status", "student_removal_supersession_status"].includes(operation)) {
      const known=error instanceof StudentRemovalError;
      const status=known?error.status:503,code=known?error.code:"STUDENT_REMOVAL_STATUS_UNAVAILABLE",outcome=known?error.outcome:"UNCONFIRMED";
      console.error("brightpath_student_removal_status_error",{operation,operation_id:studentOperationId,http_status:status,code,outcome,total_ms:Math.round(performance.now()-startedAt)});
      return Response.json({error:known?error.message:"Removal status is temporarily unavailable. Automatic verification continues.",operationId:studentOperationId,code,outcome,splitSafe:known?error.splitSafe:false},{status});
    }
    if (["preview_permanent_delete_teacher", "permanent_delete_teacher"].includes(operation) && error instanceof TeacherRemovalError) return Response.json({ error: error.message, code: error.code, preview: error.preview }, { status: error.status });
    if (["add_teacher", "restore_teacher", "resend_activation_email"].includes(operation) && error instanceof TeacherEmailError) return Response.json({ error: error.message, code: error.code, emailAccepted: false }, { status: error.status, headers: error.status === 429 ? { "Retry-After": "30" } : {} });
    const message = error instanceof Error ? error.message : "Unable to complete the action.";
    const safeMessage = /constraint|bind message|prepared statement|postgres|foreign key|syntax error/i.test(message)
      ? operation === "remove_class"
        ? "The local Archive could not be confirmed. Check the Class state before retrying; Zoom was not changed."
        : operation === "restore_class"
          ? "The local Restore could not be confirmed. Check the Class state before retrying; Zoom was not changed."
          : "Unable to save this change. Please check the details and try again."
      : message;
    return Response.json(
      {
        error: message.includes("UNIQUE") ? "That record already exists." : safeMessage,
      },
      { status: 400 },
    );
  } finally {
    const measured = new Set(["add_student", "edit_student", "archive_student", "bulk_students", "student_bulk_status", "bulk_permanent_remove_students", "student_removal_status", "enrol_student", "remove_enrolment", "add_class", "edit_class", "add_extra_lesson", "start_session", "session_roster", "qr_checkin", "set_attendance", "save_lesson_note", "close_session", "edit_closed_attendance"]);
    if (measured.has(operation)) console.info("brightpath_operation_timing", { operation, auth_ms: Math.round(authMs), total_ms: Math.round(performance.now() - startedAt) });
  }
}
