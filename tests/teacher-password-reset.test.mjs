import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const resetApi = await readFile(new URL("../app/api/auth/reset-teacher/route.ts", import.meta.url), "utf8");
// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page = (await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/admin/main-admin-workspace.tsx", import.meta.url), "utf8"));
const resetPage = await readFile(new URL("../app/reset-teacher/page.tsx", import.meta.url), "utf8");

test("Main Admin creates a short-lived reset link only for an Active Teacher account", () => {
  const action = api.match(/case "reset_teacher_password"[\s\S]*?case "edit_teacher"/)?.[0] ?? "";
  assert.match(action, /user\.role !== "MAIN_ADMIN"/);
  assert.match(action, /teacher\.status !== "ACTIVE"/);
  assert.match(action, /role='TEACHER' AND status='ACTIVE'/);
  assert.match(action, /Date\.now\(\) \+ 24 \* 60 \* 60 \* 1000/);
  assert.match(action, /await sha256\(token\)/);
  // Phase 3B-2 portal URL model: the Teacher portal base when TEACHER_PORTAL_BASE_URL is
  // configured, otherwise the request origin exactly as before (url.origin fallback).
  assert.match(action, /passwordResetUrl: `\$\{portalBaseUrl\("TEACHER", env as unknown as Record<string, unknown>, url\.origin\)\.origin\}\/reset-teacher\?token=\$\{token\}`/);
});

test("Teacher password reset consumes the token and revokes existing sessions", () => {
  assert.match(resetApi, /at\.used_at IS NULL AND at\.expires_at>CURRENT_TIMESTAMP/);
  assert.match(resetApi, /t\.status='ACTIVE' AND a\.role='TEACHER' AND a\.status='ACTIVE'/);
  assert.match(resetApi, /hashPassword\(password\)/);
  assert.match(resetApi, /session_version=session_version\+1/);
  assert.match(resetApi, /DELETE FROM auth_sessions WHERE account_id=\?/);
  assert.match(resetApi, /UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP/);
  assert.match(resetApi, /TEACHER_PASSWORD_RESET/);
});

test("Active Teacher rows expose reset while Pending rows expose activation recovery", () => {
  assert.match(page, /t\.status === "PENDING"[\s\S]*Copy Activation Link/);
  assert.match(page, /t\.status === "ACTIVE"[\s\S]*Reset Password/);
  assert.match(page, /passwordResetUrl/);
  assert.match(resetPage, /PasswordInput name="password"/);
  assert.match(resetPage, /PasswordInput name="confirmation"/);
  assert.match(resetPage, /fetch\("\/api\/auth\/reset-teacher"/);
  assert.match(resetPage, /Back to Sign In/);
});
