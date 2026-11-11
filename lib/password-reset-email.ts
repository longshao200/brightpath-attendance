import { env } from "cloudflare:workers";
import { testEmailConfiguration } from '@/lib/test-provider-network';
import { emailPortalBaseUrls } from "@/lib/portal-urls";

type PasswordResetEnvironment = {
  ENVIRONMENT?: string;
  RESEND_API_KEY?: string;
  PASSWORD_RESET_FROM_EMAIL?: string;
  APP_BASE_URL?: string;
};

export function getPasswordResetEnvironment() {
  if (env.ENVIRONMENT === 'test') return testEmailConfiguration(env);
  const runtime = env as unknown as PasswordResetEnvironment;
  if (runtime.ENVIRONMENT !== "staging") throw new Error("Email password reset is only available in staging.");
  if (!runtime.RESEND_API_KEY || !runtime.PASSWORD_RESET_FROM_EMAIL || !runtime.APP_BASE_URL) {
    throw new Error("Password reset email is not configured.");
  }
  const baseUrl = new URL(runtime.APP_BASE_URL);
  if (baseUrl.protocol !== "https:") throw new Error("APP_BASE_URL must use HTTPS.");
  return { apiKey: runtime.RESEND_API_KEY, from: runtime.PASSWORD_RESET_FROM_EMAIL, baseUrl, portalBaseUrls: emailPortalBaseUrls(runtime as unknown as Record<string, unknown>), testTransport: undefined };
}

type RecoveryPurpose = "PASSWORD_RESET" | "USERNAME_RECOVERY" | "ACCOUNT_RECOVERY";

export class RecoveryEmailProviderError extends Error {
  constructor(public readonly providerStatus: number | null) {
    super(providerStatus ? `Resend rejected the recovery email (${providerStatus}).` : "Resend could not be reached.");
    this.name = "RecoveryEmailProviderError";
  }
}

const recoveryEmailCopy: Record<RecoveryPurpose, { subject: string; instruction: string }> = {
  PASSWORD_RESET: { subject: "Reset your BrightPath password", instruction: "Verify your email to reset your BrightPath password." },
  USERNAME_RECOVERY: { subject: "View your BrightPath username", instruction: "Verify your email to view your BrightPath username." },
  ACCOUNT_RECOVERY: { subject: "Recover your BrightPath account", instruction: "Verify your email to recover your BrightPath account." },
};

export async function sendRecoveryEmail(email: string, recoveryUrl: string, purpose: RecoveryPurpose) {
  const configuration = getPasswordResetEnvironment();
  const copy = recoveryEmailCopy[purpose];
  let response: Response;
  try {
    response = await (configuration.testTransport ?? fetch)("https://api.resend.com/emails", {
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
  } catch {
    throw new RecoveryEmailProviderError(null);
  }
  if (!response.ok) throw new RecoveryEmailProviderError(response.status);
  const result = await response.json().catch(() => null) as { id?: unknown } | null;
  return { providerStatus: response.status, messageId: typeof result?.id === "string" ? result.id : null };
}

export function sendPasswordResetEmail(email: string, resetUrl: string) {
  return sendRecoveryEmail(email, resetUrl, "PASSWORD_RESET");
}
