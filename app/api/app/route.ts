import { getDb, normalizeStudentName, randomToken, requireUser, sha256 } from "@/lib/server-auth";
import { addIsoDays as addDays, malaysiaLessonTiming, malaysiaLessonWindow } from "@/lib/lesson-time";
import { env, waitUntil } from "cloudflare:workers";
import { sendTeacherActivationEmail, stagingEmailConfiguration } from "@/lib/email-notifications";
import { deleteFutureRegularGoogleEvent, deleteOwnedFutureGoogleEvent, deleteOwnedGoogleEventMapping, syncLessonToGoogle, type SyncResult } from "@/lib/google-calendar-sync";
import { normalizePlatform } from "@/lib/platform.mjs";
import { deterministicRegularLessonId } from "@/lib/regular-lesson-dates.mjs";
import { materializeFutureRegularLessons, syncRegularLessons } from "@/lib/regular-lesson-materialization";
import { createClassRecoverySnapshot, createStudentRecoverySnapshot, markDeleteFailed } from "@/lib/recovery";
import { inspectZoomClassMeeting, reconcileZoomClassSlots, removeZoomClassMeeting, removeZoomClassOccurrence, restoreZoomClassOccurrence, safeReconcileZoomClassMeeting, verifyZoomClassRestore } from "@/lib/zoom-class-sync";
import { lessonCalendarSyncRequested } from "@/lib/lesson-calendar-preference.mjs";
import { removeFutureZoomClassBookings } from "@/lib/zoom-booking-archive";
import { removeZoomBookingMeeting } from "@/lib/zoom-one-off-booking";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";
import { attendanceSessionForOccurrence } from "@/lib/attendance-occurrence.mjs";
import { ZOOM_PROVIDER_ACCOUNTS } from "@/lib/zoom-provider-accounts.mjs";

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

type WeeklySlotInput = { id: string; weekday: number; startDate: string; startTime: string; endTime: string; platformType: string; platformOtherName: string | null; providerAccountKey: string | null; status: "ACTIVE" | "DISABLED"; teacherIds: string[]; assignmentMode: "FIXED" | "TEAM"; legacyMappingSource?: boolean };

function stringIds(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : [];
}

function weeklySlotInputs(value: unknown): WeeklySlotInput[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length === 0) throw new Error("At least one Weekly Slot is required when using the V2 schedule.");
  const seen = new Set<string>();
  const signatures = new Set<string>();
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object") throw new Error(`Weekly Slot ${index + 1} is invalid.`);
    const source = raw as Record<string, unknown>;
    const slotId = text(source.id) || id();
    if (seen.has(slotId)) throw new Error("Weekly Slot IDs must be unique.");
    seen.add(slotId);
    const startDate = required(source.startDate, `Weekly Schedule ${index + 1} Start Date`);
    const weekday = deriveClassWeekday(startDate);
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
    if (signatures.has(signature)) throw new Error("Duplicate identical Weekly Slots are not allowed.");
    signatures.add(signature);
    return { id: slotId, weekday, startDate, startTime, endTime, platformType: platform.platformType, platformOtherName: platform.platformOtherName, providerAccountKey, status: source.status === "DISABLED" ? "DISABLED" : "ACTIVE", teacherIds, assignmentMode, legacyMappingSource: source.legacyMappingSource === true };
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
    statements.push(db.prepare(`INSERT INTO class_weekly_slots (id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type,platform_other_name,status)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET weekday=excluded.weekday,start_date=excluded.start_date,start_time=excluded.start_time,end_time=excluded.end_time,assignment_mode=excluded.assignment_mode,
      platform_type=excluded.platform_type,platform_other_name=excluded.platform_other_name,status=excluded.status,updated_at=CURRENT_TIMESTAMP
      WHERE class_weekly_slots.class_id=excluded.class_id`).bind(slot.id,classId,slot.weekday,slot.startDate,slot.startTime,slot.endTime,slot.assignmentMode,slot.platformType,slot.platformOtherName,slot.status));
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

function calendarSyncFeedback(result: Awaited<ReturnType<typeof syncLessonToGoogle>>) {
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
  const ids = [...new Set(lessonIds)];
  if (!ids.length) return { calendarSync: "SKIPPED", calendarNotConnected: false };
  const rows = await getDb().prepare(`SELECT li.id,
      EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=COALESCE(li.substitute_teacher_id,li.teacher_id) AND tc.provider='GOOGLE') AS connected
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    WHERE li.id IN (${ids.map(() => "?").join(",")}) AND c.status='ACTIVE' AND li.status='ACTIVE'
      AND li.calendar_sync_enabled=1 AND (li.type!='REGULAR' OR c.calendar_sync_enabled=1)
      AND COALESCE(li.substitute_teacher_id,li.teacher_id) IS NOT NULL`).bind(...ids).all<Record<string, unknown>>();
  const connected = rows.results.filter((row) => Boolean(row.connected)).length;
  const missing = rows.results.length - connected;
  return { calendarSync: connected ? "PENDING" : missing ? "NOT_CONNECTED" : "SKIPPED", calendarNotConnected: missing > 0 };
}

export function deriveClassWeekday(startDate: string) {
  return weekdayFromCalendarDate(startDate);
}

