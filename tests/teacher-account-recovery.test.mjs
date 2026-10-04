import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/account-recovery/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/auth/account-recovery/route.ts", import.meta.url), "utf8");
const core = await readFile(new URL("../lib/account-recovery.ts", import.meta.url), "utf8");
const mailer = await readFile(new URL("../lib/password-reset-email.ts", import.meta.url), "utf8");
const login = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("all three shared recovery choices start with registered email only", () => {
  for (const label of ["Forgot Password", "Forgot Username", "Recover Account"]) assert.match(page, new RegExp(label));
  assert.match(page, /Registered Email/);
  assert.match(page, /Send verification email/);
  assert.doesNotMatch(page.match(/stage === "email"[\s\S]*?stage === "checking"/)?.[0] ?? "", /name="username"/);
  assert.match(login, /href="\/account-recovery"/);
});

test("Teacher and Main Admin use their existing active account email sources", () => {
  assert.match(core, /If the email matches an account, recovery instructions have been sent\./);
  assert.match(core, /a\.role='TEACHER'[\s\S]*t\.status='ACTIVE'[\s\S]*LOWER\(t\.email\)=\?/);
  assert.match(core, /a\.role='MAIN_ADMIN' AND a\.recovery_email IS NOT NULL AND LOWER\(a\.recovery_email\)=\?/);
  assert.match(core, /a\.status='ACTIVE'/);
  assert.match(api, /a\.role='MAIN_ADMIN' OR \(a\.role='TEACHER' AND t\.status='ACTIVE'\)/);
  assert.match(core, /LEFT JOIN teachers t ON t\.id=a\.teacher_id/);
  assert.doesNotMatch(core, /INSERT INTO teachers/);
  assert.doesNotMatch(core, /SELECT[^`]*username/i);
});

test("first request is immediate and repeat requests use a visible neutral 30-second cooldown", () => {
  assert.match(core, /RECOVERY_RESEND_COOLDOWN_SECONDS = 30/);
  assert.match(core, /created_at>CURRENT_TIMESTAMP-INTERVAL '30 seconds'/);
  assert.match(api, /resendAvailableInSeconds: RECOVERY_RESEND_COOLDOWN_SECONDS/);
  assert.match(page, /role="timer"/);
  assert.match(page, /Resend available in \$\{resendAvailableInSeconds\}s/);
  assert.match(page, /disabled=\{requesting \|\| resendAvailableInSeconds > 0\}/);
  assert.match(page, /Math\.max\(0, seconds - 1\)/);
  assert.match(page, /setResendAvailableInSeconds\(Number\(result\.resendAvailableInSeconds \?\? 30\)\)/);
  assert.match(page, /sendRecoveryRequest\(recoveryEmail\)/);
  assert.doesNotMatch(api, /accountExists|accountRole|username.*resendAvailableInSeconds/);
});

test("purpose-bound hashed links expire and cannot cross recovery actions", () => {
  for (const purpose of ["PASSWORD_RESET", "USERNAME_RECOVERY", "ACCOUNT_RECOVERY"]) assert.match(core + api, new RegExp(purpose));
  assert.match(core, /await sha256\(token\)/);
  assert.match(core, /Date\.now\(\) \+ 60 \* 60 \* 1000/);
  assert.match(api, /tokenMatchesPurpose\(token, body\.purpose\)/);
  assert.match(api, /used_at IS NULL AND pr\.expires_at>CURRENT_TIMESTAMP/);
});

test("verified username is read-only and each purpose has its approved completion", () => {
  assert.match(page, /<output[^>]*aria-label="Your Username"/);
  assert.doesNotMatch(page, /<Input[^>]*name="username"/);
  assert.match(page, /purpose === "USERNAME_RECOVERY"/);
  assert.match(page, /New Password/);
  assert.match(page, /Confirm Password/);
  assert.match(page, /The passwords do not match\./);
  assert.match(page, /Recover Account/);
  assert.match(page, /Back to Login/);
});

test("password recovery reuses hashing, revokes sessions, and consumes every outstanding token", () => {
  assert.match(api, /hashPassword\(password\)/);
  assert.match(api, /session_version=session_version\+1/);
  assert.match(api, /DELETE FROM auth_sessions/);
  assert.match(api, /UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP/);
  assert.match(api, /password\.length < 6/);
});

test("password recovery keeps both active roles eligible without reactivation or account creation", () => {
  assert.match(api, /a\.status='ACTIVE' AND \(a\.role='MAIN_ADMIN' OR/);
  assert.match(api, /EXISTS \(SELECT 1 FROM teachers t WHERE t\.id=a\.teacher_id AND t\.status='ACTIVE'\)/);
  assert.doesNotMatch(api + core, /SET status='ACTIVE'/);
  assert.doesNotMatch(api + core, /INSERT INTO accounts/);
});

test("purpose-specific mail reuses the staging Resend transport without exposing username", () => {
  assert.match(core, /sendRecoveryEmail/);
  assert.match(mailer, /https:\/\/api\.resend\.com\/emails/);
  assert.match(mailer, /Verify your email to reset your BrightPath password/);
  assert.match(mailer, /Verify your email to view your BrightPath username/);
  assert.match(mailer, /Verify your email to recover your BrightPath account/);
  assert.doesNotMatch(mailer, /Hello \$\{username\}/);
});

test("delivery observability contains only staging-safe metadata", () => {
  assert.match(core, /recovery_email_delivery/);
  assert.match(core, /maskedEmail\(recipient\)/);
  assert.match(core, /providerStatus/);
  assert.match(core, /providerMessageId/);
  assert.doesNotMatch(core, /console\.(?:info|error)\([^\n]*(?:token|tokenHash|apiKey|authorization|password)/i);
});
