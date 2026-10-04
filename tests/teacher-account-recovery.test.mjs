import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../app/account-recovery/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/auth/account-recovery/route.ts", import.meta.url), "utf8");
const core = await readFile(new URL("../lib/account-recovery.ts", import.meta.url), "utf8");
const mailer = await readFile(new URL("../lib/password-reset-email.ts", import.meta.url), "utf8");
const login = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("all three Teacher recovery choices start with registered email only", () => {
  for (const label of ["Forgot Password", "Forgot Username", "Recover Account"]) assert.match(page, new RegExp(label));
  assert.match(page, /Registered Email/);
  assert.match(page, /Send verification email/);
  assert.doesNotMatch(page.match(/stage === "email"[\s\S]*?stage === "checking"/)?.[0] ?? "", /name="username"/);
  assert.match(login, /href="\/account-recovery"/);
});

test("requests are neutral, Teacher-only, active-only, and account-rate-limited", () => {
  assert.match(core, /If the email matches an account, recovery instructions have been sent\./);
  assert.match(core, /a\.role='TEACHER' AND a\.status='ACTIVE' AND t\.status='ACTIVE'/);
  assert.match(core, /created_at>CURRENT_TIMESTAMP-INTERVAL '60 seconds'/);
  assert.doesNotMatch(core, /INSERT INTO teachers/);
  assert.doesNotMatch(core, /SELECT[^`]*username/i);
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

test("purpose-specific mail reuses the staging Resend transport without exposing username", () => {
  assert.match(core, /sendRecoveryEmail/);
  assert.match(mailer, /https:\/\/api\.resend\.com\/emails/);
  assert.match(mailer, /Verify your email to reset your BrightPath password/);
  assert.match(mailer, /Verify your email to view your BrightPath username/);
  assert.match(mailer, /Verify your email to recover your BrightPath account/);
  assert.doesNotMatch(mailer, /Hello \$\{username\}/);
});
