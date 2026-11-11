// Request-scoped, server-only portal identity for the API-only proof.
// It is set by the named WorkerEntrypoint a portal is bound to, never by a header.
import { AsyncLocalStorage } from "node:async_hooks";

export type PortalAudience = "TEACHER" | "ADMIN";
const portalStore = new AsyncLocalStorage<PortalAudience>();

export const runWithPortal = <T>(portal: PortalAudience, run: () => T) => portalStore.run(portal, run);
export const currentPortal = (): PortalAudience | null => portalStore.getStore() ?? null;

/** Client-supplied portal identity headers are removed. Other x-brightpath-* headers
 *  (e.g. x-brightpath-mutation-id used by the real middleware) are preserved. */
export const PORTAL_IDENTITY_HEADER = /^x-brightpath-(portal|audience|actor|role)(-|$)/i;
export function withoutPortalIdentityHeaders(request: Request) {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) if (PORTAL_IDENTITY_HEADER.test(name)) headers.delete(name);
  return new Request(request, { headers });
}
