import { malaysiaLessonTiming } from "@/lib/lesson-time";
import { getDb } from "@/lib/server-auth";
import { GoogleRequestError, googleConfig, safeGoogleJson } from "@/lib/google-calendar-oauth";
import { buildGoogleLessonEvent, googleEventIdForLesson, isGoogleSyncableLesson } from "@/lib/google-calendar-event.mjs";
import { reconcileGoogleEvent } from "@/lib/google-calendar-reconcile.mjs";
import { env } from 'cloudflare:workers';
import { testProviderFetch } from '@/lib/test-provider-network';

export type SyncResult = { status: "SYNCED" | "FAILED" | "SKIPPED"; errorCode?: string; recipients?: CalendarRecipientResult[] };

export type OwnedGoogleEventMapping = {
  id?: unknown;
  lesson_instance_id?: unknown;
  teacher_id?: unknown;
  google_calendar_id?: unknown;
  google_event_id?: unknown;
};

class CalendarSyncError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function googleErrorCode(error: unknown) {
  if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) return "GOOGLE_REQUEST_TIMEOUT";
  if (!(error instanceof GoogleRequestError)) return "GOOGLE_API_FAILED";
  if (error.reason === "REQUEST_TIMEOUT") return "GOOGLE_REQUEST_TIMEOUT";
  if (error.status === 403 && error.reason === "insufficientPermissions") return "GOOGLE_SCOPE_REQUIRED";
  if (error.status === 403 && error.reason === "accessNotConfigured") return "GOOGLE_CALENDAR_API_DISABLED";
  if (error.status === 404) return "GOOGLE_CALENDAR_OR_EVENT_NOT_FOUND";
  return `GOOGLE_API_${error.status}`;
}

async function googleDelete(url: string, accessToken: string) {
  const send = typeof env !== 'undefined' && env.ENVIRONMENT === 'test' ? (target: string, init: RequestInit) => testProviderFetch('google', target, init) : fetch;
  const response = await send(url, { method: "DELETE", headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(8000) });
  if (response.ok || response.status === 404 || response.status === 410) return;
  let reason: string | null = null;
  try {
    const payload = await response.json() as { error?: { errors?: Array<{ reason?: unknown }> } };
    const candidate = payload.error?.errors?.[0]?.reason;
    if (typeof candidate === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(candidate)) reason = candidate;
  } catch {
    // Status alone remains a safe diagnostic when Google supplies no JSON body.
  }
  throw new GoogleRequestError(response.status, reason);
}

async function usableAccessToken(connection: Record<string, unknown>) {
  const expiresAt = connection.token_expires_at ? Date.parse(String(connection.token_expires_at)) : Number.POSITIVE_INFINITY;
  if (typeof connection.access_token === "string" && expiresAt > Date.now() + 60_000) return connection.access_token;
  if (typeof connection.refresh_token !== "string" || !connection.refresh_token) throw new CalendarSyncError("TOKEN_UNAVAILABLE");
  try {
    const config = googleConfig();
    const refreshed = await safeGoogleJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: connection.refresh_token,
        grant_type: "refresh_token",
      }),
    }, 8000);
    if (typeof refreshed.access_token !== "string" || !refreshed.access_token) throw new Error("missing_access_token");
    const expiresAtValue = typeof refreshed.expires_in === "number" ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString() : null;
    const refreshToken = typeof refreshed.refresh_token === "string" && refreshed.refresh_token ? refreshed.refresh_token : null;
    await getDb().prepare(`UPDATE teacher_calendar_connections SET access_token=?,
      refresh_token=COALESCE(?, refresh_token), token_expires_at=?, updated_at=CURRENT_TIMESTAMP
      WHERE teacher_id=? AND provider='GOOGLE'`).bind(refreshed.access_token, refreshToken, expiresAtValue, connection.teacher_id).run();
    return refreshed.access_token;
  } catch {
    throw new CalendarSyncError("TOKEN_REFRESH_FAILED");
  }
}

