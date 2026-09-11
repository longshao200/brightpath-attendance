import { env } from "cloudflare:workers";
import { getDatabase } from "@/lib/database";

export type AppUser = {
  id: string;
  username: string;
  role: "MAIN_ADMIN" | "TEACHER";
  teacherId: string | null;
};

const enc = new TextEncoder();
const SESSION_COOKIE = "brightpath_session";

export function normalizeUsername(value: string) {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

export function normalizeStudentName(value: string) {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(value: string) {
  return new Uint8Array(value.match(/.{1,2}/g)?.map((byte) => Number.parseInt(byte, 16)) ?? []);
}

export function randomToken(size = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return bytesToHex(bytes);
}

export async function sha256(value: string) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))));
}

export async function hashPassword(password: string, saltHex?: string) {
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 },
    key,
    256,
  );
  return { hash: bytesToHex(new Uint8Array(bits)), salt: bytesToHex(salt) };
}

export async function verifyPassword(password: string, salt: string, expected: string) {
  const actual = (await hashPassword(password, salt)).hash;
  if (actual.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < actual.length; i += 1) mismatch |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return mismatch === 0;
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
  await getDb().prepare(
    "INSERT INTO auth_sessions (id, account_id, token_hash, session_version, expires_at) VALUES (?, ?, ?, ?, ?)",
  ).bind(crypto.randomUUID(), account.id, tokenHash, account.session_version, expires.toISOString()).run();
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

export async function getUser(request: Request): Promise<AppUser | null> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await getDb().prepare(
    `SELECT a.id, a.username, a.role, a.teacher_id, a.status, a.session_version, t.status AS teacher_status
     FROM auth_sessions s JOIN accounts a ON a.id = s.account_id
     LEFT JOIN teachers t ON t.id=a.teacher_id
     WHERE s.token_hash = ? AND s.expires_at > CURRENT_TIMESTAMP
       AND s.session_version = a.session_version LIMIT 1`,
  ).bind(tokenHash).first<Record<string, unknown>>();
  if (!row || row.status !== "ACTIVE") return null;
  if (row.role === "TEACHER" && (!row.teacher_id || row.teacher_status !== "ACTIVE")) return null;
  return {
    id: String(row.id),
    username: String(row.username),
    role: row.role as AppUser["role"],
    teacherId: row.teacher_id ? String(row.teacher_id) : null,
  };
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
