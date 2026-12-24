import { isZoomProviderAccountKey, type ZoomProviderAccountKey as ProviderAccountKey } from "@/lib/zoom-provider-accounts.mjs";
import { env } from "cloudflare:workers";
import { ZoomTokenCache } from "@/lib/zoom-token-cache.mjs";
import { testProviderConfiguration, testProviderFetch } from "@/lib/test-provider-network";

const ZOOM_OAUTH_URL = "https://zoom.us/oauth/token";
const ZOOM_API_URL = "https://api.zoom.us/v2";

export type ZoomProviderAccountKey = ProviderAccountKey;
export const ZOOM_ACCOUNT_1: ZoomProviderAccountKey = "ZOOM_ACCOUNT_1";
export const ZOOM_ACCOUNT_2: ZoomProviderAccountKey = "ZOOM_ACCOUNT_2";

export type ZoomEnvironment = {
  ENVIRONMENT?: string;
  ZOOM_ACCOUNT_ID?: string;
  ZOOM_CLIENT_ID?: string;
  ZOOM_CLIENT_SECRET?: string;
  ZOOM_ACCOUNT_2_ACCOUNT_ID?: string;
  ZOOM_ACCOUNT_2_CLIENT_ID?: string;
  ZOOM_ACCOUNT_2_CLIENT_SECRET?: string;
  ZOOM_ACCOUNT_3_ACCOUNT_ID?: string;
  ZOOM_ACCOUNT_3_CLIENT_ID?: string;
  ZOOM_ACCOUNT_3_CLIENT_SECRET?: string;
  ZOOM_ACCOUNT_4_ACCOUNT_ID?: string;
  ZOOM_ACCOUNT_4_CLIENT_ID?: string;
  ZOOM_ACCOUNT_4_CLIENT_SECRET?: string;
  ZOOM_ACCOUNT_1_HOST_EMAIL?: string;
  ZOOM_ACCOUNT_3_HOST_EMAIL?: string;
  ZOOM_ACCOUNT_4_HOST_EMAIL?: string;
};

type ZoomTokenResponse = {
  access_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
};

export type ZoomUser = {
  id: string;
  first_name?: string;
  last_name?: string;
  display_name?: string;
  email?: string;
  type?: number;
  status?: string;
};

export type ZoomMeeting = {
  agenda?: string;
  id: number;
  host_id: string;
  topic: string;
  start_time: string;
  duration: number;
  join_url: string;
  type?: number;
  timezone?: string;
  status?: string;
  recurrence?: { type?: number; repeat_interval?: number; weekly_days?: string; end_type?: number; end_date_time?: string; end_times?: number };
  occurrences?: Array<{ occurrence_id?: string; start_time?: string; duration?: number; status?: string }>;
};

type ZoomUsersResponse = {
  users?: ZoomUser[];
  next_page_token?: string;
};

export type CreateZoomMeetingInput = {
  agenda?: string;
  topic: string;
  startTime: string;
  duration: number;
  timezone?: string;
  recurrence?: { type: 2; repeatInterval: number; weeklyDays: string; endTimes: number };
};

// `type` is sent only to convert a one-time meeting (2) to a fixed-time recurring one (8) in place.
export type UpdateZoomMeetingInput = Partial<CreateZoomMeetingInput> & { type?: 8 };

/** An intentionally sparse error that is safe to record in server logs. */
export class ZoomApiError extends Error {
  readonly status: number;
  readonly zoomCode: number | null;

  constructor(status: number, zoomCode: number | null = null) {
    super("zoom_api_request_failed");
    this.name = "ZoomApiError";
    this.status = status;
    this.zoomCode = zoomCode;
  }
}

