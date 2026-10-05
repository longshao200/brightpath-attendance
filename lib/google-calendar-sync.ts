import { getDb } from "@/lib/server-auth";
import { GoogleRequestError, googleConfig, safeGoogleJson } from "@/lib/google-calendar-oauth";
import { buildGoogleLessonEvent, googleEventIdForLesson, isGoogleSyncableLesson } from "@/lib/google-calendar-event.mjs";
import { reconcileGoogleEvent } from "@/lib/google-calendar-reconcile.mjs";

export type SyncResult = { status: "SYNCED" | "FAILED" | "SKIPPED"; errorCode?: string };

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
  if (!(error instanceof GoogleRequestError)) return "GOOGLE_API_FAILED";
  if (error.status === 403 && error.reason === "insufficientPermissions") return "GOOGLE_SCOPE_REQUIRED";
  if (error.status === 403 && error.reason === "accessNotConfigured") return "GOOGLE_CALENDAR_API_DISABLED";
  if (error.status === 404) return "GOOGLE_CALENDAR_OR_EVENT_NOT_FOUND";
  return `GOOGLE_API_${error.status}`;
}

async function googleDelete(url: string, accessToken: string) {
  const response = await fetch(url, { method: "DELETE", headers: { authorization: `Bearer ${accessToken}` } });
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
    });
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

