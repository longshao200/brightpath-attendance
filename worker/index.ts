/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { PostgresD1Database } from "../lib/postgres-d1-adapter";
import { processDueReminders, stagingEmailConfiguration } from "../lib/email-notifications";
import { maintainRegularLessonWindow } from "../lib/regular-lesson-materialization";
import { currentMalaysiaDate } from "../lib/regular-lesson-dates.mjs";
import { createSystemRecoveryPoint, type RecoveryBucket } from "../lib/system-recovery";

interface Env {
  ASSETS: Fetcher;
  DB?: D1Database;
  HYPERDRIVE?: {
    connectionString: string;
  };
  BRIGHTPATH_DATABASE?: "d1" | "postgres";
  ENVIRONMENT?: "staging" | "production";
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

    return handler.fetch(request, env, ctx);
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (env.ENVIRONMENT !== "staging" || env.BRIGHTPATH_DATABASE !== "postgres" || !env.HYPERDRIVE?.connectionString) return;
    const db = new PostgresD1Database(env.HYPERDRIVE.connectionString);
    const minute = new Date().getUTCMinutes();
    const backupTask = env.SYSTEM_BACKUPS && minute % 30 === 0
      ? createSystemRecoveryPoint(db, env.SYSTEM_BACKUPS, { environment: env.ENVIRONMENT, applicationVersion: env.APPLICATION_VERSION ?? "unknown", trigger: "SCHEDULED" })
      : Promise.resolve({ status: "SKIPPED" });
    ctx.waitUntil(Promise.allSettled([
      processDueReminders(db, stagingEmailConfiguration(env as unknown as Record<string, unknown>)),
      maintainRegularLessonWindow(db, currentMalaysiaDate(), 10),
      backupTask,
    ]).then((results) => {
      results.forEach((result, index) => {
        if (result.status === "rejected") console.error("scheduled_task_failed", { task: index === 0 ? "reminders" : index === 1 ? "regular_lesson_materialization" : "system_recovery" });
      });
    }));
  },
};

export default worker;
