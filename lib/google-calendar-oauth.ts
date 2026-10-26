import { env } from "cloudflare:workers";
import { currentSessionHash, getDb, requireUser, sha256 } from "@/lib/server-auth";
import { safeGoogleJson as googleJson } from "@/lib/google-calendar-http.mjs";
import { testProviderConfiguration, testProviderFetch } from "@/lib/test-provider-network";
export { GoogleRequestError } from "@/lib/google-calendar-http.mjs";
function safeGoogleJson(url: string, init?: RequestInit, timeoutMs = 0) {
  return googleJson(url, init, timeoutMs, env.ENVIRONMENT === 'test'
    ? (target: string, options: RequestInit = {}) => testProviderFetch('google', target, options) : fetch);
}
async function optionalGoogleJson(url: string, init?: RequestInit) {
  try { return await safeGoogleJson(url, init); } catch { return null; }
}
export { optionalGoogleJson, safeGoogleJson };

export const GOOGLE_CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "openid",
  "email",
] as const;

type GoogleConfig = {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_REDIRECT_URI?: string;
};

export function googleConfig() {
  if (env.ENVIRONMENT === 'test') {
    const { runtime, policy } = testProviderConfiguration();
    return { clientId: String(runtime.TEST_GOOGLE_CLIENT_ID), clientSecret: String(runtime.TEST_GOOGLE_CLIENT_SECRET),
      redirectUri: String(runtime.TEST_GOOGLE_REDIRECT_URI), calendarId: policy.googleCalendar };
  }
  const runtime = env as unknown as GoogleConfig;
  const clientId = runtime.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = runtime.GOOGLE_CLIENT_SECRET?.trim();
  const redirectUri = runtime.GOOGLE_CALENDAR_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri) throw new Error("Google Calendar is not configured. Please contact the Main Admin.");
  return { clientId, clientSecret, redirectUri, calendarId: 'primary' };
}

export async function requireCalendarTeacher(request: Request) {
  const user = await requireUser(request);
  // `role` can be an effective Teacher role. OAuth must only use the real actor.
  if (user.actorRole !== "TEACHER" || user.role !== "TEACHER" || !user.teacherId || user.viewingAsTeacher) {
    throw new Response(JSON.stringify({ error: "The Teacher must connect their own Google account while signed in." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  return user;
}

export function settingsRedirect(request: Request, result: string) {
  const url = new URL("/", request.url);
  url.searchParams.set("view", "settings");
  url.searchParams.set("calendar", result);
  return Response.redirect(url.toString(), 303);
}

export async function createOauthState(request: Request) {
  const user = await requireCalendarTeacher(request);
  const sessionHash = await currentSessionHash(request);
  if (!sessionHash) throw new Response(JSON.stringify({ error: "Please sign in." }), { status: 401, headers: { "content-type": "application/json" } });
  const state = crypto.randomUUID() + crypto.randomUUID();
  await getDb().prepare(
    "INSERT INTO google_calendar_oauth_states (id, state_hash, account_id, teacher_id, session_token_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(crypto.randomUUID(), await sha256(state), user.id, user.teacherId, sessionHash, new Date(Date.now() + 10 * 60_000).toISOString()).run();
  return state;
}

export async function consumeOauthState(request: Request, state: string) {
  const user = await requireCalendarTeacher(request);
  const sessionHash = await currentSessionHash(request);
  const stateHash = state ? await sha256(state) : "";
  const row = await getDb().prepare(
    `SELECT id FROM google_calendar_oauth_states
     WHERE state_hash=? AND account_id=? AND teacher_id=? AND session_token_hash=?
       AND used_at IS NULL AND expires_at>? LIMIT 1`,
  ).bind(stateHash, user.id, user.teacherId, sessionHash, new Date().toISOString()).first<Record<string, unknown>>();
  if (!row) throw new Error("invalid_state");
  const consumed = await getDb().prepare("UPDATE google_calendar_oauth_states SET used_at=CURRENT_TIMESTAMP WHERE id=? AND used_at IS NULL").bind(row.id).run();
  if (consumed.meta.changes !== 1) throw new Error("invalid_state");
  return user;
}