export async function syncLessonToGoogle(lessonInstanceId: string, context: { operation?: string } = {}): Promise<SyncResult> {
  let linkId: string | null = null;
  try {
    const db = getDb();
    const lesson = await db.prepare(`SELECT li.id, li.class_id, COALESCE(li.substitute_teacher_id, li.teacher_id) AS teacher_id, li.type, li.status,
      li.lesson_date, li.start_time, li.end_time, li.calendar_sync_enabled, c.calendar_sync_enabled AS class_calendar_sync_enabled, c.name AS class_name, c.subject
      FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.id=? AND c.status='ACTIVE' LIMIT 1`)
      .bind(lessonInstanceId).first<Record<string, unknown>>();
    if (!lesson || !lesson.teacher_id || !isGoogleSyncableLesson(lesson)) {
      console.info("google_calendar_reconcile_skipped", { lessonInstanceId, operation: context.operation ?? "lesson_sync", reason: "LESSON_INELIGIBLE" });
      return { status: "SKIPPED" };
    }
    if (!Boolean(lesson.calendar_sync_enabled) || (lesson.type === "REGULAR" && !Boolean(lesson.class_calendar_sync_enabled))) {
      console.info("google_calendar_reconcile_skipped", { lessonInstanceId, classId: String(lesson.class_id), teacherId: String(lesson.teacher_id), operation: context.operation ?? "lesson_sync", reason: "AUTO_SYNC_OFF", lessonSyncEnabled: Boolean(lesson.calendar_sync_enabled), classSyncEnabled: Boolean(lesson.class_calendar_sync_enabled) });
      return { status: "SKIPPED" };
    }
    const connection = await db.prepare(`SELECT teacher_id, calendar_id, access_token, refresh_token, token_expires_at
      FROM teacher_calendar_connections WHERE teacher_id=? AND provider='GOOGLE' LIMIT 1`)
      .bind(lesson.teacher_id).first<Record<string, unknown>>();
    if (!connection) {
      console.info("google_calendar_reconcile_skipped", { lessonInstanceId, classId: String(lesson.class_id), teacherId: String(lesson.teacher_id), operation: context.operation ?? "lesson_sync", reason: "CONNECTION_NOT_FOUND" });
      return { status: "SKIPPED" };
    }

    let link = await db.prepare(`SELECT id, google_calendar_id, google_event_id, sync_status
      FROM lesson_calendar_links WHERE lesson_instance_id=? AND provider='GOOGLE' LIMIT 1`)
      .bind(lesson.id).first<Record<string, unknown>>();
    const calendarId = String(connection.calendar_id || "primary");
    if (!link) {
      linkId = crypto.randomUUID();
      const reserved = await db.prepare(`INSERT INTO lesson_calendar_links
        (id, lesson_instance_id, teacher_id, provider, google_calendar_id, sync_status)
        VALUES (?, ?, ?, 'GOOGLE', ?, 'PENDING') ON CONFLICT(lesson_instance_id, provider) DO NOTHING`)
        .bind(linkId, lesson.id, lesson.teacher_id, calendarId).run();
      if (reserved.meta.changes !== 1) return { status: "SKIPPED" };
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
    const googleEvent = await reconcileGoogleEvent({ request: safeGoogleJson, baseUrl, headers, event, existingEventId: eventId, eventIdForAttempt: attemptEventId, rotateAttempt }) as Record<string, unknown>;
    const savedEventId = typeof googleEvent.id === "string" ? googleEvent.id : attemptEventId;
    if (!savedEventId) throw new CalendarSyncError("GOOGLE_EVENT_ID_MISSING");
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

/** Narrow Phase 2A-R cleanup for future, uncompleted Regular occurrences only. */
export async function deleteFutureRegularGoogleEvent(lessonInstanceId: string, fromDate: string): Promise<SyncResult> {
  try {
    const db = getDb();
    const link = await db.prepare(`SELECT l.id, l.teacher_id, l.google_calendar_id, l.google_event_id
      FROM lesson_calendar_links l JOIN lesson_instances li ON li.id=l.lesson_instance_id
      WHERE l.lesson_instance_id=? AND l.provider='GOOGLE' AND li.type='REGULAR'
        AND (li.status='ACTIVE' OR (li.status='CANCELLED' AND li.reason='Class schedule changed')) AND li.lesson_date>=?
        AND NOT EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id)
      LIMIT 1`).bind(lessonInstanceId, fromDate).first<Record<string, unknown>>();
    if (!link) return { status: "SKIPPED" };
    if (link.google_event_id) {
      const connection = await db.prepare(`SELECT teacher_id, access_token, refresh_token, token_expires_at
        FROM teacher_calendar_connections WHERE teacher_id=? AND provider='GOOGLE' LIMIT 1`)
        .bind(link.teacher_id).first<Record<string, unknown>>();
      if (!connection) return { status: "FAILED", errorCode: "PREVIOUS_TEACHER_CONNECTION_UNAVAILABLE" };
      const accessToken = await usableAccessToken(connection);
      const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(String(link.google_calendar_id))}/events/${encodeURIComponent(String(link.google_event_id))}`;
      await googleDelete(url, accessToken);
    }
    await db.prepare("DELETE FROM lesson_calendar_links WHERE id=? AND teacher_id=?").bind(link.id, link.teacher_id).run();
    return { status: "SYNCED" };
  } catch (error) {
    const errorCode = error instanceof CalendarSyncError ? error.code : googleErrorCode(error);
    console.warn("google_calendar_future_regular_delete_failed", {
      lessonInstanceId,
      errorCode,
      googleHttpStatus: error instanceof GoogleRequestError ? error.status : null,
    });
    return { status: "FAILED", errorCode };
  }
}

/** Deletes exactly one BrightPath-owned mapped future event, never a discovered provider event. */
export async function deleteOwnedFutureGoogleEvent(lessonInstanceId: string, fromDate: string): Promise<SyncResult> {
  let link: Record<string, unknown> | null = null;
  try {
    const db = getDb();
    link = await db.prepare(`SELECT l.id,l.teacher_id,l.google_calendar_id,l.google_event_id
      FROM lesson_calendar_links l JOIN lesson_instances li ON li.id=l.lesson_instance_id
      WHERE l.lesson_instance_id=? AND l.provider='GOOGLE' AND li.lesson_date>=? AND li.status!='COMPLETED'
      LIMIT 1`).bind(lessonInstanceId, fromDate).first<Record<string, unknown>>();
    if (!link) return { status: "SKIPPED" };
    const result = await deleteOwnedGoogleEventMapping(link);
    if (result.status === "FAILED") return result;
    await db.prepare("DELETE FROM lesson_calendar_links WHERE id=?").bind(link.id).run();
    return { status: "SYNCED" };
  } catch (error) {
    const errorCode = error instanceof CalendarSyncError ? error.code : googleErrorCode(error);
    await markFailed(link?.id ? String(link.id) : null, errorCode);
    console.warn("google_calendar_owned_event_delete_failed", { lessonInstanceId, errorCode });
    return { status: "FAILED", errorCode };
  }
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
