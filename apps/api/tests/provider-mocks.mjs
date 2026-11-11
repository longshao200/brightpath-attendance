// Phase 3B-2 LOCAL provider mocks for the Shared API integration harness.
//
// Each Worker (legacy / api) gets its OWN mock instance with identical deterministic seed
// state, wired as that Worker's Miniflare `outboundService`. Nothing here reaches a real
// provider: Zoom, Google and Resend are answered in-process; every other host is refused
// (599) and recorded, exactly like the base harness. Credentials are dummy values.
//
// Mocks model only the provider behaviour the BrightPath code depends on (shapes taken
// from lib/zoom-api.ts, lib/google-calendar-*.{ts,mjs}, app/api/google-calendar/**,
// lib/*email*.ts). They are NOT evidence of real provider behaviour.

export const MOCK_ENV = Object.freeze({
  ZOOM_ACCOUNT_ID: "mock-zoom-account-1", ZOOM_CLIENT_ID: "mock-zoom-client-1", ZOOM_CLIENT_SECRET: "mock-zoom-secret-1",
  ZOOM_ACCOUNT_2_ACCOUNT_ID: "mock-zoom-account-2", ZOOM_ACCOUNT_2_CLIENT_ID: "mock-zoom-client-2", ZOOM_ACCOUNT_2_CLIENT_SECRET: "mock-zoom-secret-2",
  GOOGLE_CLIENT_ID: "mock-google-client", GOOGLE_CLIENT_SECRET: "mock-google-secret", GOOGLE_CALENDAR_REDIRECT_URI: "https://legacy.invalid/api/google-calendar/callback",
  RESEND_API_KEY: "mock-resend-key", PASSWORD_RESET_FROM_EMAIL: "BrightPath <no-reply@example.invalid>", APP_BASE_URL: "https://legacy.invalid",
});

const ZONE_OFFSET_MINUTES = { "Asia/Kuala_Lumpur": 480, "Asia/Singapore": 480, UTC: 0 };
const MOCK_ZOOM_HOSTS = { ZOOM_ACCOUNT_1: { id: "mock-host-1a", email: "host-1a@zoom.mock.invalid", first_name: "Mock", last_name: "Host 1A", type: 2 },
  ZOOM_ACCOUNT_2: { id: "mock-host-2a", email: "host-2a@zoom.mock.invalid", first_name: "Mock", last_name: "Host 2A", type: 2 } };
const ACCOUNT_BY_CLIENT = { "mock-zoom-client-1": "ZOOM_ACCOUNT_1", "mock-zoom-client-2": "ZOOM_ACCOUNT_2" };

const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: body === undefined ? {} : { "content-type": "application/json" } });
const toUtc = (startTime, timezone) => {
  if (/[Zz]|[+-]\d\d:\d\d$/.test(startTime)) return new Date(startTime);
  return new Date(Date.parse(`${startTime}Z`) - (ZONE_OFFSET_MINUTES[timezone] ?? 0) * 60_000);
};
const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");
const localWeekday = (date, timezone) => new Date(date.getTime() + (ZONE_OFFSET_MINUTES[timezone] ?? 0) * 60_000).getUTCDay();

/** Weekly occurrences (Zoom weekly_days: 1=Sunday … 7=Saturday). */
function weeklyOccurrences(meeting) {
  const recurrence = meeting.recurrence;
  if (meeting.type !== 8 || recurrence?.type !== 2) return undefined;
  const days = String(recurrence.weekly_days ?? "").split(",").map((d) => Number(d) - 1).filter((d) => d >= 0 && d <= 6);
  const first = new Date(meeting.start_time);
  const limit = Number(recurrence.end_times ?? 10);
  const occurrences = [];
  for (let offset = 0; occurrences.length < limit && offset < 400; offset += 1) {
    const at = new Date(first.getTime() + offset * 86_400_000);
    if (!days.includes(localWeekday(at, meeting.timezone))) continue;
    occurrences.push({ occurrence_id: String(at.getTime()), start_time: iso(at), duration: meeting.duration, status: "available" });
  }
  return occurrences;
}

