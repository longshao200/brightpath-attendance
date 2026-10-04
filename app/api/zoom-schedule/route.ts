import { env } from "cloudflare:workers";
import { getDb, requireUser } from "@/lib/server-auth";
import { capacityConflict, validateZoomBookingInput } from "@/lib/zoom-scheduling.mjs";
import { eligibleZoomReplacementLessons } from "@/lib/zoom-replacement-booking.mjs";
import { withZoomAccountLabel } from "@/lib/zoom-account-occupancy.mjs";
import { ZOOM_PROVIDER_ACCOUNTS } from "@/lib/zoom-provider-accounts.mjs";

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

async function scheduleRows(start: string, end: string) {
  const db = getDb();
  const [classes, lessons, bookings] = await Promise.all([
    db.prepare(`SELECT c.id,c.name,c.subject,c.teacher_id,c.weekly_day,c.start_date,c.start_time,c.end_time,t.english_name AS teacher_name,
      m.provider_account_key,m.zoom_meeting_id
      FROM classes c LEFT JOIN teachers t ON t.id=c.teacher_id
      LEFT JOIN zoom_class_mappings m ON m.class_id=c.id AND m.disposition='LINKED'
      WHERE c.status='ACTIVE' AND c.platform_type='ZOOM' ORDER BY c.name`).all<Row>(),
    db.prepare(`SELECT li.id,li.class_id,li.teacher_id,li.type,li.status,li.lesson_date,li.start_time,li.end_time,li.original_occurrence_date,li.reason,
      c.name AS class_name,c.subject,t.english_name AS teacher_name,
      CASE WHEN li.type='REGULAR' THEN m.provider_account_key ELSE booking.provider_account_key END AS provider_account_key,
      CASE WHEN li.type='REGULAR' THEN m.zoom_meeting_id ELSE NULL END AS zoom_meeting_id
      FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN teachers t ON t.id=li.teacher_id
      LEFT JOIN zoom_class_mappings m ON m.class_id=c.id AND m.disposition='LINKED'
      LEFT JOIN zoom_booking_requests booking ON booking.approved_lesson_id=li.id AND booking.status='BOOKED'
      WHERE c.status='ACTIVE' AND c.platform_type='ZOOM' AND li.lesson_date>=? AND li.lesson_date<=? ORDER BY li.lesson_date,li.start_time`).bind(start, end).all<Row>(),
    db.prepare(`SELECT z.*,c.name AS class_name,c.subject,t.english_name AS teacher_name
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id LEFT JOIN teachers t ON t.id=z.teacher_id
      WHERE z.lesson_date>=? AND z.lesson_date<=? AND z.status IN ('PENDING','BOOKED') ORDER BY z.lesson_date,z.start_time`).bind(start, end).all<Row>(),
  ]);
  const lessonRows = lessons.results;
  const items: Row[] = [];
  for (const classRow of classes.results) {
    for (let date = start; date <= end; date = addDays(date, 1)) {
      if (date < String(classRow.start_date) || new Date(`${date}T00:00:00Z`).getUTCDay() !== Number(classRow.weekly_day)) continue;
      const regular = lessonRows.find((row) => row.class_id === classRow.id && row.type === "REGULAR" && String(row.lesson_date) === date);
      items.push({
        id: regular?.id ?? `regular:${classRow.id}:${date}`, class_id: classRow.id, class_name: classRow.name, subject: classRow.subject,
        teacher_id: regular?.teacher_id ?? classRow.teacher_id, teacher_name: regular?.teacher_name ?? classRow.teacher_name,
        type: "REGULAR", status: regular?.status ?? "ACTIVE", lesson_date: date,
        start_time: regular?.start_time ?? classRow.start_time, end_time: regular?.end_time ?? classRow.end_time,
        provider_account_key: classRow.provider_account_key, zoom_meeting_id: classRow.zoom_meeting_id,
      });
    }
  }
  items.push(...lessonRows.filter((row) => row.type !== "REGULAR"));
  const approvedLessonIds = new Set(lessonRows.map((row) => String(row.id)));
  items.push(...bookings.results.filter((row) => row.status === "PENDING" || !approvedLessonIds.has(String(row.approved_lesson_id))).map((row) => ({
    ...row, id: `booking:${row.id}`, booking_id: row.id, type: row.status === "PENDING" ? "PENDING" : row.lesson_type, booking_type: row.lesson_type,
  })));
  return { classes: classes.results, items: items.map(withZoomAccountLabel), bookings: bookings.results };
}

