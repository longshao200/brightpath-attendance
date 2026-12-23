// Zoom account login details (Gmail + password) that the Main Admin shares
// with chosen Teachers. Passwords are encrypted with AES-GCM before they are
// stored; the key comes from the ZOOM_CREDENTIAL_ENCRYPTION_KEY secret and the
// provider account key is bound as additional data, so ciphertext cannot be
// moved from one Zoom account row to another.
//
// No cloudflare: or @/ imports here, so tests can load this file directly.
import type { ApplicationDatabase } from "./database";
import { ZOOM_SELECTABLE_PROVIDER_ACCOUNTS } from "./zoom-provider-accounts.mjs";

export const ZOOM_LOGIN_ACCOUNTS: ReadonlyArray<{ key: string; label: string }> =
  ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map(({ key, label }) => ({ key, label }));

export class ZoomLoginError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MAX_PASSWORD_LENGTH = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isZoomLoginAccount(key: unknown): key is string {
  return ZOOM_LOGIN_ACCOUNTS.some(account => account.key === key);
}

function labelFor(key: string) {
  return ZOOM_LOGIN_ACCOUNTS.find(account => account.key === key)?.label ?? key;
}

/** True when the additive tables are not there yet (migration not applied). */
export function zoomLoginStorageMissing(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /zoom_account_login/i.test(message) && /no such table|does not exist|schema cache/i.test(message);
}

function toBase64(bytes: Uint8Array) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromBase64(value: string) {
  const text = atob(value);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}

async function importKey(secret: string | undefined) {
  let raw: Uint8Array | null = null;
  try { raw = secret ? fromBase64(secret.trim()) : null; } catch { raw = null; }
  if (!raw || raw.length !== 32) {
    throw new ZoomLoginError("Zoom login storage is not set up yet. The ZOOM_CREDENTIAL_ENCRYPTION_KEY secret is missing or invalid.", 503, "ZOOM_LOGIN_KEY_MISSING");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptZoomPassword(secret: string | undefined, accountKey: string, password: string) {
  const key = await importKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(password);
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(accountKey) }, key, data);
  return { ciphertext: toBase64(new Uint8Array(sealed)), iv: toBase64(iv) };
}

export async function decryptZoomPassword(secret: string | undefined, accountKey: string, ciphertext: string, iv: string) {
  const key = await importKey(secret);
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv), additionalData: new TextEncoder().encode(accountKey) }, key, fromBase64(ciphertext));
    return new TextDecoder().decode(plain);
  } catch {
    throw new ZoomLoginError("The saved password cannot be read with the current encryption key. Ask the Main Admin to enter it again.", 500, "ZOOM_LOGIN_DECRYPT_FAILED");
  }
}

type Row = Record<string, unknown>;

/** Main Admin view: every account, whether it is filled in, and who can see it. Never includes passwords. */
export async function listZoomLoginsForAdmin(db: ApplicationDatabase) {
  const [logins, viewers, teachers] = await db.batch([
    db.prepare("SELECT provider_account_key,login_email,updated_at FROM zoom_account_logins"),
    db.prepare("SELECT provider_account_key,teacher_id FROM zoom_account_login_viewers"),
    db.prepare("SELECT id,english_name,chinese_name,status FROM teachers WHERE status IN ('ACTIVE','PENDING') ORDER BY english_name,id"),
  ]);
  const byKey = new Map((logins.results as Row[]).map(row => [String(row.provider_account_key), row]));
  return {
    accounts: ZOOM_LOGIN_ACCOUNTS.map(({ key, label }) => {
      const row = byKey.get(key);
      return {
        key,
        label,
        loginEmail: row ? String(row.login_email) : null,
        hasPassword: Boolean(row),
        updatedAt: row ? String(row.updated_at) : null,
        teacherIds: (viewers.results as Row[]).filter(viewer => viewer.provider_account_key === key).map(viewer => String(viewer.teacher_id)),
      };
    }),
    teachers: (teachers.results as Row[]).map(row => ({
      id: String(row.id),
      name: String(row.english_name),
      chineseName: row.chinese_name ? String(row.chinese_name) : null,
      status: String(row.status),
    })),
  };
}

