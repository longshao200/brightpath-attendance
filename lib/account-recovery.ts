import { getPasswordResetEnvironment, sendRecoveryEmail } from "@/lib/password-reset-email";
import { getDb, randomToken, sha256 } from "@/lib/server-auth";

export const RECOVERY_PURPOSES = ["PASSWORD_RESET", "USERNAME_RECOVERY", "ACCOUNT_RECOVERY"] as const;
export type RecoveryPurpose = (typeof RECOVERY_PURPOSES)[number];

export const GENERIC_RECOVERY_MESSAGE = "If the email matches an account, recovery instructions have been sent.";
const PURPOSE_PREFIX: Record<RecoveryPurpose, string> = {
  PASSWORD_RESET: "password",
  USERNAME_RECOVERY: "username",
  ACCOUNT_RECOVERY: "account",
};

export function isRecoveryPurpose(value: unknown): value is RecoveryPurpose {
  return typeof value === "string" && RECOVERY_PURPOSES.includes(value as RecoveryPurpose);
}

export function tokenMatchesPurpose(token: string, purpose: RecoveryPurpose) {
  return token.startsWith(`${PURPOSE_PREFIX[purpose]}.`);
}

export async function requestTeacherRecovery(emailValue: unknown, purpose: RecoveryPurpose) {
  const configuration = getPasswordResetEnvironment();
  const email = typeof emailValue === "string" ? emailValue.trim().toLowerCase() : "";
  if (!email || email.length > 320) return;

  const db = getDb();
  const account = await db.prepare(
    `SELECT a.id, t.email
     FROM accounts a JOIN teachers t ON t.id=a.teacher_id
     WHERE a.role='TEACHER' AND a.status='ACTIVE' AND t.status='ACTIVE'
       AND LOWER(t.email)=? LIMIT 1`,
  ).bind(email).first<Record<string, unknown>>();
  if (!account) return;

  // Account-bound throttling prevents repeated mail while preserving the same response for unknown emails.
  const recent = await db.prepare(
    "SELECT id FROM password_reset_tokens WHERE account_id=? AND created_at>CURRENT_TIMESTAMP-INTERVAL '60 seconds' LIMIT 1",
  ).bind(account.id).first();
  if (recent) return;

  const token = `${PURPOSE_PREFIX[purpose]}.${randomToken(32)}`;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await db.batch([
    db.prepare("UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE account_id=? AND used_at IS NULL").bind(account.id),
    db.prepare("INSERT INTO password_reset_tokens (id, account_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
      .bind(crypto.randomUUID(), account.id, await sha256(token), expiresAt),
  ]);
  const recoveryUrl = new URL("/account-recovery", configuration.baseUrl);
  recoveryUrl.searchParams.set("purpose", purpose);
  recoveryUrl.searchParams.set("token", token);
  await sendRecoveryEmail(String(account.email), recoveryUrl.toString(), purpose);
}