export function zoomConfig(providerAccountKey: ZoomProviderAccountKey, runtime: ZoomEnvironment = env as unknown as ZoomEnvironment) {
  if (!isZoomProviderAccountKey(providerAccountKey)) throw new Error("zoom_provider_account_invalid");
  if (runtime.ENVIRONMENT === 'test') {
    const { runtime: isolated } = testProviderConfiguration(runtime as Record<string, unknown>,providerAccountKey);
    return { accountId: String(isolated.TEST_ZOOM_ACCOUNT_ID), clientId: String(isolated.TEST_ZOOM_CLIENT_ID), clientSecret: String(isolated.TEST_ZOOM_CLIENT_SECRET) };
  }
  // Each key reads only its own bindings. ZOOM_ACCOUNT_4 (the new Zoom Account 2)
  // never falls back to the legacy ZOOM_ACCOUNT_2_* credentials, or vice versa.
  const credentials: Record<ZoomProviderAccountKey, { accountId?: string; clientId?: string; clientSecret?: string }> = {
    ZOOM_ACCOUNT_1: { accountId: runtime.ZOOM_ACCOUNT_ID, clientId: runtime.ZOOM_CLIENT_ID, clientSecret: runtime.ZOOM_CLIENT_SECRET },
    ZOOM_ACCOUNT_2: { accountId: runtime.ZOOM_ACCOUNT_2_ACCOUNT_ID, clientId: runtime.ZOOM_ACCOUNT_2_CLIENT_ID, clientSecret: runtime.ZOOM_ACCOUNT_2_CLIENT_SECRET },
    ZOOM_ACCOUNT_3: { accountId: runtime.ZOOM_ACCOUNT_3_ACCOUNT_ID, clientId: runtime.ZOOM_ACCOUNT_3_CLIENT_ID, clientSecret: runtime.ZOOM_ACCOUNT_3_CLIENT_SECRET },
    ZOOM_ACCOUNT_4: { accountId: runtime.ZOOM_ACCOUNT_4_ACCOUNT_ID, clientId: runtime.ZOOM_ACCOUNT_4_CLIENT_ID, clientSecret: runtime.ZOOM_ACCOUNT_4_CLIENT_SECRET },
  };
  const values = credentials[providerAccountKey];
  const accountId = values.accountId?.trim();
  const clientId = values.clientId?.trim();
  const clientSecret = values.clientSecret?.trim();
  if (!accountId || !clientId || !clientSecret) throw new Error("zoom_not_configured");
  return { accountId, clientId, clientSecret };
}

const tokenCache = new ZoomTokenCache();
const TOKEN_SAFETY_WINDOW_MS = 60_000;

export function clearZoomTokenCache(providerAccountKey?: ZoomProviderAccountKey) {
  tokenCache.clear(providerAccountKey);
}
async function safeZoomError(response: Response) {
  try {
    const payload = await response.json() as { code?: unknown };
    return typeof payload.code === "number" && Number.isSafeInteger(payload.code) ? payload.code : null;
  } catch {
    return null;
  }
}

async function zoomRequest<T>(providerAccountKey: ZoomProviderAccountKey, path: string, token: string, init: RequestInit = {}): Promise<{ status: number; data: T }> {
  const started = performance.now();
  let status: number | null = null;
  try { return await boundedZoomOperation(async (signal) => {
    const send = (env as ZoomEnvironment).ENVIRONMENT === 'test' ? (url: string, options: RequestInit) => testProviderFetch('zoom', url, options,undefined,providerAccountKey) : fetch;
    const response = await send(`${ZOOM_API_URL}${path}`, {
      ...init, signal,
      headers: { "content-type": "application/json", ...init.headers, authorization: `Bearer ${token}` },
    });
    status = response.status;
    if (!response.ok) throw new ZoomApiError(response.status, await safeZoomError(response));
    const data = response.status === 204 ? undefined as T : await response.json() as T;
    return { status: response.status, data };
  }); } finally {
    // Never log paths, IDs, query strings, links, tokens or provider bodies.
    console.info("brightpath_zoom_http_timing", { providerAccountKey,
      method: init.method ?? "GET", resource: path.startsWith('/users?') ? 'users' : path.startsWith('/users/') ? 'host_meetings' : path.includes('/recordings') ? 'recording' : path.startsWith('/past_meetings/') ? 'past_meeting' : 'meeting',
      occurrence: path.includes('occurrence_id='), status, duration_ms: Math.round(performance.now() - started) });
  }
}

// Include response-body parsing in the deadline; an aborted/hung fetch must not
// leave Restore busy indefinitely. Errors never carry headers or provider text.
async function boundedZoomOperation<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation(controller.signal), new Promise<never>((_,reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new ZoomApiError(504)); },8_000);
    })]);
  } finally { clearTimeout(timer); }
}

