import { getPasswordResetEnvironment, sendPasswordResetEmail } from "@/lib/password-reset-email";
import { getDb, randomToken, sha256 } from "@/lib/server-auth";
import { emailLinkBase, portalForAccountRole } from "@/lib/portal-urls";

const GENERIC_MESSAGE = "If an account exists for this email, a reset link has been sent.";

export async function POST(request: Request) {
  try {
    const configuration = getPasswordResetEnvironment();
    const body = (await request.json()) as { email?: string };
    const email = body.email?.trim().toLowerCase() ?? "";
    if (!email || email.length > 320) return Response.json({ message: GENERIC_MESSAGE });
    const db = getDb();
    const account = await db.prepare(
      `SELECT a.id, a.role, CASE WHEN a.role='TEACHER' THEN t.email ELSE a.recovery_email END AS email
       FROM accounts a LEFT JOIN teachers t ON t.id=a.teacher_id
       WHERE a.status='ACTIVE' AND ((a.role='TEACHER' AND t.status='ACTIVE' AND LOWER(t.email)=?) OR
         (a.role='MAIN_ADMIN' AND a.recovery_email IS NOT NULL AND LOWER(a.recovery_email)=?)) LIMIT 1`,
    ).bind(email, email).first<Record<string, unknown>>();
    if (account) {
      const recent = await db.prepare("SELECT id FROM password_reset_tokens WHERE account_id=? AND created_at>CURRENT_TIMESTAMP-INTERVAL '30 seconds' LIMIT 1").bind(account.id).first();
      if (!recent) {
        const token = randomToken(32);
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        await db.batch([
          db.prepare("UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE account_id=? AND used_at IS NULL").bind(account.id),
          db.prepare("INSERT INTO password_reset_tokens (id, account_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), account.id, await sha256(token), expiresAt),
        ]);
        const resetUrl = new URL("/reset-password", emailLinkBase(configuration, portalForAccountRole(account.role)));
        resetUrl.searchParams.set("token", token);
        try { await sendPasswordResetEmail(String(account.email), resetUrl.toString()); }
        catch (error) { console.error("Unable to send password reset email.", { errorType: error instanceof Error ? error.name : "unknown" }); }
      }
    }
    return Response.json({ message: GENERIC_MESSAGE });
  } catch (error) {
    console.error("Unable to process password reset request.", error);
    return Response.json({ error: "Password reset is temporarily unavailable." }, { status: 503 });
  }
}
