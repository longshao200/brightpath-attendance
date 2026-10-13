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

async function selectionValue(token: string, sessionId: unknown, studentId: unknown) {
  return sha256(`qr-choice:${token}:${String(sessionId)}:${String(studentId)}`);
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
        `SELECT st.id, st.english_full_name FROM students st
        JOIN enrolments e ON e.student_id=st.id
        WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE'
        ORDER BY st.english_full_name, st.id`,
      )
      .bind(session.class_id)
      .all<{ id:string; english_full_name: string }>();
    return Response.json({
      students: await Promise.all(students.results.map(async student => ({ englishFullName:student.english_full_name, selection:await selectionValue(token,session.id,student.id) }))),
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
      selection?: string;
    };
    const entered = body.englishFullName?.trim() ?? "";
    if (!body.selection && !entered) return Response.json({ error: "Please select your name. If unsure, ask your teacher to record attendance." }, { status: 400 });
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
        `SELECT st.id, st.english_full_name, st.normalized_english_name FROM students st
      JOIN enrolments e ON e.student_id=st.id
      WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE'`,
      )
      .bind(session.class_id)
      .all<Record<string, unknown>>();
    const candidates = body.selection
      ? (await Promise.all(matches.results.map(async student => ({student,selection:await selectionValue(body.token??"",session.id,student.id)}))))
        .filter(row=>row.selection===body.selection).map(row=>row.student)
      : matches.results.filter(student=>student.normalized_english_name===normalizeStudentName(entered));
    if(candidates.length!==1)return Response.json({error:"Your selected name could not be confirmed. Please select your name again, or ask your teacher to record attendance manually.",code:"NAME_SELECTION_REQUIRED"},{status:409});
    const student = candidates[0];
    const now = new Date().toISOString();
    const inserted = await getDb()
      .prepare(
        `INSERT INTO attendance_records (id, attendance_session_id, student_id, class_id, student_name_snapshot, status, method, check_in_time)
      SELECT ?, ?, ?, ?, ?, 'PRESENT', 'QR', ?
      WHERE EXISTS (SELECT 1 FROM attendance_sessions ats JOIN classes c ON c.id=ats.class_id WHERE ats.id=? AND ats.status='OPEN' AND ats.expires_at>? AND c.status='ACTIVE')
      AND EXISTS (SELECT 1 FROM students st JOIN enrolments e ON e.student_id=st.id WHERE st.id=? AND st.status='ACTIVE' AND e.class_id=? AND e.status='ACTIVE')
      ON CONFLICT(attendance_session_id, student_id) DO UPDATE SET status='PRESENT',method='QR',check_in_time=excluded.check_in_time
      WHERE attendance_records.status='PENDING' AND attendance_records.method IS NULL AND attendance_records.check_in_time IS NULL`,
      )
      .bind(crypto.randomUUID(), session.id, student.id, session.class_id, student.english_full_name, now, session.id, now, student.id, session.class_id)
      .run();
    if (!inserted.meta.changes) {
      const existing = await getDb().prepare(`SELECT ar.check_in_time, ar.status FROM attendance_records ar
        JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN classes c ON c.id=s.class_id AND c.status='ACTIVE'
        JOIN students st ON st.id=ar.student_id AND st.status='ACTIVE' JOIN enrolments e ON e.student_id=st.id AND e.class_id=s.class_id AND e.status='ACTIVE'
        WHERE ar.attendance_session_id=? AND ar.student_id=? AND s.status='OPEN' AND s.expires_at>?`).bind(session.id,student.id,now).first<Record<string,unknown>>();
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
