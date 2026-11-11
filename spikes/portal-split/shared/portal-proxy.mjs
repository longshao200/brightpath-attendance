// TEST-ONLY portal proxy used by the Phase 2A technical spike.
// A portal Worker forwards /api/* to the shared API Worker through a Service
// Binding. The browser never chooses its portal: every client-supplied internal
// identity header is removed and the portal Worker adds its own identity.

export const PORTAL_HEADER = "x-brightpath-portal";
export const INTERNAL_HEADER_PREFIX = "x-brightpath-";
export const PORTALS = Object.freeze(["teacher", "admin"]);

/** Paths a portal must never forward (defence in depth; the API also enforces). */
export const PORTAL_DENIED_API_PREFIXES = Object.freeze({
  teacher: ["/api/admin/"],
  admin: ["/api/teacher/"],
});

export function isApiPath(pathname) {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/** Copy of `headers` without any x-brightpath-* header, plus the trusted portal identity. */
export function sanitizedPortalHeaders(headers, portal) {
  if (!PORTALS.includes(portal)) throw new Error(`Unknown portal: ${portal}`);
  const next = new Headers(headers);
  for (const name of [...next.keys()]) if (name.toLowerCase().startsWith(INTERNAL_HEADER_PREFIX)) next.delete(name);
  next.set(PORTAL_HEADER, portal);
  return next;
}

export function portalDeniesPath(portal, pathname) {
  return (PORTAL_DENIED_API_PREFIXES[portal] ?? []).some((prefix) => pathname.startsWith(prefix));
}

/**
 * Forward a browser request to the shared API binding.
 * The original URL (scheme, host, path, query) is kept so the API can compare
 * Origin with the portal origin; method, body, cookies and the abort signal
 * are carried by constructing the new Request from the original one.
 */
export async function proxyToApi(request, api, portal) {
  const url = new URL(request.url);
  if (portalDeniesPath(portal, url.pathname)) {
    return Response.json({ error: "PORTAL_ROUTE_DENIED", portal }, { status: 404 });
  }
  const forwarded = new Request(request, { headers: sanitizedPortalHeaders(request.headers, portal) });
  try {
    return await api.fetch(forwarded);
  } catch (error) {
    return Response.json({ error: "API_UNAVAILABLE", portal, detail: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
