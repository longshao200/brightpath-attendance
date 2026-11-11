import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Trusted, request-scoped portal audience (Phase 3B-2A).
 *
 * Set ONLY by the Shared API Worker's named entrypoints (TeacherPortalApi /
 * AdminPortalApi). Never derived from a request header. The legacy monolithic
 * Worker never sets it, so `currentPortalAudience()` is null there and every
 * authentication path behaves exactly as before.
 */
export type PortalAudience = "TEACHER" | "ADMIN";
export type SessionAudience = PortalAudience | "LEGACY";
export type PortalContext = { audience: PortalAudience; allowLegacySessions: boolean };

const store = new AsyncLocalStorage<PortalContext>();

export const runWithPortalContext = <T>(context: PortalContext, run: () => T) => store.run(Object.freeze({ ...context }), run);
export const currentPortalContext = (): PortalContext | null => store.getStore() ?? null;
export const currentPortalAudience = (): PortalAudience | null => store.getStore()?.audience ?? null;

/** The account role a portal serves. */
export const PORTAL_ACCOUNT_ROLE: Readonly<Record<PortalAudience, "TEACHER" | "MAIN_ADMIN">> = Object.freeze({ TEACHER: "TEACHER", ADMIN: "MAIN_ADMIN" });

/**
 * Whether a stored session may be used through the current portal.
 * - Its audience must equal the portal's, or be LEGACY with the transition flag on.
 * - The account's actual role must be the role that portal serves (so the flag
 *   never lets a Main Admin LEGACY session into the Teacher portal, or vice versa).
 */
export function sessionAllowedForPortal(context: PortalContext, sessionAudience: unknown, actorRole: unknown) {
  if (actorRole !== PORTAL_ACCOUNT_ROLE[context.audience]) return false;
  if (sessionAudience === context.audience) return true;
  return sessionAudience === "LEGACY" && context.allowLegacySessions;
}
