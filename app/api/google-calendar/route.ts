import { waitUntil } from "cloudflare:workers";
import { syncLessonToGoogle } from "@/lib/google-calendar-sync";
import { requireCalendarTeacher } from "@/lib/google-calendar-oauth";
import { getDb } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireCalendarTeacher(request);
    const connection = await getDb().prepare("SELECT google_account_email, calendar_id, calendar_name, token_expires_at, refresh_token, calendar_sync_default_enabled FROM teacher_calendar_connections WHERE teacher_id=? LIMIT 1").bind(user.teacherId).first<Record<string, unknown>>();
    const expiredWithoutRefresh = Boolean(connection?.token_expires_at && Date.parse(String(connection.token_expires_at)) <= Date.now() && !connection.refresh_token);
    return Response.json({ connected: Boolean(connection), ...(connection ? { googleAccountEmail: connection.google_account_email, calendarId: connection.calendar_id, calendarName: connection.calendar_name, calendarSyncDefaultEnabled: Boolean(connection.calendar_sync_default_enabled), needsReconnect: expiredWithoutRefresh } : {}) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: "Unable to load Google Calendar status." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireCalendarTeacher(request);
    const body = await request.json() as { calendarSyncDefaultEnabled?: unknown };
    if (typeof body.calendarSyncDefaultEnabled !== "boolean") return Response.json({ error: "A sync preference is required." }, { status: 400 });
    const result = await getDb().prepare(`UPDATE teacher_calendar_connections SET calendar_sync_default_enabled=?,
      updated_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND provider='GOOGLE'`).bind(body.calendarSyncDefaultEnabled ? 1 : 0, user.teacherId).run();
    if (result.meta.changes !== 1) return Response.json({ error: "Connect Google Calendar before changing this preference." }, { status: 409 });
    const lessons=await getDb().prepare(`SELECT li.id FROM lesson_instances li JOIN classes c ON c.id=li.class_id
      WHERE c.status='ACTIVE' AND li.status='ACTIVE' AND (li.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status IN ('OPEN','CLOSED'))`)
      .bind(user.teacherId,user.teacherId).all<Record<string,unknown>>();
    waitUntil((async()=>{for(const lesson of lessons.results)await syncLessonToGoogle(String(lesson.id),{operation:"teacher_calendar_preference"});})());
    return Response.json({ ok: true, calendarSyncDefaultEnabled: body.calendarSyncDefaultEnabled });
  } catch {
    return Response.json({ error: "Unable to update Google Calendar preference." }, { status: 500 });
  }
}