async function ensureClassAccess(user: Awaited<ReturnType<typeof requireUser>>, classId: string) {
  const row = await getDb().prepare(`SELECT * FROM classes c WHERE c.id = ? AND c.status = 'ACTIVE'
    AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN class_slot_teachers st ON st.slot_id=ws.id WHERE ws.class_id=c.id AND st.teacher_id=?)) LIMIT 1`)
    .bind(classId, user.role, user.teacherId, user.teacherId, user.teacherId).first<Record<string, unknown>>();
  if (!row) throw new Response(JSON.stringify({ error: "Class not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  return row;
}

async function ensureLessonAttendanceAccess(user: Awaited<ReturnType<typeof requireUser>>, lessonInstanceId: string) {
  const row = await getDb().prepare(`SELECT li.*, c.teacher_id AS class_teacher_id, c.name AS class_name, c.subject AS class_subject
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    WHERE li.id=? AND c.status='ACTIVE' LIMIT 1`).bind(lessonInstanceId).first<Record<string, unknown>>();
  if (!row || (user.role === "TEACHER" && row.teacher_id !== user.teacherId && row.substitute_teacher_id !== user.teacherId)) {
    throw new Response(JSON.stringify({ error: "Lesson not found or access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  return row;
}

// Permission for an unclaimed TEAM occurrence never grants Class or roster access.
async function canManageUnclaimedTeamOccurrence(user: Awaited<ReturnType<typeof requireUser>>, occurrence: Record<string, unknown>) {
  if (occurrence.type !== "REGULAR" || occurrence.status !== "ACTIVE" || occurrence.teacher_id || occurrence.substitute_teacher_id) return false;
  const slot = await getDb().prepare(`SELECT ws.id,ws.weekday,ws.start_date FROM class_weekly_slots ws
    JOIN classes c ON c.id=ws.class_id AND c.status='ACTIVE'
    WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.assignment_mode='TEAM'
      AND (?='MAIN_ADMIN' OR EXISTS (SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
        WHERE ct.class_id=c.id AND ct.teacher_id=? AND t.status='ACTIVE')) LIMIT 1`)
    .bind(occurrence.class_slot_id, occurrence.class_id, user.role, user.teacherId).first<Record<string, unknown>>();
  const date = String(occurrence.lesson_date);
  return Boolean(slot && date >= String(slot.start_date) && new Date(`${date}T00:00:00Z`).getUTCDay() === Number(slot.weekday));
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
  st.id AS student_id, st.english_full_name,
  ar.status AS attendance_status, ar.method, ar.check_in_time,
  EXISTS(SELECT 1 FROM audit_logs correction WHERE correction.entity_id=ar.id
    AND correction.entity_type='ATTENDANCE_RECORD' AND correction.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected
  FROM attendance_sessions s
  JOIN classes c ON c.id=s.class_id AND c.status='ACTIVE'
  LEFT JOIN enrolments e ON e.class_id=s.class_id AND e.status='ACTIVE'
  LEFT JOIN students st ON st.id=e.student_id AND st.status='ACTIVE'
  LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id AND ar.student_id=st.id
  WHERE s.id=? AND s.status='OPEN'
  AND (?='MAIN_ADMIN' OR c.teacher_id=? OR s.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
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
      AND (?='MAIN_ADMIN' OR c.teacher_id=? OR ats.teacher_id=?
        OR (ats.status='CLOSED' AND EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)))`)
    .bind(id(), user.id, JSON.stringify({ sessionId, studentId, status }), sessionId, studentId, status, user.role, user.teacherId, user.teacherId, user.teacherId);
}

function closedAttendanceProjection(db: ReturnType<typeof getDb>, sessionId: string) {
  return [
    db.prepare(`SELECT s.id, s.class_id, s.lesson_instance_id, s.teacher_id, s.status, s.lesson_note, s.closed_at,
      li.class_slot_id, li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name, t.english_name AS teacher_name,
      SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present_count,
      SUM(CASE WHEN ar.status='ABSENT' THEN 1 ELSE 0 END) AS absent_count,
      SUM(CASE WHEN ar.status='LEAVE' THEN 1 ELSE 0 END) AS leave_count,
      SUM(CASE WHEN ar.status='LATE' THEN 1 ELSE 0 END) AS late_count,
      COUNT(ar.id) AS total_count
      FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id
      JOIN classes c ON c.id=s.class_id LEFT JOIN teachers t ON t.id=s.teacher_id
      LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id
      WHERE s.id=? GROUP BY s.id,li.id,c.id,t.id`).bind(sessionId),
    db.prepare(`SELECT ar.id,ar.attendance_session_id AS session_id,ar.student_id,ar.student_name_snapshot AS student_name,
      ar.status,ar.method,ar.check_in_time,ar.updated_at,s.class_id,s.teacher_id,s.lesson_note,
      li.lesson_date,li.start_time,li.end_time,li.type,li.status AS lesson_status,c.name AS class_name,t.english_name AS teacher_name,
      EXISTS(SELECT 1 FROM audit_logs correction WHERE correction.entity_id=ar.id
        AND correction.entity_type='ATTENDANCE_RECORD' AND correction.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected
      FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id
      JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
      LEFT JOIN teachers t ON t.id=s.teacher_id
      WHERE ar.attendance_session_id=? ORDER BY ar.student_name_snapshot`).bind(sessionId),
  ];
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
      if (date < String(rule.start_date ?? classRow.start_date) || weekday !== Number(rule.weekday) || regularKeys.has(recurrenceKey)) continue;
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
    .filter((row) => String(row.lesson_date) >= rangeStart && String(row.lesson_date) <= rangeEnd)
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
      OR EXISTS (SELECT 1 FROM class_weekly_slots ws_access JOIN class_slot_teachers st_access ON st_access.slot_id=ws_access.id WHERE ws_access.class_id=c.id AND st_access.teacher_id=?))` : "";
    const lessonTeacherFilter = user.role === "TEACHER" ? ` AND (c.teacher_id=? OR li.substitute_teacher_id=?
      OR EXISTS (SELECT 1 FROM class_teachers ct_access WHERE ct_access.class_id=c.id AND ct_access.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_slot_teachers st_access WHERE st_access.slot_id=li.class_slot_id AND st_access.teacher_id=?))` : "";
    const sessionTeacherFilter = user.role === "TEACHER" ? ` AND (c.teacher_id=? OR s.teacher_id=?
      OR EXISTS (SELECT 1 FROM class_teachers ct_access WHERE ct_access.class_id=c.id AND ct_access.teacher_id=?)
      OR EXISTS (SELECT 1 FROM class_weekly_slots ws_access JOIN class_slot_teachers st_access ON st_access.slot_id=ws_access.id WHERE ws_access.class_id=c.id AND st_access.teacher_id=?))` : "";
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
        .prepare(user.role === "MAIN_ADMIN" ? "SELECT SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id WHERE s.status='CLOSED'" : "SELECT SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id WHERE s.status='CLOSED' AND s.teacher_id=?")
        .bind(...(user.role === "TEACHER" ? [user.teacherId] : []))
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
        ORDER BY CASE WHEN t.status='DISABLED' THEN 1 ELSE 0 END, t.created_at DESC`).all() : db.prepare(`SELECT id,english_name,chinese_name,email,phone,status,created_at,zoom_scheduling_enabled
          FROM teachers WHERE status='ACTIVE' ORDER BY english_name`).all(),
      user.role === "MAIN_ADMIN"
        ? db.prepare(`SELECT s.*, GROUP_CONCAT(c.name, ', ') AS classes,
          (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=s.id AND ae.status='ACTIVE') AS active_enrolment_count,
          (SELECT COUNT(*) FROM enrolments he WHERE he.student_id=s.id) AS total_enrolment_count,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.student_id=s.id) AS attendance_record_count
          FROM students s
          LEFT JOIN enrolments e ON e.student_id=s.id AND e.status='ACTIVE'
          LEFT JOIN classes c ON c.id=e.class_id AND c.status='ACTIVE'
          GROUP BY s.id ORDER BY s.created_at DESC`).all()
        : db.prepare(
          `SELECT s.*, GROUP_CONCAT(DISTINCT c.name) AS classes,
          (SELECT COUNT(*) FROM enrolments ae WHERE ae.student_id=s.id AND ae.status='ACTIVE') AS active_enrolment_count,
          (SELECT COUNT(*) FROM enrolments he WHERE he.student_id=s.id) AS total_enrolment_count,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.student_id=s.id) AS attendance_record_count
          FROM students s
          LEFT JOIN enrolments e ON e.student_id=s.id AND e.status='ACTIVE'
          LEFT JOIN classes c ON c.id=e.class_id AND c.status='ACTIVE'
          WHERE s.status='ACTIVE'
          GROUP BY s.id ORDER BY s.created_at DESC`,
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
          `SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status, s.opened_at, s.expires_at, s.qr_access_code,
        li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name, c.subject, t.english_name AS teacher_name,
        s.status AS display_status,
        CASE WHEN s.expires_at > CURRENT_TIMESTAMP THEN 1 ELSE 0 END AS qr_available,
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
          `SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status, s.closed_at, s.lesson_note, li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name, t.english_name AS teacher_name,
        SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present_count,
        SUM(CASE WHEN ar.status='ABSENT' THEN 1 ELSE 0 END) AS absent_count,
        SUM(CASE WHEN ar.status='LEAVE' THEN 1 ELSE 0 END) AS leave_count,
        SUM(CASE WHEN ar.status='LATE' THEN 1 ELSE 0 END) AS late_count,
        COUNT(ar.id) AS total_count
        FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
        LEFT JOIN teachers t ON t.id=s.teacher_id LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id
        WHERE s.status='CLOSED'${sessionTeacherFilter}
        GROUP BY s.id, li.type, li.lesson_date, li.start_time, li.end_time, c.name, t.english_name
        ORDER BY s.closed_at DESC`,
        )
        .bind(...sessionAccessBind)
        .all(),
      db
        .prepare(
          `SELECT ar.id, ar.attendance_session_id AS session_id, ar.student_id, ar.student_name_snapshot AS student_name,
        ar.status, ar.method, ar.check_in_time, ar.updated_at, s.class_id, s.teacher_id, s.lesson_note,
        EXISTS(SELECT 1 FROM audit_logs correction WHERE correction.entity_id=ar.id
          AND correction.entity_type='ATTENDANCE_RECORD' AND correction.action='ATTENDANCE_MANUAL_CORRECTION') AS manually_corrected,
        li.lesson_date, li.start_time, li.end_time, li.type, li.status AS lesson_status, c.name AS class_name, t.english_name AS teacher_name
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
        c.name AS class_name, c.subject, COALESCE(ws.platform_type,c.platform_type) AS platform_type, COALESCE(ws.platform_other_name,c.platform_other_name) AS platform_other_name, t.english_name AS teacher_name, st.english_name AS substitute_teacher_name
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
    const syncActiveRosterCount = (rows: Record<string, unknown>[]) => rows.map((row) => {
      const count = activeRosterByClass.get(String(row.id))?.size ?? 0;
      return { ...row, student_count: count, active_enrolment_count: count };
    });
    const now = Date.now();
    const sessionRows = (sessions.results as Record<string, unknown>[]).map((row) => ({
      ...row,
      qr_available: malaysiaLessonTiming(String(row.lesson_date), String(row.start_time), String(row.end_time), now).active ? 1 : 0,
    }));
    const [accessibleSlots, accessibleClassTeachers, accessibleSlotTeachers, accessibleSlotProviderMappings, accessibleLegacyZoomMappings, teacherZoomAccess, substituteDuties] = await Promise.all([
      db.prepare(`SELECT s.*,
      CASE WHEN s.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT st.teacher_id FROM class_slot_teachers st WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1),CASE WHEN s.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id,
      CASE WHEN s.assignment_mode='TEAM' THEN 'Teaching Team' ELSE COALESCE((SELECT t.english_name FROM class_slot_teachers st JOIN teachers t ON t.id=st.teacher_id WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1),CASE WHEN s.assignment_mode='LEGACY' THEN ct.english_name END) END AS teacher_name
      FROM class_weekly_slots s JOIN classes c ON c.id=s.class_id LEFT JOIN teachers ct ON ct.id=c.teacher_id
      WHERE c.status='ACTIVE' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?) OR EXISTS (SELECT 1 FROM class_slot_teachers x WHERE x.slot_id=s.id AND x.teacher_id=?))
      ORDER BY s.class_id,s.created_at,s.id`).bind(user.role,user.teacherId,user.teacherId,user.teacherId).all<Record<string, unknown>>(),
      db.prepare(`SELECT ct.class_id,ct.teacher_id,t.english_name AS teacher_name
      FROM class_teachers ct JOIN classes c ON c.id=ct.class_id JOIN teachers t ON t.id=ct.teacher_id
      WHERE (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?))
      ORDER BY ct.class_id,ct.created_at,ct.teacher_id`).bind(user.role,user.teacherId,user.teacherId).all<Record<string, unknown>>(),
      db.prepare(`SELECT st.slot_id,st.teacher_id,t.english_name AS teacher_name
      FROM class_slot_teachers st JOIN class_weekly_slots s ON s.id=st.slot_id JOIN classes c ON c.id=s.class_id JOIN teachers t ON t.id=st.teacher_id
      WHERE (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers x WHERE x.class_id=c.id AND x.teacher_id=?))
      ORDER BY st.slot_id,st.created_at,st.teacher_id`).bind(user.role,user.teacherId,user.teacherId).all<Record<string, unknown>>(),
      db.prepare(`SELECT s.id AS slot_id,'ZOOM' AS provider,
        COALESCE(pm.provider_account_key,zcm.provider_account_key) AS provider_account_key,
        COALESCE(pm.external_resource_id,zcm.zoom_meeting_id) AS external_resource_id,
        COALESCE(pm.status,'ACTIVE') AS status
      FROM class_weekly_slots s JOIN classes c ON c.id=s.class_id
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=s.id AND pm.provider='ZOOM'
      LEFT JOIN zoom_class_mappings zcm ON zcm.class_id=s.class_id AND zcm.class_slot_id=s.id AND zcm.disposition='LINKED'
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
      db.prepare(`SELECT li.id,li.id AS occurrence_id,li.class_id,li.class_slot_id,li.teacher_id,li.substitute_teacher_id,li.type,li.status,
        li.lesson_date,li.start_time,li.end_time,li.reason,li.substitute_reason,li.original_occurrence_date,li.replaces_lesson_id,
        c.name AS class_name,c.subject,COALESCE(ws.platform_type,c.platform_type) AS platform_type,
        original_teacher.english_name AS original_teacher_name,substitute.english_name AS substitute_teacher_name,
        ats.id AS session_id,ats.status AS attendance_status,ats.lesson_note,ats.closed_at
        FROM lesson_instances li JOIN classes c ON c.id=li.class_id
        JOIN teachers substitute ON substitute.id=li.substitute_teacher_id
        LEFT JOIN teachers original_teacher ON original_teacher.id=li.teacher_id
        LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id
        LEFT JOIN attendance_sessions ats ON ats.lesson_instance_id=li.id
        WHERE c.status='ACTIVE' AND li.substitute_teacher_id IS NOT NULL
          AND (?='MAIN_ADMIN' OR li.substitute_teacher_id=?)
        ORDER BY CASE WHEN li.status='ACTIVE' THEN 0 ELSE 1 END,li.lesson_date DESC,li.start_time`).bind(user.role,user.teacherId).all<Record<string,unknown>>(),
    ]);
    const relationshipQueriesCompletedAt = performance.now();
    const effectiveOccurrences = buildEffectiveOccurrences(classes.results as Record<string, unknown>[], upcomingInstances.results as Record<string, unknown>[], accessibleSlots.results, today, selectedWeekStart, selectedWeekEnd);
    const upcoming = effectiveOccurrences.filter((row) => String(row.lesson_date) >= today);
    const attendanceLessons = buildAttendanceLessons(effectiveOccurrences, today, now, sessionRows, history.results as Record<string, unknown>[], selectedWeekStart, selectedWeekEnd);
    const zoomAccess = user.role === "MAIN_ADMIN" ? true : Boolean(user.teacherId && Number(teacherZoomAccess?.zoom_scheduling_enabled) === 1);
    return Response.json(
      {
        user: { ...user, zoomSchedulingEnabled: zoomAccess },
        summary: {
          students: Number(studentCount?.count ?? 0),
          teachers: user.role === "MAIN_ADMIN" ? Number(teacherCount?.count ?? 0) : undefined,
          classes: Number(classCount?.count ?? 0),
          attendanceRate: Number(attendance?.total ?? 0) ? Math.round((Number(attendance?.present ?? 0) / Number(attendance?.total)) * 100) : null,
        },
        teachers: teachers.results,
        students: students.results,
        classes: syncActiveRosterCount(classes.results as Record<string, unknown>[]),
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
  let authMs = 0;
  try {
    const authStartedAt = performance.now();
    const user = await requireUser(request);
    authMs = performance.now() - authStartedAt;
    const body = (await request.json()) as Payload;
    operation = String(body.action ?? "unknown");
    const db = getDb();
    switch (body.action) {
      case "add_student": {
        const studentId = id();
        const name = required(body.englishFullName, "English Full Name");
        const phone = text(body.phone);
        const guardianContact = text(body.guardianContact);
        const classId = text(body.classId);
        if (user.role === "TEACHER" && classId) await ensureClassAccess(user, classId);
        const statements = [db.prepare("INSERT INTO students (id, english_full_name, normalized_english_name, preferred_name, phone, guardian_name, guardian_contact, school, level, notes, created_by_account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(studentId, name, normalizeStudentName(name), text(body.preferredName) || null, phone || null, text(body.guardianName) || null, guardianContact || null, text(body.school) || null, text(body.level) || null, text(body.notes) || null, user.id)];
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
      case "bulk_students": {
        const studentIds = Array.isArray(body.studentIds) ? [...new Set(body.studentIds.map(String).filter(Boolean))] : [];
        if (!studentIds.length) return Response.json({ error: "Select at least one Student." }, { status: 400 });
        if (studentIds.length > 200) return Response.json({ error: "Select no more than 200 Students at once." }, { status: 400 });
        const mode = String(body.mode);
        const classId = text(body.classId);
        if (!["enrol", "remove", "archive"].includes(mode)) return Response.json({ error: "Invalid bulk Student action." }, { status: 400 });
        if (mode !== "archive") {
          if (!classId) return Response.json({ error: "Select a Class." }, { status: 400 });
          await ensureClassAccess(user, classId);
        }
        const placeholders = studentIds.map(() => "?").join(",");
        const allowed = await db.prepare(`SELECT id FROM students WHERE id IN (${placeholders}) AND status='ACTIVE'`).bind(...studentIds).all<Record<string, unknown>>();
        const allowedIds = allowed.results.map((row) => String(row.id));
        if (!allowedIds.length) return Response.json({ error: "No eligible active Students were selected." }, { status: 409 });
        if (mode === "archive") {
          await db.batch([
            db.prepare(`UPDATE students SET status='ARCHIVED', updated_at=CURRENT_TIMESTAMP WHERE id IN (${allowedIds.map(() => "?").join(",")})`).bind(...allowedIds),
            db.prepare(`UPDATE enrolments SET status='INACTIVE', ended_at=COALESCE(ended_at,CURRENT_TIMESTAMP) WHERE student_id IN (${allowedIds.map(() => "?").join(",")}) AND status='ACTIVE'`).bind(...allowedIds),
            db.prepare(`DELETE FROM attendance_records WHERE student_id IN (${allowedIds.map(() => "?").join(",")}) AND status='PENDING' AND method IS NULL AND check_in_time IS NULL AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN')`).bind(...allowedIds),
          ]);
          return Response.json({ ok: true, mode, studentIds: allowedIds, status: "ARCHIVED" });
        }
        const statements = allowedIds.map((studentId) => mode === "enrol"
          ? db.prepare("INSERT INTO enrolments (id,class_id,student_id,status) VALUES (?,?,?,'ACTIVE') ON CONFLICT(class_id,student_id) DO UPDATE SET status='ACTIVE',ended_at=NULL").bind(id(), classId, studentId)
          : db.prepare("UPDATE enrolments SET status='INACTIVE',ended_at=CURRENT_TIMESTAMP WHERE class_id=? AND student_id=? AND status='ACTIVE'").bind(classId, studentId));
        statements.push(db.prepare(`SELECT e.class_id,e.student_id,e.status AS enrolment_status,e.enrolled_at,e.ended_at,st.status AS student_status,st.english_full_name,st.preferred_name,st.level FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' ORDER BY st.english_full_name`).bind(classId));
        const results = await db.batch(statements);
        const roster = results.at(-1)?.results ?? [];
        return Response.json({ ok: true, mode, classId, studentIds: allowedIds, roster, rosterCount: roster.length });
      }
      case "bulk_permanent_remove_students": {
        if (user.role !== "MAIN_ADMIN" && user.role !== "TEACHER") {
          return Response.json({ error: "You are not allowed to permanently remove Students." }, { status: 403 });
        }
        const studentIds = Array.isArray(body.studentIds) ? [...new Set(body.studentIds.map(String).filter(Boolean))] : [];
        if (!studentIds.length) return Response.json({ error: "Select at least one Student." }, { status: 400 });
        if (studentIds.length > 200) return Response.json({ error: "Select no more than 200 Students at once." }, { status: 400 });

        const placeholders = studentIds.map(() => "?").join(",");
        // Access is deliberately role-based rather than creator- or Class-based: both
        // Main Admins and Teachers may permanently remove any selected Student.
        const existing = await db.prepare(`SELECT id FROM students WHERE id IN (${placeholders})`).bind(...studentIds).all<Record<string, unknown>>();
        if (existing.results.length !== studentIds.length) {
          return Response.json({ error: "One or more selected Students no longer exist. Nothing was removed." }, { status: 409 });
        }
        const recoveryIds: string[] = [];
        try {
          for (const studentId of studentIds) recoveryIds.push((await createStudentRecoverySnapshot(studentId, { id: user.id, role: user.role })).snapshotId);
        } catch {
          return Response.json({ error: "Recovery snapshot creation failed. No Students were removed." }, { status: 503 });
        }
        const affectedClasses = await db.prepare(`SELECT DISTINCT class_id FROM enrolments WHERE student_id IN (${placeholders})`).bind(...studentIds).all<Record<string, unknown>>();
        const statements = [
          db.prepare(`DELETE FROM attendance_records WHERE student_id IN (${placeholders})`).bind(...studentIds),
          db.prepare(`DELETE FROM enrolments WHERE student_id IN (${placeholders})`).bind(...studentIds),
          db.prepare(`DELETE FROM students WHERE id IN (${placeholders})`).bind(...studentIds),
        ];
        // D1 batch and the PostgreSQL adapter execute this dependency cleanup as one
        // transaction, so a failure rolls back every selected Student and reference.
        try { await db.batch(statements); }
        catch (error) { await Promise.all(recoveryIds.map(markDeleteFailed)); throw error; }
        return Response.json({
          ok: true,
          studentsPermanentlyRemoved: true,
          studentIds,
          affectedClassIds: affectedClasses.results.map((row) => String(row.class_id)),
        });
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
        const guardianContact = text(body.guardianContact);
        const nextStatus = body.status === "ARCHIVED" ? "ARCHIVED" : body.status === "ACTIVE" ? "ACTIVE" : String(current.status);
        const statements = [db
          .prepare(`UPDATE students SET english_full_name=?, normalized_english_name=?, preferred_name=?, phone=?, guardian_name=?, guardian_contact=?, school=?, level=?, notes=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
          .bind(name, normalizeStudentName(name), text(body.preferredName) || null, phone || null, text(body.guardianName) || null, guardianContact || null, text(body.school) || null, text(body.level) || null, text(body.notes) || null, nextStatus, studentId)];
        if (nextStatus === "ARCHIVED" && current.status !== "ARCHIVED") {
          statements.push(db.prepare("UPDATE enrolments SET status='INACTIVE', ended_at=COALESCE(ended_at, CURRENT_TIMESTAMP) WHERE student_id=? AND status='ACTIVE'").bind(studentId));
          statements.push(db.prepare("DELETE FROM attendance_records WHERE student_id=? AND status='PENDING' AND method IS NULL AND check_in_time IS NULL AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN')").bind(studentId));
        }
        await db.batch(statements);
        return Response.json({ ok: true, id: studentId });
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
        const token = randomToken();
        const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await db.batch([db.prepare("INSERT INTO teachers (id, english_name, chinese_name, email, phone, status) VALUES (?, ?, ?, ?, ?, 'PENDING_ACTIVATION')").bind(teacherId, required(body.englishName, "English Name"), text(body.chineseName) || null, email, text(body.phone) || null), db.prepare("INSERT INTO activation_tokens (id, teacher_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(id(), teacherId, await sha256(token), expires)]);
        const configuration = stagingEmailConfiguration(env as unknown as Record<string, unknown>);
        const activationUrl = new URL(`/activate?token=${encodeURIComponent(token)}`, configuration.baseUrl).toString();
        let activationEmailSent = true;
        try {
          await sendTeacherActivationEmail(configuration, { name: required(body.englishName, "English Name"), email }, activationUrl);
        } catch {
          // Creation is durable; Admin can safely use Copy Link or Resend Email without creating a duplicate identity.
          activationEmailSent = false;
        }
        return Response.json({ ok: true, activationUrl, activationEmailSent }, { status: 201 });
      }
      case "copy_activation_link": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        const teacher = await db.prepare("SELECT id, status FROM teachers WHERE id=? LIMIT 1").bind(teacherId).first<Record<string, unknown>>();
        if (!teacher) return Response.json({ error: "Teacher not found." }, { status: 404 });
        if (teacher.status !== "PENDING_ACTIVATION" && teacher.status !== "PENDING") return Response.json({ error: "Activation links are available only for Teachers pending activation." }, { status: 409 });
        const token = randomToken();
        const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await db.batch([
          db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND used_at IS NULL").bind(teacherId),
          db.prepare("INSERT INTO activation_tokens (id, teacher_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(id(), teacherId, await sha256(token), expires),
        ]);
        const url = new URL(request.url);
        return Response.json({ ok: true, activationUrl: `${url.origin}/activate?token=${token}`, activationRecovered: true });
      }
      case "resend_activation_email": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        const teacher = await db.prepare("SELECT id, english_name, email, status FROM teachers WHERE id=? LIMIT 1").bind(teacherId).first<Record<string, unknown>>();
        if (!teacher) return Response.json({ error: "Teacher not found." }, { status: 404 });
        if (teacher.status !== "PENDING_ACTIVATION" && teacher.status !== "PENDING") return Response.json({ error: "Active Teachers cannot receive activation emails." }, { status: 409 });
        const token = randomToken();
        const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await db.batch([
          db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND used_at IS NULL").bind(teacherId),
          db.prepare("INSERT INTO activation_tokens (id, teacher_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(id(), teacherId, await sha256(token), expires),
        ]);
        const configuration = stagingEmailConfiguration(env as unknown as Record<string, unknown>);
        const activationUrl = new URL(`/activate?token=${encodeURIComponent(token)}`, configuration.baseUrl).toString();
        await sendTeacherActivationEmail(configuration, { name: String(teacher.english_name), email: String(teacher.email) }, activationUrl);
        return Response.json({ ok: true, activationEmailSent: true });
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
        const teacher = await db.prepare("SELECT id FROM teachers WHERE id=? AND status='DISABLED' LIMIT 1").bind(teacherId).first();
        if (!teacher) return Response.json({ error: "Inactive teacher not found." }, { status: 404 });
        const token = randomToken();
        const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await db.batch([db.prepare("UPDATE teachers SET status='PENDING_ACTIVATION', updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(teacherId), db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND used_at IS NULL").bind(teacherId), db.prepare("INSERT INTO activation_tokens (id, teacher_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(id(), teacherId, await sha256(token), expires)]);
        const url = new URL(request.url);
        return Response.json({
          ok: true,
          activationUrl: `${url.origin}/activate?token=${token}`,
          restored: true,
        });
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
        await db.batch([db.prepare("DELETE FROM auth_sessions WHERE account_id IN (SELECT id FROM accounts WHERE teacher_id=?)").bind(teacherId), db.prepare("UPDATE accounts SET status='DISABLED', session_version=session_version+1, updated_at=CURRENT_TIMESTAMP WHERE teacher_id=?").bind(teacherId), db.prepare("UPDATE teachers SET status='DISABLED', updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(teacherId), db.prepare("UPDATE classes SET previous_teacher_id=teacher_id, teacher_id=NULL, updated_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND status='ACTIVE'").bind(teacherId)]);
        return Response.json({ ok: true, teacherRemoved: true });
      }
      case "permanent_delete_teacher": {
        if (user.role !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Admin access required." }), { status: 403 });
        const teacherId = required(body.teacherId, "Teacher");
        const teacher = await db.prepare("SELECT id, english_name, status FROM teachers WHERE id=? LIMIT 1").bind(teacherId).first<Record<string, unknown>>();
        if (!teacher) return Response.json({ error: "Teacher not found." }, { status: 404 });
        if (teacher.status !== "DISABLED") return Response.json({ error: "Cannot permanently delete this Teacher.\nReason: This Teacher is still active.\nRemove this Teacher first." }, { status: 409 });
        const dependencies = await db.prepare(`SELECT
          (SELECT COUNT(*) FROM classes WHERE teacher_id=? OR previous_teacher_id=?) AS classes,
          (SELECT COUNT(*) FROM attendance_sessions WHERE teacher_id=?) AS sessions,
          (SELECT COUNT(*) FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id WHERE s.teacher_id=?) AS records,
          (SELECT COUNT(*) FROM lesson_instances WHERE teacher_id=?) AS lessons`)
          .bind(teacherId, teacherId, teacherId, teacherId, teacherId)
          .first<Record<string, unknown>>();
        const classCount = Number(dependencies?.classes ?? 0);
        const sessionCount = Number(dependencies?.sessions ?? 0);
        const recordCount = Number(dependencies?.records ?? 0);
        const lessonCount = Number(dependencies?.lessons ?? 0);
        if (classCount || sessionCount || recordCount || lessonCount) {
          return Response.json({
            error: "Cannot permanently delete this Teacher.\nReason: This Teacher has related Classes or Attendance History.\nKeep the Teacher removed instead.",
            dependencies: { classes: classCount, sessions: sessionCount, records: recordCount, lessons: lessonCount },
          }, { status: 409 });
        }

        await db.batch([
          db.prepare("DELETE FROM auth_sessions WHERE account_id IN (SELECT id FROM accounts WHERE teacher_id=?)").bind(teacherId),
          db.prepare("DELETE FROM audit_logs WHERE account_id IN (SELECT id FROM accounts WHERE teacher_id=?)").bind(teacherId),
          db.prepare("UPDATE students SET created_by_account_id=NULL WHERE created_by_account_id IN (SELECT id FROM accounts WHERE teacher_id=?)").bind(teacherId),
          db.prepare("DELETE FROM accounts WHERE teacher_id=?").bind(teacherId),
          db.prepare("DELETE FROM activation_tokens WHERE teacher_id=?").bind(teacherId),
          db.prepare("DELETE FROM teachers WHERE id=?").bind(teacherId),
        ]);
        return Response.json({ ok: true, teacherPermanentlyDeleted: true });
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
        const importedSlot = importSource ? slots?.find((slot) => slot.status === "ACTIVE" && slot.platformType === "ZOOM" && slot.providerAccountKey === importedProviderAccountKey) : null;
        if (importSource && (!importedSlot || !ZOOM_PROVIDER_ACCOUNTS.some((account) => account.key === importedProviderAccountKey) || !/^\d+$/.test(importedMeetingId))) {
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
            return Response.json({ ok: true, id: classId, class: { ...existing, zoom_meeting_id: importedMeetingId }, retried: true, zoomSync: "MATCHED" });
          }
          const slotSync = await reconcileZoomClassSlots(classId, user.id);
          const zoomSync = slotSync.status !== "SKIPPED" ? slotSync : await safeReconcileZoomClassMeeting(classId, user.id, text(body.zoomHostId));
          return Response.json({ ok: true, id: classId, class: { ...existing, zoom_meeting_id: zoomSync.meetingId ?? null }, retried: true, zoomSync: zoomSync.status });
        }
        for (const slot of slots ?? []) {
          const collision = await db.prepare("SELECT class_id FROM class_weekly_slots WHERE id=? LIMIT 1").bind(slot.id).first<Record<string, unknown>>();
          if (collision) throw new Error("A Weekly Slot ID is already in use.");
        }
        if (importingExistingZoomMeeting && importedSlot) {
          const used = await db.prepare("SELECT class_id FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? LIMIT 1").bind(importedProviderAccountKey, importedMeetingId).first<Record<string, unknown>>();
          if (used) return Response.json({ error: "This Zoom meeting is already used by BrightPath.", code: "ZOOM_MEETING_ALREADY_USED", ...(user.role === "MAIN_ADMIN" ? { classId: used.class_id ?? null } : {}) }, { status: 409 });
        }
        let calendarSyncEnabled = body.calendarSyncEnabled === true || body.calendarSyncEnabled === "true" || body.calendarSyncEnabled === "on";
        if (body.calendarSyncEnabled === undefined && assignedTeacherId) {
          const preference = await db.prepare("SELECT calendar_sync_default_enabled FROM teacher_calendar_connections WHERE teacher_id=? LIMIT 1").bind(assignedTeacherId).first<Record<string, unknown>>();
          calendarSyncEnabled = Boolean(preference?.calendar_sync_default_enabled);
        }
        const duplicate = await db.prepare(`SELECT id, name FROM classes WHERE status='ACTIVE' AND lower(name)=lower(?) AND lower(subject)=lower(?) AND COALESCE(teacher_id,'')=COALESCE(?,'') AND start_date=? AND weekly_day=? AND start_time=? AND end_time=? LIMIT 1`).bind(className, subject, assignedTeacherId, startDate, weeklyDay, startTime, endTime).first<Record<string, unknown>>();
        if (duplicate && body.allowDuplicate !== true) return Response.json({ error: "An identical active Class already exists.", code: "EXACT_DUPLICATE_CLASS", existingClass: duplicate }, { status: 409 });
        const insertClass = db.prepare("INSERT INTO classes (id, name, subject, teacher_id, weekly_day, start_date, start_time, end_time, location, platform_type, platform_other_name, calendar_sync_enabled, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(classId, className, subject, assignedTeacherId, weeklyDay, startDate, startTime, endTime, platform.platformOtherName ?? platform.platformType, platform.platformType, platform.platformOtherName, calendarSyncEnabled ? 1 : 0, text(body.notes) || null);
        const dbStartedAt = performance.now();
        const relationshipWrites = slots ? v2RelationshipStatements(db, classId, team, slots, false) : [];
        const importWrites = importingExistingZoomMeeting && importedSlot && importSource ? [
          db.prepare("INSERT INTO zoom_class_mappings (provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,?,?,'LINKED','MATCHED',?)")
            .bind(importedProviderAccountKey, importedMeetingId, classId, importedSlot.id, text(importSource.hostId) || null, text(importSource.topic) || null, user.id),
          db.prepare("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=?")
            .bind(importedMeetingId, importedSlot.id, importedProviderAccountKey),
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
        const selectedZoomHostId = user.role === "MAIN_ADMIN" ? text(body.zoomHostId) : "";
        const hasV2ZoomSlots = Boolean(slots?.some((slot) => slot.platformType === "ZOOM"));
        const providerStartedAt = performance.now();
        const zoomSync = importingExistingZoomMeeting
          ? { status: "MATCHED" as const, meetingId: importedMeetingId }
          : hasV2ZoomSlots
          ? await reconcileZoomClassSlots(classId, user.id)
          : platform.platformType === "ZOOM"
            ? await safeReconcileZoomClassMeeting(classId, user.id, selectedZoomHostId)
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
        const response = Response.json({ ok: true, id: classId, class: createdClass, occurrences, attendanceLessons, calendarSync: calendarSyncEnabled ? "PENDING" : "SKIPPED", zoomSync: zoomSync.status }, { status: 201 });
        const responseCompletedAt = performance.now();
        console.info("brightpath_class_save_stages", { operation: "add_class", class_id: classId, db_ms: Math.round(dbCompletedAt - dbStartedAt), materialization_ms: Math.round(materializationCompletedAt - dbCompletedAt), response_lookup_ms: Math.round(providerStartedAt - materializationCompletedAt), provider_ms: Math.round(providerCompletedAt - providerStartedAt), response_ms: Math.round(responseCompletedAt - providerCompletedAt), total_ms: Math.round(responseCompletedAt - classSaveStartedAt), provider_requests: "providerRequests" in zoomSync ? zoomSync.providerRequests : null, zoom_status: zoomSync.status, calendar_deferred: calendarSyncEnabled });
        return response;
      }
      case "edit_class": {
        const classSaveStartedAt = performance.now();
        const classId = required(body.classId, "Class");
        const currentClass = await ensureClassAccess(user, classId);
        const slots = weeklySlotInputs(body.weeklySlots);
        const requestedTeam = stringIds(body.teacherIds);
        const assignedTeacherId = user.role === "TEACHER" ? text(currentClass.teacher_id) || requestedTeam[0] || null : body.teacherId === "__unassigned" ? null : text(body.teacherId) || requestedTeam[0] || null;
        const startDate = required(body.startDate, "Start Date");
        const firstSlot = slots?.find((slot) => slot.status === "ACTIVE") ?? slots?.[0];
        const weeklyDay = firstSlot?.weekday ?? deriveClassWeekday(startDate);
        const platform = firstSlot ? { platformType: firstSlot.platformType, platformOtherName: firstSlot.platformOtherName } : normalizePlatform(body.platformType, body.platformOtherName);
        const team = [...new Set([...(assignedTeacherId ? [assignedTeacherId] : []), ...requestedTeam])];
        await validateTeachingTeam(db, body.teacherIds, team, slots);
        for (const slot of slots ?? []) {
          const owner = await db.prepare("SELECT class_id FROM class_weekly_slots WHERE id=? LIMIT 1").bind(slot.id).first<Record<string, unknown>>();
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
        const previousSlots = slots ? (await db.prepare(`SELECT ws.id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,ws.platform_type,ws.platform_other_name,pm.provider_account_key
          FROM class_weekly_slots ws LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
          WHERE ws.class_id=? AND ws.status='ACTIVE'`).bind(classId).all<Record<string, unknown>>()).results : [];
        const previousById = new Map(previousSlots.map((slot) => [String(slot.id), slot]));
        const classTopicChanged = String(currentClass.name) !== required(body.name, "Class Name") || String(currentClass.subject) !== required(body.subject, "Subject");
        const changedZoomSlotIds = (slots ?? []).filter((slot) => {
          if (slot.status !== "ACTIVE" || slot.platformType !== "ZOOM") return false;
          const previous = previousById.get(slot.id);
          return classTopicChanged || !previous
            || Number(previous.weekday) !== slot.weekday
            || String(previous.start_date) !== slot.startDate
            || String(previous.start_time).slice(0, 5) !== slot.startTime.slice(0, 5)
            || String(previous.end_time).slice(0, 5) !== slot.endTime.slice(0, 5)
            || String(previous.platform_type) !== slot.platformType
            || String(previous.provider_account_key ?? "") !== String(slot.providerAccountKey ?? "");
        }).map((slot) => slot.id);
        const relationshipWrites = slots ? v2RelationshipStatements(db, classId, team, slots, true) : [];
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
        deferClassCalendarSync(calendarSyncEnabled ? materialized.lessonIds : [], "edit_class", calendarSyncEnabled ? [...materialized.changedIds, ...materialized.removedIds] : materialized.lessonIds);
        const savedClass = await db.prepare(`SELECT c.*, t.english_name AS teacher_name,
          EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE') AS teacher_calendar_connected,
          COALESCE((SELECT tc.calendar_sync_default_enabled FROM teacher_calendar_connections tc WHERE tc.teacher_id=c.teacher_id AND tc.provider='GOOGLE' LIMIT 1),0) AS teacher_calendar_sync_default_enabled,
          (SELECT COUNT(*) FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=c.id AND e.status='ACTIVE' AND st.status='ACTIVE') AS student_count
          FROM classes c LEFT JOIN teachers t ON t.id=c.teacher_id WHERE c.id=? LIMIT 1`).bind(classId).first<Record<string, unknown>>();
        // The authoritative write is complete. Provider I/O belongs to a separate
        // request so a gateway/provider 502 cannot hide this committed save.
        const zoomSyncRequired = Boolean(slots) || platform.platformType === "ZOOM";
        const response = Response.json({ ok: true, classSaved: true, classId,
          class: savedClass, changedZoomSlotIds,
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
        return Response.json({ ok: zoomSync.status !== "FAILED", classSaved: true, classId, zoomSync: zoomSync.status, zoomMeetingId: zoomSync.meetingId ?? null }, { status: zoomSync.status === "FAILED" ? 502 : 200 });
      }
      case "retry_zoom_class_setup": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassAccess(user, classId);
        const hasZoomSlot = await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' AND platform_type='ZOOM' LIMIT 1").bind(classId).first();
        if (classRow.platform_type !== "ZOOM" && !hasZoomSlot) return Response.json({ error: "Only Classes with an active Zoom schedule can create a Zoom meeting." }, { status: 400 });
        const requestedHostId = text(body.zoomHostId);
        if (requestedHostId && user.role !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can select a Zoom host." }, { status: 403 });
        const slotSync = await reconcileZoomClassSlots(classId, user.id);
        const zoomSync = slotSync.status !== "SKIPPED" ? slotSync : await safeReconcileZoomClassMeeting(classId, user.id, requestedHostId);
        return Response.json({ ok: zoomSync.status !== "FAILED", classId, zoomSync: zoomSync.status, zoomMeetingId: zoomSync.meetingId ?? null }, { status: zoomSync.status === "FAILED" ? 502 : 200 });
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
      case "remove_class": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassLifecycleAccess(user, classId);
        const zoomCleanup = await removeZoomClassMeeting(classId, "archive");
        if (zoomCleanup.status === "FAILED") {
          const failedAccounts = [...new Set(zoomCleanup.failures.map((failure) => failure.providerAccountKey === "ZOOM_ACCOUNT_1" ? "Zoom Account 1" : failure.providerAccountKey === "ZOOM_ACCOUNT_2" ? "Zoom Account 2" : "a Zoom account"))].join(" and ");
          return Response.json({ error: `Could not archive this Class because ${failedAccounts} did not finish removing ${zoomCleanup.failed === 1 ? "its meeting" : "their meetings"}. Zoom cleanup is incomplete; please retry Archive.`, code: "ZOOM_ARCHIVE_INCOMPLETE", zoomCleanup }, { status: 502 });
        }
        const zoomBookingCleanup = await removeFutureZoomClassBookings(classId);
        if (zoomBookingCleanup.status === "FAILED") {
          return Response.json({ error: `Could not archive this Class because ${zoomBookingCleanup.failed} future Zoom booking${zoomBookingCleanup.failed === 1 ? "" : "s"} could not be removed. Zoom cleanup is incomplete; please retry Archive.`,
            code: "ZOOM_ARCHIVE_INCOMPLETE", zoomCleanup: zoomCleanup.status, zoomBookingCleanup }, { status: 502 });
        }
        const newlyRemoved = classRow.status === "ACTIVE";
        if (newlyRemoved) await db.prepare("UPDATE classes SET status='ARCHIVED', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'").bind(classId).run();
        const mappedLessons = await db.prepare(`SELECT li.id FROM lesson_instances li
          JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id AND l.provider='GOOGLE'
          WHERE li.class_id=? AND li.lesson_date>=? AND li.status!='COMPLETED' AND l.google_event_id IS NOT NULL`)
          .bind(classId, malaysiaNow().date).all<Record<string, unknown>>();
        const cleanup = await runBoundedCalendarCleanup(mappedLessons.results.map((row) => String(row.id)),
          (lessonId) => deleteOwnedFutureGoogleEvent(lessonId, malaysiaNow().date));
        return Response.json({ ok: true, removed: true, ...(newlyRemoved ? {} : { unchanged: true }), calendarCleanupStatus: cleanup.status, zoomCleanup: zoomCleanup.status, zoomBookingCleanup,
          ...(zoomCleanup.status === "FAILED" ? { zoomCleanupWarning: "Class archived, but its Zoom meeting could not be removed. Retry Archive or contact the Main Admin." } : {}),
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
          return Response.json({ error: zoomSync.status === "BLOCKED"
            ? `Restore blocked: future occurrences on the original Zoom series are not verified. The Class remains ${state}. Recover the original occurrences in Zoom or contact Zoom Support, then retry Restore. No new series was created.`
            : `Could not verify the original Zoom series. The Class remains ${state}; please retry Restore.`,
            code: zoomSync.status === "BLOCKED" ? "ZOOM_RESTORE_BLOCKED" : "ZOOM_RESTORE_INCOMPLETE", zoomSync: zoomSync.status, zoomFailures: zoomSync.failures }, { status: zoomSync.status === "BLOCKED" ? 409 : 502 });
        }
        if (!alreadyActive) await db.prepare("UPDATE classes SET status='ACTIVE', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('REMOVED','ARCHIVED')").bind(classId).run();
        // Archived Classes are excluded from the rolling materializer. Rebuild
        // their current window before selecting lessons for provider restore.
        await materializeFutureRegularLessons(db, classId, malaysiaNow().date, 8);
        if (!Boolean(classRow.calendar_sync_enabled)) return Response.json({ ok: true, restored: true, calendarSync: "SKIPPED", zoomSync: zoomSync.status });
        const futureLessons = await db.prepare(`SELECT id FROM lesson_instances
          WHERE class_id=? AND lesson_date>=? AND status='ACTIVE'
            AND type IN ('REGULAR','EXTRA','REPLACEMENT') AND calendar_sync_enabled=1
          ORDER BY lesson_date,id`).bind(classId, malaysiaNow().date).all<Record<string, unknown>>();
        const lessonIds = futureLessons.results.map((row) => String(row.id));
        const calendarFeedback = await lifecycleCalendarFeedback(lessonIds);
        deferLifecycleCalendarSync(lessonIds, "restore_class");
        return Response.json({ ok: true, restored: true, ...(alreadyActive ? { unchanged: true } : {}), ...calendarFeedback, zoomSync: zoomSync.status });
      }
      case "retry_calendar_sync": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const occurrenceId = text(body.occurrenceId);
        if (occurrenceId) {
          const occurrence = await ensureLessonAttendanceAccess(user, occurrenceId);
          if (String(occurrence.class_id) !== classId || occurrence.type !== "REGULAR" || occurrence.status !== "ACTIVE"
            || String(occurrence.lesson_date) < malaysiaNow().date
            || malaysiaLessonTiming(String(occurrence.lesson_date),String(occurrence.start_time),String(occurrence.end_time)).ended)
            return Response.json({ error: "Select the exact future active Regular lesson for Calendar retry." }, { status: 409 });
        }
        const lessons = await db.prepare(`SELECT id,start_time,end_time,lesson_date FROM lesson_instances
          WHERE class_id=? AND type='REGULAR' AND status='ACTIVE' AND lesson_date>=? AND calendar_sync_enabled=1
            AND (?='' OR id=?) ORDER BY lesson_date,id`).bind(classId,malaysiaNow().date,occurrenceId,occurrenceId).all<Record<string, unknown>>();
        const lessonIds = lessons.results.filter((row) => !malaysiaLessonTiming(String(row.lesson_date),String(row.start_time),String(row.end_time)).ended).map((row) => String(row.id));
        const feedback = await lifecycleCalendarFeedback(lessonIds);
        if (feedback.calendarSync !== "PENDING") return Response.json({ ok: true, ...feedback });
        const summary = await runBoundedCalendarCleanup(lessonIds, (lessonId) => syncLessonToGoogle(lessonId, { operation: "retry_calendar_sync" }));
        return Response.json({ ok: true, ...feedback, calendarSync: summary.failed ? "FAILED" : summary.results.some((result) => result.status === "SYNCED") ? "SYNCED" : "SKIPPED",
          calendarReconnectRequired: summary.results.some((result) => ["GOOGLE_SCOPE_REQUIRED","TOKEN_UNAVAILABLE","TOKEN_REFRESH_FAILED"].includes(result.errorCode ?? "")) });
      }
      case "permanent_delete_class": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassLifecycleAccess(user, classId);
        if (!["ACTIVE", "REMOVED", "ARCHIVED"].includes(String(classRow.status))) return Response.json({ error: "This Class cannot be permanently deleted from its current state." }, { status: 409 });
        let recovery: Awaited<ReturnType<typeof createClassRecoverySnapshot>>;
        try { recovery = await createClassRecoverySnapshot(classId, { id: user.id, role: user.role }); }
        catch { return Response.json({ error: "Recovery snapshot creation failed. The Class was not deleted." }, { status: 503 }); }
        const derivedZoomBookings = await db.prepare(`SELECT id,class_id,provider_account_key,provider_meeting_id,provider_status
          FROM zoom_booking_requests WHERE class_id=? AND status='BOOKED' AND provider_meeting_id IS NOT NULL
          ORDER BY id`).bind(classId).all<Record<string, unknown>>();
        const derivedCleanup = await Promise.allSettled(derivedZoomBookings.results.map((booking) => removeZoomBookingMeeting(booking)));
        const failedDerivedCleanup = derivedCleanup.filter((result) => result.status === "rejected").length;
        if (failedDerivedCleanup) return Response.json({ error: `Permanent Delete stopped because ${failedDerivedCleanup} derived Zoom meeting${failedDerivedCleanup === 1 ? "" : "s"} could not be removed. The Class and its provider identities remain available for a safe retry.`, code: "ZOOM_DERIVED_CLEANUP_FAILED", failed: failedDerivedCleanup }, { status: 503 });
        const zoomCleanup = await removeZoomClassMeeting(classId, "permanent_delete");
        if (zoomCleanup.status === "FAILED") return Response.json({ error: "Zoom meeting cleanup failed. The Class was not permanently removed; retry safely." }, { status: 503 });
        const ownedMappings = recovery.calendarMappings.filter((row) => row.google_event_id);
        try { await db.batch([
          db.prepare("DELETE FROM zoom_booking_requests WHERE class_id=?").bind(classId),
          db.prepare("DELETE FROM zoom_class_mappings WHERE class_id=?").bind(classId),
          // Match the old Class cascade for provider metadata while retaining Slots.
          db.prepare("DELETE FROM class_slot_provider_mappings WHERE slot_id IN (SELECT id FROM class_weekly_slots WHERE class_id=?)").bind(classId),
          db.prepare("DELETE FROM lesson_calendar_links WHERE lesson_instance_id IN (SELECT id FROM lesson_instances WHERE class_id=?)").bind(classId),
          // Attendance stays attached to its original Class/slot/occurrence/session.
          // Retain the FK parents as an inaccessible archived recovery anchor.
          db.prepare("DELETE FROM enrolments WHERE class_id=?").bind(classId),
          db.prepare("UPDATE classes SET status='ARCHIVED',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(classId),
          db.prepare("UPDATE recovery_snapshots SET restore_status='AVAILABLE' WHERE id=? AND restore_status='DELETE_FAILED'").bind(recovery.snapshotId),
        ]); } catch (error) { await markDeleteFailed(recovery.snapshotId); throw error; }
        const cleanup = await runBoundedCalendarCleanup(ownedMappings, deleteOwnedGoogleEventMapping);
        const diagnosticSnapshot = {
          ...recovery.snapshot,
          calendarCleanupResults: ownedMappings.map((mapping, index) => ({
            mapping,
            status: cleanup.results[index]?.status ?? "FAILED",
            errorCode: cleanup.results[index]?.errorCode ?? null,
          })),
        };
        await db.prepare("UPDATE recovery_snapshots SET calendar_cleanup_status=?, snapshot_json=? WHERE id=?")
          .bind(cleanup.status, JSON.stringify(diagnosticSnapshot), recovery.snapshotId).run();
        return Response.json({ ok: true, permanentlyDeleted: true, recoverySnapshotId: recovery.snapshotId, calendarCleanupStatus: cleanup.status,
          ...(cleanup.failed ? { calendarCleanupWarning: "Class permanently removed. Some Google Calendar cleanup could not be completed." } : {}) });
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
        const permitted = await measureLookup(() => db.prepare(`SELECT c.id FROM classes c JOIN students s ON s.id=? AND s.status='ACTIVE'
          WHERE c.id=? AND c.status='ACTIVE' AND (?='MAIN_ADMIN' OR c.teacher_id=?) LIMIT 1`).bind(studentId, classId, user.role, user.teacherId).first());
        if (!permitted) return respond({ error: "Class or active Student not found, or access denied." }, { status: 404 });
        const writeStartedAt = performance.now();
        const results = await db.batch([
          db.prepare("INSERT INTO enrolments (id, class_id, student_id, status) VALUES (?, ?, ?, 'ACTIVE') ON CONFLICT(class_id, student_id) DO UPDATE SET status='ACTIVE', ended_at=NULL").bind(id(), classId, studentId),
          db.prepare(`SELECT e.class_id, e.student_id, e.status AS enrolment_status, e.enrolled_at, e.ended_at,
            st.status AS student_status, st.english_full_name, st.preferred_name, st.level
            FROM enrolments e JOIN students st ON st.id=e.student_id
            WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' ORDER BY st.english_full_name`).bind(classId),
        ]);
        writeMs = performance.now() - writeStartedAt;
        return respond({ ok: true, roster: results[1].results, rosterCount: results[1].results.length });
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
        ]);
        return Response.json({ ok: true, roster: results[2].results, rosterCount: results[2].results.length });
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
      case "assign_substitute": {
        const substituteTeacherId = required(body.substituteTeacherId, "Substitute Teacher");
        let occurrenceId = text(body.occurrenceId);
        const classId = required(body.classId, "Class");
        const classSlotId = text(body.classSlotId);
        // Class owners, Teaching Team members and the Teacher assigned to a
        // Weekly Schedule are all resolved by ensureClassAccess.  Keep this
        // check server-side: being the substitute for a different occurrence
        // does not grant permanent Class administration rights.
        const classRow = await ensureClassAccess(user, classId);
        const substitute = await db.prepare(`SELECT t.id,t.english_name
          FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
          WHERE ct.class_id=? AND ct.teacher_id=? AND t.status='ACTIVE' LIMIT 1`).bind(classId, substituteTeacherId).first<Record<string, unknown>>();
        if (!substitute) return Response.json({ error: "Select an eligible active Teacher from this Class's Teaching Team.", code: "SUBSTITUTE_NOT_IN_TEACHING_TEAM" }, { status: 400 });
        if (!occurrenceId) {
          const lessonDate = required(body.lessonDate, "Lesson Date"), startTime = required(body.startTime, "Start Time"), endTime = required(body.endTime, "End Time");
          const hasV2Schedule = Boolean(await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' LIMIT 1").bind(classId).first());
          if (hasV2Schedule) {
            if (!classSlotId) return Response.json({ error: "Select the exact Weekly Slot occurrence for substitution.", code: "SUBSTITUTE_OCCURRENCE_REQUIRED" }, { status: 400 });
            const slot = await db.prepare(`SELECT ws.id,ws.start_date,ws.weekday,ws.start_time,ws.end_time,
              CASE WHEN ws.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT cst.teacher_id FROM class_slot_teachers cst WHERE cst.slot_id=ws.id LIMIT 1),CASE WHEN ws.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id
              FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
              WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' LIMIT 1`).bind(classSlotId,classId).first<Record<string,unknown>>();
            if (!slot || lessonDate<String(slot.start_date) || new Date(`${lessonDate}T00:00:00Z`).getUTCDay()!==Number(slot.weekday) || String(slot.start_time).slice(0,5)!==startTime.slice(0,5) || String(slot.end_time).slice(0,5)!==endTime.slice(0,5)) return Response.json({ error: "The exact Weekly Slot occurrence is no longer valid.", code: "SUBSTITUTE_OCCURRENCE_INVALID" }, { status: 409 });
            const existing = await db.prepare("SELECT id FROM lesson_instances WHERE class_id=? AND class_slot_id=? AND type='REGULAR' AND lesson_date=? LIMIT 1").bind(classId,classSlotId,lessonDate).first<Record<string,unknown>>();
            occurrenceId=String(existing?.id??deterministicRegularLessonId(classId,lessonDate,classSlotId));
            if(!existing) await db.prepare("INSERT INTO lesson_instances (id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES (?,?,?,?,'REGULAR','ACTIVE',?,?,?) ON CONFLICT(id) DO NOTHING").bind(occurrenceId,classId,classSlotId,slot.teacher_id??null,lessonDate,slot.start_time,slot.end_time).run();
          } else {
            if (substituteTeacherId === String(classRow.teacher_id)) return Response.json({ error: "The Substitute Teacher must be different from the responsible Teacher." }, { status: 400 });
            occurrenceId = id();
            await db.prepare("INSERT INTO lesson_instances (id,class_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES (?,?,?,'REGULAR','ACTIVE',?,?,?)").bind(occurrenceId, classId, classRow.teacher_id, lessonDate, startTime, endTime).run();
          }
        }
        const lesson = await db.prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=? LIMIT 1").bind(occurrenceId, classId).first<Record<string, unknown>>();
        if (!lesson || lesson.status !== "ACTIVE") return Response.json({ error: "Only an active lesson can have a Substitute." }, { status: 409 });
        const unclaimedTeam = !lesson.teacher_id && !lesson.substitute_teacher_id;
        if (unclaimedTeam && !await canManageUnclaimedTeamOccurrence(user, lesson)) return Response.json({ error: "This unclaimed Teaching Team lesson is not available to you.", code: "SHARED_OCCURRENCE_INVALID" }, { status: 403 });
        if (substituteTeacherId === String(lesson.teacher_id)) return Response.json({ error: "The Substitute Teacher must be different from the responsible Teacher.", code: "SUBSTITUTE_SELF_ASSIGNMENT" }, { status: 400 });
        if (malaysiaLessonTiming(String(lesson.lesson_date),String(lesson.start_time),String(lesson.end_time)).ended) return Response.json({ error: "An ended lesson's Substitute cannot be changed.", code: "SUBSTITUTE_LESSON_ENDED" }, { status: 409 });
        const attendance = await db.prepare("SELECT id,status FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED') LIMIT 1").bind(occurrenceId).first<Record<string,unknown>>();
        if (attendance) return Response.json({ error: "A lesson with OPEN or CLOSED Attendance cannot change Substitute.", code: "SUBSTITUTE_ATTENDANCE_LOCKED" }, { status: 409 });
        const conflict = await db.prepare(`SELECT li.id, c.name AS class_name FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.status='ACTIVE' AND li.lesson_date=? AND li.id!=? AND (li.teacher_id=? OR li.substitute_teacher_id=?) AND li.start_time < ? AND li.end_time > ? LIMIT 1`).bind(lesson.lesson_date, occurrenceId, substituteTeacherId, substituteTeacherId, lesson.end_time, lesson.start_time).first<Record<string, unknown>>();
        if (conflict) return Response.json({ error: "Teacher has another lesson during this time.", code: "SUBSTITUTE_CONFLICT" }, { status: 409 });
        const previousMapping = await db.prepare("SELECT id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id FROM lesson_calendar_links WHERE lesson_instance_id=? AND provider='GOOGLE' LIMIT 1").bind(occurrenceId).first<Record<string, unknown>>();
        const assigned = await db.prepare(`UPDATE lesson_instances SET substitute_teacher_id=?, substitute_reason=?, updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND status='ACTIVE' AND COALESCE(teacher_id,'')=? AND COALESCE(substitute_teacher_id,'')=?
            AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))
            AND EXISTS (SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
              WHERE ct.class_id=lesson_instances.class_id AND ct.teacher_id=? AND t.status='ACTIVE')
            AND (?=0 OR EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
              WHERE ws.id=lesson_instances.class_slot_id AND ws.class_id=lesson_instances.class_id AND ws.status='ACTIVE'
                AND ws.assignment_mode='TEAM' AND c.status='ACTIVE'
                AND (?='MAIN_ADMIN' OR EXISTS (SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
                  WHERE ct.class_id=c.id AND ct.teacher_id=? AND t.status='ACTIVE'))))`)
          .bind(substituteTeacherId, text(body.reason) || null, occurrenceId, lesson.teacher_id ?? "", lesson.substitute_teacher_id ?? "", substituteTeacherId, unclaimedTeam ? 1 : 0, user.role, user.teacherId).run();
        if (Number(assigned.meta.changes) !== 1) return Response.json({ error: "This lesson assignment or Attendance changed. Refresh and try again.", code: "SUBSTITUTE_OCCURRENCE_CHANGED" }, { status: 409 });
        let cleanup: SyncResult = { status: "SKIPPED" };
        if (previousMapping && String(previousMapping.teacher_id) !== substituteTeacherId) {
          cleanup = await deleteOwnedGoogleEventMapping(previousMapping);
          if (cleanup.status !== "FAILED") await db.prepare("DELETE FROM lesson_calendar_links WHERE id=? AND teacher_id=?").bind(previousMapping.id, previousMapping.teacher_id).run();
        }
        const sync = cleanup.status === "FAILED" ? { status: "SKIPPED" as const } : await syncLessonToGoogle(occurrenceId, { operation: "assign_substitute" });
        return Response.json({ ok: true, occurrenceId, substituteTeacherName: substitute.english_name, ...calendarSyncFeedback(sync), ...calendarCleanupFeedback(cleanup, "Substitute assigned, but the previous Teacher's Calendar event could not be removed.") });
      }
      case "remove_substitute": {
        const occurrenceId = required(body.occurrenceId, "Lesson occurrence");
        const lesson = await db.prepare("SELECT id,class_id,substitute_teacher_id,status,lesson_date,start_time,end_time FROM lesson_instances WHERE id=? LIMIT 1").bind(occurrenceId).first<Record<string, unknown>>();
        if (!lesson) return Response.json({ error: "Lesson occurrence not found." }, { status: 404 });
        await ensureClassAccess(user, String(lesson.class_id));
        if(lesson.status!=="ACTIVE"||malaysiaLessonTiming(String(lesson.lesson_date),String(lesson.start_time),String(lesson.end_time)).ended)return Response.json({error:"Only a future active lesson can remove its Substitute."},{status:409});
        const attendance=await db.prepare("SELECT id FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED') LIMIT 1").bind(occurrenceId).first();
        if(attendance)return Response.json({error:"A lesson with OPEN or CLOSED Attendance cannot remove its Substitute."},{status:409});
        const previousMapping = await db.prepare("SELECT id,lesson_instance_id,teacher_id,google_calendar_id,google_event_id FROM lesson_calendar_links WHERE lesson_instance_id=? AND provider='GOOGLE' LIMIT 1").bind(occurrenceId).first<Record<string, unknown>>();
        await db.prepare("UPDATE lesson_instances SET substitute_teacher_id=NULL, substitute_reason=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(occurrenceId).run();
        let cleanup: SyncResult = { status: "SKIPPED" };
        if (previousMapping && lesson.substitute_teacher_id && String(previousMapping.teacher_id) === String(lesson.substitute_teacher_id)) {
          cleanup = await deleteOwnedGoogleEventMapping(previousMapping);
          if (cleanup.status !== "FAILED") await db.prepare("DELETE FROM lesson_calendar_links WHERE id=? AND teacher_id=?").bind(previousMapping.id, previousMapping.teacher_id).run();
        }
        const sync = cleanup.status === "FAILED" ? { status: "SKIPPED" as const } : await syncLessonToGoogle(occurrenceId, { operation: "remove_substitute" });
        return Response.json({ ok: true, ...calendarSyncFeedback(sync), ...calendarCleanupFeedback(cleanup, "Substitute removed, but the Substitute Teacher's Calendar event could not be removed.") });
      }
      case "schedule_lesson": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassAccess(user, classId);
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
          await db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, lesson_date, start_time, end_time, reason, calendar_sync_enabled) VALUES (?, ?, ?, 'EXTRA', ?, ?, ?, ?, ?)").bind(lessonId, classId, classRow.teacher_id, lessonDate, startTime, endTime, reason, calendarSyncEnabled ? 1 : 0).run();
          // Keep the external write alive after the durable lesson response is sent.
          // An unregistered promise may be cancelled by the Workers runtime, leaving
          // the reserved link without a confirmed Google event.
          if (calendarSyncEnabled) waitUntil(syncLessonToGoogle(lessonId, { operation: "schedule_extra" }).then(() => undefined));
          return Response.json({ ok: true, calendarSync: calendarSyncEnabled ? "PENDING" : "SKIPPED" }, { status: 201 });
        }
        const hasV2Schedule = Boolean(await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' LIMIT 1").bind(classId).first());
        if (hasV2Schedule && !requestedOriginalId) return Response.json({ error: "Select the exact Regular lesson occurrence being replaced." }, { status: 400 });
        const selectedOriginal = requestedOriginalId
          ? await db.prepare("SELECT id,class_slot_id,status,lesson_date,start_time,end_time,teacher_id FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR' LIMIT 1").bind(requestedOriginalId, classId).first<Record<string, unknown>>()
          : await db.prepare("SELECT id,class_slot_id,status,lesson_date,start_time,end_time,teacher_id FROM lesson_instances WHERE class_id=? AND type='REGULAR' AND lesson_date=? AND class_slot_id IS NULL LIMIT 1").bind(classId, originalDate).first<Record<string, unknown>>();
        if (requestedOriginalId && (!selectedOriginal || String(selectedOriginal.lesson_date) !== originalDate)) return Response.json({ error: "Select a valid Regular lesson occurrence for this Class." }, { status: 400 });
        const weekday = new Date(`${originalDate}T00:00:00Z`).getUTCDay();
        if (!selectedOriginal && (String(originalDate) < String(classRow.start_date) || weekday !== Number(classRow.weekly_day))) return Response.json({ error: "Select a valid Regular lesson occurrence for this Class." }, { status: 400 });
        const existingReplacement = selectedOriginal
          ? await db.prepare("SELECT id FROM lesson_instances WHERE replaces_lesson_id=? AND type='REPLACEMENT' AND status!='CANCELLED' LIMIT 1").bind(selectedOriginal.id).first()
          : await db.prepare("SELECT id FROM lesson_instances WHERE class_id=? AND type='REPLACEMENT' AND original_occurrence_date=? AND replaces_lesson_id IS NULL AND status!='CANCELLED' LIMIT 1").bind(classId, originalDate).first();
        if (existingReplacement) return Response.json({ error: "This Regular lesson already has a Replacement." }, { status: 409 });
        const original = selectedOriginal;
        if (original?.status === "COMPLETED") return Response.json({ error: "Completed historical Attendance cannot be replaced." }, { status: 409 });
        if (original) {
          const session = await db.prepare("SELECT id FROM attendance_sessions WHERE lesson_instance_id=? LIMIT 1").bind(original.id).first();
          if (session) return Response.json({ error: "This lesson already has an Attendance Session and cannot be replaced." }, { status: 409 });
        }
        const originalId = original ? String(original.id) : id();
        const replacementId = id();
        const calendarSyncEnabled = lessonCalendarSyncRequested(body.calendarSyncEnabled);
        const statements = [];
        if (original) statements.push(db.prepare("UPDATE lesson_instances SET status='REPLACED', reason=COALESCE(?, reason), updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('ACTIVE','CANCELLED')").bind(reason, originalId));
        else statements.push(db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, status, lesson_date, start_time, end_time, reason) VALUES (?, ?, ?, 'REGULAR', 'REPLACED', ?, ?, ?, ?)").bind(originalId, classId, classRow.teacher_id, originalDate, classRow.start_time, classRow.end_time, reason));
        statements.push(db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, lesson_date, start_time, end_time, original_occurrence_date, replaces_lesson_id, reason, calendar_sync_enabled) VALUES (?, ?, ?, 'REPLACEMENT', ?, ?, ?, ?, ?, ?, ?)").bind(replacementId, classId, classRow.teacher_id, lessonDate, startTime, endTime, originalDate, originalId, reason, calendarSyncEnabled ? 1 : 0));
        await db.batch(statements);
        waitUntil(deleteOwnedFutureGoogleEvent(originalId, String(originalDate)).then((cleanup) => cleanup.status === "FAILED"
          ? cleanup
          : calendarSyncEnabled ? syncLessonToGoogle(replacementId, { operation: "schedule_replacement" }) : { status: "SKIPPED" as const }).catch(() => ({ status: "FAILED" as const })));
        return Response.json({ ok: true, calendarSync: calendarSyncEnabled ? "PENDING" : "SKIPPED" }, { status: 201 });
      }
      case "edit_scheduled_lesson": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const occurrenceId = required(body.occurrenceId, "Lesson occurrence");
        const occurrence = await db.prepare(`SELECT id,class_id,type,status,lesson_date FROM lesson_instances
          WHERE id=? AND class_id=? LIMIT 1`).bind(occurrenceId, classId).first<Record<string, unknown>>();
        if (!occurrence || !["EXTRA", "REPLACEMENT"].includes(String(occurrence.type)) || occurrence.status !== "ACTIVE") return Response.json({ error: "Only an active Extra or Replacement Lesson can be edited." }, { status: 409 });
        const providerBooking = await db.prepare("SELECT id FROM zoom_booking_requests WHERE approved_lesson_id=? AND class_id=? AND status='BOOKED' AND provider_meeting_id IS NOT NULL LIMIT 1").bind(occurrenceId, classId).first();
        if (providerBooking) return Response.json({ error: "A booked Zoom lesson cannot be edited directly. Cancel it and create a new booking if its schedule must change.", code: "ZOOM_BOOKED_LESSON_EDIT_FORBIDDEN" }, { status: 409 });
        if (String(occurrence.lesson_date) < malaysiaNow().date) return Response.json({ error: "Past lessons cannot be edited." }, { status: 409 });
        if (await db.prepare("SELECT id FROM attendance_sessions WHERE lesson_instance_id=? LIMIT 1").bind(occurrenceId).first()) return Response.json({ error: "A Lesson with Attendance cannot be edited." }, { status: 409 });
        const lessonDate = required(body.lessonDate, "Lesson Date");
        if (lessonDate < malaysiaNow().date) return Response.json({ error: "Past lessons cannot be edited." }, { status: 409 });
        const startTime = required(body.startTime, "Start Time");
        const endTime = required(body.endTime, "End Time");
        const calendarSyncEnabled = lessonCalendarSyncRequested(body.calendarSyncEnabled);
        await db.prepare(`UPDATE lesson_instances SET lesson_date=?,start_time=?,end_time=?,reason=?,calendar_sync_enabled=?,updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND class_id=? AND status='ACTIVE'`).bind(lessonDate, startTime, endTime, text(body.reason) || null, calendarSyncEnabled ? 1 : 0, occurrenceId, classId).run();
        if (calendarSyncEnabled) waitUntil(syncLessonToGoogle(occurrenceId, { operation: "edit_scheduled_lesson" }).then(() => undefined));
        else waitUntil(deleteOwnedFutureGoogleEvent(occurrenceId, "0000-01-01").then(() => undefined));
        return Response.json({ ok: true, calendarSync: calendarSyncEnabled ? "PENDING" : "SKIPPED" });
      }
      case "ensure_regular_occurrence": {
        const classId = required(body.classId, "Class");
        await ensureClassAccess(user, classId);
        const classSlotId = required(body.classSlotId, "Weekly Slot");
        const lessonDate = required(body.lessonDate, "Lesson Date");
        const slot = await db.prepare(`SELECT ws.id,ws.class_id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,
          CASE WHEN ws.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT cst.teacher_id FROM class_slot_teachers cst WHERE cst.slot_id=ws.id LIMIT 1),CASE WHEN ws.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id
          FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
          WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' LIMIT 1`).bind(classSlotId, classId).first<Record<string, unknown>>();
        if (!slot || lessonDate < String(slot.start_date) || new Date(`${lessonDate}T00:00:00Z`).getUTCDay() !== Number(slot.weekday)) return Response.json({ error: "The selected Weekly Slot occurrence is no longer valid.", code: "OCCURRENCE_IDENTITY_INVALID" }, { status: 409 });
        const existing = await db.prepare("SELECT * FROM lesson_instances WHERE class_id=? AND class_slot_id=? AND type='REGULAR' AND lesson_date=? LIMIT 1").bind(classId, classSlotId, lessonDate).first<Record<string, unknown>>();
        if (existing) return Response.json({ ok: true, occurrence: existing, unchanged: true });
        const occurrenceId = deterministicRegularLessonId(classId,lessonDate,classSlotId);
        await db.prepare("INSERT INTO lesson_instances (id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES (?,?,?,?,'REGULAR','ACTIVE',?,?,?) ON CONFLICT(id) DO NOTHING")
          .bind(occurrenceId, classId, classSlotId, slot.teacher_id ?? null, lessonDate, slot.start_time, slot.end_time).run();
        const occurrence = await db.prepare("SELECT * FROM lesson_instances WHERE id=? AND class_id=? LIMIT 1").bind(occurrenceId, classId).first<Record<string, unknown>>();
        return Response.json({ ok: true, occurrence }, { status: 201 });
      }
      case "claim_shared_occurrence": {
        if (user.role !== "TEACHER" || !user.teacherId) return Response.json({ error: "An active Teacher account is required." }, { status: 403 });
        const classId = required(body.classId, "Class");
        const classSlotId = required(body.classSlotId, "Weekly Slot");
        const lessonDate = required(body.lessonDate, "Lesson Date");
        const slot = await db.prepare(`SELECT ws.id,ws.class_id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,ws.assignment_mode
          FROM class_weekly_slots ws JOIN class_teachers ct ON ct.class_id=ws.class_id
          JOIN classes c ON c.id=ws.class_id AND c.status='ACTIVE'
          JOIN teachers t ON t.id=ct.teacher_id AND t.status='ACTIVE'
          WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.assignment_mode='TEAM' AND ct.teacher_id=? LIMIT 1`)
          .bind(classSlotId,classId,user.teacherId).first<Record<string,unknown>>();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(lessonDate) || !Number.isFinite(Date.parse(`${lessonDate}T00:00:00Z`)) || new Date(`${lessonDate}T00:00:00Z`).toISOString().slice(0,10) !== lessonDate || !slot || lessonDate < String(slot.start_date) || new Date(`${lessonDate}T00:00:00Z`).getUTCDay() !== Number(slot.weekday)) return Response.json({ error: "This shared Teaching Team occurrence is not available.", code: "SHARED_OCCURRENCE_INVALID" }, { status: 403 });
        const timing = malaysiaLessonTiming(lessonDate,String(slot.start_time),String(slot.end_time));
        if (timing.ended) return Response.json({ error: "An ended lesson cannot be claimed.", code: "SHARED_OCCURRENCE_ENDED" }, { status: 409 });
        const occurrenceId = deterministicRegularLessonId(classId,lessonDate,classSlotId);
        await db.prepare(`INSERT INTO lesson_instances (id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)
          SELECT ?,?,?,NULL,'REGULAR','ACTIVE',?,?,? WHERE NOT EXISTS (SELECT 1 FROM lesson_instances WHERE class_id=? AND class_slot_id=? AND type='REGULAR' AND lesson_date=?) ON CONFLICT(id) DO NOTHING`)
          .bind(occurrenceId,classId,classSlotId,lessonDate,slot.start_time,slot.end_time,classId,classSlotId,lessonDate).run();
        const claimed = await db.prepare(`UPDATE lesson_instances SET teacher_id=?,updated_at=CURRENT_TIMESTAMP
          WHERE class_id=? AND class_slot_id=? AND type='REGULAR' AND lesson_date=? AND status='ACTIVE' AND teacher_id IS NULL AND substitute_teacher_id IS NULL
          AND EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
            JOIN class_teachers ct ON ct.class_id=c.id JOIN teachers t ON t.id=ct.teacher_id
            WHERE ws.id=lesson_instances.class_slot_id AND ws.status='ACTIVE' AND ws.assignment_mode='TEAM'
              AND c.status='ACTIVE' AND ct.teacher_id=? AND t.status='ACTIVE')
          AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))`)
          .bind(user.teacherId,classId,classSlotId,lessonDate,user.teacherId).run();
        const occurrence = await db.prepare("SELECT * FROM lesson_instances WHERE class_id=? AND class_slot_id=? AND type='REGULAR' AND lesson_date=? LIMIT 1").bind(classId,classSlotId,lessonDate).first<Record<string,unknown>>();
        if (!occurrence || (Number(claimed.meta.changes) !== 1 && String(occurrence.teacher_id) !== user.teacherId)) return Response.json({ error: "Another Teaching Team member has already taken this lesson.", code: "SHARED_OCCURRENCE_ALREADY_CLAIMED", occurrence }, { status: 409 });
        if (Number(claimed.meta.changes) !== 1) return Response.json({ ok: true, occurrence, unchanged: true });
        const sync = await syncLessonToGoogle(String(occurrence.id), { operation: "claim_shared_occurrence" });
        return Response.json({ ok: true, occurrence, unchanged: Number(claimed.meta.changes) !== 1, ...calendarSyncFeedback(sync) });
      }
      case "cancel_lesson": {
        const classId = required(body.classId, "Class");
        const lessonDate = required(body.lessonDate, "Lesson Date");
        if (lessonDate < malaysiaNow().date) return Response.json({ error: "Past lesson occurrences cannot be cancelled from this workflow." }, { status: 409 });
        const reason = text(body.reason) || "Cancelled by Teacher";
        const occurrenceId = text(body.occurrenceId);
        const requestedOccurrence = occurrenceId ? await db.prepare("SELECT id,class_id,class_slot_id,teacher_id,substitute_teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id FROM lesson_instances WHERE id=? LIMIT 1").bind(occurrenceId).first<Record<string,unknown>>() : null;
        const substituteCancelling = Boolean(user.role==="TEACHER"&&requestedOccurrence&&String(requestedOccurrence.substitute_teacher_id)===String(user.teacherId));
        const classRow = substituteCancelling ? await db.prepare("SELECT * FROM classes WHERE id=? AND status='ACTIVE' LIMIT 1").bind(classId).first<Record<string,unknown>>() : await ensureClassAccess(user,classId);
        if(!classRow)return Response.json({error:"Class not found or access denied."},{status:403});
        if (occurrenceId) {
          const unclaimedTeamCancellation = Boolean(requestedOccurrence && await canManageUnclaimedTeamOccurrence(user, requestedOccurrence));
          if (user.role === "TEACHER" && !unclaimedTeamCancellation) await ensureLessonAttendanceAccess(user,occurrenceId);
          const occurrence = requestedOccurrence;
          if (!occurrence || String(occurrence.class_id) !== classId) return Response.json({ error: "Lesson occurrence not found for this Class." }, { status: 404 });
          if(substituteCancelling){
            if(occurrence.status!=="ACTIVE"||malaysiaLessonTiming(String(occurrence.lesson_date),String(occurrence.start_time),String(occurrence.end_time)).ended)return Response.json({error:"A Substitute can cancel only their future active lesson occurrence.",code:"SUBSTITUTE_CANCEL_LIFECYCLE"},{status:409});
            const session=await db.prepare("SELECT id,status FROM attendance_sessions WHERE lesson_instance_id=? AND status IN ('OPEN','CLOSED') LIMIT 1").bind(occurrenceId).first();
            if(session)return Response.json({error:"A Substitute cannot cancel a lesson after Attendance has opened or closed.",code:"SUBSTITUTE_CANCEL_ATTENDANCE_LOCKED"},{status:409});
          }
          if (["COMPLETED", "REPLACED"].includes(String(occurrence.status))) return Response.json({ error: "This historical lesson state cannot be cancelled." }, { status: 409 });
          if (occurrence.status === "CANCELLED") {
            const providerStartedAt = performance.now();
            const zoomOccurrenceCleanup = occurrence.type === "REGULAR"
              ? await removeZoomClassOccurrence(classId, String(occurrence.lesson_date), String(occurrence.start_time), text(occurrence.class_slot_id) || undefined)
              : { status: "SKIPPED" as const };
            console.info("brightpath_cancel_lesson_provider_timing", { occurrence_id: occurrenceId, provider_ms: Math.round(performance.now() - providerStartedAt), status: zoomOccurrenceCleanup.status });
            const cleanup = await deleteOwnedFutureGoogleEvent(occurrenceId, malaysiaNow().date);
            // Retry only the exact source that the first Remove restored. Never
            // materialize sibling Slots or reactivate a cancelled source here.
            const restoredOriginal = occurrence.type === "REPLACEMENT" && occurrence.replaces_lesson_id
              ? await db.prepare("SELECT id,lesson_date,start_time,end_time FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR' AND status='ACTIVE' LIMIT 1").bind(occurrence.replaces_lesson_id,classId).first<Record<string, unknown>>() : null;
            const restoreIds = restoredOriginal && !malaysiaLessonTiming(String(restoredOriginal.lesson_date),String(restoredOriginal.start_time),String(restoredOriginal.end_time)).ended ? [String(restoredOriginal.id)] : [];
            const calendarFeedback = restoreIds.length ? await lifecycleCalendarFeedback(restoreIds) : {};
            if (restoreIds.length) deferLifecycleCalendarSync(restoreIds, "restore_lesson");
            return Response.json({ ok: zoomOccurrenceCleanup.status !== "FAILED", unchanged: true, ...calendarFeedback, calendarRestoredLessonId: restoreIds[0] ?? null, cancelledOccurrence: { ...occurrence, status: "CANCELLED" }, zoomCleanupStatus: zoomOccurrenceCleanup.status, ...calendarCleanupFeedback(cleanup, "Lesson remains cancelled, but its Google Calendar event could not be removed.") }, { status: zoomOccurrenceCleanup.status === "FAILED" ? 502 : 200 });
          }
          if (malaysiaLessonTiming(String(occurrence.lesson_date), String(occurrence.start_time), String(occurrence.end_time)).ended) return Response.json({ error: "This Lesson has ended and can no longer be cancelled. Record or finalize Attendance instead.", code: "LESSON_ALREADY_ENDED" }, { status: 409 });
          const attendanceConflict = await lessonCancellationConflict(occurrenceId);
          if (attendanceConflict && "error" in attendanceConflict) return Response.json(attendanceConflict, { status: 409 });
          const cancellationStatement = unclaimedTeamCancellation
            ? db.prepare(`UPDATE lesson_instances SET status='CANCELLED', reason=?, updated_at=CURRENT_TIMESTAMP
                WHERE id=? AND status='ACTIVE' AND teacher_id IS NULL AND substitute_teacher_id IS NULL
                  AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))
                  AND EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
                    WHERE ws.id=lesson_instances.class_slot_id AND ws.class_id=lesson_instances.class_id AND ws.status='ACTIVE'
                      AND ws.assignment_mode='TEAM' AND c.status='ACTIVE'
                      AND (?='MAIN_ADMIN' OR EXISTS (SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
                        WHERE ct.class_id=c.id AND ct.teacher_id=? AND t.status='ACTIVE')))`)
              .bind(reason, occurrenceId, user.role, user.teacherId)
            : db.prepare("UPDATE lesson_instances SET status='CANCELLED', reason=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'").bind(reason, occurrenceId);
          const statements = [cancellationStatement];
          if (attendanceConflict && "safeEmptySessionId" in attendanceConflict) {
            statements.unshift(db.prepare("DELETE FROM attendance_records WHERE attendance_session_id=? AND status='PENDING' AND method IS NULL AND check_in_time IS NULL").bind(attendanceConflict.safeEmptySessionId));
            statements.unshift(db.prepare("UPDATE attendance_sessions SET status='VOID', lesson_note=COALESCE(lesson_note, 'Cancelled before Attendance'), closed_at=CURRENT_TIMESTAMP WHERE id=? AND status='OPEN'").bind(attendanceConflict.safeEmptySessionId));
          }
          const originalToReactivate = occurrence.type === "REPLACEMENT" && occurrence.replaces_lesson_id
            ? await db.prepare("SELECT id,lesson_date,start_time,end_time FROM lesson_instances WHERE id=? AND class_id=? AND type='REGULAR' LIMIT 1").bind(occurrence.replaces_lesson_id, classId).first<Record<string, unknown>>()
            : null;
          const reactivateOriginal = Boolean(originalToReactivate && !malaysiaLessonTiming(String(originalToReactivate.lesson_date), String(originalToReactivate.start_time), String(originalToReactivate.end_time)).ended);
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
          if (occurrence.type === "REGULAR") {
            const providerStartedAt = performance.now();
            zoomOccurrenceCleanup = await removeZoomClassOccurrence(classId, String(occurrence.lesson_date), String(occurrence.start_time), text(occurrence.class_slot_id) || undefined);
            providerRequestMs += performance.now() - providerStartedAt;
          }
          if (zoomOccurrenceCleanup.status === "FAILED") return Response.json({ error: "The exact Zoom occurrence could not be removed. The lesson remains active; retry safely.", code: "ZOOM_OCCURRENCE_CANCEL_FAILED" }, { status: 502 });
          if (reactivateOriginal) statements.push(db.prepare("UPDATE lesson_instances SET status='ACTIVE', reason=CASE WHEN ?=1 THEN NULL ELSE reason END, updated_at=CURRENT_TIMESTAMP WHERE id=? AND class_id=? AND status='REPLACED'").bind(clearOriginalZoomReason ? 1 : 0, occurrence.replaces_lesson_id, classId));
          if (["EXTRA", "REPLACEMENT"].includes(String(occurrence.type))) statements.push(db.prepare("UPDATE zoom_booking_requests SET status='CANCELLED',provider_status=CASE WHEN provider_meeting_id IS NULL THEN 'CANCELLED' ELSE provider_status END,updated_at=CURRENT_TIMESTAMP WHERE approved_lesson_id=? AND status='BOOKED'").bind(occurrenceId));
          const cancelledWrites = await db.batch(statements);
          if (unclaimedTeamCancellation && Number(cancelledWrites[statements.indexOf(cancellationStatement)].meta.changes) !== 1) return Response.json({ error: "This Teaching Team lesson was claimed or changed during cancellation. Refresh and check the exact lesson.", code: "SHARED_OCCURRENCE_CHANGED" }, { status: 409 });
          console.info("brightpath_cancel_lesson_provider_timing", { occurrence_id: occurrenceId, provider_ms: Math.round(providerRequestMs), status: zoomOccurrenceCleanup.status });
          const cleanup = await deleteOwnedFutureGoogleEvent(occurrenceId, malaysiaNow().date);
          const calendarFeedback = reactivateOriginal ? await lifecycleCalendarFeedback([String(occurrence.replaces_lesson_id)]) : {};
          if (reactivateOriginal) deferLifecycleCalendarSync([String(occurrence.replaces_lesson_id)], "restore_lesson");
          return Response.json({ ok: true, ...calendarFeedback, cancelledOccurrence: { ...occurrence, status: "CANCELLED", reason }, reactivatedOccurrence: reactivateOriginal ? { ...originalToReactivate, status: "ACTIVE", ...(clearOriginalZoomReason ? { reason: null } : {}) } : null, zoomCleanupStatus: zoomOccurrenceCleanup.status, ...(zoomOccurrenceCleanup.status === "FAILED" ? { zoomCleanupWarning: "Lesson cancelled, but the exact Zoom occurrence could not be removed." } : {}), ...calendarCleanupFeedback(cleanup, "Lesson cancelled, but its Google Calendar event could not be removed.") });
        }
        if (await db.prepare("SELECT 1 FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' LIMIT 1").bind(classId).first()) {
          return Response.json({ error: "Select the exact Weekly Slot occurrence to cancel." }, { status: 400 });
        }
        if (lessonDate < String(classRow.start_date) || new Date(`${lessonDate}T00:00:00Z`).getUTCDay() !== Number(classRow.weekly_day)) return Response.json({ error: "This date is not a valid Regular lesson occurrence." }, { status: 400 });
        const replacement = await db.prepare("SELECT id FROM lesson_instances WHERE class_id=? AND type='REPLACEMENT' AND original_occurrence_date=? AND status!='CANCELLED' LIMIT 1").bind(classId, lessonDate).first();
        if (replacement) return Response.json({ error: "This Regular lesson has already been replaced and cannot also be cancelled." }, { status: 409 });
        const existing = await db.prepare("SELECT id, status FROM lesson_instances WHERE class_id=? AND type='REGULAR' AND lesson_date=? LIMIT 1").bind(classId, lessonDate).first<Record<string, unknown>>();
        if (existing) {
          const attendanceConflict = await lessonCancellationConflict(String(existing.id));
          if (attendanceConflict && "error" in attendanceConflict) return Response.json(attendanceConflict, { status: 409 });
          if (existing.status === "COMPLETED" || existing.status === "REPLACED") return Response.json({ error: "This historical lesson state cannot be cancelled." }, { status: 409 });
          const statements = [db.prepare("UPDATE lesson_instances SET status='CANCELLED', reason=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(reason, existing.id)];
          if (attendanceConflict && "safeEmptySessionId" in attendanceConflict) {
            statements.unshift(db.prepare("DELETE FROM attendance_records WHERE attendance_session_id=? AND status='PENDING' AND method IS NULL AND check_in_time IS NULL").bind(attendanceConflict.safeEmptySessionId));
            statements.unshift(db.prepare("UPDATE attendance_sessions SET status='VOID', lesson_note=COALESCE(lesson_note, 'Cancelled before Attendance'), closed_at=CURRENT_TIMESTAMP WHERE id=? AND status='OPEN'").bind(attendanceConflict.safeEmptySessionId));
          }
          await db.batch(statements);
          const cleanup = await deleteOwnedFutureGoogleEvent(String(existing.id), malaysiaNow().date);
          return Response.json({ ok: true, cancelledOccurrence: { ...existing, class_id: classId, class_slot_id: null, type: "REGULAR", status: "CANCELLED", lesson_date: lessonDate }, ...calendarCleanupFeedback(cleanup, "Lesson cancelled, but its Google Calendar event could not be removed.") });
        } else {
          const occurrenceId = id();
          await db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, status, lesson_date, start_time, end_time, reason) VALUES (?, ?, ?, 'REGULAR', 'CANCELLED', ?, ?, ?, ?)").bind(occurrenceId, classId, classRow.teacher_id, lessonDate, classRow.start_time, classRow.end_time, reason).run();
          return Response.json({ ok: true, cancelledOccurrence: { id: occurrenceId, class_id: classId, class_slot_id: null, type: "REGULAR", status: "CANCELLED", lesson_date: lessonDate, start_time: classRow.start_time, end_time: classRow.end_time, reason }, calendarCleanupStatus: "SKIPPED" });
        }
        return Response.json({ ok: true, calendarCleanupStatus: "SKIPPED" });
      }
      case "restore_lesson": {
        const classId = required(body.classId, "Class");
        const classRow = await ensureClassAccess(user, classId);
        const occurrenceId = required(body.occurrenceId, "Lesson occurrence");
        if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user,occurrenceId);
        const occurrence = await db.prepare("SELECT id, class_id, class_slot_id, type, status, lesson_date, start_time, calendar_sync_enabled, replaces_lesson_id FROM lesson_instances WHERE id=? LIMIT 1").bind(occurrenceId).first<Record<string, unknown>>();
        if (!occurrence || String(occurrence.class_id) !== classId) return Response.json({ error: "Lesson occurrence not found for this Class." }, { status: 404 });
        if (occurrence.type !== 'REGULAR') return Response.json({ error: "Cancelled Extra and Replacement lessons require a new booking." }, { status: 409 });
        if (!['ACTIVE', 'CANCELLED'].includes(String(occurrence.status))) return Response.json({ error: "Only a CANCELLED Lesson can be restored." }, { status: 409 });
        const alreadyActive = occurrence.status === "ACTIVE";
        if (occurrence.type === "REGULAR") {
          const replacement = await db.prepare("SELECT id, lesson_date, start_time, end_time FROM lesson_instances WHERE class_id=? AND type='REPLACEMENT' AND status!='CANCELLED' AND (replaces_lesson_id=? OR (replaces_lesson_id IS NULL AND class_slot_id IS NULL AND ? IS NULL AND original_occurrence_date=?)) LIMIT 1").bind(classId, occurrenceId, occurrence.class_slot_id, occurrence.lesson_date).first<Record<string, unknown>>();
          if (replacement) return Response.json({ error: "This lesson already has a Replacement Lesson.", code: "LESSON_HAS_REPLACEMENT", replacement }, { status: 409 });
        }
        if (!alreadyActive) {
          const attendanceConflict = await lessonCancellationConflict(occurrenceId);
          if (attendanceConflict && "error" in attendanceConflict) return Response.json(attendanceConflict, { status: 409 });
          const zoomRestore = await restoreZoomClassOccurrence(classId, String(occurrence.lesson_date), String(occurrence.start_time), text(occurrence.class_slot_id) || undefined);
          if (zoomRestore.status === "FAILED") return Response.json({ error: zoomRestore.error ?? "Zoom could not restore this occurrence. The lesson remains cancelled; retry safely.", code: "ZOOM_OCCURRENCE_RESTORE_FAILED" }, { status: 502 });
          const restoreStatements = [db.prepare("UPDATE lesson_instances SET status='ACTIVE', reason=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='CANCELLED'").bind(occurrenceId)];
          await db.batch(restoreStatements);
        }
        const calendarEligible = String(occurrence.lesson_date) >= malaysiaNow().date
          && Boolean(occurrence.calendar_sync_enabled)
          && (occurrence.type !== "REGULAR" || Boolean(classRow.calendar_sync_enabled));
        if (calendarEligible) deferLifecycleCalendarSync([occurrenceId], "restore_lesson");
        return Response.json({ ok: true, restored: true, ...(alreadyActive ? { unchanged: true } : {}), calendarSync: calendarEligible ? "PENDING" : "SKIPPED" });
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
        let claimOnStart = false;
        let classRow: Record<string, unknown>;
        if (occurrenceId) {
          const occurrence = await measureLookup(() => db.prepare("SELECT * FROM lesson_instances WHERE id=? AND status='ACTIVE' LIMIT 1").bind(occurrenceId).first<Record<string, unknown>>());
          if (!occurrence) return respond({ error: "This lesson occurrence is no longer available." }, { status: 404 });
          if (String(occurrence.class_id) !== classId || String(occurrence.lesson_date) !== lessonDate) return respond({ error: "Select the exact lesson occurrence for Attendance.", code: "OCCURRENCE_IDENTITY_INVALID" }, { status: 409 });
          classId = String(occurrence.class_id);
          const unclaimedTeamAccess = await canManageUnclaimedTeamOccurrence(user, occurrence);
          if (unclaimedTeamAccess && user.role !== "TEACHER") return respond({ error: "Assign an active Teaching Team Teacher to this lesson before opening Attendance.", code: "SHARED_OCCURRENCE_TEACHER_REQUIRED" }, { status: 409 });
          claimOnStart = user.role === "TEACHER" && unclaimedTeamAccess;
          classRow = claimOnStart ? occurrence : user.role === "TEACHER" ? await ensureLessonAttendanceAccess(user, occurrenceId) : { ...await ensureClassAccess(user, classId), ...occurrence };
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
        if (attendanceMode === "QR" && !timing.active) {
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
        if (claimOnStart) {
          const claimWriteStartedAt = performance.now();
          const claimed = await db.prepare(`UPDATE lesson_instances SET teacher_id=?,updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND class_id=? AND status='ACTIVE' AND type='REGULAR' AND teacher_id IS NULL AND substitute_teacher_id IS NULL
              AND EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
                JOIN class_teachers ct ON ct.class_id=c.id JOIN teachers t ON t.id=ct.teacher_id
                WHERE ws.id=lesson_instances.class_slot_id AND ws.class_id=lesson_instances.class_id
                  AND ws.status='ACTIVE' AND ws.assignment_mode='TEAM' AND c.status='ACTIVE' AND ct.teacher_id=? AND t.status='ACTIVE')
              AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))`)
            .bind(user.teacherId, lessonId, classId, user.teacherId).run();
          writeMs += performance.now() - claimWriteStartedAt;
          const current = await measureLookup(() => db.prepare("SELECT teacher_id,substitute_teacher_id,status FROM lesson_instances WHERE id=? LIMIT 1").bind(lessonId).first<Record<string, unknown>>());
          if (Number(claimed.meta.changes) !== 1 && (!current || current.status !== "ACTIVE" || current.teacher_id !== user.teacherId || current.substitute_teacher_id)) return respond({ error: "Another Teaching Team member has already taken this lesson. Refresh and try again.", code: "SHARED_OCCURRENCE_ALREADY_CLAIMED" }, { status: 409 });
          classRow = await ensureLessonAttendanceAccess(user, lessonId);
        }
        const duplicateSessionSql = `SELECT s.id, s.lesson_instance_id, s.class_id, s.teacher_id, s.status, s.lesson_note, s.qr_access_code, s.expires_at, s.closed_at,
          li.type, li.lesson_date, li.start_time, li.end_time, c.name AS class_name,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.attendance_session_id=s.id AND ar.status IN ('PRESENT','LATE')) AS present_count,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.attendance_session_id=s.id) AS total_count,
          (SELECT COUNT(*) FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=s.class_id AND e.status='ACTIVE' AND st.status='ACTIVE') AS roster_count
          FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
          WHERE s.lesson_instance_id=? LIMIT 1`;
        const duplicateSession = await measureLookup(() => db.prepare(duplicateSessionSql).bind(lessonId).first<Record<string, unknown>>());
        if (duplicateSession)
          return respond({
            ok: true,
            existing: true,
            claimedOccurrence: claimOnStart ? classRow : undefined,
            session: {
              ...duplicateSession,
              display_status: duplicateSession.status,
              qr_available: duplicateSession.status === "OPEN" && timing.active ? 1 : 0,
            },
          });
        const sessionId = id();
        const qrToken = randomToken();
        const expiry = malaysiaLessonWindow(lessonDate, startTime, endTime).end.toISOString();
        const roster = occurrenceId ? await measureLookup(() => loadAuthorizedOccurrenceRoster(db,classId)) : await measureLookup(() => loadActiveClassRoster(db, user, classId));
        const actualTeacherId = classRow.substitute_teacher_id ?? classRow.teacher_id;
        // The responsible Teacher may change while roster/token work is awaited.
        // Keep exact Attendance creation conditional on the authorized snapshot.
        const sessionInsert = occurrenceId
          ? db.prepare(`INSERT INTO attendance_sessions (id, lesson_instance_id, class_id, teacher_id, qr_token_hash, qr_access_code, status, expires_at)
              SELECT ?,?,?,?,?,?,'OPEN',? FROM lesson_instances li JOIN classes c ON c.id=li.class_id
              WHERE li.id=? AND li.class_id=? AND li.status='ACTIVE' AND c.status='ACTIVE'
                AND COALESCE(li.teacher_id,'')=? AND COALESCE(li.substitute_teacher_id,'')=?
              ON CONFLICT(lesson_instance_id) DO NOTHING`)
            .bind(sessionId, lessonId, classId, actualTeacherId, await sha256(qrToken), qrToken, expiry, lessonId, classId, classRow.teacher_id ?? "", classRow.substitute_teacher_id ?? "")
          : db.prepare("INSERT INTO attendance_sessions (id, lesson_instance_id, class_id, teacher_id, qr_token_hash, qr_access_code, status, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?)").bind(sessionId, lessonId, classId, actualTeacherId, await sha256(qrToken), qrToken, expiry);
        const statements = [sessionInsert];
        if (createLesson) statements.unshift(db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, lesson_date, start_time, end_time) VALUES (?, ?, ?, 'REGULAR', ?, ?, ?)").bind(lessonId, classId, classRow.teacher_id, lessonDate, startTime, endTime));
        const writeStartedAt = performance.now();
        const writes = await db.batch(statements);
        writeMs += performance.now() - writeStartedAt;
        if (occurrenceId && Number(writes[0].meta.changes) !== 1) {
          if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user, lessonId);
          const existing = await measureLookup(() => db.prepare(duplicateSessionSql).bind(lessonId).first<Record<string, unknown>>());
          if (existing) return respond({ ok: true, existing: true, claimedOccurrence: claimOnStart ? classRow : undefined, session: { ...existing, display_status: existing.status, qr_available: existing.status === "OPEN" && timing.active ? 1 : 0 } });
          return respond({ error: "This lesson assignment or state changed before Attendance opened. Refresh and try again.", code: "ATTENDANCE_OCCURRENCE_CHANGED" }, { status: 409 });
        }
        const calendarStartedAt = performance.now();
        const sync = await syncLessonToGoogle(lessonId);
        calendarMs = performance.now() - calendarStartedAt;
        const url = new URL(request.url);
        const projectedRoster = roster.results.map((student) => ({ id: student.student_id, english_full_name: student.english_full_name, status: "PENDING", method: null, check_in_time: null }));
        return respond({ ok: true, claimedOccurrence: claimOnStart ? classRow : undefined, ...calendarSyncFeedback(sync), sessionId, qrUrl: `${url.origin}/qr?token=${qrToken}`, roster: projectedRoster, session: { id: sessionId, lesson_instance_id: lessonId, class_id: classId, teacher_id: actualTeacherId, status: "OPEN", display_status: "OPEN", lesson_note: null, qr_access_code: qrToken, qr_available: attendanceMode === "QR" ? 1 : 0, class_name: classRow.class_name ?? classRow.name ?? "Class", type: lessonType, lesson_date: lessonDate, start_time: startTime, end_time: endTime, present_count: 0, roster_count: Number(roster.results.length), roster: projectedRoster } }, { status: 201 });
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
        if (targetOccurrenceId) {
          const occurrence = await db.prepare("SELECT id, class_id, type, lesson_date, start_time, end_time FROM lesson_instances WHERE id=? AND status='ACTIVE' LIMIT 1").bind(targetOccurrenceId).first<Record<string, unknown>>();
          if (!occurrence) return Response.json({ error: "This lesson occurrence is no longer available." }, { status: 404 });
          targetClassId = String(occurrence.class_id);
          targetClass = await ensureClassAccess(user, targetClassId);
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
        if (createLesson) statements.push(db.prepare("INSERT INTO lesson_instances (id, class_id, teacher_id, type, lesson_date, start_time, end_time) VALUES (?, ?, ?, 'REGULAR', ?, ?, ?)").bind(targetLessonId, targetClassId, targetClass.teacher_id, targetDate, targetStart, targetEnd));
        statements.push(db.prepare("DELETE FROM attendance_records WHERE attendance_session_id=?").bind(sessionId));
        statements.push(
          db
            .prepare(
              `UPDATE attendance_sessions SET lesson_instance_id=?, class_id=?, teacher_id=?, qr_token_hash=?, qr_access_code=?, expires_at=?
          WHERE id=? AND status='OPEN'`,
            )
            .bind(targetLessonId, targetClassId, targetClass.teacher_id, await sha256(qrToken), qrToken, expiry, sessionId),
        );
        if (session.type === "REGULAR" && session.lesson_instance_id !== targetLessonId) statements.push(db.prepare("UPDATE lesson_instances SET status='CANCELLED', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'").bind(session.lesson_instance_id));
        await db.batch(statements);
        const sync = createLesson ? await syncLessonToGoogle(targetLessonId) : await syncLessonToGoogle(String(targetOccurrenceId));
        return Response.json({ ok: true, ...calendarSyncFeedback(sync), sessionId, qrTokenRegenerated: true });
      }
      case "session_roster": {
        const sessionId = required(body.sessionId, "Session");
        const result = await sessionRosterStatement(db, user, sessionId).all<Record<string, unknown>>();
        if (!result.results.length) return Response.json({ error: "Open session not found or access denied." }, { status: 404 });
        return Response.json({ roster: projectSessionRoster(result.results), lessonNote: result.results[0].lesson_note ?? "" });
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
        const status = ["PRESENT", "ABSENT", "LEAVE", "LATE", "PENDING"].includes(String(body.status)) ? String(body.status) : "PENDING";
        const studentIds = Array.isArray(body.studentIds) ? body.studentIds.map(String) : [required(body.studentId, "Student")];
        const statements = studentIds.flatMap((studentId) => [attendanceCorrectionAudit(db, user, sessionId, studentId, status), db.prepare(
          `INSERT INTO attendance_records (id, attendance_session_id, student_id, class_id, student_name_snapshot, status, method, check_in_time)
          SELECT ?, ats.id, st.id, ats.class_id, st.english_full_name, ?, 'MANUAL_CORRECTION',
            CASE WHEN ? IN ('PRESENT','LATE') THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END
          FROM attendance_sessions ats
          JOIN classes c ON c.id=ats.class_id AND c.status='ACTIVE'
          JOIN enrolments e ON e.class_id=ats.class_id AND e.student_id=? AND e.status='ACTIVE'
          JOIN students st ON st.id=e.student_id AND st.status='ACTIVE'
          WHERE ats.id=? AND ats.status='OPEN' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR ats.teacher_id=?)
          ON CONFLICT(attendance_session_id, student_id) DO UPDATE SET
            status=excluded.status,
            method=CASE WHEN attendance_records.method='QR' THEN attendance_records.method ELSE 'MANUAL_CORRECTION' END,
            check_in_time=CASE WHEN attendance_records.method='QR' THEN attendance_records.check_in_time ELSE excluded.check_in_time END,
            updated_at=CURRENT_TIMESTAMP`,
        ).bind(id(), status, status, studentId, sessionId, user.role, user.teacherId, user.teacherId)]);
        statements.push(sessionRosterStatement(db, user, sessionId));
        const writeStartedAt = performance.now();
        const results = await db.batch(statements);
        writeMs = performance.now() - writeStartedAt;
        const rosterRows = results.at(-1)?.results as Record<string, unknown>[];
        if (!rosterRows.length) return respond({ error: "Open session not found or access denied." }, { status: 404 });
        return respond({ ok: true, roster: projectSessionRoster(rosterRows) });
      }
      case "save_lesson_note": {
        const sessionId = required(body.sessionId, "Session");
        const note = text(body.lessonNote);
        const updated = await db.prepare(`UPDATE attendance_sessions SET lesson_note=?
          WHERE id=? AND status='OPEN' AND EXISTS (
            SELECT 1 FROM classes c WHERE c.id=attendance_sessions.class_id AND c.status='ACTIVE'
            AND (?='MAIN_ADMIN' OR c.teacher_id=? OR attendance_sessions.teacher_id=?))`).bind(note || null, sessionId, user.role, user.teacherId, user.teacherId).run();
        if (!updated.meta.changes) return Response.json({ error: "Open session not found or access denied." }, { status: 404 });
        return Response.json({ ok: true, lessonNote: note });
      }
      case "edit_closed_attendance": {
        const sessionId = required(body.sessionId, "Session");
        const session = await db.prepare("SELECT id, class_id, status FROM attendance_sessions WHERE id=? LIMIT 1").bind(sessionId).first<Record<string, unknown>>();
        if (!session || session.status !== "CLOSED") return Response.json({ error: "Finalized Attendance was not found." }, { status: 404 });
        await ensureClassLifecycleAccess(user, String(session.class_id));
        const updates = Array.isArray(body.records) ? body.records as Record<string, unknown>[] : [];
        if (!updates.length) return Response.json({ error: "At least one Student attendance status is required." }, { status: 400 });
        const validStatuses = new Set(["PRESENT", "ABSENT", "LEAVE", "LATE"]);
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
        const note = required(body.lessonNote, "Lesson Note");
        const session = await db.prepare("SELECT class_id, lesson_instance_id FROM attendance_sessions WHERE id=? AND status='OPEN'").bind(sessionId).first<Record<string, unknown>>();
        if (!session) return Response.json({ error: "Open session not found." }, { status: 404 });
        if (user.role === "TEACHER") await ensureLessonAttendanceAccess(user, String(session.lesson_instance_id));
        else await ensureClassAccess(user, String(session.class_id));
        const results = await db.batch([
          db.prepare(`INSERT INTO attendance_records (id, attendance_session_id, student_id, class_id, student_name_snapshot, status, method)
            SELECT lower(hex(randomblob(16))), ?, st.id, ?, st.english_full_name, 'ABSENT', 'FINALIZED'
            FROM students st JOIN enrolments e ON e.student_id=st.id
            WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE'
            ON CONFLICT(attendance_session_id, student_id) DO NOTHING`).bind(sessionId, session.class_id, session.class_id),
          db.prepare("UPDATE attendance_records SET status='ABSENT', method=COALESCE(method, 'FINALIZED'), updated_at=CURRENT_TIMESTAMP WHERE attendance_session_id=? AND status='PENDING'").bind(sessionId),
          db.prepare("UPDATE attendance_sessions SET lesson_note=?, status='CLOSED', closed_at=CURRENT_TIMESTAMP WHERE id=? AND status='OPEN'").bind(note, sessionId),
          db.prepare("UPDATE lesson_instances SET status='COMPLETED', updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(session.lesson_instance_id),
          ...closedAttendanceProjection(db, sessionId),
        ]);
        return Response.json({ ok: true, session: results[4].results[0], records: results[5].results, lessonNote: note });
      }
      default:
        return Response.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof Response) return error;
    const message = error instanceof Error ? error.message : "Unable to complete the action.";
    const safeMessage = /constraint|bind message|prepared statement|postgres|foreign key|syntax error/i.test(message)
      ? operation === "remove_class"
        ? "Zoom cleanup is incomplete, so this Class was not archived. Please retry Archive."
        : operation === "restore_class"
          ? "Provider reconciliation is incomplete, so this Class remains archived. Please retry Restore."
          : "Unable to save this change. Please check the details and try again."
      : message;
    return Response.json(
      {
        error: message.includes("UNIQUE") ? "That record already exists." : safeMessage,
      },
      { status: 400 },
    );
  } finally {
    const measured = new Set(["add_student", "edit_student", "archive_student", "bulk_students", "enrol_student", "remove_enrolment", "add_class", "edit_class", "add_extra_lesson", "start_session", "session_roster", "qr_checkin", "set_attendance", "save_lesson_note", "close_session", "edit_closed_attendance"]);
    if (measured.has(operation)) console.info("brightpath_operation_timing", { operation, auth_ms: Math.round(authMs), total_ms: Math.round(performance.now() - startedAt) });
  }
}