async function markFailed(linkId: string | null, errorCode: string) {
  if (!linkId) return;
  await getDb().prepare(`UPDATE lesson_calendar_links SET sync_status='FAILED', last_error_code=?,
    updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(errorCode, linkId).run().catch(() => undefined);
}

export type CalendarRecipientResult = { teacherId: string; calendarId: string | null; status: "SYNCED" | "FAILED" | "OFF" | "NOT_CONNECTED" | "PENDING"; errorCode?: string };

/** Reconcile every recipient using saved Class rules. The operator is never a recipient selector. */
export async function syncLessonToGoogle(lessonInstanceId: string, context: { operation?: string; skipSynced?: boolean } = {}): Promise<SyncResult> {
  const db = getDb();
  const lesson = await db.prepare(`SELECT li.*,c.name AS class_name,c.subject,c.calendar_sync_enabled AS class_calendar_sync_enabled,
      ws.assignment_mode,
      EXISTS(SELECT 1 FROM audit_logs restore WHERE restore.entity_id=li.id AND restore.entity_type='LESSON_INSTANCE' AND restore.action='ZOOM_RESTORE_PROVIDER') AS restored_zoom_occurrence,
      EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status IN ('OPEN','CLOSED')) AS attendance_locked
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id
    WHERE li.id=? AND c.status='ACTIVE' LIMIT 1`).bind(lessonInstanceId).first<Record<string, unknown>>();
  if (!lesson || !isGoogleSyncableLesson(lesson)) return { status: "SKIPPED" };
  // OPEN/CLOSED snapshots and their pre-feature provider identities remain immutable.
  if (lesson.attendance_locked || malaysiaLessonTiming(String(lesson.lesson_date),String(lesson.start_time),String(lesson.end_time)).ended) return { status: "SKIPPED" };
  if (lesson.type === "REPLACEMENT" && lesson.replaces_lesson_id && !lesson.restored_zoom_occurrence) {
    const cleanup = await deleteOwnedFutureGoogleEvent(String(lesson.replaces_lesson_id), String(lesson.original_occurrence_date));
    if(cleanup.status === "FAILED") return {status:"FAILED",errorCode:cleanup.errorCode};
  }
  const team = (lesson.type === "REGULAR" && lesson.assignment_mode === "TEAM") || (lesson.type !== "REGULAR" && Number(lesson.team_assignment ?? 0) === 1);
  const targets = team
    ? (await db.prepare(`SELECT t.id AS teacher_id FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id
        WHERE ct.class_id=? AND t.status='ACTIVE' ORDER BY t.id`).bind(lesson.class_id).all<Record<string, unknown>>()).results
    : lesson.teacher_id ? [{ teacher_id: lesson.teacher_id }] : [];
  const enabled = Boolean(lesson.calendar_sync_enabled) && (lesson.type !== "REGULAR" || Boolean(lesson.class_calendar_sync_enabled));
  const recipients: CalendarRecipientResult[] = [];
  const eligible: Array<{ teacherId: string; calendarId: string; connection: Record<string, unknown> }> = [];
  for (const target of targets) {
    const teacherId = String(target.teacher_id);
    const connection = await db.prepare(`SELECT teacher_id,calendar_id,access_token,refresh_token,token_expires_at,calendar_sync_default_enabled
      FROM teacher_calendar_connections WHERE teacher_id=? AND provider='GOOGLE' LIMIT 1`).bind(teacherId).first<Record<string, unknown>>();
    if (!enabled || (connection && !Boolean(connection.calendar_sync_default_enabled))) {
      recipients.push({ teacherId, calendarId: connection ? String(connection.calendar_id || "primary") : null, status: "OFF" });
    } else if (!connection) {
      recipients.push({ teacherId, calendarId: null, status: "NOT_CONNECTED" });
    } else eligible.push({ teacherId, calendarId: String(connection.calendar_id || "primary"), connection });
  }
  // Retired recipient/calendar identities (including future legacy Substitute events) are
  // cleaned only through captured system-owned mappings. Failures retain evidence for retry.
  const links = await db.prepare(`SELECT * FROM lesson_calendar_links WHERE lesson_instance_id=? AND provider='GOOGLE'`)
    .bind(lessonInstanceId).all<Record<string, unknown>>();
  for (const link of links.results) {
    if (eligible.some((target) => target.teacherId === String(link.teacher_id) && target.calendarId === String(link.google_calendar_id))) continue;
    const cleanup = await deleteOwnedGoogleEventMapping(link);
    if (cleanup.status === "FAILED") {
      const existing=recipients.find(recipient=>recipient.teacherId === String(link.teacher_id) && recipient.calendarId === String(link.google_calendar_id));
      if(existing){existing.status="FAILED";existing.errorCode=cleanup.errorCode;}
      else recipients.push({ teacherId: String(link.teacher_id), calendarId: String(link.google_calendar_id), status: "FAILED", errorCode: cleanup.errorCode });
    }
    else await db.prepare("DELETE FROM lesson_calendar_links WHERE id=? AND teacher_id=?").bind(link.id,link.teacher_id).run();
  }
  for (const target of eligible) {
    const result = await syncGoogleRecipient({ ...lesson, teacher_id: target.teacherId }, target.connection, {...context,skipSynced:team && context.operation === "retry_calendar_sync" && links.results.some((link)=>link.sync_status === "FAILED")});
    recipients.push({ teacherId: target.teacherId, calendarId: target.calendarId, status: result.status === "SYNCED" ? "SYNCED" : result.status === "SKIPPED" ? "PENDING" : "FAILED", errorCode: result.errorCode });
  }
  const failed = recipients.filter((recipient) => recipient.status === "FAILED");
  const synced = recipients.filter((recipient) => recipient.status === "SYNCED");
  return { status: failed.length ? "FAILED" : synced.length ? "SYNCED" : "SKIPPED",
    ...(failed.length ? { errorCode: synced.length ? "PARTIAL_FAILURE" : failed[0].errorCode } : {}), recipients };
}

async function syncGoogleRecipient(lesson: Record<string, unknown>, connection: Record<string, unknown>, context: { operation?: string; skipSynced?: boolean }): Promise<SyncResult> {
  const lessonInstanceId = String(lesson.id);
  let linkId: string | null = null;
  try {
    const db = getDb();
    const calendarId = String(connection.calendar_id || "primary");
    let link = await db.prepare(`SELECT id, google_calendar_id, google_event_id, sync_status
      FROM lesson_calendar_links WHERE lesson_instance_id=? AND provider='GOOGLE' AND teacher_id=? AND google_calendar_id=? LIMIT 1`)
      .bind(lesson.id, lesson.teacher_id, calendarId).first<Record<string, unknown>>();
    if(context.skipSynced && link?.sync_status === "SYNCED" && link.google_event_id) return {status:"SYNCED"};
    if (!link) {
      linkId = crypto.randomUUID();
      const reserved = await db.prepare(`INSERT INTO lesson_calendar_links
        (id, lesson_instance_id, teacher_id, provider, google_calendar_id, sync_status)
        VALUES (?, ?, ?, 'GOOGLE', ?, 'PENDING') ON CONFLICT(lesson_instance_id, provider, teacher_id, google_calendar_id) DO NOTHING`)
        .bind(linkId, lesson.id, lesson.teacher_id, calendarId).run();
      if (reserved.meta.changes !== 1) {
        const winner = await db.prepare("SELECT sync_status,google_event_id FROM lesson_calendar_links WHERE lesson_instance_id=? AND provider='GOOGLE' AND teacher_id=? AND google_calendar_id=?").bind(lesson.id,lesson.teacher_id,calendarId).first<Record<string,unknown>>();
        return {status:winner?.sync_status === "SYNCED" && winner.google_event_id ? "SYNCED" : "SKIPPED"};
      }
    } else {
      linkId = String(link.id);
      if (!link.google_event_id) {
        const claimed = await db.prepare(`UPDATE lesson_calendar_links SET sync_status='PENDING',
          last_error_code=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=? AND google_event_id IS NULL`).bind(linkId).run();
        if (claimed.meta.changes !== 1) return { status: "SKIPPED" };
      }
    }

    const accessToken = await usableAccessToken(connection);
    const event = buildGoogleLessonEvent(lesson);
    link = link ?? { google_calendar_id: calendarId, google_event_id: null };
    const savedCalendarId = String(link.google_calendar_id || calendarId);
    let eventId = typeof link.google_event_id === "string" ? link.google_event_id : null;
    const baseUrl = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(savedCalendarId)}/events`;
    const headers = { authorization: `Bearer ${accessToken}`, "content-type": "application/json" };
    let attemptEventId = googleEventIdForLesson(String(lesson.id), linkId);
    const rotateAttempt = async () => {
      const nextLinkId = crypto.randomUUID();
      const rotated = await db.prepare(`UPDATE lesson_calendar_links SET id=?, google_event_id=NULL, sync_status='PENDING',
        last_error_code=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=? AND teacher_id=?`).bind(nextLinkId, linkId, lesson.teacher_id).run();
      if (rotated.meta.changes !== 1) throw new CalendarSyncError("MAPPING_ROTATION_FAILED");
      linkId = nextLinkId;
      eventId = null;
      attemptEventId = googleEventIdForLesson(String(lesson.id), linkId);
      console.info("google_calendar_reconcile_stale_mapping", { lessonInstanceId, classId: String(lesson.class_id), teacherId: String(lesson.teacher_id), operation: context.operation ?? "lesson_sync", providerEventMissing: true });
      return attemptEventId;
    };
    console.info("google_calendar_reconcile_provider_attempt", { lessonInstanceId, classId: String(lesson.class_id), teacherId: String(lesson.teacher_id), lessonType: String(lesson.type), syncPreference: Boolean(lesson.calendar_sync_enabled), operation: context.operation ?? "lesson_sync", mappingFound: Boolean(link), previousSyncStatus: link?.sync_status ? String(link.sync_status) : null, requestMethod: eventId ? "PATCH" : "POST" });
    const googleEvent = await reconcileGoogleEvent({ request: (url: string, init: RequestInit) => safeGoogleJson(url, init, 8000), baseUrl, headers, event, existingEventId: eventId, eventIdForAttempt: attemptEventId, rotateAttempt }) as Record<string, unknown>;
    const savedEventId = typeof googleEvent.id === "string" ? googleEvent.id : null;
    if (!savedEventId) throw new CalendarSyncError("GOOGLE_EVENT_ID_MISSING");
    if (savedEventId !== (eventId || attemptEventId)) throw new CalendarSyncError("GOOGLE_EVENT_ID_MISMATCH");
    const mappingWrite = await db.prepare(`UPDATE lesson_calendar_links SET google_calendar_id=?, google_event_id=?,
      sync_status='SYNCED', last_synced_at=CURRENT_TIMESTAMP, last_error_code=NULL, updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND teacher_id=?`).bind(savedCalendarId, savedEventId, linkId, lesson.teacher_id).run();
    if (mappingWrite.meta.changes !== 1) throw new CalendarSyncError("MAPPING_WRITE_FAILED");
    console.info("google_calendar_reconcile_succeeded", { lessonInstanceId, classId: String(lesson.class_id), teacherId: String(lesson.teacher_id), operation: context.operation ?? "lesson_sync", providerEventReturned: Boolean(savedEventId), mappingWriteSucceeded: true });
    return { status: "SYNCED" };
  } catch (error) {
    const errorCode = error instanceof CalendarSyncError ? error.code : googleErrorCode(error);
    await markFailed(linkId, errorCode);
    console.warn("google_calendar_sync_failed", {
      lessonInstanceId,
      operation: context.operation ?? "lesson_sync",
      errorCode,
      googleHttpStatus: error instanceof GoogleRequestError ? error.status : null,
      googleReason: error instanceof GoogleRequestError ? error.reason : null,
    });
    return { status: "FAILED", errorCode };
  }
}

