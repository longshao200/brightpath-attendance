import { env } from "cloudflare:workers";

const ZOOM_OAUTH_URL = "https://zoom.us/oauth/token";
const ZOOM_API_URL = "https://api.zoom.us/v2";

type ZoomEnvironment = {
  ZOOM_ACCOUNT_ID?: string;
  ZOOM_CLIENT_ID?: string;
  ZOOM_CLIENT_SECRET?: string;
};

type ZoomTokenResponse = {
  access_token?: unknown;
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
  occurrences?: Array<{ start_time?: string; duration?: number; status?: string }>;
};

type ZoomUsersResponse = {
  users?: ZoomUser[];
};

export type CreateZoomMeetingInput = {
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

function zoomConfig(runtime: ZoomEnvironment = env as unknown as ZoomEnvironment) {
  const accountId = runtime.ZOOM_ACCOUNT_ID?.trim();
  const clientId = runtime.ZOOM_CLIENT_ID?.trim();
  const clientSecret = runtime.ZOOM_CLIENT_SECRET?.trim();
  if (!accountId || !clientId || !clientSecret) throw new Error("zoom_not_configured");
  return { accountId, clientId, clientSecret };
}

async function safeZoomError(response: Response) {
  try {
    const payload = await response.json() as { code?: unknown };
    return typeof payload.code === "number" && Number.isSafeInteger(payload.code) ? payload.code : null;
  } catch {
    return null;
  }
}

async function zoomRequest<T>(path: string, token: string, init: RequestInit = {}): Promise<{ status: number; data: T }> {
  const response = await fetch(`${ZOOM_API_URL}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...init.headers,
      authorization: `Bearer ${token}`,
    },
  });
  if (!response.ok) throw new ZoomApiError(response.status, await safeZoomError(response));
  const data = response.status === 204 ? undefined as T : await response.json() as T;
  return { status: response.status, data };
}

export async function getZoomAccessTokenResult(runtime?: ZoomEnvironment): Promise<{ status: number; token: string }> {
  const { accountId, clientId, clientSecret } = zoomConfig(runtime);
  const credentials = btoa(`${clientId}:${clientSecret}`);
  const body = new URLSearchParams({ grant_type: "account_credentials", account_id: accountId });
  const response = await fetch(ZOOM_OAUTH_URL, {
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
  return { status: response.status, token: payload.access_token };
}

export async function getZoomAccessToken(runtime?: ZoomEnvironment): Promise<string> {
  return (await getZoomAccessTokenResult(runtime)).token;
}

export async function listZoomUsers(token: string) {
  const result = await zoomRequest<ZoomUsersResponse>("/users?status=active&page_size=100", token);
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
  const { id, host_id, topic, start_time, duration, join_url, type, timezone, status, recurrence, occurrences } = meeting;
  return { id, host_id, topic, start_time, duration, join_url, type, timezone, status, recurrence, occurrences };
}

export async function listZoomMeetings(token: string, userId: string) {
  const result = await zoomRequest<{ meetings?: ZoomMeeting[] }>(`/users/${encodeURIComponent(userId)}/meetings?type=upcoming&page_size=100`, token);
  return { status: result.status, data: { meetings: (result.data.meetings ?? []).map(safeMeeting) } };
}

export async function createZoomMeeting(token: string, userId: string, input: CreateZoomMeetingInput) {
  const result = await zoomRequest<ZoomMeeting>(`/users/${encodeURIComponent(userId)}/meetings`, token, {
    method: "POST",
    body: JSON.stringify({
      topic: input.topic,
      type: input.recurrence ? 8 : 2,
      start_time: input.startTime,
      duration: input.duration,
      timezone: input.timezone ?? "UTC",
      ...(input.recurrence ? { recurrence: { type: input.recurrence.type, repeat_interval: input.recurrence.repeatInterval, weekly_days: input.recurrence.weeklyDays, end_times: input.recurrence.endTimes } } : {}),
    }),
  });
  return { status: result.status, data: safeMeeting(result.data) };
}

export async function getZoomMeeting(token: string, meetingId: number) {
  const result = await zoomRequest<ZoomMeeting>(`/meetings/${meetingId}`, token);
  return { status: result.status, data: safeMeeting(result.data) };
}

export async function updateZoomMeeting(token: string, meetingId: number, input: UpdateZoomMeetingInput) {
  return zoomRequest<void>(`/meetings/${meetingId}`, token, {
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

export async function deleteZoomMeeting(token: string, meetingId: number) {
  return zoomRequest<void>(`/meetings/${meetingId}`, token, { method: "DELETE" });
}
