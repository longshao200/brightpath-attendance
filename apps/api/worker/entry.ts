// BrightPath Shared API Worker entry (Phase 3B-1A). LOCAL ONLY in this phase.
//
// The UNCHANGED production module worker/index.ts supplies all request middleware
// (/api/updates WebSocket auth + Origin check, mutation update-recipient capture,
// database commit observation, post-commit TeacherUpdates publication via
// ctx.waitUntil, /_vinext/image) around vinext's app router. In this build the
// router contains ONLY apps/api/app/api/**, which re-export the 28 real handlers.
import { WorkerEntrypoint } from "cloudflare:workers";
import productionWorker from "../../../worker/index";
import { runWithPortal, withoutPortalIdentityHeaders, type PortalAudience } from "./portal-context";

type ProductionEnv = Parameters<typeof productionWorker.fetch>[1];
type ProductionContext = Parameters<typeof productionWorker.fetch>[2];
type DiagnosticEnv = { SHARED_API_DIAGNOSTICS?: string };
// Transition flag (Phase 3B-2A): LEGACY sessions are accepted on a portal only when this
// Worker's own configuration sets PORTAL_ACCEPT_LEGACY_SESSIONS="true". Default: off.
type AudienceEnv = { PORTAL_ACCEPT_LEGACY_SESSIONS?: string };

// The root type-check uses DOM Request/Response; WorkerEntrypoint is typed with the
// Workers runtime's own Request/Response. At runtime they are the same objects.
const PortalEntrypoint = WorkerEntrypoint as unknown as new (ctx: unknown, env: ProductionEnv) => { env: ProductionEnv; ctx: ProductionContext };

function genericError(correlationId: string) {
  return Response.json(
    { error: "BrightPath could not complete this request. Please retry.", correlationId },
    { status: 500, headers: { "cache-control": "private, no-store", "x-brightpath-correlation-id": correlationId } },
  );
}

export async function handleForPortal(portal: PortalAudience, incoming: Request, env: ProductionEnv, ctx: ProductionContext) {
  const { request, stripped } = withoutPortalIdentityHeaders(incoming);
  let response: Response;
  try {
    const allowLegacySessions = (env as unknown as AudienceEnv).PORTAL_ACCEPT_LEGACY_SESSIONS === "true";
    response = await runWithPortal(portal, allowLegacySessions, () => productionWorker.fetch(request, env, ctx));
  } catch (error) {
    // Defensive: route errors are already turned into responses by the real handlers
    // and vinext. Anything escaping is logged by correlation ID, never echoed.
    const correlationId = crypto.randomUUID();
    console.error("shared_api_unhandled_error", { portal, correlationId, errorType: error instanceof Error ? error.name : "unknown" });
    return genericError(correlationId);
  }
  // Local-only diagnostics (never configured in a deployable config): which trusted
  // entrypoint handled the request and which client identity headers were removed.
  if ((env as unknown as DiagnosticEnv).SHARED_API_DIAGNOSTICS === "1" && response.status !== 101) {
    const headers = new Headers(response.headers);
    headers.set("x-shared-api-portal", portal);
    headers.set("x-shared-api-stripped", stripped.join(",") || "-");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  return response;
}

/** Bound by the Teacher portal: services[].entrypoint = "TeacherPortalApi". */
export class TeacherPortalApi extends PortalEntrypoint {
  fetch(request: Request) { return handleForPortal("TEACHER", request, this.env, this.ctx); }
}

/** Bound by the Main Admin portal: services[].entrypoint = "AdminPortalApi". */
export class AdminPortalApi extends PortalEntrypoint {
  fetch(request: Request) { return handleForPortal("ADMIN", request, this.env, this.ctx); }
}

/**
 * Default export: no public API surface. scheduled() delegates to the unchanged
 * production handler for compatibility; this Worker's configuration declares no
 * Cron trigger, so Cron ownership stays with the legacy Worker.
 */
const sharedApiWorker = {
  fetch() {
    return Response.json({ error: "Not found." }, { status: 404 });
  },
  scheduled: productionWorker.scheduled,
};

export default sharedApiWorker;
