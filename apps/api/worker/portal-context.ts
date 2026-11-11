// Request-scoped, server-only portal identity for the Shared API Worker.
// Set by the named WorkerEntrypoint a portal is bound to — never by a request header.
import { AsyncLocalStorage } from "node:async_hooks";

export type PortalAudience = "TEACHER" | "ADMIN";
const portalStore = new AsyncLocalStorage<PortalAudience>();

export const runWithPortal = <T>(portal: PortalAudience, run: () => T) => portalStore.run(portal, run);
export const currentPortal = (): PortalAudience | null => portalStore.getStore() ?? null;

/** Client-supplied portal identity headers. Other x-brightpath-* headers (notably
 *  x-brightpath-mutation-id, used by worker/index.ts publication) are preserved. */
export const PORTAL_IDENTITY_HEADER = /^x-brightpath-(portal|audience|actor|role)(-|$)/i;

export function withoutPortalIdentityHeaders(request: Request) {
  const headers = new Headers(request.headers);
  const stripped: string[] = [];
  for (const name of [...headers.keys()]) if (PORTAL_IDENTITY_HEADER.test(name)) { headers.delete(name); stripped.push(name); }
  return { request: stripped.length ? new Request(request, { headers }) : request, stripped };
}
