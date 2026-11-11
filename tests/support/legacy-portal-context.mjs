// Dependencies of lib/server-auth.ts and the login route on lib/portal-audience.ts, as seen
// by the LEGACY Worker: no trusted portal context exists, so both accessors return null and
// every authentication path takes its original, unchanged branch (Phase 3B-2A).
// For source-compiling harnesses that strip imports and inject dependencies by name.
export const LEGACY_PORTAL_DEPS = Object.freeze({ currentPortalContext: () => null, currentPortalAudience: () => null });
