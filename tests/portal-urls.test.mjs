// Phase 3B-2 portal URL model (lib/portal-urls.ts): legacy fallback when unset, strict
// HTTPS-origin validation when set, and the wiring of every portal-aware link site.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PORTAL_URL_HELPERS } from "./support/route-runtime.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const { configuredPortalBaseUrl, portalBaseUrl, portalForAccountRole, emailPortalBaseUrls, emailLinkBase, PORTAL_URL_VARIABLES } = PORTAL_URL_HELPERS;

test("unset or blank variables keep the legacy base exactly", () => {
  for (const runtime of [{}, null, undefined, { TEACHER_PORTAL_BASE_URL: "" }, { TEACHER_PORTAL_BASE_URL: "   " }, { TEACHER_PORTAL_BASE_URL: 42 }]) {
    assert.equal(configuredPortalBaseUrl("TEACHER", runtime), null);
    assert.equal(portalBaseUrl("TEACHER", runtime, "https://legacy.example.invalid").origin, "https://legacy.example.invalid");
  }
  const legacy = new URL("https://app.example.invalid");
  assert.equal(emailLinkBase({ baseUrl: legacy }, "TEACHER"), legacy, "no portalBaseUrls: legacy configuration object");
  assert.equal(emailLinkBase({ baseUrl: legacy, portalBaseUrls: { TEACHER: null, ADMIN: null } }, "ADMIN"), legacy);
  assert.deepEqual(emailPortalBaseUrls({}), { TEACHER: null, ADMIN: null });
});

test("configured variables select their own portal base", () => {
  const runtime = { TEACHER_PORTAL_BASE_URL: " https://teacher.example.invalid ", ADMIN_PORTAL_BASE_URL: "https://admin.example.invalid/", PUBLIC_QR_BASE_URL: "https://qr.example.invalid" };
  assert.equal(portalBaseUrl("TEACHER", runtime, "https://legacy.example.invalid").origin, "https://teacher.example.invalid");
  assert.equal(portalBaseUrl("ADMIN", runtime, "https://legacy.example.invalid").origin, "https://admin.example.invalid");
  assert.equal(portalBaseUrl("PUBLIC_QR", runtime, "https://legacy.example.invalid").origin, "https://qr.example.invalid");
  const bases = emailPortalBaseUrls(runtime);
  const configuration = { baseUrl: new URL("https://legacy.example.invalid"), portalBaseUrls: bases };
  assert.equal(emailLinkBase(configuration, "TEACHER").origin, "https://teacher.example.invalid");
  assert.equal(emailLinkBase(configuration, "ADMIN").origin, "https://admin.example.invalid");
  assert.equal(emailLinkBase({ ...configuration, portalBaseUrls: { TEACHER: bases.TEACHER, ADMIN: null } }, "ADMIN").origin, "https://legacy.example.invalid", "each portal falls back independently");
});

test("a configured value must be a bare HTTPS origin; anything else fails closed", () => {
  for (const bad of ["http://teacher.example.invalid", "https://teacher.example.invalid/portal", "https://teacher.example.invalid?x=1", "https://teacher.example.invalid/#x", "https://user:pass@teacher.example.invalid", "not a url", "javascript:alert(1)"])
    assert.throws(() => configuredPortalBaseUrl("TEACHER", { TEACHER_PORTAL_BASE_URL: bad }), /TEACHER_PORTAL_BASE_URL must be an HTTPS origin\./, bad);
  assert.deepEqual({ ...PORTAL_URL_VARIABLES }, { TEACHER: "TEACHER_PORTAL_BASE_URL", ADMIN: "ADMIN_PORTAL_BASE_URL", PUBLIC_QR: "PUBLIC_QR_BASE_URL" });
});

test("account role selects the email portal: Main Admin -> Admin, everyone else -> Teacher", () => {
  assert.equal(portalForAccountRole("MAIN_ADMIN"), "ADMIN");
  for (const role of ["TEACHER", undefined, null, "", "main_admin"]) assert.equal(portalForAccountRole(role), "TEACHER");
});

test("every portal-aware link site uses the model with its previous value as the fallback", () => {
  const app = read("app/api/app/route.ts");
  assert.match(app, /emailLinkBase\(configuration, "TEACHER"\)/, "copy_activation_link -> Teacher portal");
  assert.match(app, /portalBaseUrl\("TEACHER", env as unknown as Record<string, unknown>, url\.origin\)\.origin\}\/reset-teacher\?token=/);
  assert.match(app, /qrUrl: `\$\{portalBaseUrl\("PUBLIC_QR", env as unknown as Record<string, unknown>, url\.origin\)\.origin\}\/qr\?token=/);
  assert.match(read("app/api/qr-download/route.ts"), /portalBaseUrl\('PUBLIC_QR',env as unknown as Record<string,unknown>,new URL\(request\.url\)\.origin\)\.origin\}\/qr\?token=/);
  assert.match(read("app/api/auth/forgot-password/route.ts"), /emailLinkBase\(configuration, portalForAccountRole\(account\.role\)\)/);
  assert.match(read("lib/account-recovery.ts"), /emailLinkBase\(configuration, portalForAccountRole\(account\.role\)\)/);
  assert.match(read("lib/teacher-access-email.ts"), /const teacherBase = emailLinkBase\(configuration, "TEACHER"\)/);
  assert.match(read("lib/zoom-booking-email.ts"), /emailLinkBase\(configuration, "ADMIN"\)/);
  const notifications = read("lib/email-notifications.ts");
  assert.match(notifications, /portalBaseUrls: emailPortalBaseUrls\(runtime\)/);
  assert.match(read("lib/password-reset-email.ts"), /portalBaseUrls: emailPortalBaseUrls\(runtime as unknown as Record<string, unknown>\)/);
  // The Google OAuth callback is NOT portal-derived: it stays GOOGLE_CALENDAR_REDIRECT_URI until re-registration is approved.
  assert.doesNotMatch(read("lib/google-calendar-oauth.ts"), /portalBaseUrl|TEACHER_PORTAL_BASE_URL/);
});
