import { withDatabaseTimings, withoutDatabaseTimings } from '@/lib/database-operation-timing';
import { notifyPendingZoomBooking } from "@/lib/zoom-booking-email";
import { zoomLifecycleStatus } from "@/lib/zoom-lifecycle-v3";
import { zoomLifecycleV3Enabled } from '@/lib/zoom-api';
import { bookZoomReplacement } from "@/lib/zoom-replacement-booking-lifecycle";
import {restoredZoomLessonProjection} from "@/lib/zoom-restore-provider";
import { lessonCalendarState } from "@/lib/lesson-calendar-state.mjs";
import { syncLessonToGoogle } from "@/lib/google-calendar-sync";
import { lessonCalendarSyncRequested } from "@/lib/lesson-calendar-preference.mjs";
import { env, waitUntil } from "cloudflare:workers";
import { getDb, requireUser } from "@/lib/server-auth";
import { capacityConflict, validateZoomBookingInput } from "@/lib/zoom-scheduling.mjs";
import { eligibleZoomReplacementLessons } from "@/lib/zoom-replacement-booking.mjs";
import { withZoomAccountLabel } from "@/lib/zoom-account-occupancy.mjs";
import { ZOOM_PROVIDER_ACCOUNTS } from "@/lib/zoom-provider-accounts.mjs";
import { createOrVerifyZoomBookingMeeting } from "@/lib/zoom-one-off-booking";
import { getZoomAccessToken, getZoomMeeting, ZoomApiError, type ZoomProviderAccountKey } from "@/lib/zoom-api";
import { attendanceSessionForOccurrence } from "@/lib/attendance-occurrence.mjs";
import { zoomAttendanceState, zoomMeetingJoinUrl } from "@/lib/zoom-schedule-projection.mjs";
import { zoomBookingTeacherScope, zoomBookableClassScope } from "@/lib/zoom-schedule-permissions.mjs";
import { lessonPlatformTypeSql } from "@/lib/lesson-platform.mjs";

type Row = Record<string, unknown>;
type User = Awaited<ReturnType<typeof requireUser>>;

