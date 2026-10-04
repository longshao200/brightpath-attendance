import { env } from "cloudflare:workers";

type PasswordResetEnvironment = {
  ENVIRONMENT?: string;
  RESEND_API_KEY?: string;
  PASSWORD_RESET_FROM_EMAIL?: string;
  APP_BASE_URL?: string;
};

export function getPasswordResetEnvironment() {
  const runtime = env as unknown as PasswordResetEnvironment;
  if (runtime.ENVIRONMENT !== "staging") throw new Error("Email password reset is only available in staging.");
  if (!runtime.RESEND_API_KEY || !runtime.PASSWORD_RESET_FROM_EMAIL || !runtime.APP_BASE_URL) {
    throw new Error("Password reset email is not configured.");
  }
  const baseUrl = new URL(runtime.APP_BASE_URL);
  if (baseUrl.protocol !== "https:") throw new Error("APP_BASE_URL must use HTTPS.");
  return { apiKey: runtime.RESEND_API_KEY, from: runtime.PASSWORD_RESET_FROM_EMAIL, baseUrl };
}

type RecoveryPurpose = "PASSWORD_RESET" | "USERNAME_RECOVERY" | "ACCOUNT_RECOVERY";

const recoveryEmailCopy: Record<RecoveryPurpose, { subject: string; instruction: string }> = {
  PASSWORD_RESET: { subject: "Reset your BrightPath password", instruction: "Verify your email to reset your BrightPath password." },
  USERNAME_RECOVERY: { subject: "View your BrightPath username", instruction: "Verify your email to view your BrightPath username." },
  ACCOUNT_RECOVERY: { subject: "Recover your BrightPath account", instruction: "Verify your email to recover your BrightPath account." },
};

export async function sendRecoveryEmail(email: string, recoveryUrl: string, purpose: RecoveryPurpose) {
  const configuration = getPasswordResetEnvironment();
  const copy = recoveryEmailCopy[purpose];
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${configuration.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: configuration.from,
      to: [email],
      subject: copy.subject,
      text: `${copy.instruction}\n\nContinue using this one-time link:\n${recoveryUrl}\n\nThis link expires in 1 hour. If you did not request it, you can ignore this email.`,
    }),
  });
  if (!response.ok) throw new Error(`Resend rejected the password reset email (${response.status}).`);
}

export function sendPasswordResetEmail(email: string, resetUrl: string) {
  return sendRecoveryEmail(email, resetUrl, "PASSWORD_RESET");
}
