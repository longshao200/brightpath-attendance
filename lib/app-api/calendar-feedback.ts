import { lessonCalendarState } from "@/lib/lesson-calendar-state.mjs";
import { getDb } from "@/lib/server-auth";
import { waitUntil } from "cloudflare:workers";
import { deleteFutureRegularGoogleEvent, syncLessonToGoogle, type SyncResult } from "@/lib/google-calendar-sync";
import { syncRegularLessons } from "@/lib/regular-lesson-materialization";

/**
 * Zoom sync detail for Class Save and Retry. Account switches (zoomMigrations,
 * each with its own status, failureReason and non-blocking scheduleWarning)
 * are reported apart from the schedule sync of every other Weekly Schedule
 * (zoomScheduleSync), so a committed switch is never shown as a sync failure.
 */
export function zoomSyncDetail(zoomSync: { status: string; migrations?: unknown[]; scheduleSync?: string; scheduleFailureReason?: string; failureReason?: string }) {
  return {
    ...(zoomSync.migrations?.length ? { zoomMigrations: zoomSync.migrations } : {}),
    ...(zoomSync.scheduleSync ? { zoomScheduleSync: zoomSync.scheduleSync } : {}),
    ...(zoomSync.scheduleFailureReason ? { zoomScheduleFailureReason: zoomSync.scheduleFailureReason } : {}),
    ...(zoomSync.failureReason ? { zoomFailureReason: zoomSync.failureReason } : {}),
  };
}

export function calendarSyncFeedback(result: Awaited<ReturnType<typeof syncLessonToGoogle>>) {
  if(result.errorCode === "PARTIAL_FAILURE") return {calendarSync:"PARTIAL_FAILED",calendarRecipients:result.recipients,calendarMessage:"Lesson saved. Calendar partially failed; retry the failed recipients."};
  return result.status === "SYNCED"
    ? { calendarSync: "SYNCED", calendarMessage: "Google Calendar synced" }
    : result.status === "FAILED"
      ? result.errorCode === "GOOGLE_SCOPE_REQUIRED"
        ? { calendarSync: "FAILED", calendarReconnectRequired: true, calendarMessage: "Lesson saved, but Google Calendar permission is missing. Reconnect Google Calendar in Settings." }
        : { calendarSync: "FAILED", calendarMessage: "Lesson saved, but Google Calendar sync failed." }
      : { calendarSync: "SKIPPED" };
}

export function calendarCleanupFeedback(result: SyncResult, message: string) {
  return result.status === "FAILED"
    ? { calendarCleanupStatus: "FAILED", calendarCleanupWarning: message, calendarReconnectRequired: result.errorCode === "GOOGLE_SCOPE_REQUIRED" }
    : { calendarCleanupStatus: result.status };
}

export async function runBoundedCalendarCleanup<T>(items: T[], cleanup: (item: T) => Promise<SyncResult>, concurrency = 5) {
  const results: SyncResult[] = [];
  for (let offset = 0; offset < items.length; offset += concurrency) {
    results.push(...await Promise.all(items.slice(offset, offset + concurrency).map(cleanup)));
  }
  const failed = results.filter((result) => result.status === "FAILED").length;
  return { results, failed, status: !items.length ? "NOT_REQUIRED" : failed === 0 ? "SUCCESS" : failed === items.length ? "FAILED" : "PARTIAL" };
}


export function deferClassCalendarSync(lessonIds: string[], operation: "add_class" | "edit_class", resetIds: string[] = []) {
  const uniqueIds = [...new Set(lessonIds)];
  const uniqueResetIds = [...new Set(resetIds)];
  if (!uniqueIds.length && !uniqueResetIds.length) return;
  const startedAt = performance.now();
  // PostgreSQL has no year 0: "0000-01-01" fails the cleanup and stops the sync that follows.
  waitUntil(Promise.all(uniqueResetIds.map(async (lessonId) => ({ lessonId, result: await deleteFutureRegularGoogleEvent(lessonId, "0001-01-01") })))
    .then(async (cleanupResults) => {
      const failedResetIds = new Set(cleanupResults.filter(({ result }) => result.status === "FAILED").map(({ lessonId }) => lessonId));
      const summary = await syncRegularLessons(uniqueIds.filter((lessonId) => !failedResetIds.has(lessonId)));
      return { ...summary, cleanupFailed: failedResetIds.size };
    }).then((summary) => {
    console.info("brightpath_deferred_calendar_sync", { operation, lessons: uniqueIds.length, elapsed_ms: Math.round(performance.now() - startedAt), ...summary });
  }).catch(() => {
    console.warn("brightpath_deferred_calendar_sync_failed", { operation, lessons: uniqueIds.length, elapsed_ms: Math.round(performance.now() - startedAt) });
  }));
}

export function deferLifecycleCalendarSync(lessonIds: string[], operation: "restore_class" | "restore_lesson") {
  const uniqueIds = [...new Set(lessonIds)];
  if (!uniqueIds.length) return;
  waitUntil(runBoundedCalendarCleanup(uniqueIds, (lessonId) => syncLessonToGoogle(lessonId, { operation })).then((summary) => {
    console.info("brightpath_deferred_calendar_lifecycle_sync", { operation, lessons: uniqueIds.length, ...summary });
    if (summary.results.some((result) => result.errorCode === "GOOGLE_SCOPE_REQUIRED")) {
      console.warn("brightpath_calendar_reconnect_required", { operation });
    }
  }).catch(() => {
    console.warn("brightpath_deferred_calendar_lifecycle_sync_failed", { operation, lessons: uniqueIds.length });
  }));
}

// Connection presence is separate from the Class/lesson auto-sync preference.
export async function lifecycleCalendarFeedback(lessonIds: string[]) {
  const ids=[...new Set(lessonIds)];
  const recipients: Array<{teacherId:string;calendarId:string|null;status:string;errorCode:unknown}> = [];
  for(const lessonId of ids) {
    const lesson=await getDb().prepare(`SELECT li.*,c.calendar_sync_enabled AS class_calendar_sync_enabled,ws.assignment_mode
      FROM lesson_instances li JOIN classes c ON c.id=li.class_id LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id
      WHERE li.id=? AND c.status='ACTIVE' AND li.status='ACTIVE'`).bind(lessonId).first<Record<string,unknown>>();
    if(!lesson) continue;
    const team=await getDb().prepare(`SELECT ct.class_id,ct.teacher_id,t.status AS teacher_status FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=?`).bind(lesson.class_id).all<Record<string,unknown>>();
    const connections=await getDb().prepare("SELECT teacher_id,calendar_id,calendar_sync_default_enabled FROM teacher_calendar_connections WHERE provider='GOOGLE'").all<Record<string,unknown>>();
    recipients.push(...lessonCalendarState(lesson,{calendar_sync_enabled:lesson.class_calendar_sync_enabled},{assignment_mode:lesson.assignment_mode},team.results,connections.results,[]).calendar_recipients);
  }
  const pending=recipients.some((recipient)=>recipient.status === "PENDING");
  const missing=recipients.some((recipient)=>recipient.status === "NOT_CONNECTED");
  return {calendarSync:pending?"PENDING":missing?"NOT_CONNECTED":"SKIPPED",calendarNotConnected:missing,calendarRecipients:recipients};
}