const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const addDays = (date: string, days: number) => { const next = new Date(`${date}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + days); return next.toISOString().slice(0, 10); };
const capacity = () => Math.max(1, Number((env as unknown as Record<string, unknown>).ZOOM_SCHEDULING_CAPACITY ?? 1) || 1);
const malaysiaToday = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};

async function authorize(user: User) {
  if (user.role === "MAIN_ADMIN") return;
  if (!user.teacherId) throw new Response(JSON.stringify({ error: "Zoom Schedule access denied." }), { status: 403 });
  const teacher = await getDb().prepare("SELECT zoom_scheduling_enabled FROM teachers WHERE id=? AND status='ACTIVE' LIMIT 1").bind(user.teacherId).first<Row>();
  if (!teacher || Number(teacher.zoom_scheduling_enabled) !== 1) throw new Response(JSON.stringify({ error: "Zoom Schedule access denied." }), { status: 403 });
}

function weekBounds(request: Request) {
  const requested = new URL(request.url).searchParams.get("weekStart") ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requested)) throw new Error("Invalid week.");
  const weekday = new Date(`${requested}T00:00:00Z`).getUTCDay();
  const start = addDays(requested, -((weekday + 6) % 7));
  return { start, end: addDays(start, 6) };
}

async function scheduleRows(start: string, end: string, user: User, calendarMetadata = true) {
  const db = getDb();
  const v3=typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled();
  const [classes, lessons, bookings, teachers, classTeachers] = await Promise.all([
    db.prepare(`SELECT c.id,c.name,c.subject,c.calendar_sync_enabled,ws.assignment_mode,CASE WHEN ws.assignment_mode='TEAM' THEN NULL ELSE COALESCE(st.teacher_id,CASE WHEN ws.id IS NULL OR ws.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id,
      COALESCE(ws.weekday,c.weekly_day) AS weekly_day,COALESCE(ws.start_date,c.start_date) AS start_date,
      COALESCE(ws.start_time,c.start_time) AS start_time,COALESCE(ws.end_time,c.end_time) AS end_time,
      CASE WHEN ws.assignment_mode='TEAM' THEN 'Teaching Team' ELSE COALESCE(wt.english_name,CASE WHEN ws.id IS NULL OR ws.assignment_mode='LEGACY' THEN t.english_name END) END AS teacher_name,ws.id AS class_slot_id,
      COALESCE(pm.provider_account_key,m.provider_account_key) AS provider_account_key,m.zoom_meeting_id,
      CASE WHEN ?='MAIN_ADMIN' OR c.teacher_id=?
        OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
        OR EXISTS (SELECT 1 FROM class_teachers ct2 WHERE ct2.class_id=c.id AND ct2.teacher_id=?)
      THEN 1 ELSE 0 END AS can_request_booking
      FROM classes c LEFT JOIN teachers t ON t.id=c.teacher_id
      LEFT JOIN class_weekly_slots ws ON ws.class_id=c.id AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'
      LEFT JOIN class_slot_teachers st ON st.slot_id=ws.id
      LEFT JOIN teachers wt ON wt.id=st.teacher_id
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
      LEFT JOIN zoom_class_mappings m ON m.class_id=c.id AND m.class_slot_id=ws.id AND m.disposition='LINKED'
      WHERE c.status='ACTIVE' AND (ws.id IS NOT NULL OR (c.platform_type='ZOOM' AND NOT EXISTS (SELECT 1 FROM class_weekly_slots any_ws WHERE any_ws.class_id=c.id AND any_ws.status='ACTIVE')))
      ORDER BY c.name,weekly_day,start_time`).bind(user.role,user.teacherId,user.teacherId,user.teacherId).all<Row>(),
    db.prepare(`SELECT li.id,li.id AS occurrence_id,li.class_id,li.class_slot_id,li.teacher_id,li.substitute_teacher_id,li.substitute_reason,li.type,li.status,li.lesson_date,li.start_time,li.end_time,li.original_occurrence_date,li.replaces_lesson_id,li.reason,li.calendar_sync_enabled,li.updated_at,li.created_at,
      c.name AS class_name,c.subject,t.english_name AS regular_teacher_name,t.english_name AS teacher_name,st.english_name AS substitute_teacher_name,
      ats.id AS attendance_session_id,ats.status AS attendance_status,
      CASE WHEN li.type='REGULAR' THEN COALESCE(pm.provider_account_key,m.provider_account_key) ELSE booking.provider_account_key END AS provider_account_key,
      CASE WHEN li.type='REGULAR' THEN m.zoom_meeting_id ELSE booking.provider_meeting_id END AS zoom_meeting_id,
      CASE WHEN li.type='REGULAR' THEN NULL ELSE booking.provider_meeting_id END AS provider_meeting_id,
      booking.id AS booking_id,booking.status AS booking_status
      FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN teachers t ON t.id=li.teacher_id LEFT JOIN teachers st ON st.id=li.substitute_teacher_id
      LEFT JOIN attendance_sessions ats ON ats.lesson_instance_id=li.id
      LEFT JOIN zoom_class_mappings m ON m.class_id=c.id AND (m.class_slot_id=li.class_slot_id OR (m.class_slot_id IS NULL AND li.class_slot_id IS NULL)) AND m.disposition='LINKED'
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=li.class_slot_id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
      LEFT JOIN zoom_booking_requests booking ON booking.approved_lesson_id=li.id AND booking.status='BOOKED'
      WHERE c.status='ACTIVE' AND (li.platform_type='ZOOM' OR (li.platform_type IS NULL AND (c.platform_type='ZOOM' OR EXISTS (SELECT 1 FROM class_weekly_slots zoom_ws WHERE zoom_ws.id=li.class_slot_id AND zoom_ws.platform_type='ZOOM')))) AND ((li.lesson_date>=? AND li.lesson_date<=?) ${v3 ? "OR (li.original_occurrence_date>=? AND li.original_occurrence_date<=? AND li.type='REGULAR')" : ''}) ORDER BY li.lesson_date,li.start_time`).bind(...(v3?[start,end,start,end]:[start,end])).all<Row>(),
    db.prepare(`SELECT z.*,c.name AS class_name,c.subject,t.english_name AS teacher_name
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id LEFT JOIN teachers t ON t.id=z.teacher_id
      WHERE c.status='ACTIVE' AND z.lesson_date>=? AND z.lesson_date<=? AND z.status IN ('PENDING','BOOKED') ORDER BY z.lesson_date,z.start_time`).bind(start, end).all<Row>(),
    calendarMetadata ? db.prepare("SELECT id,english_name,EXISTS(SELECT 1 FROM teacher_calendar_connections tc WHERE tc.teacher_id=teachers.id) AS calendar_connected,COALESCE((SELECT tc.calendar_sync_default_enabled FROM teacher_calendar_connections tc WHERE tc.teacher_id=teachers.id),0) AS calendar_sync_default_enabled FROM teachers WHERE status='ACTIVE' ORDER BY english_name").all<Row>() : Promise.resolve({results:[]}),
    calendarMetadata ? db.prepare(`SELECT ct.class_id,ct.teacher_id,t.english_name AS teacher_name
      FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
      JOIN classes c ON c.id=ct.class_id
      WHERE c.status='ACTIVE' AND t.status='ACTIVE'
        AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers access WHERE access.class_id=c.id AND access.teacher_id=?))
      ORDER BY ct.class_id,t.english_name`).bind(user.role,user.teacherId,user.teacherId).all<Row>() : Promise.resolve({results:[]}),
  ]);
  const authorizedIds=classes.results.filter((row)=>Boolean(row.can_request_booking)).map((row)=>String(row.id));
  // These reads depend only on the rows above, not on one another. Keep the
  // same authoritative queries without three sequential database round trips.
  const [lessonRows, links, connections] = await Promise.all([
    restoredZoomLessonProjection(lessons.results),
    calendarMetadata && authorizedIds.length ? db.prepare(`SELECT l.* FROM lesson_calendar_links l JOIN lesson_instances li ON li.id=l.lesson_instance_id
      WHERE li.class_id IN (${authorizedIds.map(()=>"?").join(",")})`).bind(...authorizedIds).all<Row>() : Promise.resolve({results:[]}),
    calendarMetadata ? db.prepare("SELECT teacher_id,calendar_id,calendar_sync_default_enabled FROM teacher_calendar_connections WHERE provider='GOOGLE'").all<Row>() : Promise.resolve({results:[]}),
  ]);
  const attendanceSessions = lessonRows.filter((row) => row.attendance_session_id).map((row) => ({
    id: row.attendance_session_id,
    lesson_instance_id: row.occurrence_id,
    status: row.attendance_status,
  }));
  const items: Row[] = [];
  for (const classRow of classes.results) {
    for (let date = start; date <= end; date = addDays(date, 1)) {
      if (date < String(classRow.start_date) || new Date(`${date}T00:00:00Z`).getUTCDay() !== Number(classRow.weekly_day)) continue;
      const regular = lessonRows.find((row) => row.class_id === classRow.id && row.type === "REGULAR" && String(row.lesson_date) === date && String(row.class_slot_id ?? "") === String(classRow.class_slot_id ?? ""));
      if(v3&&!regular&&lessonRows.some(row=>row.type==='REGULAR'&&row.class_id===classRow.id&&String(row.class_slot_id??'')===String(classRow.class_slot_id??'')&&row.original_occurrence_date===date))continue;
      items.push({
        id: regular?.id ?? `regular:${classRow.id}:${String(classRow.class_slot_id ?? "legacy")}:${date}`, occurrence_id: regular?.id ?? null, class_id: classRow.id, class_slot_id: classRow.class_slot_id, class_name: classRow.name, subject: classRow.subject,
        teacher_id: regular ? regular.teacher_id : classRow.teacher_id, teacher_name: regular?.teacher_name ?? classRow.teacher_name,
        calendar_sync_enabled: regular?.calendar_sync_enabled ?? classRow.calendar_sync_enabled,
        created_at: regular?.created_at, updated_at: regular?.updated_at,
        zoom_soft_cancelled:regular?.zoom_soft_cancelled,
        type: "REGULAR", status: regular?.status ?? "ACTIVE", lesson_date: date,
        start_time: regular?.start_time ?? classRow.start_time, end_time: regular?.end_time ?? classRow.end_time,
        provider_account_key: regular?.provider_account_key ?? classRow.provider_account_key, zoom_meeting_id: regular?.zoom_restore_state ? regular.zoom_meeting_id : regular?.zoom_meeting_id ?? classRow.zoom_meeting_id,
        attendance_state: zoomAttendanceState(regular ?? { status: "ACTIVE", lesson_date: date, start_time: classRow.start_time, end_time: classRow.end_time }, attendanceSessions),
        attendance_status: attendanceSessionForOccurrence(regular, attendanceSessions)?.status ?? null,
        attendance_session_id: attendanceSessionForOccurrence(regular, attendanceSessions)?.id ?? null,
        booking_status: regular?.booking_status ?? null, booking_id: regular?.booking_id ?? null,
        session_id: attendanceSessionForOccurrence(regular, attendanceSessions)?.id ?? null,
        is_ongoing: regular?.is_ongoing ?? 0,
        regular_teacher_name: regular?.regular_teacher_name ?? classRow.teacher_name,
        substitute_teacher_id: regular?.substitute_teacher_id, substitute_teacher_name: regular?.substitute_teacher_name,
        can_request_booking: classRow.can_request_booking,
      });
    }
  }
  items.push(...lessonRows.filter((row) => row.type !== "REGULAR" || (String(row.lesson_date)>=start&&String(row.lesson_date)<=end&&!items.some(item=>item.occurrence_id===row.id))).map((row) => ({
    ...row,
    attendance_state: zoomAttendanceState(row, attendanceSessions),
    can_request_booking: classes.results.find((classRow) => classRow.id === row.class_id)?.can_request_booking ?? 0,
  })));
  const approvedLessonIds = new Set(lessonRows.map((row) => String(row.id)));
  items.push(...bookings.results.filter((row) => row.status === "PENDING" || !approvedLessonIds.has(String(row.approved_lesson_id))).map((row) => ({
    ...row, can_request_booking:classes.results.find(classRow=>classRow.id===row.class_id)?.can_request_booking ?? 0, id: `booking:${row.id}`, booking_id: row.id, type: row.status === "PENDING" ? "PENDING" : row.lesson_type, booking_type: row.lesson_type,
  })));
  // Soft Cancel releases only the exact BrightPath occurrence. Zoom remains
  // externally scheduled; it is not a second BrightPath reservation.
  const providerReservations: Row[]=[];
  const calendarItems=items.filter(item => !["CANCELLED","REPLACED","REJECTED"].includes(String(item.status))).map((item)=>{
    const rule=classes.results.find((row)=>row.id===item.class_id && String(row.class_slot_id??"")===String(item.class_slot_id??"")) ?? classes.results.find((row)=>row.id===item.class_id);
    if(!calendarMetadata||!rule?.can_request_booking)return item;
    return {...item,...lessonCalendarState(item,rule,{assignment_mode:rule.assignment_mode},classTeachers.results.map((member)=>({...member,teacher_status:"ACTIVE"})),connections.results,links.results)};
  });
  return { classes: classes.results.map((row) => ({ ...row, can_request_booking: row.can_request_booking })), items: calendarItems.map(withZoomAccountLabel), providerReservations, bookings: bookings.results, teachers: teachers.results, classTeachers: classTeachers.results };
}

async function replacementSourceRows(user: User) {
  const today = malaysiaToday();
  const windowEnd = addDays(today, 55);
  const rows = await getDb().prepare(`SELECT li.id,li.class_id,li.class_slot_id,li.type,li.status,li.lesson_date,li.start_time,li.end_time,
      c.name AS class_name,c.subject,c.teacher_id,t.english_name AS teacher_name,
      EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status='CLOSED') AS attendance_finalized,
      EXISTS(SELECT 1 FROM lesson_instances replacement WHERE replacement.class_id=li.class_id AND replacement.type='REPLACEMENT' AND replacement.status!='CANCELLED' AND (replacement.replaces_lesson_id=li.id OR (replacement.replaces_lesson_id IS NULL AND li.class_slot_id IS NULL AND replacement.class_slot_id IS NULL AND replacement.original_occurrence_date=li.lesson_date))) AS has_replacement,
      EXISTS(SELECT 1 FROM zoom_booking_requests booking WHERE booking.class_id=li.class_id AND booking.lesson_type='REPLACEMENT' AND booking.status IN ('PENDING','BOOKED') AND (booking.original_lesson_id=li.id OR (booking.original_lesson_id IS NULL AND booking.original_occurrence_date=li.lesson_date))) AS has_open_replacement_booking
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN teachers t ON t.id=li.teacher_id
    WHERE c.status='ACTIVE' AND li.type='REGULAR' AND li.lesson_date>=? AND li.lesson_date<=?
      AND (?='MAIN_ADMIN' OR ${zoomBookingTeacherScope})
    ORDER BY li.lesson_date,li.start_time,li.id`).bind(today, windowEnd, user.role, user.teacherId, user.teacherId, user.teacherId).all<Row>();
  const eligible: Row[] = eligibleZoomReplacementLessons(rows.results, today, windowEnd);
  const verified=new Map<string,Row>();
  // The exact same eligibility predicates are evaluated in bounded sets instead
  // of one transaction/connection per future Regular occurrence.
  for(let offset=0;offset<eligible.length;offset+=64){
    const ids=eligible.slice(offset,offset+64).map(row=>String(row.id));
    const result=await eligibleOriginalLessons(ids);
    for(const row of result.results)if(!verified.has(String(row.id)))verified.set(String(row.id),{...row,original_platform_type:'ZOOM'});
    const nonZoom=await nonZoomOriginalLessons(ids.filter(id=>!verified.has(id)));
    for(const row of nonZoom.results)if(!verified.has(String(row.id)))verified.set(String(row.id),row);
  }
  return eligible.flatMap(row=>{const original=verified.get(String(row.id));return original?[{...row,...original}]:[];});
}

/**
 * A non-Zoom Regular may be replaced by a Zoom lesson through a request: approval creates one
 * new meeting and never touches a provider source (the original has no Zoom resource).
 */
async function nonZoomOriginalLessons(lessonIds: string[], classId = "", ignoredBookingId = "") {
  if (!lessonIds.length) return { results: [] as Row[] };
  return getDb().prepare(`SELECT li.id,li.class_id,li.class_slot_id,li.lesson_date,li.start_time,li.end_time,li.status,
      ${lessonPlatformTypeSql()} AS original_platform_type,NULL AS original_provider_account_key,NULL AS original_zoom_meeting_id
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=c.id
    WHERE li.id IN (${lessonIds.map(()=>'?').join(',')}) AND (?='' OR li.class_id=?) AND li.type='REGULAR' AND li.status='ACTIVE'
      AND c.status='ACTIVE' AND li.lesson_date>=? AND ${lessonPlatformTypeSql()}<>'ZOOM' AND (li.class_slot_id IS NULL OR ws.status='ACTIVE')
      AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status IN ('OPEN','CLOSED'))
      AND NOT EXISTS (SELECT 1 FROM lesson_instances replacement WHERE replacement.class_id=li.class_id AND replacement.type='REPLACEMENT' AND replacement.status!='CANCELLED' AND replacement.replaces_lesson_id=li.id)
      AND NOT EXISTS (SELECT 1 FROM zoom_booking_requests booking WHERE booking.class_id=li.class_id AND booking.lesson_type='REPLACEMENT' AND booking.status IN ('PENDING','BOOKED') AND booking.original_lesson_id=li.id AND booking.id!=?)
    `).bind(...lessonIds,classId,classId,malaysiaToday(),ignoredBookingId).all<Row>();
}

async function nonZoomOriginalLesson(classId: string, lessonId: string, ignoredBookingId = "") {
  return (await nonZoomOriginalLessons([lessonId],classId,ignoredBookingId)).results[0] ?? null;
}

const nonZoomSourceBooking = (booking: Row) => booking.lesson_type === "REPLACEMENT" && Boolean(booking.original_platform_type) && booking.original_platform_type !== "ZOOM";

async function eligibleOriginalLesson(classId: string, lessonId: string, ignoredBookingId = "") {
  return (await eligibleOriginalLessons([lessonId],classId,ignoredBookingId)).results[0] ?? null;
}

async function eligibleOriginalLessons(lessonIds: string[], classId = "", ignoredBookingId = "") {
  return getDb().prepare(`SELECT li.id,li.class_id,li.class_slot_id,li.lesson_date,li.start_time,li.end_time,li.status,
      source_m.provider_account_key AS original_provider_account_key,source_m.zoom_meeting_id AS original_zoom_meeting_id
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    JOIN zoom_class_mappings source_m ON source_m.class_id=c.id AND (source_m.class_slot_id=li.class_slot_id OR (source_m.class_slot_id IS NULL AND li.class_slot_id IS NULL) OR EXISTS(SELECT 1 FROM class_slot_provider_mappings source_pm WHERE source_pm.slot_id=li.class_slot_id AND source_pm.provider='ZOOM' AND source_pm.provider_account_key=source_m.provider_account_key AND source_pm.external_resource_id='zoom-series:'||source_m.zoom_meeting_id||':slot:'||li.class_slot_id)) AND source_m.disposition='LINKED' AND source_m.reconciliation_state!='PROVIDER_MISSING'
    WHERE li.id IN (${lessonIds.map(()=>'?').join(',')}) AND (?='' OR li.class_id=?) AND li.type='REGULAR' AND li.status='ACTIVE'
      AND c.status='ACTIVE' AND ${zoomBookableClassScope} AND li.lesson_date>=?
      AND ((li.class_slot_id IS NULL AND NOT EXISTS (SELECT 1 FROM class_weekly_slots active_ws WHERE active_ws.class_id=c.id AND active_ws.status='ACTIVE')
        AND EXISTS (SELECT 1 FROM zoom_class_mappings m WHERE m.class_id=c.id AND m.class_slot_id IS NULL AND m.disposition='LINKED' AND m.reconciliation_state!='PROVIDER_MISSING'))
        OR EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
          JOIN zoom_class_mappings m ON m.class_id=c.id AND (m.class_slot_id=ws.id OR pm.external_resource_id='zoom-series:'||m.zoom_meeting_id||':slot:'||ws.id) AND m.provider_account_key=pm.provider_account_key AND m.disposition='LINKED' AND m.reconciliation_state!='PROVIDER_MISSING' AND m.provider_account_key=source_m.provider_account_key AND m.zoom_meeting_id=source_m.zoom_meeting_id
          WHERE (pm.external_resource_id IS NULL OR pm.external_resource_id=m.zoom_meeting_id OR pm.external_resource_id='zoom-series:'||m.zoom_meeting_id||':slot:'||ws.id) AND ws.id=li.class_slot_id AND ws.class_id=c.id AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'))
      AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status IN ('OPEN','CLOSED'))
      AND NOT EXISTS (SELECT 1 FROM lesson_instances replacement WHERE replacement.class_id=li.class_id AND replacement.type='REPLACEMENT' AND replacement.status!='CANCELLED' AND (replacement.replaces_lesson_id=li.id OR (replacement.replaces_lesson_id IS NULL AND li.class_slot_id IS NULL AND replacement.class_slot_id IS NULL AND replacement.original_occurrence_date=li.lesson_date)))
      AND NOT EXISTS (SELECT 1 FROM zoom_booking_requests booking WHERE booking.class_id=li.class_id AND booking.lesson_type='REPLACEMENT' AND booking.status IN ('PENDING','BOOKED') AND (booking.original_lesson_id=li.id OR (booking.original_lesson_id IS NULL AND booking.original_occurrence_date=li.lesson_date)) AND booking.id!=?)
    `).bind(...lessonIds,classId,classId,malaysiaToday(),ignoredBookingId).all<Row>();
}

/** Publish a Zoom Replacement for a non-Zoom Regular: exact source REPLACED and one linked Replacement, atomically guarded. */
function newMeetingReplacementStatements(input: { lessonId: string; classId: string; teacherId: string; lessonDate: string; startTime: string; endTime: string; notes: string | null; calendarSyncEnabled: number; original: Row }) {
  const db = getDb(), original = input.original;
  const guard = `NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=? AND ats.status IN ('OPEN','CLOSED'))
    AND NOT EXISTS(SELECT 1 FROM lesson_instances r WHERE r.replaces_lesson_id=? AND r.type='REPLACEMENT' AND r.status!='CANCELLED')
    AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=? AND ct.teacher_id=? AND t.status='ACTIVE')`;
  return [
    db.prepare(`UPDATE lesson_instances SET status='REPLACED',reason='Replacement scheduled',updated_at=CURRENT_TIMESTAMP WHERE id=? AND class_id=? AND type='REGULAR' AND status='ACTIVE' AND ${guard}`)
      .bind(original.id, input.classId, original.id, original.id, input.classId, input.teacherId),
    db.prepare(`INSERT INTO lesson_instances (id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled,platform_type)
      SELECT ?,?,?,?,'REPLACEMENT','ACTIVE',?,?,?,?,?,?,?,'ZOOM' WHERE EXISTS(SELECT 1 FROM lesson_instances source WHERE source.id=? AND source.status='REPLACED') AND ${guard}`)
      .bind(input.lessonId, input.classId, original.class_slot_id ?? null, input.teacherId, input.lessonDate, input.startTime, input.endTime, String(original.lesson_date).slice(0, 10), original.id, input.notes, input.calendarSyncEnabled,
        original.id, original.id, original.id, input.classId, input.teacherId),
  ];
}

async function selectedBookingTeacherAuthorized(classId: string, teacherId: string) {
  if (!teacherId) return false;
  return !!await getDb().prepare(`SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
    WHERE ct.class_id=? AND ct.teacher_id=? AND t.status='ACTIVE' LIMIT 1`).bind(classId,teacherId).first();
}

async function bookingTeacherAuthorized(classId: string, teacherId: string) {
  return Boolean(teacherId && await getDb().prepare(`SELECT 1 FROM classes c JOIN teachers t ON t.id=? AND t.status='ACTIVE'
    WHERE c.id=? AND c.status='ACTIVE' AND ${zoomBookingTeacherScope} LIMIT 1`)
    .bind(teacherId, classId, teacherId, teacherId, teacherId).first<Row>());
}

function bookingSourceAudit(bookingId: string, user: User, metadata: Row) {
  return getDb().prepare(`INSERT INTO audit_logs (id,account_id,action,entity_type,entity_id,metadata)
    VALUES (?,?,'ZOOM_BOOKING_SOURCE','ZOOM_BOOKING',?,?)`)
    .bind(crypto.randomUUID(), user.id, bookingId, JSON.stringify(metadata));
}

async function approvalOriginalLesson(booking: Row) {
  if (nonZoomSourceBooking(booking)) return booking.original_lesson_id ? nonZoomOriginalLesson(String(booking.class_id), String(booking.original_lesson_id), String(booking.id)) : null;
  const audit = await getDb().prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_BOOKING_SOURCE' AND entity_type='ZOOM_BOOKING' AND entity_id=? ORDER BY created_at DESC LIMIT 1").bind(booking.id).first<Row>();
  if (audit) {
    const source = JSON.parse(String(audit.metadata));
    const originalLessonId = String(booking.original_lesson_id ?? source.originalLessonId ?? "");
    if (booking.original_lesson_id && String(source.originalLessonId ?? "") !== String(booking.original_lesson_id)) return null;
    const original = await eligibleOriginalLesson(String(booking.class_id), originalLessonId, String(booking.id));
    return original && String(original.class_slot_id ?? "") === String(source.classSlotId ?? "")
      && original.original_provider_account_key === source.originalProviderAccountKey && String(original.original_zoom_meeting_id) === String(source.originalMeetingId) ? original : null;
  }
  if (booking.original_lesson_id) return eligibleOriginalLesson(String(booking.class_id), String(booking.original_lesson_id), String(booking.id));
  // Old requests only stored a date. Resolve solely an unambiguous legacy
  // occurrence; never guess among V2 slots that happen to share that date.
  const originals = await getDb().prepare("SELECT id FROM lesson_instances WHERE class_id=? AND class_slot_id IS NULL AND type='REGULAR' AND lesson_date=?")
    .bind(booking.class_id, booking.original_occurrence_date).all<Row>();
  return originals.results.length === 1 ? eligibleOriginalLesson(String(booking.class_id), String(originals.results[0].id), String(booking.id)) : null;
}

async function finishReplacementBooking(booking: Row,user: User,status=200) {
  try{
    const result=await bookZoomReplacement(booking,user.id,()=>approvalOriginalLesson(booking),()=>selectedBookingTeacherAuthorized(String(booking.class_id),String(booking.teacher_id)));
    if(!result.retried)waitUntil(withoutDatabaseTimings(async()=>{
      const started=performance.now();
      try{await syncLessonToGoogle(String(result.lessonId),{operation:'zoom_booking_approved'});}
      finally{console.info('brightpath_zoom_approval_calendar_timing',{duration_ms:Math.round(performance.now()-started),deferred:true});}
    }));
    return Response.json(result,{status});
  }catch(error){
    if(((error instanceof Error&&'code' in error&&error.code==='ZOOM_V3_BLOCKED')||await getDb().prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_LIFECYCLE_V3'").bind(`zoom-v3:booking-${String(booking.id)}`).first()))return Response.json({ok:false,error:error instanceof Error?error.message:'Occurrence move is unverified; retry the same booking.',code:'ZOOM_V3_BLOCKED',id:booking.id,status:'PENDING',bookingSaved:true},{status:409});
    await getDb().prepare("UPDATE zoom_booking_requests SET provider_status='FAILED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(booking.id).run().catch(()=>undefined);
    const saved=await getDb().prepare("SELECT provider_meeting_id FROM zoom_booking_requests WHERE id=?").bind(booking.id).first<Row>();
    return Response.json({ok:false,error:"Replacement booking is incomplete. The original Zoom cancellation must be confirmed. Retry the same booking safely.",code:"ZOOM_REPLACEMENT_INCOMPLETE",id:booking.id,status:"PENDING",bookingSaved:true,providerMeetingId:saved?.provider_meeting_id??null},{status:502});
  }
}

function occupancy(items: Row[]) {
  return items.filter((row) => !["CANCELLED", "REJECTED", "REPLACED"].includes(String(row.status))).map((row) => ({
    bookingId: row.booking_id, providerAccountKey: row.provider_account_key, date: String(row.lesson_date), start: String(row.start_time), end: String(row.end_time), active: true,
  }));
}

function requestedAccount(value: unknown) {
  const key = clean(value);
  if (!ZOOM_PROVIDER_ACCOUNTS.some((account) => account.key === key)) throw new Error("Select an available Zoom account.");
  return key;
}

function accountConflicts(items: Row[], interval: { date: string; start: string; end: string }, providerAccountKey: string, excludedBookingId = "") {
  return capacityConflict(occupancy(items).filter((item) => item.providerAccountKey === providerAccountKey), interval, 1, excludedBookingId);
}

function safeProviderError(error: unknown) {
  return error instanceof ZoomApiError
    ? { error: "Zoom meeting creation or verification failed. The booking remains recoverable.", providerStatus: error.status, providerCode: error.zoomCode }
    : { error: "Zoom meeting creation or verification failed. The booking remains recoverable." };
}

async function canAccessZoomClass(classId: string, _occurrenceId: string, user: User) {
  if (user.role === "MAIN_ADMIN") return true;
  if (!user.teacherId) return false;
  const access = await getDb().prepare(`SELECT 1 FROM classes c WHERE c.id=? AND c.status='ACTIVE'
    AND (c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)) LIMIT 1`)
    .bind(classId,user.teacherId,user.teacherId).first<Row>();
  return Boolean(access);
}

export async function GET(request: Request) {
  const started=performance.now();
  try {
    const user = await requireUser(request);
    await authorize(user);
    const { start, end } = weekBounds(request);
    const readsStarted=performance.now(),authMs=readsStarted-started;let scheduleMs=0,sourcesMs=0;
    const [schedule, replacementSourceLessons, requestClasses] = await Promise.all([
      scheduleRows(start, end, user).then(value=>{scheduleMs=performance.now()-readsStarted;return value;}),
      replacementSourceRows(user).then(value=>{sourcesMs=performance.now()-readsStarted;return value;}),
      // Zoom Slot Requests may target any ACTIVE Class in the user's team (new meeting; the Class Platform is unchanged).
      getDb().prepare(`SELECT c.id,c.name,c.subject,c.teacher_id,c.platform_type,1 AS can_request_booking FROM classes c
        WHERE c.status='ACTIVE' AND (?='MAIN_ADMIN' OR ${zoomBookingTeacherScope}) ORDER BY c.name,c.id`).bind(user.role,user.teacherId,user.teacherId,user.teacherId).all<Row>().then(result=>result.results),
    ]);
    return Response.json({ ...schedule, requestClasses, ...(typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled()?{zoomLifecycleV3:true}:{}), replacementSourceLessons, providerAccounts: ZOOM_PROVIDER_ACCOUNTS, accountCapacity: ZOOM_PROVIDER_ACCOUNTS.length, weekStart: start, weekEnd: end, capacity: capacity(), canApprove: user.role === "MAIN_ADMIN", teacherId: user.teacherId }, { headers: { "Cache-Control": "private, no-store", "Server-Timing": `auth;dur=${authMs.toFixed(1)}, schedule;dur=${scheduleMs.toFixed(1)}, sources;dur=${sourcesMs.toFixed(1)}, total;dur=${(performance.now()-started).toFixed(1)}` } });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: error instanceof Error ? error.message : "Unable to load Zoom Schedule." }, { status: 500 });
  }
}

// Read capabilities before any booking write/provider request. This is not a
// migration check: missing physical columns must fail closed before side effects.
async function verifyBookingCalendarCapabilities(db: ReturnType<typeof getDb>) {
  await db.batch([db.prepare("SELECT calendar_sync_enabled FROM zoom_booking_requests LIMIT 0"),db.prepare("SELECT calendar_sync_enabled FROM lesson_instances LIMIT 0")]);
}

export async function POST(request: Request) {
  return withDatabaseTimings(()=>handlePost(request));
}

async function handlePost(request: Request) {
  const requestStarted=performance.now();
  try {
    const user = await requireUser(request);
    const body = await request.json() as Row;
    if(body.action!=='lifecycle_status')await authorize(user);
    const authMs=performance.now()-requestStarted;
    const db = getDb();
    if(body.action==='lifecycle_status'){
      const classId=clean(body.classId),lessonId=clean(body.occurrenceId);
      if(!classId||!lessonId||!await canAccessZoomClass(classId,lessonId,user))return Response.json({error:'Lesson access denied.'},{status:403});
      const lesson=await db.prepare('SELECT 1 FROM lesson_instances WHERE id=? AND class_id=?').bind(lessonId,classId).first();
      if(!lesson)return Response.json({error:'Lesson not found.'},{status:404});
      return Response.json(await zoomLifecycleStatus(clean(body.operationId),classId,lessonId,clean(body.lessonAction)));
    }
    if (body.action === "meeting_link") {
      const classId = clean(body.classId);
      const occurrenceId = clean(body.occurrenceId);
      const classSlotId = clean(body.classSlotId);
      const lessonDate = clean(body.lessonDate);
      const type = clean(body.type);
      if (!classId || !(await canAccessZoomClass(classId, occurrenceId, user))) return Response.json({ meetingUrl: null, status: "UNAVAILABLE" }, { status: 404 });

      let resource: Row | null = null;
      if (type === "REGULAR") {
        if (classSlotId) {
          resource = await db.prepare(`SELECT pm.provider_account_key,m.zoom_meeting_id,m.zoom_host_id,ws.start_date,ws.weekday
            FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
            JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
            JOIN zoom_class_mappings m ON m.class_id=c.id AND ((m.class_slot_id=ws.id AND pm.external_resource_id=m.zoom_meeting_id) OR pm.external_resource_id='zoom-series:'||m.zoom_meeting_id||':slot:'||ws.id) AND m.provider_account_key=pm.provider_account_key AND m.disposition='LINKED'
            WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND c.status='ACTIVE' LIMIT 1`).bind(classSlotId,classId).first<Row>();
        } else {
          resource = await db.prepare(`SELECT m.provider_account_key,m.zoom_meeting_id,m.zoom_host_id,c.start_date,c.weekly_day AS weekday
            FROM classes c JOIN zoom_class_mappings m ON m.class_id=c.id AND m.class_slot_id IS NULL AND m.disposition='LINKED'
            WHERE c.id=? AND c.status='ACTIVE' AND c.platform_type='ZOOM'
              AND NOT EXISTS (SELECT 1 FROM class_weekly_slots ws WHERE ws.class_id=c.id AND ws.status='ACTIVE') LIMIT 1`).bind(classId).first<Row>();
        }
        const weekday = /^\d{4}-\d{2}-\d{2}$/.test(lessonDate) ? new Date(`${lessonDate}T00:00:00Z`).getUTCDay() : -1;
        if (!resource || lessonDate < String(resource.start_date) || weekday !== Number(resource.weekday)) resource = null;
        if (resource && occurrenceId) {
          const occurrence = await db.prepare(`SELECT id FROM lesson_instances WHERE id=? AND class_id=?
            AND (class_slot_id=? OR (class_slot_id IS NULL AND ? IS NULL))
            AND type='REGULAR' AND status='ACTIVE' AND lesson_date=? LIMIT 1`).bind(occurrenceId,classId,classSlotId || null,classSlotId || null,lessonDate).first<Row>();
          if (!occurrence) resource = null;
        }
      } else if (["EXTRA", "REPLACEMENT"].includes(type)) {
        resource = await db.prepare(`SELECT b.provider_account_key,b.provider_meeting_id AS zoom_meeting_id
          FROM zoom_booking_requests b JOIN lesson_instances li ON li.id=b.approved_lesson_id
          WHERE b.id=? AND b.class_id=? AND b.approved_lesson_id=? AND b.status='BOOKED'
            AND b.provider_meeting_id IS NOT NULL AND li.status='ACTIVE' AND li.type=? LIMIT 1`).bind(clean(body.bookingId),classId,occurrenceId,type).first<Row>();
      }
      if(occurrenceId){
        const target=await db.prepare("SELECT id,class_id,class_slot_id,type,lesson_date,start_time,end_time FROM lesson_instances WHERE id=? AND class_id=? AND status='ACTIVE' AND type=? AND lesson_date=? AND (?!='REGULAR' OR class_slot_id=? OR (class_slot_id IS NULL AND ? IS NULL))").bind(occurrenceId,classId,type,lessonDate,type,classSlotId||null,classSlotId||null).first<Row>();
        if(target){const projected=(await restoredZoomLessonProjection([target]))[0];if(projected.zoom_restore_state)resource=projected;}
      }
      if (!resource?.provider_account_key || !/^\d+$/.test(String(resource.zoom_meeting_id ?? ""))) return Response.json({ meetingUrl: null, status: "UNAVAILABLE" });
      try {
        const account = String(resource.provider_account_key) as ZoomProviderAccountKey;
        const token = await getZoomAccessToken(account);
        const meeting = (await getZoomMeeting(account, token, Number(resource.zoom_meeting_id))).data;
        if(String(meeting.id)!==String(resource.zoom_meeting_id)||(resource.zoom_host_id&&meeting.host_id!==resource.zoom_host_id))return Response.json({meetingUrl:null,status:'UNAVAILABLE'});
        const meetingUrl = zoomMeetingJoinUrl(meeting.join_url);
        return Response.json({ meetingUrl, status: meetingUrl ? "AVAILABLE" : "UNAVAILABLE" }, { headers: { "Cache-Control": "private, no-store" } });
      } catch (error) {
        if (error instanceof ZoomApiError && (error.status === 404 || error.zoomCode === 3001)) return Response.json({ meetingUrl: null, status: "UNAVAILABLE" });
        return Response.json({ error: "Zoom could not verify a meeting link.", status: "FAILED" }, { status: 502 });
      }
    }
    if (body.action === "submit") {
      const classId = clean(body.classId), type = clean(body.type), lessonDate = clean(body.lessonDate), startTime = clean(body.startTime), endTime = clean(body.endTime), providerAccountKey = requestedAccount(body.providerAccountKey);
      validateZoomBookingInput({ type, lessonDate, startTime, endTime });
      if (type === "EXTRA" && [body.originalLessonId, body.classSlotId, body.originalProviderAccountKey, body.originalMeetingId].some((value) => clean(value))) return Response.json({ error: "An Extra booking must not retain a Replacement source." }, { status: 400 });
      const classRow = await db.prepare(`SELECT c.* FROM classes c WHERE c.id=? AND c.status='ACTIVE' LIMIT 1`).bind(classId).first<Row>();
      if (!classRow || (user.role === "TEACHER" && !(await bookingTeacherAuthorized(classId, user.teacherId ?? "")))) return Response.json({ error: "Zoom Class not found or access denied." }, { status: 403 });
      const teacherId = clean(body.teacherId);
      if (!await selectedBookingTeacherAuthorized(classId, teacherId)) return Response.json({ error: "Select an active saved Teaching Team member for this lesson." }, { status: 403 });
      await verifyBookingCalendarCapabilities(db);
      const calendarSyncEnabled = lessonCalendarSyncRequested(body.calendarSyncEnabled) ? 1 : 0;
      const submittedId = clean(body.bookingId);
      const bookingId = /^[0-9a-f-]{36}$/i.test(submittedId) ? submittedId : crypto.randomUUID();
      const rescheduledFromBookingId = clean(body.rescheduledFromBookingId);
      const rescheduledFromOccurrenceId = clean(body.rescheduledFromOccurrenceId);
      if (rescheduledFromBookingId || rescheduledFromOccurrenceId) return Response.json({error:"Legacy recovery evidence is retained. Confirm cancellation, then add a new booking manually.",code:"MANUAL_REBOOKING_REQUIRED"},{status:409});
      const submittedNotes = clean(body.notes);
      const bookingNotes = submittedNotes; // Internal source IDs belong in the audit receipt, not lesson labels.
      const retriedRequest = await db.prepare("SELECT id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_lesson_id,status,provider_status,provider_account_key,provider_meeting_id,approved_lesson_id FROM zoom_booking_requests WHERE id=? LIMIT 1").bind(bookingId).first<Row>();
      if (retriedRequest) {
        if (type === "REPLACEMENT") {
          const receipt = await db.prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_BOOKING_SOURCE' AND entity_id=? ORDER BY created_at DESC LIMIT 1").bind(bookingId).first<Row>();
          if (!receipt || JSON.parse(String(receipt.metadata)).originalLessonId !== clean(body.originalLessonId)) return Response.json({ error: "This booking mutation ID belongs to a different or unverifiable source occurrence." }, { status: 409 });
        }
        const sameMutation = String(retriedRequest.class_id) === classId && String(retriedRequest.teacher_id) === String(teacherId)
          && String(retriedRequest.lesson_type) === type && String(retriedRequest.provider_account_key) === providerAccountKey && String(retriedRequest.lesson_date) === lessonDate
          && String(retriedRequest.start_time).slice(0, 5) === startTime.slice(0, 5) && String(retriedRequest.end_time).slice(0, 5) === endTime.slice(0, 5)
          && (!retriedRequest.original_lesson_id || String(retriedRequest.original_lesson_id) === clean(body.originalLessonId));
        if (!sameMutation) return Response.json({ error: "This booking mutation ID is already used by another request." }, { status: 409 });
        if(type==='REPLACEMENT'&&user.role==='MAIN_ADMIN'&&retriedRequest.status==='PENDING'&&!nonZoomSourceBooking(retriedRequest)){
          const schedule=await scheduleRows(lessonDate,lessonDate,user);
          if(accountConflicts([...schedule.items,...schedule.providerReservations],{date:lessonDate,start:startTime,end:endTime},providerAccountKey,bookingId).length)return Response.json({error:'The selected Zoom account is now busy.',code:'ZOOM_ACCOUNT_BUSY',providerAccountKey},{status:409});
          const pending=await db.prepare("SELECT z.*,c.name AS class_name FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id WHERE z.id=?").bind(bookingId).first<Row>();
          return finishReplacementBooking(pending!,user);
        }
        if (retriedRequest.status === "PENDING" || retriedRequest.status === "BOOKED") return Response.json({ ok: true, id: bookingId, status: retriedRequest.status, providerStatus: retriedRequest.provider_status, providerMeetingId: retriedRequest.provider_meeting_id, lessonId: retriedRequest.approved_lesson_id, retried: true });
        return Response.json({ error: "This booking request is no longer pending." }, { status: 409 });
      }
      let originalDate = "";
      let originalLessonId: string | null = null;
      let originalSlotId: unknown = null;
      let originalProviderAccountKey: unknown = null;
      let originalMeetingId: unknown = null;
      let originalPlatformType: string | null = null;
      if (type === "REPLACEMENT") {
        originalLessonId = clean(body.originalLessonId);
        const zoomOriginal = await eligibleOriginalLesson(classId, originalLessonId);
        const original = zoomOriginal ?? await nonZoomOriginalLesson(classId, originalLessonId);
        if (!original) return Response.json({ error: "Select an eligible upcoming Regular lesson to replace." }, { status: 409 });
        originalPlatformType = zoomOriginal ? "ZOOM" : String(original.original_platform_type);
        if ((body.classSlotId !== undefined && clean(body.classSlotId) !== String(original.class_slot_id ?? ""))
          || (body.originalProviderAccountKey !== undefined && clean(body.originalProviderAccountKey) !== String(original.original_provider_account_key ?? ""))
          || (body.originalMeetingId !== undefined && clean(body.originalMeetingId) !== String(original.original_zoom_meeting_id ?? ""))) return Response.json({ error: "The original lesson's Zoom slot or account changed. Refresh the Replacement source.", code: "REPLACEMENT_SOURCE_CHANGED" }, { status: 409 });
        originalDate = String(original.lesson_date);
        originalSlotId = original.class_slot_id ?? null;
        originalProviderAccountKey = original.original_provider_account_key;
        originalMeetingId = original.original_zoom_meeting_id;
      }
      // Occupancy is role-scoped.  Keep passing the authenticated user through
      // the submit path just as GET does; omitting it made scheduleRows read
      // `user.role` from undefined for both Extra and Replacement requests.
      const schedule = await scheduleRows(lessonDate, lessonDate, user);
      const conflicts = accountConflicts([...schedule.items,...schedule.providerReservations], { date: lessonDate, start: startTime, end: endTime }, providerAccountKey);
      if (conflicts.length) return Response.json({ error: `${ZOOM_PROVIDER_ACCOUNTS.find((account) => account.key === providerAccountKey)?.label ?? "The selected Zoom account"} is unavailable at this time.`, code: "ZOOM_ACCOUNT_BUSY", providerAccountKey }, { status: 409 });
      if (user.role === "MAIN_ADMIN") {
        const existing = await db.prepare("SELECT id,status,provider_status,provider_account_key,provider_meeting_id,approved_lesson_id FROM zoom_booking_requests WHERE id=? LIMIT 1").bind(bookingId).first<Row>();
        if (existing?.status === "BOOKED") return Response.json({ ok: true, id: bookingId, status: "BOOKED", lessonId: existing.approved_lesson_id, providerStatus: existing.provider_status, providerMeetingId: existing.provider_meeting_id });
        if (existing?.provider_status === "CREATING") return Response.json({ error: "Zoom meeting creation is already in progress." }, { status: 409 });
        if (!existing) await db.batch([db.prepare("INSERT INTO zoom_booking_requests (id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_occurrence_date,original_lesson_id,notes,status,provider_status,provider_account_key,reviewed_by_account_id,calendar_sync_enabled,original_platform_type) VALUES (?,?,?,?,?,?,?,?,?,?,'PENDING','CREATING',?,?,?,?)")
          .bind(bookingId,classId,teacherId,type,lessonDate,startTime,endTime,originalDate||null,originalLessonId,bookingNotes||null,providerAccountKey,user.id,calendarSyncEnabled,originalPlatformType),
          bookingSourceAudit(bookingId, user, { originalLessonId: clean(body.originalLessonId), classSlotId: originalSlotId, originalProviderAccountKey, originalMeetingId, originalPlatformType, rescheduledFromBookingId, rescheduledFromOccurrenceId })]);
        else {
          const claimed = await db.prepare("UPDATE zoom_booking_requests SET provider_status='CREATING',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND provider_account_key=? AND provider_status IN ('DISABLED','FAILED','PROVIDER_MISSING')").bind(bookingId,providerAccountKey).run();
          if (claimed.meta.changes !== 1) return Response.json({ error: "This Zoom lesson is already being created. Refresh before retrying." }, { status: 409 });
        }
        const providerBooking = await db.prepare("SELECT z.*,c.name AS class_name,c.subject FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id WHERE z.id=? LIMIT 1").bind(bookingId).first<Row>();
        if (!providerBooking) return Response.json({ error: "Unable to prepare the Zoom booking." }, { status: 500 });
        if(type==='REPLACEMENT'&&!nonZoomSourceBooking(providerBooking))return finishReplacementBooking(providerBooking,user,201);
        try { await createOrVerifyZoomBookingMeeting(providerBooking); }
        catch (error) {
          await db.prepare("UPDATE zoom_booking_requests SET provider_status=CASE WHEN provider_status='PROVIDER_MISSING' THEN provider_status ELSE 'FAILED' END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(bookingId).run().catch(() => undefined);
          return Response.json(safeProviderError(error), { status: 502 });
        }
        if (!await selectedBookingTeacherAuthorized(classId, teacherId)) return Response.json({error:"The selected Teacher is no longer in the active saved Teaching Team. Provider identity is retained for recovery."},{status:409});
        const lessonId = crypto.randomUUID();
        const statements = [];
        if (type === "REPLACEMENT") {
          const original = await approvalOriginalLesson({ ...providerBooking, id: bookingId });
          if (!original) { await db.prepare("UPDATE zoom_booking_requests SET provider_status='FAILED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(bookingId).run(); return Response.json({ error: "The original lesson is no longer eligible for replacement. The created Zoom meeting is retained on this request for recovery." }, { status: 409 }); }
          statements.push(...newMeetingReplacementStatements({ lessonId, classId, teacherId, lessonDate, startTime, endTime, notes: bookingNotes || null, calendarSyncEnabled, original }));
        } else {
          statements.push(db.prepare("INSERT INTO lesson_instances (id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,reason,calendar_sync_enabled,platform_type) VALUES (?,?,?,'EXTRA','ACTIVE',?,?,?,?,?,'ZOOM')").bind(lessonId,classId,teacherId,lessonDate,startTime,endTime,bookingNotes||null,calendarSyncEnabled));
        }
        statements.push(db.prepare("UPDATE zoom_booking_requests SET status='BOOKED',provider_status='BOOKED',approved_lesson_id=?,reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND provider_account_key=? AND provider_meeting_id IS NOT NULL AND EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)").bind(lessonId,user.id,bookingId,providerAccountKey,lessonId));
        try { const written = await db.batch(statements); if (type === "REPLACEMENT" && Number(written.at(-1)?.meta.changes) !== 1) { await db.prepare("UPDATE zoom_booking_requests SET provider_status='FAILED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(bookingId).run(); return Response.json({ error: "The original lesson changed during provider verification. The booking remains recoverable.", bookingSaved: true }, { status: 409 }); } }
        catch (error) {
          await db.prepare("UPDATE zoom_booking_requests SET provider_status='FAILED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(bookingId).run().catch(() => undefined);
          throw error;
        }
        waitUntil(syncLessonToGoogle(lessonId,{operation:"zoom_booking_created"}).then(()=>undefined));
      const completed = await db.prepare("SELECT provider_meeting_id FROM zoom_booking_requests WHERE id=? AND status='BOOKED' LIMIT 1").bind(bookingId).first<Row>();
        return Response.json({ ok: true, id: bookingId, status: "BOOKED", lessonId, providerStatus: "BOOKED", providerAccountKey, providerMeetingId: completed?.provider_meeting_id }, { status: 201 });
      }
      let newPending = false;
      try {
        const [saved] = await db.batch([db.prepare(`INSERT INTO zoom_booking_requests (id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_occurrence_date,original_lesson_id,notes,status,provider_status,provider_account_key,calendar_sync_enabled,original_platform_type)
          VALUES (?,?,?,?,?,?,?,?,?,?,'PENDING','DISABLED',?,?,?) ON CONFLICT(id) DO NOTHING`).bind(bookingId,classId,teacherId,type,lessonDate,startTime,endTime,originalDate || null,originalLessonId,bookingNotes || null,providerAccountKey,calendarSyncEnabled,originalPlatformType),
          bookingSourceAudit(bookingId, user, { originalLessonId: clean(body.originalLessonId), classSlotId: originalSlotId, originalProviderAccountKey, originalMeetingId, originalPlatformType, rescheduledFromBookingId, rescheduledFromOccurrenceId })]);
        newPending = saved.meta.changes === 1;
      } catch (error) {
        const code = String((error as { code?: unknown })?.code ?? "");
        const message = error instanceof Error ? error.message : "";
        if (type === "REPLACEMENT" && (code === "23505" || message.includes("zoom_booking_requests_live_replacement_source_unique"))) {
          return Response.json({ error: "The original lesson is already reserved by another live Replacement request." }, { status: 409 });
        }
        throw error;
      }
      if (newPending && user.role === "TEACHER") {
        try { waitUntil(notifyPendingZoomBooking(db, env, bookingId)); }
        catch { console.error("brightpath_zoom_booking_email", { outcome: "registration_failed" }); }
      }
      return Response.json({ ok: true, id: bookingId, status: "PENDING", providerStatus: "DISABLED" }, { status: 201 });
    }
    if(body.action==='booking_status'){
      if(user.role!=='MAIN_ADMIN')return Response.json({error:'Only the Main Admin can check approval results.'},{status:403});
      const booking=await db.prepare(`SELECT b.id,b.status,b.provider_status,b.provider_account_key,b.provider_meeting_id,b.approved_lesson_id
        FROM zoom_booking_requests b JOIN classes c ON c.id=b.class_id
        JOIN lesson_instances li ON li.id=b.approved_lesson_id AND li.class_id=b.class_id AND li.status='ACTIVE'
        WHERE b.id=? AND b.status='BOOKED' AND b.lesson_type='REPLACEMENT' AND li.type='REPLACEMENT'
          AND b.provider_status='BOOKED' AND b.provider_meeting_id IS NOT NULL AND c.status='ACTIVE'
          AND (b.original_lesson_id IS NULL OR li.replaces_lesson_id=b.original_lesson_id)`).bind(clean(body.bookingId)).first<Row>();
      return Response.json(booking?{ok:true,id:booking.id,status:'BOOKED',lessonId:booking.approved_lesson_id,providerStatus:booking.provider_status,providerAccountKey:booking.provider_account_key,providerMeetingId:booking.provider_meeting_id,retried:true}:{ok:false,status:'UNCONFIRMED'},{headers:{'Cache-Control':'private, no-store'}});
    }
    if (body.action === "approve") {
      const approvalStarted=requestStarted;
      if (user.role !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can approve Zoom bookings." }, { status: 403 });
      const bookingId = clean(body.bookingId);
      const booking = await db.prepare(`SELECT z.*,c.name AS class_name,c.subject,c.teacher_id AS class_teacher_id,c.start_date,c.weekly_day,c.start_time AS class_start_time,c.end_time AS class_end_time
        FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id WHERE z.id=? AND z.status='PENDING' AND c.status='ACTIVE' LIMIT 1`).bind(bookingId).first<Row>();
      if (!booking) {
        const completed=await db.prepare(`SELECT z.* FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id WHERE z.id=? AND z.status='BOOKED' AND z.lesson_type='REPLACEMENT' AND c.status='ACTIVE'`).bind(bookingId).first<Row>();
        if(completed)return Response.json({ok:true,id:bookingId,status:'BOOKED',lessonId:completed.approved_lesson_id,providerStatus:completed.provider_status,providerMeetingId:completed.provider_meeting_id,retried:true});
        return Response.json({ error: "Pending booking not found." }, { status: 404 });
      }
      const timings: Record<string,number>={auth:authMs};
      const finish=(response:Response)=>{
        timings.total=performance.now()-approvalStarted;
        response.headers.set('Server-Timing',Object.entries(timings).map(([phase,ms])=>`${phase};dur=${ms.toFixed(1)}`).join(', '));
        console.info('brightpath_zoom_approve_timing',{lesson_type:booking.lesson_type,...Object.fromEntries(Object.entries(timings).map(([phase,ms])=>[phase,Math.round(ms)]))});
        return response;
      };
      const [teacherAllowed]=await Promise.all([
        selectedBookingTeacherAuthorized(String(booking.class_id),String(booking.teacher_id)),
        verifyBookingCalendarCapabilities(db),
      ]);
      if(!teacherAllowed)return Response.json({error:"The requesting Teacher is no longer authorized for this Class."},{status:403});
      const providerAccountKey = requestedAccount(body.providerAccountKey ?? booking.provider_account_key);
      const occupancyStarted=performance.now();
      const schedule = await scheduleRows(String(booking.lesson_date), String(booking.lesson_date), user, false);
      timings.occupancy=performance.now()-occupancyStarted;
      const conflicts = accountConflicts([...schedule.items,...schedule.providerReservations], { date: String(booking.lesson_date), start: String(booking.start_time), end: String(booking.end_time) }, providerAccountKey, bookingId);
      if (conflicts.length) return Response.json({ error: "The selected Zoom account is now busy. Select an available account explicitly.", code: "ZOOM_ACCOUNT_BUSY", providerAccountKey }, { status: 409 });
      if (booking.provider_meeting_id && booking.provider_account_key !== providerAccountKey) return Response.json({ error: "A persisted Zoom meeting cannot be moved to another provider account." }, { status: 409 });
      let eligibleApprovalOriginal: Row | null = null;
      if (booking.lesson_type === "REPLACEMENT") {
        eligibleApprovalOriginal = await approvalOriginalLesson(booking);
        if (!eligibleApprovalOriginal) return Response.json({ error: "The original lesson is no longer eligible for replacement." }, { status: 409 });
      }
      timings.preflight=performance.now()-approvalStarted-timings.occupancy-timings.auth;
      if(booking.lesson_type==='REPLACEMENT'&&!nonZoomSourceBooking(booking)){const started=performance.now();const response=await finishReplacementBooking({...booking,provider_account_key:providerAccountKey},user);timings.booking=performance.now()-started;return finish(response);}
      const claimed = await db.prepare("UPDATE zoom_booking_requests SET provider_account_key=?,provider_status='CREATING',reviewed_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND provider_status IN ('DISABLED','FAILED','PROVIDER_MISSING')")
        .bind(providerAccountKey,user.id,bookingId).run();
      if (claimed.meta.changes !== 1) return Response.json({ error: "This booking is already being reviewed. Refresh before retrying." }, { status: 409 });
      const providerBooking = { ...booking, provider_account_key: providerAccountKey };
      const providerStarted=performance.now();
      try { await createOrVerifyZoomBookingMeeting(providerBooking); }
      catch (error) {
        await db.prepare("UPDATE zoom_booking_requests SET provider_status=CASE WHEN provider_status='PROVIDER_MISSING' THEN provider_status ELSE 'FAILED' END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(bookingId).run().catch(() => undefined);
        return Response.json(safeProviderError(error), { status: 502 });
      }
      timings.provider_flow=performance.now()-providerStarted;
      const publishStarted=performance.now();
      if (!await selectedBookingTeacherAuthorized(String(booking.class_id), String(booking.teacher_id))) return Response.json({error:"The selected Teacher is no longer in the active saved Teaching Team. Provider identity is retained for recovery."},{status:409});
      if (booking.lesson_type === "REPLACEMENT") {
        eligibleApprovalOriginal = await approvalOriginalLesson(booking);
        if (!eligibleApprovalOriginal) return Response.json({ error: "The original lesson changed during provider verification. The booking remains recoverable." }, { status: 409 });
      }
      const lessonId = crypto.randomUUID();
      const statements = [];
      if (booking.lesson_type === "REPLACEMENT") {
        const originalDate = String(booking.original_occurrence_date);
        const originalId = String(eligibleApprovalOriginal?.id);
        statements.push(...newMeetingReplacementStatements({ lessonId, classId: String(booking.class_id), teacherId: String(booking.teacher_id), lessonDate: String(booking.lesson_date), startTime: String(booking.start_time), endTime: String(booking.end_time), notes: (booking.notes as string | null) ?? null, calendarSyncEnabled: Number(booking.calendar_sync_enabled ?? 0), original: { ...eligibleApprovalOriginal, id: originalId, lesson_date: eligibleApprovalOriginal?.lesson_date ?? originalDate } }));
      } else statements.push(db.prepare("INSERT INTO lesson_instances (id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,reason,calendar_sync_enabled,platform_type) VALUES (?,?,?,'EXTRA','ACTIVE',?,?,?,?,?,'ZOOM')").bind(lessonId,booking.class_id,booking.teacher_id,booking.lesson_date,booking.start_time,booking.end_time,booking.notes,booking.calendar_sync_enabled ?? 0));
      statements.push(db.prepare("UPDATE zoom_booking_requests SET status='BOOKED',provider_status='BOOKED',approved_lesson_id=?,reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND provider_account_key=? AND provider_meeting_id IS NOT NULL AND EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)").bind(lessonId,user.id,bookingId,providerAccountKey,lessonId));
      try { const written = await db.batch(statements); if (booking.lesson_type === "REPLACEMENT" && Number(written.at(-1)?.meta.changes) !== 1) { await db.prepare("UPDATE zoom_booking_requests SET provider_status='FAILED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(bookingId).run(); return finish(Response.json({ error: "The original lesson changed during provider verification. The booking remains recoverable.", bookingSaved: true }, { status: 409 })); } }
      catch (error) {
        await db.prepare("UPDATE zoom_booking_requests SET provider_status='FAILED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(bookingId).run().catch(() => undefined);
        throw error;
      }
      waitUntil(syncLessonToGoogle(lessonId,{operation:"zoom_booking_approved"}).then(()=>undefined));
      const completed = await db.prepare("SELECT provider_meeting_id FROM zoom_booking_requests WHERE id=? AND status='BOOKED' LIMIT 1").bind(bookingId).first<Row>();
      timings.publish=performance.now()-publishStarted;
      return finish(Response.json({ ok: true, status: "BOOKED", lessonId, providerStatus: "BOOKED", providerAccountKey, providerMeetingId: completed?.provider_meeting_id }));
    }
    if (body.action === "reject") {
      if (user.role !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can reject Zoom bookings." }, { status: 403 });
      const result = await db.prepare("UPDATE zoom_booking_requests SET status='REJECTED',reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(user.id,clean(body.bookingId)).run();
      if (result.meta.changes !== 1) return Response.json({ error: "Pending booking not found." }, { status: 404 });
      return Response.json({ ok: true, status: "REJECTED" });
    }
    if (body.action === "cancel") {
      const bookingId = clean(body.bookingId);
      const booking = await db.prepare("SELECT id,class_id,teacher_id,status,provider_status,provider_account_key,provider_meeting_id FROM zoom_booking_requests WHERE id=? LIMIT 1").bind(bookingId).first<Row>();
      if (!booking || booking.status !== "PENDING") return Response.json({ error: "Pending booking not found." }, { status: 404 });
      if (!await canAccessZoomClass(String(booking.class_id), "", user)) return Response.json({ error: "Class access denied." }, { status: 403 });
      if (booking.provider_meeting_id || !["DISABLED", "FAILED"].includes(String(booking.provider_status))) {
        return Response.json({ error: "This request has provider resources and must be cancelled as a Zoom lesson." }, { status: 409 });
      }
      const result = await db.prepare("UPDATE zoom_booking_requests SET status='CANCELLED',provider_status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING' AND provider_meeting_id IS NULL").bind(bookingId).run();
      if (result.meta.changes !== 1) return Response.json({ error: "The request changed before it could be cancelled." }, { status: 409 });
      return Response.json({ ok: true, status: "CANCELLED" });
    }
    return Response.json({ error: "Unsupported Zoom booking action." }, { status: 400 });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof Error && /calendar_sync_enabled/i.test(error.message) && /does not exist|no such column|no column|has no column/i.test(error.message)) {
      console.warn("zoom_booking_schema_not_ready", { operation:"zoom_booking", requiredMigration:"0019_calendar_recipients" });
      return Response.json({ error: "Zoom booking is unavailable because the Calendar schema migration is pending or inconsistent. Ask the administrator to verify the staging database and apply the reviewed migration, then retry.", code:"SCHEMA_NOT_READY", requiredMigration:"0019_calendar_recipients" }, {status:503});
    }
    return Response.json({ error: error instanceof Error ? error.message : "Unable to update Zoom Schedule." }, { status: 500 });
  }
}
