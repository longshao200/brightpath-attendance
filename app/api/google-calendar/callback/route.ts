import { consumeOauthState, googleConfig, optionalGoogleJson, safeGoogleJson, settingsRedirect } from "@/lib/google-calendar-oauth";
import { getDb } from "@/lib/server-auth";
import { syncLessonToGoogle } from "@/lib/google-calendar-sync";
import { currentMalaysiaDate } from "@/lib/regular-lesson-dates.mjs";
import { waitUntil } from "cloudflare:workers";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  try {
    const state = url.searchParams.get("state") ?? "";
    const user = await consumeOauthState(request, state);
    if (url.searchParams.get("error")) return settingsRedirect(request, "cancelled");
    const code = url.searchParams.get("code");
    if (!code) return settingsRedirect(request, "missing_code");
    const config = googleConfig();
    const targetCalendarId = config.calendarId ?? 'primary';
    const tokens = await safeGoogleJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri, grant_type: "authorization_code" }),
    });
    const accessToken = typeof tokens.access_token === "string" ? tokens.access_token : "";
    if (!accessToken) throw new Error("token_exchange_failed");
    const [identity, calendar] = await Promise.all([
      optionalGoogleJson("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${accessToken}` } }),
      targetCalendarId === 'primary'
        ? optionalGoogleJson("https://www.googleapis.com/calendar/v3/calendars/primary", { headers: { authorization: `Bearer ${accessToken}` } })
        : optionalGoogleJson(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(targetCalendarId)}`, { headers: { authorization: `Bearer ${accessToken}` } }),
    ]);
    if (targetCalendarId !== 'primary' && calendar?.id !== targetCalendarId) throw new Error('TEST_GOOGLE_CALENDAR_UNVERIFIED');
    const expiresAt = typeof tokens.expires_in === "number" ? new Date(Date.now() + tokens.expires_in * 1000).toISOString() : null;
    const refreshToken = typeof tokens.refresh_token === "string" && tokens.refresh_token ? tokens.refresh_token : null;
    const db = getDb();
    await db.prepare(
      `INSERT INTO teacher_calendar_connections
       (id, teacher_id, provider, google_account_email, calendar_id, calendar_name, access_token, refresh_token, token_expires_at)
       VALUES (?, ?, 'GOOGLE', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(teacher_id) DO UPDATE SET
         google_account_email=excluded.google_account_email, calendar_id=excluded.calendar_id,
         calendar_name=excluded.calendar_name, access_token=excluded.access_token,
         refresh_token=COALESCE(excluded.refresh_token, teacher_calendar_connections.refresh_token),
         token_expires_at=excluded.token_expires_at, updated_at=CURRENT_TIMESTAMP`,
    ).bind(crypto.randomUUID(), user.teacherId, typeof identity?.email === "string" ? identity.email : null, typeof calendar?.id === "string" ? calendar.id : "primary", typeof calendar?.summary === "string" ? calendar.summary : "Primary calendar", accessToken, refreshToken, expiresAt).run();
    const retryable = await db.prepare(`SELECT li.id FROM lesson_instances li JOIN classes c ON c.id=li.class_id
      WHERE li.teacher_id=? AND li.lesson_date>=? AND li.status='ACTIVE' AND c.status='ACTIVE'
        AND li.calendar_sync_enabled=1 AND li.type IN ('REGULAR','EXTRA','REPLACEMENT')
        AND (li.type!='REGULAR' OR c.calendar_sync_enabled=1)
      ORDER BY li.lesson_date,li.id`).bind(user.teacherId, currentMalaysiaDate()).all<Record<string, unknown>>();
    if (retryable.results.length) waitUntil(Promise.all(retryable.results.map((row) => syncLessonToGoogle(String(row.id), { operation: "google_reconnect" }))).then(() => undefined));
    return settingsRedirect(request, "connected");
  } catch (error) {
    if (error instanceof Response) return error;
    const result = error instanceof Error && error.message === "invalid_state" ? "invalid_state" : error instanceof Error && error.message === "Google Calendar is not configured. Please contact the Main Admin." ? "not_configured" : "connection_failed";
    return settingsRedirect(request, result);
  }
}
