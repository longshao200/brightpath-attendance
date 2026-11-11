// TEST-ONLY Teacher portal Worker entry (Phase 2A spike).
// Pages are rendered by vinext; /api/* goes to the shared API via a Service Binding;
// the image endpoint is owned by this portal and reads only this portal's assets.
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { isApiPath, proxyToApi, sanitizedPortalHeaders, type ApiBinding } from "../../shared/portal-proxy.mjs";

interface Env {
  API: ApiBinding;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const portalWorker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // TEST-ONLY diagnostics: what this portal Worker itself receives, and binding-level cancellation.
    if (url.pathname === "/__spike/echo") {
      return Response.json({ url: request.url, origin: request.headers.get("origin"), host: request.headers.get("host"), forwardedProto: request.headers.get("x-forwarded-proto") });
    }
    if (url.pathname === "/__spike/cancel-probe") {
      const id = url.searchParams.get("id") ?? "probe";
      const upstream = await env.API.fetch(new Request(new URL(`/api/slow?id=${encodeURIComponent(id)}`, request.url), { headers: sanitizedPortalHeaders(new Headers(), "teacher") }));
      const reader = upstream.body!.getReader();
      const first = await reader.read();
      await reader.cancel("portal cancelled");
      return Response.json({ status: upstream.status, first: new TextDecoder().decode(first.value) });
    }
    if (isApiPath(url.pathname)) return proxyToApi(request, env.API, "teacher");
    if (url.pathname === "/_vinext/image") {
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
      }, [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES]);
    }
    return handler.fetch(request, env, ctx);
  },
};

export default portalWorker;