async function replacementSourceRows(user: User) {
  const today = malaysiaToday();
  const windowEnd = addDays(today, 55);
  const rows = await getDb().prepare(`SELECT li.id,li.class_id,li.type,li.status,li.lesson_date,li.start_time,li.end_time,
      c.name AS class_name,c.subject,c.teacher_id,t.english_name AS teacher_name,
      EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status='CLOSED') AS attendance_finalized,
      EXISTS(SELECT 1 FROM lesson_instances replacement WHERE replacement.class_id=li.class_id AND replacement.type='REPLACEMENT' AND replacement.status!='CANCELLED' AND (replacement.replaces_lesson_id=li.id OR replacement.original_occurrence_date=li.lesson_date)) AS has_replacement,
      EXISTS(SELECT 1 FROM zoom_booking_requests booking WHERE booking.class_id=li.class_id AND booking.lesson_type='REPLACEMENT' AND booking.original_occurrence_date=li.lesson_date AND booking.status IN ('PENDING','BOOKED')) AS has_open_replacement_booking
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN teachers t ON t.id=li.teacher_id
    WHERE c.status='ACTIVE' AND c.platform_type='ZOOM' AND li.type='REGULAR' AND li.lesson_date>=? AND li.lesson_date<=?
      AND (?='MAIN_ADMIN' OR c.teacher_id=?)
    ORDER BY li.lesson_date,li.start_time,li.id`).bind(today, windowEnd, user.role, user.teacherId).all<Row>();
  return eligibleZoomReplacementLessons(rows.results, today, windowEnd);
}

async function eligibleOriginalLesson(classId: string, lessonId: string, ignoredBookingId = "") {
  return getDb().prepare(`SELECT li.id,li.class_id,li.lesson_date,li.start_time,li.end_time,li.status
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    WHERE li.id=? AND li.class_id=? AND li.type='REGULAR' AND li.status='ACTIVE'
      AND c.status='ACTIVE' AND c.platform_type='ZOOM' AND li.lesson_date>=?
      AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status='CLOSED')
      AND NOT EXISTS (SELECT 1 FROM lesson_instances replacement WHERE replacement.class_id=li.class_id AND replacement.type='REPLACEMENT' AND replacement.status!='CANCELLED' AND (replacement.replaces_lesson_id=li.id OR replacement.original_occurrence_date=li.lesson_date))
      AND NOT EXISTS (SELECT 1 FROM zoom_booking_requests booking WHERE booking.class_id=li.class_id AND booking.lesson_type='REPLACEMENT' AND booking.original_occurrence_date=li.lesson_date AND booking.status IN ('PENDING','BOOKED') AND booking.id!=?)
    LIMIT 1`).bind(lessonId, classId, malaysiaToday(), ignoredBookingId).first<Row>();
}

