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

export async function sendPasswordResetEmail(email: string, resetUrl: string, username: string) {
  const configuration = getPasswordResetEnvironment();
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${configuration.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: configuration.from,
      to: [email],
      subject: "Reset your BrightPath password",
      text: `Hello ${username},\n\nReset your BrightPath password using this one-time link:\n${resetUrl}\n\nThis link expires in 1 hour. If you did not request it, you can ignore this email.`,
    }),
  });
  if (!response.ok) throw new Error(`Resend rejected the password reset email (${response.status}).`);
}
