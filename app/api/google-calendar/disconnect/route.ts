import { requireCalendarTeacher } from "@/lib/google-calendar-oauth";
import { getDb } from "@/lib/server-auth";

export async function POST(request: Request) {
  try {
    const user = await requireCalendarTeacher(request);
    const row = await getDb().prepare("SELECT access_token, refresh_token FROM teacher_calendar_connections WHERE teacher_id=? LIMIT 1").bind(user.teacherId).first<Record<string, unknown>>();
    if (row) {
      const token = typeof row.refresh_token === "string" ? row.refresh_token : String(row.access_token ?? "");
      if (token) await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) }).catch(() => undefined);
      await getDb().prepare("DELETE FROM teacher_calendar_connections WHERE teacher_id=?").bind(user.teacherId).run();
    }
    return Response.json({ ok: true, connected: false }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: "Unable to disconnect Google Calendar. Please try again." }, { status: 500 });
  }
}