/** Cleanup is exact occurrence + captured mapping, including every TEAM recipient. */
export async function deleteFutureRegularGoogleEvent(lessonInstanceId: string, fromDate: string): Promise<SyncResult> {
  const eligible = await getDb().prepare(`SELECT li.id FROM lesson_instances li WHERE li.id=? AND li.type='REGULAR'
    AND (li.status='ACTIVE' OR (li.status='CANCELLED' AND li.reason='Class schedule changed')) AND li.lesson_date>=?
    AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id) LIMIT 1`)
    .bind(lessonInstanceId,fromDate).first();
  return eligible ? deleteOwnedFutureGoogleEvent(lessonInstanceId,fromDate) : { status: "SKIPPED" };
}

export async function deleteOwnedFutureGoogleEvent(lessonInstanceId: string, fromDate: string): Promise<SyncResult> {
  const links = await getDb().prepare(`SELECT l.* FROM lesson_calendar_links l JOIN lesson_instances li ON li.id=l.lesson_instance_id
    WHERE l.lesson_instance_id=? AND l.provider='GOOGLE' AND li.lesson_date>=? AND li.status!='COMPLETED'`)
    .bind(lessonInstanceId,fromDate).all<Record<string, unknown>>();
  let failed: string | undefined;
  for (const link of links.results) {
    const result = await deleteOwnedGoogleEventMapping(link);
    if (result.status === "FAILED") failed = result.errorCode;
    else await getDb().prepare("DELETE FROM lesson_calendar_links WHERE id=? AND teacher_id=?").bind(link.id,link.teacher_id).run();
  }
  return failed ? { status: "FAILED", errorCode: failed } : { status: links.results.length ? "SYNCED" : "SKIPPED" };
}

