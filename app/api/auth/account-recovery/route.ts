import { recoveryCooldown, recoveryCooldownResponse } from "@/lib/recovery-cooldown";
import { getPasswordResetEnvironment } from "@/lib/password-reset-email";
import { GENERIC_RECOVERY_MESSAGE, isRecoveryPurpose, RECOVERY_RESEND_COOLDOWN_SECONDS, requestAccountRecovery, tokenMatchesPurpose } from "@/lib/account-recovery";
import { getDb, hashPassword, sha256 } from "@/lib/server-auth";

export async function POST(request: Request) {
  try {
    getPasswordResetEnvironment();
    const body = await request.json() as { action?: string; email?: string; purpose?: string; token?: string; password?: string };
    if (!isRecoveryPurpose(body.purpose)) return Response.json({ error: "Choose a valid recovery option." }, { status: 400 });
    if (body.action === "request" || body.action === "cooldown") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const cooldown = recoveryCooldown(request, await sha256(email));
      if (body.action === "cooldown" || cooldown.deadline) {
        const result = recoveryCooldownResponse(cooldown.name, cooldown.deadline);
        return Response.json({ ok: true, message: GENERIC_RECOVERY_MESSAGE, ...result.body }, { headers: result.headers });
      }
      const deadline = Date.now() + RECOVERY_RESEND_COOLDOWN_SECONDS * 1000;
      try { await requestAccountRecovery(body.email, body.purpose); }
      catch (error) { console.error("Unable to send recovery email.", { errorType: error instanceof Error ? error.name : "unknown" }); }
      const result = recoveryCooldownResponse(cooldown.name, deadline);
      return Response.json({ ok: true, message: GENERIC_RECOVERY_MESSAGE, ...result.body }, { headers: result.headers });
    }

    const token = body.token ?? "";
    if (!token || !tokenMatchesPurpose(token, body.purpose)) return Response.json({ error: "This recovery link is invalid or expired." }, { status: 400 });
    const tokenHash = await sha256(token);
    const db = getDb();
    if (body.action === "verify") {
      const consumeUsernameToken = body.purpose === "USERNAME_RECOVERY";
      const account = await db.prepare(
        `SELECT a.id, a.username FROM password_reset_tokens pr
         JOIN accounts a ON a.id=pr.account_id LEFT JOIN teachers t ON t.id=a.teacher_id
         WHERE pr.token_hash=? AND pr.used_at IS NULL AND pr.expires_at>CURRENT_TIMESTAMP
           AND a.status='ACTIVE' AND (a.role='MAIN_ADMIN' OR (a.role='TEACHER' AND t.status='ACTIVE')) LIMIT 1`,
      ).bind(tokenHash).first<Record<string, unknown>>();
      if (!account) return Response.json({ error: "This recovery link is invalid, expired, or already used." }, { status: 400 });
      if (consumeUsernameToken) {
        const consumed = await db.prepare("UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE token_hash=? AND used_at IS NULL RETURNING id").bind(tokenHash).first();
        if (!consumed) return Response.json({ error: "This recovery link has already been used." }, { status: 400 });
      }
      return Response.json({ username: account.username });
    }
    if (body.action !== "reset" || body.purpose === "USERNAME_RECOVERY") return Response.json({ error: "Invalid recovery action." }, { status: 400 });
    const password = body.password ?? "";
    if (password.length < 6) return Response.json({ error: "Password must be at least 6 characters." }, { status: 400 });
    const secured = await hashPassword(password);
    const account = await db.prepare(
      `WITH consumed AS (
         UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP
         WHERE token_hash=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP RETURNING account_id
       ), updated_account AS (
         UPDATE accounts a SET password_hash=?, password_salt=?, session_version=session_version+1, updated_at=CURRENT_TIMESTAMP
         FROM consumed c
         WHERE a.id=c.account_id AND a.status='ACTIVE' AND (a.role='MAIN_ADMIN' OR
           (a.role='TEACHER' AND EXISTS (SELECT 1 FROM teachers t WHERE t.id=a.teacher_id AND t.status='ACTIVE')))
         RETURNING a.id, a.username
       ), revoked_sessions AS (DELETE FROM auth_sessions WHERE account_id IN (SELECT id FROM updated_account)),
       invalidated_tokens AS (UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE account_id IN (SELECT id FROM updated_account) AND used_at IS NULL),
       audit AS (INSERT INTO audit_logs (id, account_id, action, entity_type, entity_id)
         SELECT ?, id, 'SELF_SERVICE_ACCOUNT_RECOVERY', 'ACCOUNT', id FROM updated_account)
       SELECT id, username FROM updated_account`,
    ).bind(tokenHash, secured.hash, secured.salt, crypto.randomUUID()).first<Record<string, unknown>>();
    if (!account) return Response.json({ error: "This recovery link is invalid, expired, or already used." }, { status: 400 });
    return Response.json({ ok: true, username: account.username });
  } catch (error) {
    console.error("Unable to process account recovery.", { errorType: error instanceof Error ? error.name : "unknown" });
    return Response.json({ error: "Account recovery is temporarily unavailable." }, { status: 503 });
  }
}
