import { env } from "cloudflare:workers";
import { getDb, hashPassword, normalizeUsername, sha256 } from "@/lib/server-auth";

function sameHash(left: string, right: string) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { token?: string; password?: string };
    const token = body.token ?? "";
    const password = body.password ?? "";
    if (!token || password.length < 6) {
      return Response.json({ error: "A valid recovery link and password of at least 6 characters are required." }, { status: 400 });
    }

    const configuredToken = (env as unknown as { MAIN_ADMIN_RECOVERY_TOKEN?: string }).MAIN_ADMIN_RECOVERY_TOKEN ?? "";
    if (!configuredToken) return Response.json({ error: "This recovery link is not active." }, { status: 410 });

    const [providedHash, configuredHash] = await Promise.all([sha256(token), sha256(configuredToken)]);
    if (!sameHash(providedHash, configuredHash)) return Response.json({ error: "This recovery link is invalid or expired." }, { status: 400 });

    const db = getDb();
    const auditKey = `main-admin-password-reset:${configuredHash}`;
    const used = await db.prepare("SELECT 1 FROM audit_logs WHERE action='MAIN_ADMIN_PASSWORD_RESET' AND metadata=? LIMIT 1").bind(auditKey).first();
    if (used) return Response.json({ error: "This recovery link has already been used." }, { status: 410 });

    const account = await db
      .prepare("SELECT id FROM accounts WHERE username_normalized=? AND role='MAIN_ADMIN' AND status='ACTIVE' LIMIT 1")
      .bind(normalizeUsername("HO SHAOLONG"))
      .first<Record<string, unknown>>();
    if (!account) return Response.json({ error: "The Main Admin account could not be found." }, { status: 404 });

    const secured = await hashPassword(password);
    await db.batch([
      db.prepare("UPDATE accounts SET password_hash=?, password_salt=?, session_version=session_version+1, updated_at=CURRENT_TIMESTAMP WHERE id=? AND role='MAIN_ADMIN'").bind(secured.hash, secured.salt, account.id),
      db.prepare("DELETE FROM auth_sessions WHERE account_id=?").bind(account.id),
      db.prepare("INSERT INTO audit_logs (id, account_id, action, entity_type, entity_id, metadata) VALUES (?, ?, 'MAIN_ADMIN_PASSWORD_RESET', 'ACCOUNT', ?, ?)").bind(crypto.randomUUID(), account.id, account.id, auditKey),
    ]);
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Unable to reset the Main Admin password." }, { status: 500 });
  }
}

