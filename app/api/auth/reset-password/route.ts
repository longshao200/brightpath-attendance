import { getPasswordResetEnvironment } from "@/lib/password-reset-email";
import { getDb, hashPassword, sha256 } from "@/lib/server-auth";

export async function POST(request: Request) {
  try {
    getPasswordResetEnvironment();
    const body = (await request.json()) as { token?: string; password?: string };
    const token = body.token ?? "";
    const password = body.password ?? "";
    if (!token || password.length < 6) {
      return Response.json({ error: "A valid reset link and password of at least 6 characters are required." }, { status: 400 });
    }

    const secured = await hashPassword(password);
    const tokenHash = await sha256(token);
    const db = getDb();
    const account = await db.prepare(
      `WITH consumed AS (
         UPDATE password_reset_tokens
         SET used_at=CURRENT_TIMESTAMP
         WHERE token_hash=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP
         RETURNING account_id
       ), updated_account AS (
         UPDATE accounts a
         SET password_hash=?, password_salt=?, session_version=session_version+1, updated_at=CURRENT_TIMESTAMP
         FROM consumed c
         WHERE a.id=c.account_id AND a.status='ACTIVE' AND a.role IN ('TEACHER', 'MAIN_ADMIN')
         RETURNING a.id, a.username
       ), revoked_sessions AS (
         DELETE FROM auth_sessions WHERE account_id IN (SELECT id FROM updated_account)
       ), invalidated_tokens AS (
         UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP
         WHERE account_id IN (SELECT id FROM updated_account) AND used_at IS NULL AND token_hash<>?
       ), audit AS (
         INSERT INTO audit_logs (id, account_id, action, entity_type, entity_id)
         SELECT ?, id, 'EMAIL_PASSWORD_RESET', 'ACCOUNT', id FROM updated_account
       )
       SELECT id, username FROM updated_account`,
    ).bind(tokenHash, secured.hash, secured.salt, tokenHash, crypto.randomUUID()).first<Record<string, unknown>>();
    if (!account) return Response.json({ error: "This password reset link is invalid or expired." }, { status: 400 });
    return Response.json({ ok: true, username: account.username });
  } catch (error) {
    console.error("Unable to reset password.", error);
    return Response.json({ error: "Unable to reset the password." }, { status: 500 });
  }
}
