import { getPasswordResetEnvironment, RecoveryEmailProviderError, sendRecoveryEmail } from "@/lib/password-reset-email";
import { getDb, randomToken, sha256 } from "@/lib/server-auth";
import { emailLinkBase, portalForAccountRole } from "@/lib/portal-urls";

export const RECOVERY_PURPOSES = ["PASSWORD_RESET", "USERNAME_RECOVERY", "ACCOUNT_RECOVERY"] as const;
export type RecoveryPurpose = (typeof RECOVERY_PURPOSES)[number];

export const GENERIC_RECOVERY_MESSAGE = "If the email matches an account, recovery instructions have been sent.";
export const RECOVERY_RESEND_COOLDOWN_SECONDS = 30;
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

function maskedEmail(email: string) {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "invalid-address";
  return `${local.slice(0, 1)}***@${domain}`;
}

export async function requestAccountRecovery(emailValue: unknown, purpose: RecoveryPurpose) {
  const configuration = getPasswordResetEnvironment();
  const email = typeof emailValue === "string" ? emailValue.trim().toLowerCase() : "";
  if (!email || email.length > 320) return;

  const db = getDb();
  const account = await db.prepare(
    `SELECT a.id, a.role, CASE WHEN a.role='TEACHER' THEN t.email ELSE a.recovery_email END AS email
     FROM accounts a LEFT JOIN teachers t ON t.id=a.teacher_id
     WHERE a.status='ACTIVE' AND (
       (a.role='TEACHER' AND t.status='ACTIVE' AND LOWER(t.email)=?) OR
       (a.role='MAIN_ADMIN' AND a.recovery_email IS NOT NULL AND LOWER(a.recovery_email)=?)
     ) LIMIT 1`,
  ).bind(email, email).first<Record<string, unknown>>();
  if (!account) return;

  // Account-bound throttling prevents repeated mail while preserving the same response for unknown emails.
  const recent = await db.prepare(
    "SELECT id FROM password_reset_tokens WHERE account_id=? AND created_at>CURRENT_TIMESTAMP-INTERVAL '30 seconds' LIMIT 1",
  ).bind(account.id).first();
  if (recent) return;

  const token = `${PURPOSE_PREFIX[purpose]}.${randomToken(32)}`;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await db.batch([
    db.prepare("UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE account_id=? AND used_at IS NULL").bind(account.id),
    db.prepare("INSERT INTO password_reset_tokens (id, account_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
      .bind(crypto.randomUUID(), account.id, await sha256(token), expiresAt),
  ]);
  const recoveryUrl = new URL("/account-recovery", emailLinkBase(configuration, portalForAccountRole(account.role)));
  recoveryUrl.searchParams.set("purpose", purpose);
  recoveryUrl.searchParams.set("token", token);
  const recipient = String(account.email);
  try {
    const delivery = await sendRecoveryEmail(recipient, recoveryUrl.toString(), purpose);
    console.info("recovery_email_delivery", { purpose, role: account.role, recipient: maskedEmail(recipient), outcome: "accepted", providerStatus: delivery.providerStatus, providerMessageId: delivery.messageId });
  } catch (error) {
    console.error("recovery_email_delivery", { purpose, role: account.role, recipient: maskedEmail(recipient), outcome: "rejected", providerStatus: error instanceof RecoveryEmailProviderError ? error.providerStatus : null, errorType: error instanceof Error ? error.name : "unknown" });
  }
}
