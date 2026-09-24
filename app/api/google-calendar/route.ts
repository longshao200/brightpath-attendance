import { requireCalendarTeacher } from "@/lib/google-calendar-oauth";
import { getDb } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireCalendarTeacher(request);
    const connection = await getDb().prepare("SELECT google_account_email, calendar_id, calendar_name, token_expires_at, refresh_token FROM teacher_calendar_connections WHERE teacher_id=? LIMIT 1").bind(user.teacherId).first<Record<string, unknown>>();
    const expiredWithoutRefresh = Boolean(connection?.token_expires_at && Date.parse(String(connection.token_expires_at)) <= Date.now() && !connection.refresh_token);
    return Response.json({ connected: Boolean(connection), ...(connection ? { googleAccountEmail: connection.google_account_email, calendarId: connection.calendar_id, calendarName: connection.calendar_name, needsReconnect: expiredWithoutRefresh } : {}) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: "Unable to load Google Calendar status." }, { status: 500 });
  }
}
