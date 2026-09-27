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
    return Response.json({ ok: true, calendarSyncDefaultEnabled: body.calendarSyncDefaultEnabled });
  } catch {
    return Response.json({ error: "Unable to update Google Calendar preference." }, { status: 500 });
  }
}
