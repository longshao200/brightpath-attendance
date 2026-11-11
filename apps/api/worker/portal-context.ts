// Request-scoped, server-only portal identity for the Shared API Worker.
// Set by the named WorkerEntrypoint a portal is bound to — never by a request header.
// The store lives in lib/portal-audience.ts so lib/server-auth.ts (getUser,
// createSession) and the login route can read the same trusted context.
import { currentPortalAudience, runWithPortalContext, type PortalAudience } from "@/lib/portal-audience";

export type { PortalAudience };
export const runWithPortal = <T>(portal: PortalAudience, allowLegacySessions: boolean, run: () => T) => runWithPortalContext({ audience: portal, allowLegacySessions }, run);
export const currentPortal = currentPortalAudience;

/** Client-supplied portal identity headers. Other x-brightpath-* headers (notably
 *  x-brightpath-mutation-id, used by worker/index.ts publication) are preserved. */
export const PORTAL_IDENTITY_HEADER = /^x-brightpath-(portal|audience|actor|role)(-|$)/i;

export function withoutPortalIdentityHeaders(request: Request) {
  const headers = new Headers(request.headers);
  const stripped: string[] = [];
  for (const name of [...headers.keys()]) if (PORTAL_IDENTITY_HEADER.test(name)) { headers.delete(name); stripped.push(name); }
  return { request: stripped.length ? new Request(request, { headers }) : request, stripped };
}
