import type { ApplicationDatabase } from "@/lib/database";
import { randomToken, sha256 } from "@/lib/password-security.mjs";
import { stagingEmailConfiguration } from "@/lib/email-notifications";
import { emailLinkBase } from "@/lib/portal-urls";

export class TeacherEmailError extends Error {
  constructor(message: string, public status: number, public code: string) { super(message); }
}

export async function restoreTeacherAccess(db: ApplicationDatabase, teacherId: string) {
  const teacher = await db.prepare("SELECT id FROM teachers WHERE id=? AND status='DISABLED'").bind(teacherId).first();
  if (!teacher) throw new TeacherEmailError("Inactive Teacher not found.", 404, "TEACHER_NOT_FOUND");
  const account = await db.prepare("SELECT id FROM accounts WHERE teacher_id=? AND role='TEACHER'").bind(teacherId).first();
  const status = account ? "ACTIVE" : "PENDING_ACTIVATION";
  const statements = [
    db.prepare("UPDATE teachers SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(status, teacherId),
    db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND used_at IS NULL").bind(teacherId),
  ];
  if (account) statements.push(
    db.prepare("UPDATE accounts SET status='ACTIVE', updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(account.id),
    db.prepare("UPDATE classes SET teacher_id=?, previous_teacher_id=NULL, updated_at=CURRENT_TIMESTAMP WHERE status='ACTIVE' AND teacher_id IS NULL AND previous_teacher_id=?").bind(teacherId, teacherId),
  );
  await db.batch(statements);
  return { ok: true, restored: true, teacherStatus: status, accountStatus: account ? "ACTIVE" : null };
}

// Every attempt is durably claimed before any provider request. The primary key
// serializes parallel requests across Workers; an in-flight send cannot be retried.
export async function sendTeacherAccessEmail(db: ApplicationDatabase, runtime: Record<string, unknown>, teacherId: string, now = new Date()) {
  const teacher = await db.prepare("SELECT id, english_name, email, status FROM teachers WHERE id=?").bind(teacherId).first<Record<string, unknown>>();
  if (!teacher) throw new TeacherEmailError("Teacher not found.", 404, "TEACHER_NOT_FOUND");
  if (teacher.status === "DISABLED") throw new TeacherEmailError("Archived Teachers cannot receive emails. Restore this Teacher first.", 409, "TEACHER_ARCHIVED");
  const account = await db.prepare("SELECT id, status FROM accounts WHERE teacher_id=? AND role='TEACHER'").bind(teacherId).first<Record<string, unknown>>();
  if (account && (account.status !== "ACTIVE" || teacher.status !== "ACTIVE")) throw new TeacherEmailError("Teacher login access is inactive. Restore the Teacher before sending email.", 409, "TEACHER_ACCOUNT_INACTIVE");
  if (!account && teacher.status !== "PENDING_ACTIVATION" && teacher.status !== "PENDING") throw new TeacherEmailError("This Teacher has no login account or pending invitation.", 409, "TEACHER_ACCOUNT_MISSING");
  const email = String(teacher.email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new TeacherEmailError("Teacher email address is invalid. Edit the Teacher and retry.", 400, "TEACHER_EMAIL_INVALID");
  let configuration;
  try { configuration = stagingEmailConfiguration(runtime); }
  catch { throw new TeacherEmailError("Teacher email is not configured. Ask the administrator to check the email settings.", 503, "TEACHER_EMAIL_NOT_CONFIGURED"); }
  const attemptId = crypto.randomUUID();
  const emailType = account ? "SIGN_IN" : "ACTIVATION";
  let claim;
  try {
    claim = await db.prepare(`INSERT INTO teacher_access_email_attempts (teacher_id, attempt_id, last_attempt_at, status, email_type, recipient_email)
      VALUES (?, ?, ?, 'SENDING', ?, ?) ON CONFLICT (teacher_id) DO UPDATE SET attempt_id=excluded.attempt_id, last_attempt_at=excluded.last_attempt_at,
      status='SENDING', email_type=excluded.email_type, recipient_email=excluded.recipient_email, provider_message_id=NULL, provider_status=NULL, error_code=NULL
      WHERE teacher_access_email_attempts.status!='SENDING' AND teacher_access_email_attempts.last_attempt_at<=? RETURNING attempt_id`)
      .bind(teacherId, attemptId, now.toISOString(), emailType, email, new Date(now.getTime() - 30_000).toISOString()).all();
  } catch { throw new TeacherEmailError("Teacher email is unavailable until the email tracking migration is applied.", 503, "TEACHER_EMAIL_SCHEMA_UNAVAILABLE"); }
  if (!claim.results.length) throw new TeacherEmailError("An email is sending or was just attempted. Wait at least 30 seconds before retrying; contact the administrator if sending remains stuck.", 429, "TEACHER_EMAIL_RATE_LIMITED");
  let tokenId: string | null = null;
  let providerStatus: number | null = null;
  let accepted = false;
  let requestStarted = false;
  try {
    const teacherBase = emailLinkBase(configuration, "TEACHER");
    let url = new URL("/", teacherBase).href;
    if (!account) {
      const token = randomToken(); tokenId = crypto.randomUUID();
      url = new URL(`/activate?token=${encodeURIComponent(token)}`, teacherBase).href;
      await db.prepare("INSERT INTO activation_tokens (id, teacher_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
        .bind(tokenId, teacherId, await sha256(token), new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString()).run();
    }
    requestStarted = true;
    const response = await (configuration.testTransport ?? fetch)("https://api.resend.com/emails", {
      method: "POST", signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${configuration.apiKey}`, "content-type": "application/json", "Idempotency-Key": `teacher-access/${attemptId}` },
      body: JSON.stringify({ from: configuration.from, to: [email],
        subject: account ? "Sign in to your BrightPath Teacher account" : "Activate your BrightPath Teacher account",
        text: account ? `Hello ${String(teacher.english_name)},\n\nYour Teacher account is active. Sign in with your existing username and password: ${url}\n\nYour password has not changed.`
          : `Hello ${String(teacher.english_name)},\n\nActivate your BrightPath Teacher account: ${url}\n\nThis one-time link expires in 24 hours. No password is included in this email.` }),
    });
    providerStatus = response.status;
    if (!response.ok) throw new TeacherEmailError(`Email provider rejected the request (HTTP ${response.status}). Wait 30 seconds and retry.`, response.status === 429 ? 429 : 502, "TEACHER_EMAIL_PROVIDER_REJECTED");
    const result = await response.json().catch(() => null) as { id?: unknown } | null;
    if (typeof result?.id !== "string" || !result.id.trim()) throw new TeacherEmailError("Email provider returned no message ID; delivery is unconfirmed. Ask the administrator to check the provider before retrying.", 502, "TEACHER_EMAIL_UNCONFIRMED");
    accepted = true;
    const statements = [db.prepare("UPDATE teacher_access_email_attempts SET status='ACCEPTED', provider_message_id=?, provider_status=?, error_code=NULL WHERE teacher_id=? AND attempt_id=?").bind(result.id, providerStatus, teacherId, attemptId)];
    if (tokenId) statements.push(db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND id!=? AND used_at IS NULL").bind(teacherId, tokenId));
    await db.batch(statements);
    return { ok: true, activationEmailSent: !account, emailAccepted: true, emailType, providerMessageId: result.id, resendAvailableInSeconds: 30 };
  } catch (error) {
    const failure = error instanceof TeacherEmailError ? error : new TeacherEmailError(accepted ? "Provider accepted the email, but saving the result failed. Check the provider before retrying." : "Email sending failed or timed out. Delivery is unconfirmed; wait 30 seconds and check the provider before retrying.", 502, accepted ? "TEACHER_EMAIL_RESULT_UNCONFIRMED" : "TEACHER_EMAIL_SEND_FAILED");
    // Network timeouts and malformed 2xx responses may still have delivered.
    // Keep those links usable alongside the prior invitation; retire only a
    // definitely rejected candidate. No credentials are changed here.
    const unconfirmed = accepted || (requestStarted && failure.code !== "TEACHER_EMAIL_PROVIDER_REJECTED");
    const statements = [db.prepare("UPDATE teacher_access_email_attempts SET status=?, provider_status=?, error_code=? WHERE teacher_id=? AND attempt_id=?").bind(unconfirmed ? "UNCONFIRMED" : "FAILED", providerStatus, failure.code, teacherId, attemptId)];
    if (tokenId && !unconfirmed) statements.push(db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE id=?").bind(tokenId));
    await db.batch(statements);
    throw failure;
  }
}
