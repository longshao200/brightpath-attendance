import type { D1Database, ScheduledController } from "@cloudflare/workers-types/index.ts";
/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { withDatabaseUpdates } from "../lib/database-update-context";
import { findQrLesson } from "../lib/lesson-qr";
import { getDb, requireUser } from "../lib/server-auth";
import { captureUpdateRecipients, publishCommittedUpdate, updateScopes, type UpdatesEnvironment } from "../lib/teacher-update-publication";
export { TeacherUpdates } from "../lib/teacher-updates-object";
import { PostgresD1Database } from "../lib/postgres-d1-adapter";
import { processApprovedZoomExtras } from "../lib/zoom-extra-booking-lifecycle";
import { lessonCancellationConflict, retryBlockedReplacementSources } from "../lib/zoom-replacement-source-recovery";
import { maintainZoomOccurrenceOverrides } from "../lib/zoom-occurrence-overrides";
import { advanceSharedPeriods } from "../lib/zoom-class-sync";
import { archiveExpiredClasses, processAutoArchiveEffects } from "../lib/class-auto-archive";
import { syncLessonToGoogle, deleteOwnedFutureGoogleEvent } from "../lib/google-calendar-sync";
import { deliverZoomNotification, usableNotificationEmail } from "../lib/zoom-notification-delivery";
import { notifyApprovedZoomBooking } from "../lib/zoom-approval-email";
import { finalizeDueQrAttendance } from "../lib/attendance-auto-finalize";
import { runZoomRecordingChecks } from "../lib/lesson-recording-zoom";
import { processDueReminders, stagingEmailConfiguration } from "../lib/email-notifications";
import { maintainRegularLessonWindow } from "../lib/regular-lesson-materialization";
import { currentMalaysiaDate } from "../lib/regular-lesson-dates.mjs";
import { createSystemRecoveryPoint, type RecoveryBucket } from "../lib/system-recovery";
import { assertTestWebsiteRuntime, testWebsiteProviderRoute } from '../lib/test-website-policy.mjs';