/** Teacher view: only accounts the Main Admin ticked for this Teacher and that have details saved. */
export async function listZoomLoginsForTeacher(db: ApplicationDatabase, teacherId: string) {
  const rows = await db.prepare(
    `SELECT l.provider_account_key,l.login_email FROM zoom_account_logins l
     JOIN zoom_account_login_viewers v ON v.provider_account_key=l.provider_account_key
     JOIN teachers t ON t.id=v.teacher_id
     WHERE v.teacher_id=? AND t.status='ACTIVE'`,
  ).bind(teacherId).all<Row>();
  const order = ZOOM_LOGIN_ACCOUNTS.map(account => account.key);
  return rows.results
    .filter(row => isZoomLoginAccount(row.provider_account_key))
    .sort((a, b) => order.indexOf(String(a.provider_account_key)) - order.indexOf(String(b.provider_account_key)))
    .map(row => ({ key: String(row.provider_account_key), label: labelFor(String(row.provider_account_key)), loginEmail: String(row.login_email) }));
}

export type ZoomLoginViewer =
  | { kind: "MAIN_ADMIN"; accountId: string }
  | { kind: "TEACHER"; accountId: string; teacherId: string };

/**
 * Returns the password only if the viewer may see it, and records the view.
 * A Teacher must be ACTIVE and ticked for this exact account at the moment of
 * the request; nothing the browser sends can widen that.
 */
export async function revealZoomPassword(db: ApplicationDatabase, secret: string | undefined, viewer: ZoomLoginViewer, accountKey: unknown, now = new Date()) {
  if (!isZoomLoginAccount(accountKey)) throw new ZoomLoginError("Choose a Zoom account.", 400, "ZOOM_LOGIN_ACCOUNT_INVALID");
  const row = viewer.kind === "MAIN_ADMIN"
    ? await db.prepare("SELECT password_ciphertext,password_iv FROM zoom_account_logins WHERE provider_account_key=?").bind(accountKey).first<Row>()
    : await db.prepare(
      `SELECT l.password_ciphertext,l.password_iv FROM zoom_account_logins l
       JOIN zoom_account_login_viewers v ON v.provider_account_key=l.provider_account_key
       JOIN teachers t ON t.id=v.teacher_id
       WHERE l.provider_account_key=? AND v.teacher_id=? AND t.status='ACTIVE'`,
    ).bind(accountKey, viewer.teacherId).first<Row>();
  if (!row) {
    if (viewer.kind === "MAIN_ADMIN") throw new ZoomLoginError("No login details are saved for this Zoom account.", 404, "ZOOM_LOGIN_NOT_FOUND");
    throw new ZoomLoginError("You do not have access to this Zoom account.", 403, "ZOOM_LOGIN_FORBIDDEN");
  }
  const password = await decryptZoomPassword(secret, accountKey, String(row.password_ciphertext), String(row.password_iv));
  await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata,created_at) VALUES(?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), viewer.accountId, "ZOOM_ACCOUNT_PASSWORD_VIEWED", "ZOOM_ACCOUNT", accountKey,
      JSON.stringify(viewer.kind === "TEACHER" ? { teacherId: viewer.teacherId } : {}), now.toISOString())
    .run();
  return password;
}

export type ZoomLoginInput = { accountKey: unknown; loginEmail: unknown; password?: unknown; teacherIds: unknown };

/**
 * Main Admin save. A blank password keeps the saved one; a new account needs a
 * password. The ticked Teacher list replaces the old list in the same batch.
 */
