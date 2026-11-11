/**
 * Portal-aware public link bases (Phase 3B-2).
 *
 * Configuration model for the split portals. Until the real hostnames are approved
 * these variables are UNSET everywhere, and every link keeps its legacy base
 * (APP_BASE_URL for emails, the request origin for QR / Teacher reset links).
 *
 *   TEACHER_PORTAL_BASE_URL  Teacher activation, sign-in, reminders, Teacher resets
 *   ADMIN_PORTAL_BASE_URL    Main Admin recovery and Zoom booking review links
 *   PUBLIC_QR_BASE_URL       Student QR links (must stay stable once issued)
 *
 * A configured value must be a bare HTTPS origin; anything else fails closed,
 * exactly like the existing APP_BASE_URL check.
 */
export type PortalLinkKind = "TEACHER" | "ADMIN" | "PUBLIC_QR";
export const PORTAL_URL_VARIABLES: Readonly<Record<PortalLinkKind, string>> = Object.freeze({
  TEACHER: "TEACHER_PORTAL_BASE_URL",
  ADMIN: "ADMIN_PORTAL_BASE_URL",
  PUBLIC_QR: "PUBLIC_QR_BASE_URL",
});

export function configuredPortalBaseUrl(kind: PortalLinkKind, runtime: Record<string, unknown> | null | undefined): URL | null {
  const name = PORTAL_URL_VARIABLES[kind];
  const raw = typeof runtime?.[name] === "string" ? String(runtime[name]).trim() : "";
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`${name} must be an HTTPS origin.`); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error(`${name} must be an HTTPS origin.`);
  return url;
}

/** The configured portal base, or the legacy base when the portal variable is unset. */
export function portalBaseUrl(kind: PortalLinkKind, runtime: Record<string, unknown> | null | undefined, legacyBase: URL | string): URL {
  return configuredPortalBaseUrl(kind, runtime) ?? new URL(String(legacyBase));
}

/** Which portal an account's emails link to. */
export const portalForAccountRole = (role: unknown): "TEACHER" | "ADMIN" => role === "MAIN_ADMIN" ? "ADMIN" : "TEACHER";

/** Both email portal bases, resolved once when an email configuration is built. */
export function emailPortalBaseUrls(runtime: Record<string, unknown>) {
  return { TEACHER: configuredPortalBaseUrl("TEACHER", runtime), ADMIN: configuredPortalBaseUrl("ADMIN", runtime) };
}

/** Link base for an email: the configured portal, else the configuration's legacy base. */
export function emailLinkBase(configuration: { baseUrl: URL; portalBaseUrls?: { TEACHER: URL | null; ADMIN: URL | null } }, kind: "TEACHER" | "ADMIN"): URL {
  return configuration.portalBaseUrls?.[kind] ?? configuration.baseUrl;
}
