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
};

export type CreateZoomMeetingInput = {
  agenda?: string;
  topic: string;
  startTime: string;
  duration: number;
  timezone?: string;
  recurrence?: { type: 2; repeatInterval: number; weeklyDays: string; endTimes: number };
};

export type UpdateZoomMeetingInput = Partial<CreateZoomMeetingInput>;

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
      method: init.method ?? "GET", resource: path.startsWith('/users?') ? 'users' : path.startsWith('/users/') ? 'host_meetings' : 'meeting',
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

export async function listZoomUsers(providerAccountKey: ZoomProviderAccountKey, token: string) {
  const result = await zoomRequest<ZoomUsersResponse>(providerAccountKey, "/users?status=active&page_size=100", token);
  return {
    status: result.status,
    data: {
      users: (result.data.users ?? []).map(({ id, first_name, last_name, display_name, email, type }) => ({
        id, first_name, last_name, display_name, email, type,
      })),
    },
  };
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

export async function getZoomMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number, options: { showPreviousOccurrences?: boolean } = {}) {
  // Read-only. Previous occurrences are requested only for recurrence-expiry inspection.
  const query = options.showPreviousOccurrences ? "?show_previous_occurrences=true" : "";
  const result = await zoomRequest<ZoomMeeting>(providerAccountKey, `/meetings/${meetingId}${query}`, token, { cache: "no-store" });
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
    method: "PATCH", body: JSON.stringify({start_time: input.startTime, duration: input.duration}),
  });
}
