import { env } from "cloudflare:workers";
import { requireUser } from "@/lib/server-auth";
import { runZoomConnectivityTest, ZoomConnectivityCleanupError } from "@/lib/zoom-connectivity-test";
import { ZoomApiError, ZoomHostConfigurationError } from "@/lib/zoom-api";

const CONFIRMATION = "RUN_ZOOM_CONNECTIVITY_TEST";

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("cache-control", "private, no-store");
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export async function POST(request: Request) {
  const runtime = env as unknown as { ENVIRONMENT?: string };
  if (runtime.ENVIRONMENT !== "staging") return noStoreJson({ error: "Not found." }, { status: 404 });

  try {
    const user = await requireUser(request);
    if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN" || user.viewingAsTeacher) {
      return noStoreJson({ error: "Main Admin actor access required." }, { status: 403 });
    }

    const requestUrl = new URL(request.url);
    if (request.headers.get("origin") !== requestUrl.origin) {
      return noStoreJson({ error: "Same-origin request required." }, { status: 403 });
    }
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      return noStoreJson({ error: "JSON request required." }, { status: 415 });
    }
    const body = await request.json() as { confirmation?: unknown };
    if (body.confirmation !== CONFIRMATION) {
      return noStoreJson({ error: "Explicit connectivity-test confirmation required." }, { status: 400 });
    }

    return noStoreJson(await runZoomConnectivityTest());
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof ZoomConnectivityCleanupError) {
      return noStoreJson({
        status: "FAIL",
        reason: "zoom_connectivity_cleanup_failed",
        meetingId: error.meetingId,
        cleanup: "FAIL",
        providerStatus: error.providerStatus,
        providerCode: error.providerCode,
      }, { status: 502 });
    }
    if (error instanceof ZoomApiError) {
      return noStoreJson({ status: "FAIL", providerStatus: error.status, providerCode: error.zoomCode }, { status: 502 });
    }
    if (error instanceof ZoomHostConfigurationError) return noStoreJson({ status: "FAIL", reason: error.message }, { status: 503 });
    const safeReasons = new Set([
      "zoom_not_configured",
      "zoom_meeting_verification_failed",
      "zoom_deleted_meeting_still_available",
    ]);
    const reason = error instanceof Error && safeReasons.has(error.message) ? error.message : "zoom_connectivity_test_failed";
    return noStoreJson({ status: "FAIL", reason }, { status: 502 });
  }
}