interface Env extends UpdatesEnvironment {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DB?: D1Database;
  HYPERDRIVE?: {
    connectionString: string;
  };
  BRIGHTPATH_DATABASE?: "d1" | "postgres";
  ENVIRONMENT?: "staging" | "production" | "test";
  RESEND_API_KEY?: string;
  PASSWORD_RESET_FROM_EMAIL?: string;
  NOTIFICATION_FROM_EMAIL?: string;
  APP_BASE_URL?: string;
  SYSTEM_BACKUPS?: RecoveryBucket;
  APPLICATION_VERSION?: string;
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
  // Base64 of 32 random bytes. Encrypts Zoom login passwords shared with Teachers.
  ZOOM_CREDENTIAL_ENCRYPTION_KEY?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Basic Test website only; configuration failures retain the original quarantine.
    // Provider and scheduled operations remain independently blocked.
    if (env.ENVIRONMENT === "test") {
      try { assertTestWebsiteRuntime(env as unknown as Record<string, unknown>, new URL(request.url).origin); }
      catch { return Response.json({ error: "TEST_SANDBOX_NOT_VERIFIED" }, { status: 503 }); }
      if (testWebsiteProviderRoute(new URL(request.url).pathname)) return Response.json({ error: 'TEST_PROVIDER_CONFIGURATION_REQUIRED' }, { status: 503 });
    }
    const url = new URL(request.url);

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    if (url.pathname === "/api/updates") {
      if (request.method !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket") return Response.json({ error: "A WebSocket subscription is required." }, { status: 400 });
      if (request.headers.get("origin") !== url.origin) return Response.json({ error: "Cross-origin subscription denied." }, { status: 403 });
      if (!env.TEACHER_UPDATES) return Response.json({ error: "Live update binding is not configured." }, { status: 503 });
      try {
        const user = await requireUser(request);
        return await env.TEACHER_UPDATES.getByName(user.id).fetch(new Request("https://private-updates/subscribe", { headers: { upgrade: "websocket", "x-brightpath-lease-until": String(Date.now() + 60000) } }));
      } catch (error) { return error instanceof Response ? error : Response.json({ error: "Live update authentication unavailable." }, { status: 503 }); }
    }
    let body: Record<string, unknown> | null = null;
    let capture: Awaited<ReturnType<typeof captureUpdateRecipients>> = null;
    if (env.TEACHER_UPDATES && request.method === "POST" && url.pathname === "/api/qr") {
      try {
        const submitted = await request.clone().json() as Record<string,unknown>;
        const lesson = typeof submitted.token === "string" ? await findQrLesson(submitted.token) : null;
        if (lesson) {
          body = {action:"set_attendance",classId:lesson.class_id};
          capture = await captureUpdateRecipients(getDb(),"/api/app",body,env.BRIGHTPATH_DATABASE === "postgres");
        }
      } catch { /* The QR transaction remains the authority for acceptance. */ }
    }
    if (env.TEACHER_UPDATES && request.method === "POST" && url.pathname === "/api/qr-download") {
      try {
        const submitted = await request.clone().json() as Record<string, unknown>;
        if (submitted.action === "start") {
          const actor = await requireUser(request);
          body = { action: "start_session", classId: submitted.classId };
          capture = await captureUpdateRecipients(getDb(), "/api/app", body, env.BRIGHTPATH_DATABASE === "postgres", actor.id);
        }
      } catch { /* Notification preparation must not change mutation semantics. */ }
    }
    if (env.TEACHER_UPDATES && request.method === "POST" && url.pathname === "/api/zoom-migration-center") {
      try {
        const submitted = await request.clone().json() as Record<string, unknown>;
        if (submitted.action === "migrate_class" && typeof submitted.classId === "string") {
          const actor = await requireUser(request);
          // A committed move changes the Class's join link: refresh its Teachers as a saved Class's Zoom sync does.
          body = { action: "sync_saved_class_zoom", classId: submitted.classId };
          capture = await captureUpdateRecipients(getDb(), "/api/app", body, env.BRIGHTPATH_DATABASE === "postgres", actor.id);
        }
      } catch { /* Notification preparation must not change mutation semantics. */ }
    }
    if (env.TEACHER_UPDATES && request.method === "POST" && ["/api/app", "/api/zoom-schedule"].includes(url.pathname)) {
      try {
        body = await request.clone().json() as Record<string, unknown>;
        if (updateScopes(url.pathname, body.action).length) {
          const actor = await requireUser(request);
          capture = await captureUpdateRecipients(getDb(), url.pathname, body, env.BRIGHTPATH_DATABASE === "postgres", actor.id);
        }
      } catch { /* Notification preparation must not change mutation semantics. */ }
    }
    let observedCommit = false;
    const baseDb = capture ? getDb() : null;
    const publish = (result: Record<string, unknown>, committedAt: number) => {
      if (!baseDb || !capture || !body) return;
      ctx.waitUntil(publishCommittedUpdate(baseDb, env, capture, body, result, committedAt, request.headers.get("x-brightpath-mutation-id") ?? undefined)
        .catch(() => console.error("brightpath_update_publication_failed", { path: url.pathname })));
    };
    // Bind observation to this request's async context. Publication follows the
    // actual successful DB commit, including writes followed by provider I/O.
    const response = capture ? await withDatabaseUpdates((committedAt) => {
      observedCommit = true;
      publish({ ok: true }, committedAt);
    }, () => handler.fetch(request, env, ctx)) : await handler.fetch(request, env, ctx);
    if (!observedCommit && capture && body && response.ok) {
      const committedAt = Date.now();
      ctx.waitUntil(response.clone().json().then(result => publish(result as Record<string, unknown>, committedAt))
        .catch(() => console.error("brightpath_update_publication_failed", { path: url.pathname })));
    }
    return response;
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Empty crons alone do not protect against manually delivered scheduled events.
    if (env.ENVIRONMENT === "test") return;
    const db = env.BRIGHTPATH_DATABASE === "postgres"
      ? env.HYPERDRIVE?.connectionString ? new PostgresD1Database(env.HYPERDRIVE.connectionString) : null
      : env.DB;
    if (!db) return;
    // Reuse the existing backend Cron; Test remains explicitly disabled.
    const archiveMinute = Number(new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Kuala_Lumpur',minute:'2-digit'}).format(Date.now()));
    if (archiveMinute % 5 === 0) ctx.waitUntil((async () => {
      await archiveExpiredClasses(db).catch(() => console.error('scheduled_task_failed',{task:'class_auto_archive_commit'}));
      await processAutoArchiveEffects(db, {
        cleanup: deleteOwnedFutureGoogleEvent,
        notify: async (classId) => {
          const teachers = await db.prepare(`SELECT teacher_id FROM lesson_instances WHERE class_id=? AND teacher_id IS NOT NULL
            UNION SELECT substitute_teacher_id AS teacher_id FROM lesson_instances WHERE class_id=? AND substitute_teacher_id IS NOT NULL`)
            .bind(classId,classId).all<{teacher_id:string}>();
          const body = {action:'remove_class',classId,teacherIds:teachers.results.map(row=>row.teacher_id)};
          const capture = await captureUpdateRecipients(db,'/api/app',body,env.BRIGHTPATH_DATABASE === 'postgres');
          const result = await publishCommittedUpdate(db,env,capture,body,{ok:true},Date.now());
          if (result?.failed) throw new Error('Auto Archive refresh needs retry');
        },
      });
    })().catch(() => console.error('scheduled_task_failed',{task:'class_auto_archive'})));
    ctx.waitUntil(finalizeDueQrAttendance(db,Date.now(),async classId=>{
      const body={action:"close_session",classId};
      const capture=await captureUpdateRecipients(db,"/api/app",body,env.BRIGHTPATH_DATABASE === "postgres");
      await publishCommittedUpdate(db,env,capture,body,{ok:true},Date.now());
    }).catch(()=>console.error("scheduled_task_failed",{task:"attendance_auto_finalize"})));
    // Finalized Zoom lessons: look up their cloud recording (read-only) every 5 minutes.
    // Never part of finalizing attendance, so a Zoom failure cannot block it.
    if (archiveMinute % 5 === 0 && (env.ZOOM_ACCOUNT_ID || env.ZOOM_ACCOUNT_2_ACCOUNT_ID || env.ZOOM_ACCOUNT_3_ACCOUNT_ID || env.ZOOM_ACCOUNT_4_ACCOUNT_ID))
      ctx.waitUntil(runZoomRecordingChecks(db).catch(() => console.error("scheduled_task_failed", { task: "lesson_recording_checks" })));
    // A cancelled Zoom Replacement whose original Regular could not be restored yet is retried here (the job runs every
    // 5 minutes) until it is restored or can no longer be restored. Restored lessons refresh the affected views.
    if (archiveMinute % 5 === 0 && (env.ZOOM_ACCOUNT_ID || env.ZOOM_ACCOUNT_2_ACCOUNT_ID || env.ZOOM_ACCOUNT_3_ACCOUNT_ID || env.ZOOM_ACCOUNT_4_ACCOUNT_ID)) ctx.waitUntil(retryBlockedReplacementSources(db, {
      attendanceConflict: lessonCancellationConflict,
      onRestored: (lessonId) => ctx.waitUntil(syncLessonToGoogle(lessonId, { operation: "restore_lesson" }).catch(() => undefined)),
      defer: (work) => ctx.waitUntil(work),
    }).then(async results => {
      for (const result of results.filter(row => row.status === "RESTORED")) {
        const body = { action: "restore_lesson", classId: result.classId };
        await captureUpdateRecipients(db, "/api/app", body, env.BRIGHTPATH_DATABASE === "postgres")
          .then(capture => publishCommittedUpdate(db, env, capture, body, { ok: true }, Date.now())).catch(() => undefined);
      }
    }).catch(() => console.error("scheduled_task_failed", { task: "replacement_source_auto_retry" })));
    if (env.ZOOM_ACCOUNT_ID || env.ZOOM_ACCOUNT_2_ACCOUNT_ID || env.ZOOM_ACCOUNT_3_ACCOUNT_ID || env.ZOOM_ACCOUNT_4_ACCOUNT_ID) ctx.waitUntil(processApprovedZoomExtras(db, async result => {
      const body = { action: "approve", bookingId: result.bookingId, classId: result.classId };
      await Promise.allSettled([
        syncLessonToGoogle(result.lessonId, { operation: "zoom_booking_approved" }),
        notifyApprovedZoomBooking(db, env as unknown as Record<string, unknown>, result.bookingId, result.joinUrl),
        captureUpdateRecipients(db, "/api/zoom-schedule", body, env.BRIGHTPATH_DATABASE === "postgres")
          .then(capture => publishCommittedUpdate(db, env, capture, body, { ok: true, lessonId: result.lessonId }, Date.now())),
      ]);
    }, async (bookingId, regular) => {
      const admins = await db.prepare("SELECT id,recovery_email FROM accounts WHERE role='MAIN_ADMIN' AND status='ACTIVE'").all<Record<string, unknown>>();
      for (const admin of admins.results) {
        const email = usableNotificationEmail(admin.recovery_email);
        if (!email) continue;
        const text = `Zoom could not confirm the Regular occurrence for ${regular} MYT. Check Zoom Schedule and the original meeting before class.`;
        await deliverZoomNotification(db, env as unknown as Record<string, unknown>, 'approved', bookingId, String(admin.id), email,
          { subject: 'Zoom Extra return needs review', text, html: `<p>${text}</p>` }, 'extra-loan-review');
      }
    }).catch(() => console.error("scheduled_task_failed", { task: "zoom_extra_booking" })));
    // Shared meetings with slots at another time: keep the next five of those
    // occurrences moved. Reads Zoom only when a window date is not aligned yet.
    // A shared meeting whose period on Zoom is over moves on to the next one
    // first (same Meeting ID), then its single occurrences are aligned.
    if (env.ZOOM_ACCOUNT_ID || env.ZOOM_ACCOUNT_2_ACCOUNT_ID || env.ZOOM_ACCOUNT_3_ACCOUNT_ID || env.ZOOM_ACCOUNT_4_ACCOUNT_ID) ctx.waitUntil(advanceSharedPeriods(db)
      .catch(() => console.error("scheduled_task_failed", { task: "zoom_shared_period" }))
      .then(() => maintainZoomOccurrenceOverrides(db))
      .catch(() => console.error("scheduled_task_failed", { task: "zoom_occurrence_override" })));
    // Preserve the existing environment gates and cadence for unrelated work.
    if (env.ENVIRONMENT !== "staging" || env.BRIGHTPATH_DATABASE !== "postgres") return;
    const minute = new Date().getUTCMinutes();
    const backupTask = env.SYSTEM_BACKUPS && minute % 30 === 0
      ? createSystemRecoveryPoint(db, env.SYSTEM_BACKUPS, { environment: env.ENVIRONMENT, applicationVersion: env.APPLICATION_VERSION ?? "unknown", trigger: "SCHEDULED" })
      : Promise.resolve({ status: "SKIPPED" });
    ctx.waitUntil(Promise.allSettled([
      minute % 5 === 0 ? processDueReminders(db, stagingEmailConfiguration(env as unknown as Record<string, unknown>)) : Promise.resolve(),
      minute % 5 === 0 ? maintainRegularLessonWindow(db, currentMalaysiaDate(), 10) : Promise.resolve(),
      backupTask,
    ]).then((results) => {
      results.forEach((result, index) => {
        if (result.status === "rejected") console.error("scheduled_task_failed", { task: index === 0 ? "reminders" : index === 1 ? "regular_lesson_materialization" : "system_recovery" });
      });
    }));
  },
};

export default worker;