/** Deletes the provider event identified by a captured BrightPath mapping. No event discovery is performed. */
export async function deleteOwnedGoogleEventMapping(mapping: OwnedGoogleEventMapping): Promise<SyncResult> {
  if (!mapping.google_event_id) return { status: "SYNCED" };
  try {
    const db = getDb();
    const connection = await db.prepare(`SELECT teacher_id,access_token,refresh_token,token_expires_at
      FROM teacher_calendar_connections WHERE teacher_id=? AND provider='GOOGLE' LIMIT 1`).bind(mapping.teacher_id).first<Record<string, unknown>>();
    if (!connection) throw new CalendarSyncError("CONNECTION_UNAVAILABLE");
    const token = await usableAccessToken(connection);
    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(String(mapping.google_calendar_id))}/events/${encodeURIComponent(String(mapping.google_event_id))}`;
    await googleDelete(url, token);
    return { status: "SYNCED" };
  } catch (error) {
    const errorCode = error instanceof CalendarSyncError ? error.code : googleErrorCode(error);
    await markFailed(mapping.id ? String(mapping.id) : null, errorCode);
    console.warn("google_calendar_owned_mapping_delete_failed", {
      lessonInstanceId: mapping.lesson_instance_id ? String(mapping.lesson_instance_id) : null,
      errorCode,
      googleHttpStatus: error instanceof GoogleRequestError ? error.status : null,
    });
    return { status: "FAILED", errorCode };
  }
}
