import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const route = await readFile(new URL("../app/api/auth/recover-admin/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/recover-admin/page.tsx", import.meta.url), "utf8");

test("Main Admin recovery is scoped, one-time, and revokes old sessions", () => {
  assert.match(route, /MAIN_ADMIN_RECOVERY_TOKEN/);
  assert.match(route, /username_normalized=\? AND role='MAIN_ADMIN' AND status='ACTIVE'/);
  assert.match(route, /MAIN_ADMIN_PASSWORD_RESET/);
  assert.match(route, /session_version=session_version\+1/);
  assert.match(route, /DELETE FROM auth_sessions WHERE account_id=\?/);
});

test("recovery page collects and confirms the new password without the old password", () => {
  assert.match(page, /Account: <strong>HO SHAOLONG<\/strong>/);
  assert.match(page, /PasswordInput name="password"/);
  assert.match(page, /PasswordInput name="confirmation"/);
  assert.match(page, /The passwords do not match\./);
  assert.doesNotMatch(page, /Old Password/);
});

test("password fields use a shared accessible visibility toggle", async () => {
  const component = await readFile(new URL("../components/password-input.tsx", import.meta.url), "utf8");
  const login = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
  const activation = await readFile(new URL("../app/activate/page.tsx", import.meta.url), "utf8");

  assert.match(component, /visible \? "text" : "password"/);
  assert.match(component, /type="button"/);
  assert.match(component, /aria-label=\{label\}/);
  assert.match(component, /Show password/);
  assert.match(component, /Hide password/);
  assert.match(login, /PasswordInput name="password"/);
  assert.match(activation, /PasswordInput name="password"/);
});