export async function getZoomAccessTokenResult(providerAccountKey: ZoomProviderAccountKey, runtime?: ZoomEnvironment): Promise<{ status: number; token: string }> {
  // Controlled Test operations obtain and verify a fresh token. They never read
  // or populate the existing account-slot cache used by Teacher deployments.
  const isolated = (runtime ?? env as ZoomEnvironment).ENVIRONMENT === 'test';
  const { accountId, clientId, clientSecret } = zoomConfig(providerAccountKey, runtime);
  const credentialKey = JSON.stringify([accountId, clientId, clientSecret]);
  const cached = isolated ? null : tokenCache.get(providerAccountKey, Date.now(), TOKEN_SAFETY_WINDOW_MS, credentialKey);
  if (cached) return { status: 200, token: cached };
  const credentials = btoa(`${clientId}:${clientSecret}`);
  const body = new URLSearchParams({ grant_type: "account_credentials", account_id: accountId });
  return boundedZoomOperation(async (signal) => {
  const send = isolated ? (url: string, options: RequestInit) => testProviderFetch('zoomToken', url, options, runtime as Record<string, unknown> | undefined,providerAccountKey) : fetch;
  const response = await send(ZOOM_OAUTH_URL, {
    signal,
    method: "POST",
    headers: {
      authorization: `Basic ${credentials}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!response.ok) throw new ZoomApiError(response.status, await safeZoomError(response));
  const payload = await response.json() as ZoomTokenResponse;
  if (typeof payload.access_token !== "string" || !payload.access_token) throw new ZoomApiError(502);
  const expiresIn = typeof payload.expires_in === "number" && payload.expires_in > 0 ? payload.expires_in : 3600;
  // OAuth scopes belong to this account's freshly issued token. Do not decode
  // credentials or assume changing App scopes changed a previously cached token.
  const scopes = typeof payload.scope === "string" ? payload.scope.split(/\s+/) : null;
  console.info("zoom_token_scope_check", { providerAccountKey, freshToken:true,
    recoverScopePresent:scopes ? scopes.includes("meeting:update:status:admin") : null });
  if (!isolated) tokenCache.set(providerAccountKey, payload.access_token, Date.now() + expiresIn * 1000, credentialKey);
  return { status: response.status, token: payload.access_token };
  });
}

export async function getZoomAccessToken(providerAccountKey: ZoomProviderAccountKey, runtime?: ZoomEnvironment): Promise<string> {
  return (await getZoomAccessTokenResult(providerAccountKey, runtime)).token;
}

export async function listZoomUsers(providerAccountKey: ZoomProviderAccountKey, token: string, pageToken?: string) {
  const query = new URLSearchParams({ status: "active", page_size: "100" });
  if (pageToken) query.set("next_page_token", pageToken);
  const result = await zoomRequest<ZoomUsersResponse>(providerAccountKey, `/users?${query}`, token);
  return {
    status: result.status,
    data: {
      users: (result.data.users ?? []).map(({ id, first_name, last_name, display_name, email, type, status }) => ({
        id, first_name, last_name, display_name, email, type, status,
      })),
      nextPageToken: result.data.next_page_token,
    },
  };
}

export class ZoomHostConfigurationError extends Error {
  constructor(providerAccountKey: ZoomProviderAccountKey, reason: string) {
    super(`Zoom host configuration for ${providerAccountKey}: ${reason}.`);
    this.name = "ZoomHostConfigurationError";
  }
}

/** Resolve the host using only the selected provider's OAuth token and active users. */
export async function resolveZoomMeetingHost(
  providerAccountKey: ZoomProviderAccountKey,
  token: string,
  options: { savedHostId?: string; requireSavedHost?: boolean } = {},
) {
  const runtime = env as ZoomEnvironment;
  const isolated = runtime.ENVIRONMENT === "test";
  const { savedHostId, requireSavedHost } = options;
  const emailKey = providerAccountKey === "ZOOM_ACCOUNT_2" ? undefined : `${providerAccountKey}_HOST_EMAIL` as const;
  const hostId = isolated ? testProviderConfiguration(runtime, providerAccountKey).policy.zoomHost
    : providerAccountKey === ZOOM_ACCOUNT_2 ? savedHostId : undefined;
  // Old Account 2 is standalone. Its default Gmail is resolved independently
  // of Account 4, and an explicit legacy host stays scoped to Account 2.
  const email = (emailKey ? runtime[emailKey] : "onlinezoomtuition02@gmail.com")?.trim().toLowerCase();
  const fail = (reason: string) => new ZoomHostConfigurationError(providerAccountKey, reason);
  if (!hostId && !email) throw fail(`set ${emailKey}`);

  const matches: ZoomUser[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  let status: number;
  do {
    const result = await listZoomUsers(providerAccountKey, token, pageToken);
    status = result.status;
    matches.push(...result.data.users.filter((user) => hostId ? user.id === hostId : user.email?.trim().toLowerCase() === email));
    pageToken = result.data.nextPageToken;
    if (pageToken && seen.has(pageToken)) throw fail("Zoom returned an incomplete active user list");
    if (pageToken) seen.add(pageToken);
  } while (pageToken);

  if (matches.length !== 1) throw fail(matches.length ? "the intended host matched multiple users" : "the intended host was not found among active users");
  const [host] = matches;
  // Preserve Basic support for the standalone account and the isolated test
  // host. The three shared-tenant providers require a licensed/on-prem host.
  const eligible = host.type === 2 || host.type === 3
    || (host.type === 1 && (providerAccountKey === ZOOM_ACCOUNT_2 || isolated));
  if (!host.id?.trim() || (host.status && host.status.toLowerCase() !== "active") || !eligible) {
    throw fail("the intended host is inactive or ineligible");
  }
  if (requireSavedHost && host.id !== savedHostId) throw fail("the saved Zoom host is unavailable for this operation");
  return { host, status };
}

function safeMeeting(meeting: ZoomMeeting): ZoomMeeting {
  const { id, host_id, topic, start_time, duration, join_url, type, timezone, status, recurrence, occurrences, agenda } = meeting;
  return { id, host_id, topic, start_time, duration, join_url, type, timezone, status, recurrence, occurrences, ...(agenda!==undefined?{agenda}:{}) };
}

export async function listZoomMeetings(providerAccountKey: ZoomProviderAccountKey, token: string, userId: string, pageToken?: string) {
  const result = await zoomRequest<{ meetings?: ZoomMeeting[]; next_page_token?:string }>(providerAccountKey, `/users/${encodeURIComponent(userId)}/meetings?type=upcoming&page_size=100${pageToken?`&next_page_token=${encodeURIComponent(pageToken)}`:""}`, token);
  return { status: result.status, data: { meetings: (result.data.meetings ?? []).map(safeMeeting),...(result.data.next_page_token?{nextPageToken:result.data.next_page_token}:{}) } };
}

export async function createZoomMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, userId: string, input: CreateZoomMeetingInput) {
  const result = await zoomRequest<ZoomMeeting>(providerAccountKey, `/users/${encodeURIComponent(userId)}/meetings`, token, {
    method: "POST",
    body: JSON.stringify({
      topic: input.topic,
      ...(input.agenda?{agenda:input.agenda}:{}),
      type: input.recurrence ? 8 : 2,
      start_time: input.startTime,
      duration: input.duration,
      timezone: input.timezone ?? "UTC",
      ...(input.recurrence ? { recurrence: { type: input.recurrence.type, repeat_interval: input.recurrence.repeatInterval, weekly_days: input.recurrence.weeklyDays, end_times: input.recurrence.endTimes } } : {}),
    }),
  });
  return { status: result.status, data: safeMeeting(result.data) };
}

/** Meeting UUIDs that start with "/" or contain "//" must be encoded twice. */
export function zoomMeetingPathId(id: string) {
  return id.startsWith("/") || id.includes("//") ? encodeURIComponent(encodeURIComponent(id)) : encodeURIComponent(id);
}

/** Read-only: every past instance (actual start) of one meeting ID. */
export async function listPastMeetingInstances(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: string) {
  const result = await zoomRequest<{ meetings?: { uuid?: unknown; start_time?: unknown }[] }>(providerAccountKey, `/past_meetings/${zoomMeetingPathId(meetingId)}/instances`, token, { cache: "no-store" });
  return (result.data?.meetings ?? [])
    .filter((m): m is { uuid: string; start_time: string } => typeof m.uuid === "string" && typeof m.start_time === "string")
    .map(m => ({ uuid: m.uuid, startTime: m.start_time }));
}

/** Read-only: the cloud recording of one meeting instance (UUID), or of the latest instance for a meeting ID. */
export async function getZoomMeetingRecording(providerAccountKey: ZoomProviderAccountKey, token: string, uuidOrMeetingId: string) {
  const result = await zoomRequest<{ uuid?: unknown; start_time?: unknown; duration?: unknown; share_url?: unknown }>(providerAccountKey, `/meetings/${zoomMeetingPathId(uuidOrMeetingId)}/recordings`, token, { cache: "no-store" });
  const data = result.data ?? {};
  if (typeof data.uuid !== "string" || typeof data.start_time !== "string" || typeof data.share_url !== "string" || !data.share_url.startsWith("https://")) return null;
  return { uuid: data.uuid, startTime: data.start_time, durationMinutes: typeof data.duration === "number" ? data.duration : 0, shareUrl: data.share_url };
}

export async function getZoomMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number, options: { showPreviousOccurrences?: boolean; includePasscode?: boolean } = {}) {
  // Read-only. Previous occurrences are requested only for recurrence-expiry inspection.
  const query = options.showPreviousOccurrences ? "?show_previous_occurrences=true" : "";
  const result = await zoomRequest<ZoomMeeting & { password?: unknown }>(providerAccountKey, `/meetings/${meetingId}${query}`, token, { cache: "no-store" });
  // The passcode stays out of the meeting object, so it is never saved or logged
  // with it. It is returned only to a caller that asks for it explicitly.
  if (options.includePasscode) return { status: result.status, data: safeMeeting(result.data), passcode: typeof result.data?.password === "string" && result.data.password ? result.data.password : null };
  return { status: result.status, data: safeMeeting(result.data) };
}

export async function updateZoomMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number, input: UpdateZoomMeetingInput) {
  return zoomRequest<void>(providerAccountKey, `/meetings/${meetingId}`, token, {
    method: "PATCH",
    body: JSON.stringify({
      ...(input.topic === undefined ? {} : { topic: input.topic }),
      ...(input.startTime === undefined ? {} : { start_time: input.startTime }),
      ...(input.duration === undefined ? {} : { duration: input.duration }),
      ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
      ...(input.type === undefined ? {} : { type: input.type }),
      ...(input.recurrence === undefined ? {} : { recurrence: { type: input.recurrence.type, repeat_interval: input.recurrence.repeatInterval, weekly_days: input.recurrence.weeklyDays, end_times: input.recurrence.endTimes } }),
    }),
  });
}

export async function deleteZoomMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number) {
  return zoomRequest<void>(providerAccountKey, `/meetings/${meetingId}`, token, { method: "DELETE" });
}

/** Deletes one occurrence from a recurring meeting without touching its series. */
export async function deleteZoomMeetingOccurrence(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number, occurrenceId: string) {
  return zoomRequest<void>(providerAccountKey, `/meetings/${meetingId}?occurrence_id=${encodeURIComponent(occurrenceId)}`, token, { method: "DELETE" });
}

/** V3 is opt-in on the server. Never enable before separately authorized QA. */
export function zoomLifecycleV3Enabled(runtime: { ZOOM_LIFECYCLE_V3?: string } = env as unknown as { ZOOM_LIFECYCLE_V3?: string }) {
  return runtime.ZOOM_LIFECYCLE_V3 === "true";
}

/** Single occurrence only: this wrapper cannot accept recurrence or series fields. */
export async function patchZoomMeetingOccurrence(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number, occurrenceId: string, input: {startTime: string; duration: number}) {
  if (!Number.isSafeInteger(meetingId) || meetingId <= 0 || !occurrenceId.trim() || !/[Zz]|[+-]\d\d:\d\d$/.test(input.startTime) || !Number.isFinite(Date.parse(input.startTime)) || !Number.isInteger(input.duration) || input.duration <= 0) throw new Error("zoom_occurrence_patch_invalid");
  return zoomRequest<void>(providerAccountKey, `/meetings/${meetingId}?occurrence_id=${encodeURIComponent(occurrenceId)}`, token, {
    method: "PATCH", body: JSON.stringify({start_time: malaysiaWallClock(input.startTime), timezone: "Asia/Kuala_Lumpur", duration: input.duration}),
  });
}

// Zoom read a UTC occurrence time ("...T07:00:00.000Z") as Malaysia wall-clock
// time and moved the lesson to 07:00 local. Send the local time with its
// timezone, the form the series create and update already use. Malaysia keeps
// UTC+8 all year.
function malaysiaWallClock(instant: string) {
  return new Date(Date.parse(instant) + 8 * 3600000).toISOString().slice(0, 19);
}
