// TEST-ONLY session cookie format for the spike. Host-only: never a Domain attribute.
export const SESSION_COOKIE = "bp_spike_session";
export const SESSION_COOKIE_ATTRIBUTES = "HttpOnly; Secure; SameSite=Lax; Path=/";

export function sessionCookie(value) {
  if (!/^[A-Za-z0-9-]+$/.test(value)) throw new Error("Invalid session value");
  return `${SESSION_COOKIE}=${value}; ${SESSION_COOKIE_ATTRIBUTES}`;
}
export function clearedSessionCookie() {
  return `${SESSION_COOKIE}=; ${SESSION_COOKIE_ATTRIBUTES}; Max-Age=0`;
}
export function readCookie(header, name) {
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}