function occupancy(items: Row[]) {
  return items.filter((row) => !["CANCELLED", "REJECTED", "REPLACED"].includes(String(row.status))).map((row) => ({
    bookingId: row.booking_id, date: String(row.lesson_date), start: String(row.start_time), end: String(row.end_time), active: true,
  }));
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    await authorize(user);
    const { start, end } = weekBounds(request);
    const [schedule, replacementSourceLessons] = await Promise.all([scheduleRows(start, end), replacementSourceRows(user)]);
    return Response.json({ ...schedule, replacementSourceLessons, providerAccounts: ZOOM_PROVIDER_ACCOUNTS, accountCapacity: ZOOM_PROVIDER_ACCOUNTS.length, weekStart: start, weekEnd: end, capacity: capacity(), canApprove: user.role === "MAIN_ADMIN", teacherId: user.teacherId }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: error instanceof Error ? error.message : "Unable to load Zoom Schedule." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    await authorize(user);
    const body = await request.json() as Row;
    const db = getDb();
    if (body.action === "submit") {
      const classId = clean(body.classId), type = clean(body.type), lessonDate = clean(body.lessonDate), startTime = clean(body.startTime), endTime = clean(body.endTime);
      validateZoomBookingInput({ type, lessonDate, startTime, endTime });
      const classRow = await db.prepare("SELECT * FROM classes WHERE id=? AND status='ACTIVE' AND platform_type='ZOOM' LIMIT 1").bind(classId).first<Row>();
      if (!classRow || (user.role === "TEACHER" && classRow.teacher_id !== user.teacherId)) return Response.json({ error: "Zoom Class not found or access denied." }, { status: 403 });
      const teacherId = user.role === "TEACHER" ? user.teacherId : clean(body.teacherId) || classRow.teacher_id;
      if (!teacherId || teacherId !== classRow.teacher_id) return Response.json({ error: "Booking Teacher must own the selected Class." }, { status: 400 });
      let originalDate = "";
      if (type === "REPLACEMENT") {
        const originalLessonId = clean(body.originalLessonId);
        const original = await eligibleOriginalLesson(classId, originalLessonId);
        if (!original) return Response.json({ error: "Select an eligible upcoming Regular lesson to replace." }, { status: 409 });
        originalDate = String(original.lesson_date);
      }
      const schedule = await scheduleRows(lessonDate, lessonDate);
      const conflicts = capacityConflict(occupancy(schedule.items), { date: lessonDate, start: startTime, end: endTime }, capacity());
      if (conflicts.length) return Response.json({ error: "This Zoom time is already at capacity. Choose another time.", code: "ZOOM_CAPACITY_CONFLICT" }, { status: 409 });
      const bookingId = crypto.randomUUID();
      if (user.role === "MAIN_ADMIN") {
        const lessonId = crypto.randomUUID();
        const statements = [];
        if (type === "REPLACEMENT") {
          const original = await eligibleOriginalLesson(classId, clean(body.originalLessonId));
          if (!original) return Response.json({ error: "The original lesson is no longer eligible for replacement." }, { status: 409 });
          statements.push(db.prepare("UPDATE lesson_instances SET status='REPLACED',reason=COALESCE(?,reason),updated_at=CURRENT_TIMESTAMP WHERE id=? AND class_id=? AND status='ACTIVE'").bind(clean(body.notes) || null, original.id, classId));
          statements.push(db.prepare("INSERT INTO lesson_instances (id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled) VALUES (?,?,?,'REPLACEMENT','ACTIVE',?,?,?,?,?,?,0)").bind(lessonId,classId,teacherId,lessonDate,startTime,endTime,original.lesson_date,original.id,clean(body.notes)||null));
        } else {
          statements.push(db.prepare("INSERT INTO lesson_instances (id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,reason,calendar_sync_enabled) VALUES (?,?,?,'EXTRA','ACTIVE',?,?,?,?,0)").bind(lessonId,classId,teacherId,lessonDate,startTime,endTime,clean(body.notes)||null));
        }
        statements.push(db.prepare("INSERT INTO zoom_booking_requests (id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_occurrence_date,notes,status,provider_status,approved_lesson_id,reviewed_by_account_id,reviewed_at) VALUES (?,?,?,?,?,?,?,?,?,'BOOKED','DISABLED',?,?,CURRENT_TIMESTAMP)").bind(bookingId,classId,teacherId,type,lessonDate,startTime,endTime,originalDate||null,clean(body.notes)||null,lessonId,user.id));
        await db.batch(statements);
        return Response.json({ ok: true, id: bookingId, status: "BOOKED", lessonId, providerStatus: "DISABLED" }, { status: 201 });
      }
      await db.prepare(`INSERT INTO zoom_booking_requests (id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_occurrence_date,notes,status,provider_status)
        VALUES (?,?,?,?,?,?,?,?,?,'PENDING','DISABLED')`).bind(bookingId,classId,teacherId,type,lessonDate,startTime,endTime,originalDate || null,clean(body.notes) || null).run();
      return Response.json({ ok: true, id: bookingId, status: "PENDING", providerStatus: "DISABLED" }, { status: 201 });
    }
    if (body.action === "approve") {
      if (user.role !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can approve Zoom bookings." }, { status: 403 });
      const bookingId = clean(body.bookingId);
      const booking = await db.prepare(`SELECT z.*,c.teacher_id AS class_teacher_id,c.start_date,c.weekly_day,c.start_time AS class_start_time,c.end_time AS class_end_time
        FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id WHERE z.id=? AND z.status='PENDING' AND c.status='ACTIVE' AND c.platform_type='ZOOM' LIMIT 1`).bind(bookingId).first<Row>();
      if (!booking) return Response.json({ error: "Pending booking not found." }, { status: 404 });
      const schedule = await scheduleRows(String(booking.lesson_date), String(booking.lesson_date));
      const conflicts = capacityConflict(occupancy(schedule.items), { date: String(booking.lesson_date), start: String(booking.start_time), end: String(booking.end_time) }, capacity(), bookingId);
      if (conflicts.length) return Response.json({ error: "This Zoom time is now at capacity. The booking was not approved.", code: "ZOOM_CAPACITY_CONFLICT" }, { status: 409 });
      const lessonId = crypto.randomUUID();
      const statements = [];
      if (booking.lesson_type === "REPLACEMENT") {
        const originalDate = String(booking.original_occurrence_date);
        const original = await db.prepare("SELECT id FROM lesson_instances WHERE class_id=? AND type='REGULAR' AND lesson_date=? LIMIT 1").bind(booking.class_id, originalDate).first<Row>();
        const eligibleOriginal = original ? await eligibleOriginalLesson(String(booking.class_id), String(original.id), bookingId) : null;
        if (!eligibleOriginal) return Response.json({ error: "The original lesson is no longer eligible for replacement." }, { status: 409 });
        const originalId = String(eligibleOriginal.id);
        statements.push(db.prepare("UPDATE lesson_instances SET status='REPLACED',reason=COALESCE(?,reason),updated_at=CURRENT_TIMESTAMP WHERE id=? AND class_id=? AND status='ACTIVE'").bind(booking.notes,originalId,booking.class_id));
        statements.push(db.prepare("INSERT INTO lesson_instances (id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled) VALUES (?,?,?,'REPLACEMENT','ACTIVE',?,?,?,?,?,?,0)").bind(lessonId,booking.class_id,booking.teacher_id,booking.lesson_date,booking.start_time,booking.end_time,originalDate,originalId,booking.notes));
      } else statements.push(db.prepare("INSERT INTO lesson_instances (id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,reason,calendar_sync_enabled) VALUES (?,?,?,'EXTRA','ACTIVE',?,?,?,?,0)").bind(lessonId,booking.class_id,booking.teacher_id,booking.lesson_date,booking.start_time,booking.end_time,booking.notes));
      statements.push(db.prepare("UPDATE zoom_booking_requests SET status='BOOKED',approved_lesson_id=?,reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(lessonId,user.id,bookingId));
      await db.batch(statements);
      return Response.json({ ok: true, status: "BOOKED", lessonId, providerStatus: "DISABLED" });
    }
    if (body.action === "reject") {
      if (user.role !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can reject Zoom bookings." }, { status: 403 });
      const result = await db.prepare("UPDATE zoom_booking_requests SET status='REJECTED',reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'").bind(user.id,clean(body.bookingId)).run();
      if (result.meta.changes !== 1) return Response.json({ error: "Pending booking not found." }, { status: 404 });
      return Response.json({ ok: true, status: "REJECTED" });
    }
    return Response.json({ error: "Unsupported Zoom booking action." }, { status: 400 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: error instanceof Error ? error.message : "Unable to update Zoom Schedule." }, { status: 500 });
  }
}
