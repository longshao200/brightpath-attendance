import { env } from "cloudflare:workers";
import { getDatabase } from "@/lib/database";
import { hashPassword, randomToken, sha256 } from "@/lib/password-security.mjs";
import { currentPortalContext, sessionAllowedForPortal } from "@/lib/portal-audience";

export { hashPassword, randomToken, sha256, verifyPassword } from "@/lib/password-security.mjs";

export type AppUser = {
  id: string;
  username: string;
  role: "MAIN_ADMIN" | "TEACHER";
  teacherId: string | null;
  zoomSchedulingEnabled: boolean;
  actorRole: "MAIN_ADMIN" | "TEACHER";
  viewingAsTeacher: { id: string; name: string } | null;
};

const SESSION_COOKIE = "brightpath_session";
const TEACHER_VIEW_COOKIE = "brightpath_teacher_view";

export function normalizeUsername(value: string) {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

export function normalizeStudentName(value: string) {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

function getDb() {
  return getDatabase();
}

export async function ensureInitialAdmin(username: string, password: string) {
  const normalized = normalizeUsername(username);
  if (normalized !== "HO SHAOLONG") return;
  const db = getDb();
  const existing = await db.prepare("SELECT id FROM accounts WHERE username_normalized = ? LIMIT 1").bind(normalized).first();
  if (existing) return;
  const runtime = env as unknown as { MAIN_ADMIN_INITIAL_PASSWORD?: string };
  const initialPassword = runtime.MAIN_ADMIN_INITIAL_PASSWORD;
  if (!initialPassword || password !== initialPassword) return;
  const secured = await hashPassword(initialPassword);
  await db.prepare(
    "INSERT INTO accounts (id, username, username_normalized, password_hash, password_salt, role, status, session_version) VALUES (?, ?, ?, ?, ?, 'MAIN_ADMIN', 'ACTIVE', 1)",
  ).bind(crypto.randomUUID(), "HO SHAOLONG", normalized, secured.hash, secured.salt).run();
}

export async function createSession(account: { id: string; session_version: number }) {
  const token = randomToken();
  const tokenHash = await sha256(token);
  const expires = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  const portal = currentPortalContext();
  if (portal) {
    // Shared API portal login: the session is bound to the trusted entrypoint's audience.
    await getDb().prepare(
      "INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at, portal_audience) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), account.id, tokenHash, account.session_version, expires.toISOString(), portal.audience).run();
  } else {
    // Legacy Worker: unchanged statement; the column default records LEGACY.
    await getDb().prepare(
      "INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), account.id, tokenHash, account.session_version, expires.toISOString()).run();
  }
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${14 * 24 * 60 * 60}`;
}

function cookieValue(request: Request, name: string) {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

/** A one-way session identifier suitable for binding short-lived server state. */
export async function currentSessionHash(request: Request) {
  const token = cookieValue(request, SESSION_COOKIE);
  return token ? sha256(token) : null;
}

export async function getUser(request: Request): Promise<AppUser | null> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256(token);
  const portal = currentPortalContext();
  // Legacy Worker (no portal context): the original query, unchanged — it never
  // reads portal_audience, so it keeps working before and after the migration.
  const row = await getDb().prepare(
    `SELECT a.id, a.username, a.role, a.teacher_id, a.status, a.session_version, t.status AS teacher_status, t.zoom_scheduling_enabled${portal ? ", s.portal_audience" : ""}
     FROM auth_sessions s JOIN accounts a ON a.id = s.account_id
     LEFT JOIN teachers t ON t.id=a.teacher_id
     WHERE s.token_hash = ? AND s.expires_at > ?
       AND s.session_version = a.session_version LIMIT 1`,
  ).bind(tokenHash, new Date().toISOString()).first<Record<string, unknown>>();
  if (!row || row.status !== "ACTIVE") return null;
  if (row.role === "TEACHER" && (!row.teacher_id || row.teacher_status !== "ACTIVE")) return null;
  // Shared API portal: a session from another audience is treated exactly like no session
  // (callers then return the existing generic 401 "Please sign in.").
  if (portal && !sessionAllowedForPortal(portal, row.portal_audience, row.role)) return null;
  const actorRole = row.role as AppUser["role"];
  let zoomSchedulingEnabled = actorRole === "MAIN_ADMIN" || Number(row.zoom_scheduling_enabled) === 1;
  let effectiveTeacher: { id: string; name: string } | null = null;
  if (actorRole === "MAIN_ADMIN" && token) {
    const context = cookieValue(request, TEACHER_VIEW_COOKIE);
    const [teacherId, signature] = context?.split(".") ?? [];
    if (teacherId && signature === await sha256(`${token}:${teacherId}:teacher-view`)) {
      const teacher = await getDb().prepare("SELECT id, english_name, zoom_scheduling_enabled FROM teachers WHERE id=? AND status='ACTIVE' LIMIT 1").bind(teacherId).first<Record<string, unknown>>();
      if (teacher) {
        effectiveTeacher = { id: String(teacher.id), name: String(teacher.english_name) };
        zoomSchedulingEnabled = Number(teacher.zoom_scheduling_enabled) === 1;
      }
    }
  }
  return {
    id: String(row.id),
    username: String(row.username),
    role: effectiveTeacher ? "TEACHER" : actorRole,
    teacherId: effectiveTeacher?.id ?? (row.teacher_id ? String(row.teacher_id) : null),
    actorRole,
    zoomSchedulingEnabled,
    viewingAsTeacher: effectiveTeacher,
  };
}

export async function createTeacherViewCookie(request: Request, teacherId: string) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) throw new Response(JSON.stringify({ error: "Please sign in." }), { status: 401, headers: { "content-type": "application/json" } });
  const signature = await sha256(`${token}:${teacherId}:teacher-view`);
  return `${TEACHER_VIEW_COOKIE}=${teacherId}.${signature}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${14 * 24 * 60 * 60}`;
}

export function clearTeacherViewCookie() {
  return `${TEACHER_VIEW_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export async function requireUser(request: Request, role?: AppUser["role"]) {
  const user = await getUser(request);
  if (!user) throw new Response(JSON.stringify({ error: "Please sign in." }), { status: 401, headers: { "content-type": "application/json" } });
  if (role && user.role !== role) throw new Response(JSON.stringify({ error: "You do not have permission for this action." }), { status: 403, headers: { "content-type": "application/json" } });
  return user;
}

export async function revokeCurrentSession(request: Request) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (token) await getDb().prepare("DELETE FROM auth_sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export { getDb };
