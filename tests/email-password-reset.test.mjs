import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const requestApi = await readFile(new URL("../app/api/auth/forgot-password/route.ts", import.meta.url), "utf8");
const resetApi = await readFile(new URL("../app/api/auth/reset-password/route.ts", import.meta.url), "utf8");
const mailer = await readFile(new URL("../lib/password-reset-email.ts", import.meta.url), "utf8");
const loginPage = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const resetPage = await readFile(new URL("../app/reset-password/page.tsx", import.meta.url), "utf8");
const migration = await readFile(new URL("../drizzle-postgres/0002_low_the_enforcers.sql", import.meta.url), "utf8");

test("forgot-password accepts eligible account emails without account enumeration", () => {
  assert.match(requestApi, /a\.role='TEACHER' AND t\.status='ACTIVE'/);
  assert.match(requestApi, /a\.role='MAIN_ADMIN' AND a\.recovery_email IS NOT NULL/);
  assert.match(requestApi, /If an account exists for this email, a reset link has been sent\./);
  assert.doesNotMatch(requestApi, /role='STUDENT'/);
});

test("reset tokens are random, hashed, expiring, and never included in database writes", () => {
  assert.match(requestApi, /randomToken\(32\)/);
  assert.match(requestApi, /Date\.now\(\) \+ 60 \* 60 \* 1000/);
  assert.match(requestApi, /await sha256\(token\)/);
  assert.match(requestApi, /INSERT INTO password_reset_tokens \(id, account_id, token_hash, expires_at\)/);
  assert.doesNotMatch(migration, /plain_token/);
});

test("reset atomically consumes one token, changes the password, and revokes sessions", () => {
  assert.match(resetApi, /UPDATE password_reset_tokens[\s\S]*used_at IS NULL AND expires_at>CURRENT_TIMESTAMP[\s\S]*RETURNING account_id/);
  assert.match(resetApi, /hashPassword\(password\)/);
  assert.match(resetApi, /session_version=session_version\+1/);
  assert.match(resetApi, /DELETE FROM auth_sessions WHERE account_id IN \(SELECT id FROM updated_account\)/);
  assert.match(resetApi, /EMAIL_PASSWORD_RESET/);
});

test("Resend and reset UI use staging environment configuration", () => {
  for (const variable of ["RESEND_API_KEY", "PASSWORD_RESET_FROM_EMAIL", "APP_BASE_URL"]) assert.match(mailer, new RegExp(variable));
  assert.match(mailer, /ENVIRONMENT !== "staging"/);
  assert.match(mailer, /https:\/\/api\.resend\.com\/emails/);
  assert.match(loginPage, /Forgot Password \/ Username\?/);
  assert.match(resetPage, /New Password/);
  assert.match(resetPage, /Confirm Password/);
  assert.match(resetPage, /fetch\("\/api\/auth\/reset-password"/);
});

test("password reset email has one compatibility wrapper over the shared recovery sender", () => {
  assert.equal(mailer.match(/export function sendPasswordResetEmail\(/g)?.length, 1);
  assert.match(mailer, /return sendRecoveryEmail\(email, resetUrl, "PASSWORD_RESET"\);/);
});
