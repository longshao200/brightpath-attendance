import { qrWindow } from "@/lib/lesson-qr";
import { restoredZoomLessonProjection } from "@/lib/zoom-restore-provider";
import { zoomSeriesReferenceSql } from "@/lib/zoom-slot-reference.mjs";
import { lessonCalendarState, classCalendarStatus } from "@/lib/lesson-calendar-state.mjs";
import { getDb, requireUser } from "@/lib/server-auth";
import { addIsoDays as addDays } from "@/lib/lesson-time";
import { lessonPlatformTypeSql, lessonPlatformOtherNameSql } from "@/lib/lesson-platform.mjs";
import { listRemovedAttendance } from "@/lib/attendance-removal";
import { withTeacherLabelColor } from "@/lib/teacher-label-colors.server";
import { loadActiveClassRoster } from "@/lib/app-api/rosters";
import { malaysiaNow, groupRows, buildEffectiveOccurrences, buildAttendanceLessons } from "@/lib/app-api/occurrences";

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
          WHEN EXISTS(SELECT 1 FROM lesson_instances li LEFT JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id WHERE li.class_id=c.id AND li.lesson_date>=CURRENT_DATE AND li.status='ACTIVE' AND li.calendar_sync_enabled=1 AND (l.id IS NULL OR l.sync_status='PENDING') AND NOT EXISTS(SELECT 1 FROM audit_logs lent WHERE lent.id='zoom-extra-source:'||li.id)) THEN 'SYNCING'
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
              WHEN EXISTS(SELECT 1 FROM lesson_instances li LEFT JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id WHERE li.class_id=c.id AND li.lesson_date>=CURRENT_DATE AND li.status='ACTIVE' AND li.calendar_sync_enabled=1 AND (l.id IS NULL OR l.sync_status='PENDING') AND NOT EXISTS(SELECT 1 FROM audit_logs lent WHERE lent.id='zoom-extra-source:'||li.id)) THEN 'SYNCING'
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
        MAX(COALESCE(li.platform_type,hws.platform_type,c.platform_type)) AS platform_type, MAX(lr.status) AS recording_status, MAX(lr.links_json) AS recording_links, MAX(lr.candidates_json) AS recording_candidates,
        SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present_count,
        SUM(CASE WHEN ar.status IN ('ABSENT','LEAVE') THEN 1 ELSE 0 END) AS absent_count,
        SUM(CASE WHEN ar.status='LEAVE' THEN 1 ELSE 0 END) AS leave_count,
        SUM(CASE WHEN ar.status='LATE' THEN 1 ELSE 0 END) AS late_count,
        COUNT(ar.id) AS total_count
        FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
        LEFT JOIN teachers t ON t.id=s.teacher_id LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id
        LEFT JOIN class_weekly_slots hws ON hws.id=li.class_slot_id AND hws.class_id=li.class_id
        LEFT JOIN lesson_recordings lr ON lr.lesson_instance_id=li.id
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
          `SELECT li.id, li.class_id, li.class_slot_id, li.teacher_id, li.substitute_teacher_id, li.substitute_reason, li.type, li.status, li.lesson_date, li.start_time, li.end_time, li.original_occurrence_date, li.replaces_lesson_id, li.reason, li.calendar_sync_enabled, li.team_assignment,
        (SELECT z.status FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS zoom_booking_status,
        (SELECT z.provider_status FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS zoom_provider_status,
        (SELECT z.provider_meeting_id FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS provider_meeting_id,
        (SELECT z.provider_account_key FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS provider_account_key,
        (SELECT z.id FROM zoom_booking_requests z WHERE z.approved_lesson_id=li.id AND z.status='BOOKED' LIMIT 1) AS booking_id,
        c.name AS class_name, c.subject, ${lessonPlatformTypeSql()} AS platform_type, ${lessonPlatformOtherNameSql()} AS platform_other_name, li.platform_type AS lesson_platform_type, CASE WHEN li.type='REPLACEMENT' AND EXISTS(SELECT 1 FROM audit_logs soft WHERE soft.id='zoom-soft-replace:'||li.id AND soft.action='ZOOM_SOFT_REPLACE') THEN 1 ELSE 0 END AS zoom_soft_replacement, CASE WHEN li.type='EXTRA' AND li.status='CANCELLED' AND EXISTS(SELECT 1 FROM zoom_booking_requests rz WHERE rz.approved_lesson_id=li.id AND rz.lesson_type='EXTRA' AND rz.provider_meeting_kind='RECURRING' AND rz.status='BOOKED') THEN 1 ELSE 0 END AS zoom_soft_cancelled, CASE WHEN li.type='EXTRA' AND EXISTS(SELECT 1 FROM zoom_booking_requests rz WHERE rz.approved_lesson_id=li.id AND rz.lesson_type='EXTRA' AND rz.provider_meeting_kind='RECURRING' AND rz.status='BOOKED') THEN 1 ELSE 0 END AS zoom_extra_recurring, CASE WHEN li.team_assignment=1 THEN 'Teaching Team' ELSE t.english_name END AS teacher_name, st.english_name AS substitute_teacher_name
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
    const [accessibleSlots, accessibleClassTeachers, accessibleSlotTeachers, accessibleSlotProviderMappings, accessibleLegacyZoomMappings, teacherZoomAccess, calendarLinks, calendarConnections, removedAttendance] = await Promise.all([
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
        AND ((zcm.provider_account_key=pm.provider_account_key AND (zcm.zoom_meeting_id=pm.external_resource_id OR ${zoomSeriesReferenceSql('pm.external_resource_id', 'zcm.zoom_meeting_id', 's.id')})) OR (zcm.class_slot_id=s.id AND (pm.external_resource_id IS NULL OR pm.external_resource_id='slot:'||s.id)))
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
      authorizedClassIds.length ? db.prepare(`SELECT l.lesson_instance_id,l.teacher_id,l.google_calendar_id,l.google_event_id,l.sync_status,l.last_error_code,l.updated_at
        FROM lesson_calendar_links l JOIN lesson_instances li ON li.id=l.lesson_instance_id WHERE li.class_id IN (${authorizedClassIds.map(()=>"?").join(",")})`)
        .bind(...authorizedClassIds).all<Record<string,unknown>>() : Promise.resolve({results:[]}),
      db.prepare("SELECT teacher_id,calendar_id,calendar_sync_default_enabled FROM teacher_calendar_connections WHERE provider='GOOGLE'").all<Record<string,unknown>>(),
      user.role === "MAIN_ADMIN" ? listRemovedAttendance(db) : Promise.resolve([]),
    ]);
    const relationshipQueriesCompletedAt = performance.now();
    const rawOccurrences = buildEffectiveOccurrences(classes.results as Record<string, unknown>[], upcomingInstances.results as Record<string, unknown>[], accessibleSlots.results, today, selectedWeekStart, selectedWeekEnd);
    const classById = new Map((classes.results as Record<string,unknown>[]).map((row) => [row.id, row]));
    const slotById = new Map(accessibleSlots.results.map((row) => [row.id, row]));
    const teamByClass = groupRows(accessibleClassTeachers.results, (row) => row.class_id);
    const linksByLesson = groupRows(calendarLinks.results, (row) => row.lesson_instance_id);
    // Calendar state reads a lesson's own links and, for a Replacement, its original's.
    const lessonLinks = (lesson: Record<string,unknown>) => [...new Set([String(lesson.id ?? lesson.occurrence_id), String(lesson.replaces_lesson_id)])].flatMap((id) => linksByLesson.get(id) ?? []);
    const effectiveOccurrences: Record<string,unknown>[] = (await restoredZoomLessonProjection(rawOccurrences)).map((lesson) => ({...lesson, ...lessonCalendarState(lesson,
      classById.get(lesson.class_id) ?? {},
      slotById.get(lesson.class_slot_id), teamByClass.get(String(lesson.class_id)) ?? [],
      calendarConnections.results, lessonLinks(lesson))}));
    const occurrencesByClass = groupRows(effectiveOccurrences, (lesson) => lesson.class_id);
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
          calendar_sync_status: classCalendarStatus(row.calendar_sync_enabled,(occurrencesByClass.get(String(row.id)) ?? []).filter((lesson)=>String(lesson.lesson_date)>=today)), shared_teacher_view: user.role === "TEACHER", teaching_team_ids: accessibleClassTeachers.results.filter((member) => member.class_id === row.id).map((member) => String(member.teacher_id))})),
        removedClasses: syncActiveRosterCount(removedClasses.results as Record<string, unknown>[]),
        classStudents: classStudentRows,
        classTeachers: accessibleClassTeachers.results,
        weeklySlots: accessibleSlots.results,
        slotTeachers: accessibleSlotTeachers.results,
        slotProviderMappings: accessibleSlotProviderMappings.results,
        legacyZoomMappings: accessibleLegacyZoomMappings.results,
        upcoming,
        attendanceLessons,
        sessions: sessionRows,
        history: history.results,
        historyRecords: historyRecords.results,
        removedAttendance,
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