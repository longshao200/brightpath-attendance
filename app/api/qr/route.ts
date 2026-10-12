import { getDb, normalizeStudentName, sha256 } from "@/lib/server-auth";
import { malaysiaLessonTiming } from "@/lib/lesson-time";

async function findSession(token: string) {
  if (!token) return null;
  return getDb()
    .prepare(
      `SELECT s.id, s.class_id, s.status, s.expires_at, c.name AS class_name, c.subject,
    li.lesson_date, li.start_time, li.end_time, li.type
    FROM attendance_sessions s JOIN classes c ON c.id=s.class_id JOIN lesson_instances li ON li.id=s.lesson_instance_id
    WHERE s.qr_token_hash=? AND c.status='ACTIVE' LIMIT 1`,
    )
    .bind(await sha256(token))
    .first<Record<string, unknown>>();
}

function lessonTiming(session: Record<string, unknown>) {
  return malaysiaLessonTiming(String(session.lesson_date), String(session.start_time), String(session.end_time));
}

export async function GET(request: Request) {
  try {
    const token = new URL(request.url).searchParams.get("token") ?? "";
    const session = await findSession(token);
    if (!session) return Response.json({ error: "This QR attendance link is invalid." }, { status: 404 });
    const timing = lessonTiming(session);
    if (!timing.active)
      return Response.json(
        {
          error: timing.ended ? "This lesson has ended. QR attendance is no longer available." : "This lesson has not started yet. QR attendance is not available.",
        },
        { status: 410 },
      );
    if (session.status !== "OPEN" || new Date(String(session.expires_at)).getTime() < Date.now()) return Response.json({ error: "This attendance session is closed or expired." }, { status: 410 });
    const students = await getDb()
      .prepare(
        `SELECT st.english_full_name FROM students st
        JOIN enrolments e ON e.student_id=st.id
        WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE'
        ORDER BY st.english_full_name, st.id`,
      )
      .bind(session.class_id)
      .all<{ english_full_name: string }>();
    return Response.json({
      students: students.results.map((student) => ({ englishFullName: student.english_full_name })),
      session: {
        className: session.class_name,
        subject: session.subject,
        lessonDate: session.lesson_date,
        startTime: session.start_time,
        endTime: session.end_time,
        type: session.type,
      },
    });
  } catch {
    return Response.json({ error: "Unable to load this attendance session." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const startedAt = performance.now();
  try {
    const body = (await request.json()) as {
      token?: string;
      englishFullName?: string;
      school?: string;
      level?: string;
    };
    const entered = body.englishFullName?.trim() ?? "";
    if (!entered) return Response.json({ error: "Please enter your English Full Name." }, { status: 400 });
    const session = await findSession(body.token ?? "");
    if (!session) return Response.json({ error: "This QR attendance link is invalid." }, { status: 404 });
    const timing = lessonTiming(session);
    if (!timing.active)
      return Response.json(
        {
          error: timing.ended ? "This lesson has ended. QR attendance is no longer available." : "This lesson has not started yet. QR attendance is not available.",
        },
        { status: 410 },
      );
    if (session.status !== "OPEN" || new Date(String(session.expires_at)).getTime() < Date.now()) return Response.json({ error: "This attendance session is closed or expired." }, { status: 410 });
    const matches = await getDb()
      .prepare(
        `SELECT st.id, st.english_full_name, st.school, st.level FROM students st
      JOIN enrolments e ON e.student_id=st.id
      WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' AND st.normalized_english_name=?`,
      )
      .bind(session.class_id, normalizeStudentName(entered))
      .all<Record<string, unknown>>();
    if (matches.results.length === 0)
      return Response.json(
        {
          error: "We couldn't find this name in this class. Please check your English Full Name and try again, or ask your teacher for help.",
        },
        { status: 404 },
      );
    const normalize = (value: unknown) => typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, " ") : "";
    const candidates = normalize(body.school) && normalize(body.level)
      ? matches.results.filter((row) => normalize(row.school) === normalize(body.school) && normalize(row.level) === normalize(body.level))
      : matches.results;
    if (candidates.length !== 1)
      return Response.json(
        {
          error: "Please enter your registered school and level to distinguish students with the same name. If these also match, ask your teacher to record attendance.",
          code: "NAME_DETAILS_REQUIRED",
        },
        { status: 409 },
      );
    const student = candidates[0];
    const now = new Date().toISOString();
    const inserted = await getDb()
      .prepare(
        `INSERT INTO attendance_records (id, attendance_session_id, student_id, class_id, student_name_snapshot, status, method, check_in_time)
      SELECT ?, ?, ?, ?, ?, 'PRESENT', 'QR', ?
      WHERE EXISTS (SELECT 1 FROM attendance_sessions WHERE id=? AND status='OPEN')
      ON CONFLICT(attendance_session_id, student_id) DO UPDATE SET status='PRESENT',method='QR',check_in_time=excluded.check_in_time
      WHERE attendance_records.status='PENDING' AND attendance_records.method IS NULL AND attendance_records.check_in_time IS NULL`,
      )
      .bind(crypto.randomUUID(), session.id, student.id, session.class_id, student.english_full_name, now, session.id)
      .run();
    if (!inserted.meta.changes) {
      const existing = await getDb().prepare(`SELECT ar.check_in_time, ar.status FROM attendance_records ar
        JOIN attendance_sessions s ON s.id=ar.attendance_session_id
        WHERE ar.attendance_session_id=? AND ar.student_id=? AND s.status='OPEN'`).bind(session.id,student.id).first<Record<string,unknown>>();
      if (!existing) return Response.json({error:"This attendance session is closed. Ask your teacher for help."},{status:410});
      return Response.json({success:true,alreadyRecorded:true,studentName:student.english_full_name,className:session.class_name,checkInTime:existing.check_in_time,status:existing.status});
    }
    return Response.json(
      {
        success: true,
        studentName: student.english_full_name,
        className: session.class_name,
        checkInTime: now,
      },
      { status: 201 },
    );
  } catch {
    return Response.json(
      {
        error: "Unable to record attendance. Please try again or ask your teacher for help.",
      },
      { status: 500 },
    );
  } finally {
    console.info("brightpath_operation_timing", { operation: "qr_checkin", total_ms: Math.round(performance.now() - startedAt) });
  }
}