export async function saveZoomLogin(db: ApplicationDatabase, secret: string | undefined, adminAccountId: string, input: ZoomLoginInput, now = new Date()) {
  const { accountKey } = input;
  if (!isZoomLoginAccount(accountKey)) throw new ZoomLoginError("Choose a Zoom account.", 400, "ZOOM_LOGIN_ACCOUNT_INVALID");
  const loginEmail = typeof input.loginEmail === "string" ? input.loginEmail.trim() : "";
  if (!EMAIL.test(loginEmail) || loginEmail.length > 254) throw new ZoomLoginError("Enter the Gmail address used to sign in to this Zoom account.", 400, "ZOOM_LOGIN_EMAIL_INVALID");
  const password = typeof input.password === "string" ? input.password : "";
  if (password.length > MAX_PASSWORD_LENGTH) throw new ZoomLoginError("The password is too long.", 400, "ZOOM_LOGIN_PASSWORD_INVALID");
  if (!Array.isArray(input.teacherIds) || input.teacherIds.some(id => typeof id !== "string")) throw new ZoomLoginError("Choose which Teachers can view this account.", 400, "ZOOM_LOGIN_TEACHERS_INVALID");
  const teacherIds = [...new Set(input.teacherIds as string[])];
  if (teacherIds.length) {
    const known = await db.prepare(`SELECT id FROM teachers WHERE status IN ('ACTIVE','PENDING') AND id IN (${teacherIds.map(() => "?").join(",")})`).bind(...teacherIds).all<Row>();
    if (known.results.length !== teacherIds.length) throw new ZoomLoginError("One of the chosen Teachers is no longer available. Refresh and try again.", 409, "ZOOM_LOGIN_TEACHER_UNAVAILABLE");
  }
  const existing = await db.prepare("SELECT created_at FROM zoom_account_logins WHERE provider_account_key=?").bind(accountKey).first<Row>();
  if (!existing && !password) throw new ZoomLoginError("Enter the password for this Zoom account.", 400, "ZOOM_LOGIN_PASSWORD_REQUIRED");
  const stamp = now.toISOString();
  const writes = [];
  if (password) {
    const sealed = await encryptZoomPassword(secret, accountKey, password);
    writes.push(db.prepare(
      `INSERT INTO zoom_account_logins(provider_account_key,login_email,password_ciphertext,password_iv,updated_by_account_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)
       ON CONFLICT (provider_account_key) DO UPDATE SET login_email=excluded.login_email,password_ciphertext=excluded.password_ciphertext,password_iv=excluded.password_iv,updated_by_account_id=excluded.updated_by_account_id,updated_at=excluded.updated_at`,
    ).bind(accountKey, loginEmail, sealed.ciphertext, sealed.iv, adminAccountId, stamp, stamp));
  } else {
    writes.push(db.prepare("UPDATE zoom_account_logins SET login_email=?,updated_by_account_id=?,updated_at=? WHERE provider_account_key=?").bind(loginEmail, adminAccountId, stamp, accountKey));
  }
  writes.push(db.prepare("DELETE FROM zoom_account_login_viewers WHERE provider_account_key=?").bind(accountKey));
  for (const teacherId of teacherIds) writes.push(db.prepare("INSERT INTO zoom_account_login_viewers(provider_account_key,teacher_id,created_at) VALUES(?,?,?)").bind(accountKey, teacherId, stamp));
  writes.push(db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata,created_at) VALUES(?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), adminAccountId, "ZOOM_ACCOUNT_LOGIN_SAVED", "ZOOM_ACCOUNT", accountKey, JSON.stringify({ passwordChanged: Boolean(password), teacherCount: teacherIds.length }), stamp));
  await db.batch(writes);
}

/** Main Admin removes the saved details and every Teacher's access to them. */
export async function removeZoomLogin(db: ApplicationDatabase, adminAccountId: string, accountKey: unknown, now = new Date()) {
  if (!isZoomLoginAccount(accountKey)) throw new ZoomLoginError("Choose a Zoom account.", 400, "ZOOM_LOGIN_ACCOUNT_INVALID");
  const stamp = now.toISOString();
  await db.batch([
    db.prepare("DELETE FROM zoom_account_login_viewers WHERE provider_account_key=?").bind(accountKey),
    db.prepare("DELETE FROM zoom_account_logins WHERE provider_account_key=?").bind(accountKey),
    db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata,created_at) VALUES(?,?,?,?,?,?,?)")
      .bind(crypto.randomUUID(), adminAccountId, "ZOOM_ACCOUNT_LOGIN_REMOVED", "ZOOM_ACCOUNT", accountKey, "{}", stamp),
  ]);
}
