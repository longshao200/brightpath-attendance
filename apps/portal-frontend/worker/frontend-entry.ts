// BrightPath portal FRONTEND Worker entry (Phase 3B-2), shared by apps/teacher and apps/admin.
//
// Serves the existing UI pages (vinext app router + static assets) and forwards every
// /api/* request — including the /api/updates WebSocket upgrade — UNCHANGED to the Shared
// API Worker through the `API` Service Binding. Which portal a request belongs to is fixed
// by the binding's entrypoint in this Worker's deploy config (TeacherPortalApi /
// AdminPortalApi), never by code or by a request header. This Worker has no database,
// R2, Durable Object, provider secret or Cron binding.
import handler from "vinext/server/app-router-entry";
import { forwardToSharedApi } from "../../api/portal-binding.mjs";

type ApiBinding = { fetch(request: Request): Promise<Response> };
type FrontendEnv = { API: ApiBinding };
type FrontendContext = { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void };
type AppRouterHandler = { fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> };

export const isApiPath = (pathname: string) => pathname === "/api" || pathname.startsWith("/api/");

const frontendWorker = {
  async fetch(request: Request, env: FrontendEnv, ctx: FrontendContext): Promise<Response> {
    if (isApiPath(new URL(request.url).pathname)) return forwardToSharedApi(request, env.API);
    return (handler as unknown as AppRouterHandler).fetch(request, env, ctx);
  },
};

export default frontendWorker;
