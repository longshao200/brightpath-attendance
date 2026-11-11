export const SESSION_COOKIE: "bp_spike_session";
export const SESSION_COOKIE_ATTRIBUTES: "HttpOnly; Secure; SameSite=Lax; Path=/";
export function sessionCookie(value: string): string;
export function clearedSessionCookie(): string;
export function readCookie(header: string | null | undefined, name: string): string | null;