/** The pre-existing recurring meeting used for Zoom Import (Account 1). Deterministic per call. */
export function seededImportMeeting({ weekday, startDate, startTime = "10:00", duration = 60 }) {
  const start = toUtc(`${startDate}T${startTime}:00`, "Asia/Kuala_Lumpur");
  return { id: 81000000001, account: "ZOOM_ACCOUNT_1", host_id: MOCK_ZOOM_HOSTS.ZOOM_ACCOUNT_1.id, topic: "Mock Imported Weekly Meeting", type: 8,
    start_time: iso(start), duration, timezone: "Asia/Kuala_Lumpur", status: "waiting", join_url: "https://mock.zoom.us/j/81000000001",
    recurrence: { type: 2, repeat_interval: 1, weekly_days: String(weekday + 1), end_times: 12 } };
}

export function createProviderMocks(side, { seedMeetings = [] } = {}) {
  const calls = [];
  const blocked = [];
  const emails = [];
  const failures = [];
  const zoom = { meetings: new Map(), nextId: 82000000001, tokens: new Map(), tokenCount: 0 };
  const google = { events: new Map(), validTokens: new Set(["dummy-access-not-real"]), refreshTokens: new Set(["dummy-refresh-not-real"]), tokenCount: 0, codes: new Set(["mock-auth-code"]) };
  for (const seed of seedMeetings) zoom.meetings.set(seed.id, structuredClone({ ...seed, occurrences: undefined, deleted: false, deletedOccurrences: [], occurrenceOverrides: {} }));

  /** Inject one provider failure: the next matching call gets `status`/`body`. */
  const failNext = (match, status, body) => failures.push({ match, status, body });
  const injected = (key) => {
    const index = failures.findIndex((failure) => failure.match.test(key));
    if (index < 0) return null;
    const [failure] = failures.splice(index, 1);
    return json(failure.status, failure.body);
  };

  const meetingView = (meeting) => {
    // Mock-internal bookkeeping (account, deleted, deletedOccurrences, occurrenceOverrides) is never returned.
    const { deletedOccurrences, occurrenceOverrides } = meeting;
    const view = Object.fromEntries(Object.entries(meeting).filter(([key]) => !["account", "deleted", "deletedOccurrences", "occurrenceOverrides"].includes(key)));
    // A PATCHed occurrence keeps its occurrence_id and reports its new start/duration, as Zoom does.
    const occurrences = weeklyOccurrences(meeting)?.map((o) => ({ ...o, ...(occurrenceOverrides[o.occurrence_id] ?? {}) }))
      .map((o) => deletedOccurrences.includes(o.occurrence_id) ? { ...o, status: "deleted" } : o);
    return { ...view, ...(occurrences ? { occurrences } : {}) };
  };
  const zoomAccountFor = (request) => zoom.tokens.get((request.headers.get("authorization") ?? "").replace(/^Bearer /, "")) ?? null;

  async function handleZoom(request, url, key) {
    if (url.hostname === "zoom.us" && url.pathname === "/oauth/token" && request.method === "POST") {
      const [clientId] = atob((request.headers.get("authorization") ?? "").replace(/^Basic /, "")).split(":");
      const account = ACCOUNT_BY_CLIENT[clientId];
      if (!account) return json(401, { reason: "Invalid client_id or client_secret", error: "invalid_client" });
      const token = `mock-zoom-token-${account}-${++zoom.tokenCount}`;
      zoom.tokens.set(token, account);
      return json(200, { access_token: token, token_type: "bearer", expires_in: 3599, scope: "meeting:read:admin meeting:write:admin user:read:admin" });
    }
    const account = zoomAccountFor(request);
    if (!account) return json(401, { code: 124, message: "Invalid access token." });
    const path = url.pathname.replace(/^\/v2/, "");
    if (path === "/users" && request.method === "GET") return json(200, { page_size: 100, total_records: 1, users: [MOCK_ZOOM_HOSTS[account]] });
    const hostMeetings = path.match(/^\/users\/([^/]+)\/meetings$/);
    if (hostMeetings) {
      const hostId = decodeURIComponent(hostMeetings[1]);
      if (hostId !== MOCK_ZOOM_HOSTS[account].id) return json(404, { code: 1001, message: "User does not exist." });
      if (request.method === "GET") return json(200, { page_size: 100, total_records: 0, next_page_token: "", meetings: [...zoom.meetings.values()].filter((m) => m.account === account && m.host_id === hostId && !m.deleted).map(meetingView) });
      if (request.method === "POST") {
        const input = await request.json();
        const id = zoom.nextId++;
        const meeting = { id, account, host_id: hostId, topic: input.topic, ...(input.agenda ? { agenda: input.agenda } : {}), type: input.type, start_time: iso(toUtc(input.start_time, input.timezone)), duration: input.duration,
          timezone: input.timezone, status: "waiting", join_url: `https://mock.zoom.us/j/${id}`, ...(input.recurrence ? { recurrence: input.recurrence } : {}), deleted: false, deletedOccurrences: [], occurrenceOverrides: {} };
        zoom.meetings.set(id, meeting);
        return json(201, meetingView(meeting));
      }
    }
    const single = path.match(/^\/meetings\/(\d+)$/);
    if (single) {
      const meeting = zoom.meetings.get(Number(single[1]));
      // Meetings are scoped to the account that owns them: another account's token sees 404/3001.
      if (!meeting || meeting.deleted || meeting.account !== account) return json(404, { code: 3001, message: "Meeting does not exist." });
      const occurrence = url.searchParams.get("occurrence_id");
      if (request.method === "GET") return json(200, meetingView(meeting));
      if (request.method === "DELETE") { if (occurrence) meeting.deletedOccurrences.push(occurrence); else meeting.deleted = true; return json(204); }
      if (request.method === "PATCH") {
        const input = await request.json();
        if (occurrence) {
          if (!weeklyOccurrences(meeting)?.some((o) => o.occurrence_id === occurrence) || meeting.deletedOccurrences.includes(occurrence)) return json(404, { code: 3001, message: "Meeting occurrence does not exist." });
          meeting.occurrenceOverrides[occurrence] = { ...(input.start_time !== undefined ? { start_time: iso(toUtc(input.start_time, meeting.timezone)) } : {}), ...(input.duration !== undefined ? { duration: input.duration } : {}) };
        } else {
          for (const field of ["topic", "duration", "timezone", "recurrence", "agenda"]) if (input[field] !== undefined) meeting[field] = input[field];
          if (input.start_time !== undefined) meeting.start_time = iso(toUtc(input.start_time, input.timezone ?? meeting.timezone));
        }
        return json(204);
      }
    }
    return json(404, { code: 404, message: `Mock Zoom: unsupported ${request.method} ${path} (${key})` });
  }

  async function handleGoogle(request, url) {
    if (url.hostname === "oauth2.googleapis.com" && url.pathname === "/token") {
      const form = new URLSearchParams(await request.text());
      if (form.get("client_id") !== MOCK_ENV.GOOGLE_CLIENT_ID || form.get("client_secret") !== MOCK_ENV.GOOGLE_CLIENT_SECRET) return json(401, { error: "invalid_client" });
      if (form.get("grant_type") === "authorization_code") {
        if (!google.codes.delete(form.get("code") ?? "") || form.get("redirect_uri") !== MOCK_ENV.GOOGLE_CALENDAR_REDIRECT_URI) return json(400, { error: "invalid_grant" });
        const access = `mock-google-access-${++google.tokenCount}`;
        google.validTokens.add(access); google.refreshTokens.add("mock-google-refresh-1");
        return json(200, { access_token: access, refresh_token: "mock-google-refresh-1", expires_in: 3599, scope: "https://www.googleapis.com/auth/calendar.events openid email", token_type: "Bearer" });
      }
      if (form.get("grant_type") === "refresh_token") {
        if (!google.refreshTokens.has(form.get("refresh_token") ?? "")) return json(400, { error: "invalid_grant" });
        const access = `mock-google-access-${++google.tokenCount}`;
        google.validTokens.add(access);
        return json(200, { access_token: access, expires_in: 3599, token_type: "Bearer" });
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (url.hostname === "oauth2.googleapis.com" && url.pathname === "/revoke") {
      const token = new URLSearchParams(await request.text()).get("token") ?? "";
      google.validTokens.delete(token); google.refreshTokens.delete(token);
      return json(200, {});
    }
    const bearer = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    if (!google.validTokens.has(bearer)) return json(401, { error: { code: 401, errors: [{ reason: "authError" }] } });
    if (url.hostname === "openidconnect.googleapis.com" && url.pathname === "/v1/userinfo") return json(200, { sub: "mock-google-subject", email: "teacher.one.calendar@example.invalid", email_verified: true });
    const calendarPath = url.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)(?:\/events(?:\/([^/]+))?)?$/);
    if (url.hostname !== "www.googleapis.com" || !calendarPath) return json(404, { error: { code: 404, errors: [{ reason: "notFound" }] } });
    const calendarId = decodeURIComponent(calendarPath[1]);
    if (!url.pathname.includes("/events")) return json(200, { id: calendarId === "primary" ? "teacher.one.calendar@example.invalid" : calendarId, summary: "Mock Teacher Calendar", timeZone: "Asia/Kuala_Lumpur" });
    const eventId = calendarPath[2] ? decodeURIComponent(calendarPath[2]) : null;
    const keyOf = (id) => `${calendarId}/${id}`;
    if (!eventId && request.method === "POST") {
      const input = await request.json();
      const existing = google.events.get(keyOf(input.id));
      if (existing) return json(409, { error: { code: 409, errors: [{ reason: "duplicate" }] } });
      const event = { ...input, status: "confirmed" };
      google.events.set(keyOf(input.id), event);
      return json(200, event);
    }
    const event = eventId ? google.events.get(keyOf(eventId)) : null;
    if (!event) return json(404, { error: { code: 404, errors: [{ reason: "notFound" }] } });
    if (request.method === "GET") return json(200, event);
    if (request.method === "DELETE") { if (event.status === "cancelled") return json(410, { error: { code: 410, errors: [{ reason: "deleted" }] } }); event.status = "cancelled"; return json(204); }
    if (request.method === "PATCH" || request.method === "PUT") {
      if (event.status === "cancelled") return json(410, { error: { code: 410, errors: [{ reason: "deleted" }] } });
      Object.assign(event, await request.json());
      return json(200, event);
    }
    return json(405, { error: { code: 405 } });
  }

  async function handleResend(request) {
    if (request.headers.get("authorization") !== `Bearer ${MOCK_ENV.RESEND_API_KEY}`) return json(401, { name: "validation_error" });
    const payload = await request.json();
    emails.push(payload);
    return json(200, { id: `mock-email-${emails.length}` });
  }

  async function outboundService(request) {
    const url = new URL(request.url);
    const key = `${request.method} ${url.hostname}${url.pathname}${url.search}`;
    const provider = /(^|\.)zoom\.us$/.test(url.hostname) ? "zoom" : /googleapis\.com$/.test(url.hostname) ? "google" : url.hostname === "api.resend.com" ? "resend" : null;
    if (!provider) { blocked.push(key); return new Response("External network blocked by the Shared API local harness", { status: 599 }); }
    const call = { provider, key, status: 0 };
    calls.push(call);
    const response = injected(key) ?? (provider === "zoom" ? await handleZoom(request, url, key) : provider === "google" ? await handleGoogle(request, url) : await handleResend(request));
    call.status = response.status;
    return response;
  }

  return { side, outboundService, calls, blocked, emails, zoom, google, failNext, pendingFailures: () => failures.length,
    liveMeetings: () => [...zoom.meetings.values()].filter((m) => !m.deleted).map(meetingView),
    reset() { calls.length = 0; blocked.length = 0; emails.length = 0; } };
}
