import { homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { GoogleRequestError, optionalGoogleJson, safeGoogleJson } from "../lib/google-calendar-http.mjs";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [service, connect, callback, status, disconnect, auth, page, migration] = await Promise.all([
  read("../lib/google-calendar-oauth.ts"), read("../app/api/google-calendar/connect/route.ts"),
  read("../app/api/google-calendar/callback/route.ts"), read("../app/api/google-calendar/route.ts"),
  read("../app/api/google-calendar/disconnect/route.ts"), read("../lib/server-auth.ts"),
  homePageSource(), read("../drizzle-postgres/0004_google_calendar_oauth.sql"),
]);

test("Teacher starts an offline Google OAuth flow with narrow scopes and state", () => {
  assert.match(connect, /createOauthState\(request\)/);
  assert.match(connect, /access_type", "offline"/);
  assert.match(connect, /prompt", "consent"/);
  assert.match(service, /calendar\.events/);
  assert.doesNotMatch(service, /gmail|drive|contacts/i);
});

test("authentication and real Teacher authorization prevent forged effective identities", () => {
  assert.match(service, /requireUser\(request\)/);
  assert.match(service, /user\.actorRole !== "TEACHER"/);
  assert.match(service, /user\.viewingAsTeacher/);
  assert.match(auth, /actorRole/);
  assert.match(page, /not available in Enter Teacher View/);
});

test("OAuth state is hashed, session-bound, expiring, and single use", () => {
  assert.match(service, /await sha256\(state\)/);
  assert.match(service, /session_token_hash/);
  assert.match(service, /10 \* 60_000/);
  assert.match(service, /used_at IS NULL AND expires_at>\?/);
  assert.match(service, /sessionHash, new Date\(\)\.toISOString\(\)/);
  assert.match(service, /consumed\.meta\.changes !== 1/);
  assert.match(service, /throw new Error\("invalid_state"\)/);
});

test("optional Google display metadata cannot fail an otherwise valid connection", () => {
  assert.match(callback, /optionalGoogleJson\("https:\/\/openidconnect\.googleapis\.com\/v1\/userinfo"/);
  assert.match(callback, /optionalGoogleJson\("https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\/primary"/);
  assert.match(service, /export \{[^}]*optionalGoogleJson, safeGoogleJson \}/);
});

test("Google requests are mocked and failures expose no response or token details", async (context) => {
  const calls = [];
  context.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ access_token: "server-only-token" }), {
      status: url.endsWith("/success") ? 200 : 401,
      headers: { "content-type": "application/json" },
    });
  });

  assert.deepEqual(await safeGoogleJson("https://google.test/success", { method: "POST" }), { access_token: "server-only-token" });
  await assert.rejects(() => safeGoogleJson("https://google.test/failure", {}), { message: "google_request_failed" });
  assert.equal(await optionalGoogleJson("https://google.test/failure", {}), null);
  assert.equal(calls.length, 3);
});

test("Google errors retain only safe HTTP diagnostics", async (context) => {
  context.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    error: { message: "provider detail must not escape", errors: [{ reason: "insufficientPermissions" }] },
  }), { status: 403, headers: { "content-type": "application/json" } }));
  await assert.rejects(() => safeGoogleJson("https://google.test/failure", {}), (error) => {
    assert.ok(error instanceof GoogleRequestError);
    assert.equal(error.status, 403);
    assert.equal(error.reason, "insufficientPermissions");
    assert.equal(error.message, "google_request_failed");
    assert.doesNotMatch(error.message, /provider detail/);
    return true;
  });
});

test("valid callback stores one connection and preserves a prior refresh token", () => {
  assert.match(callback, /consumeOauthState/);
  assert.match(callback, /ON CONFLICT\(teacher_id\) DO UPDATE/);
  assert.match(callback, /COALESCE\(excluded\.refresh_token, teacher_calendar_connections\.refresh_token\)/);
  assert.match(migration, /teacher_id" text NOT NULL UNIQUE/);
});

test("successful reconnect retries every eligible future lesson through the shared reconciler", () => {
  assert.match(callback, /li\.status='ACTIVE'/);
  assert.match(callback, /li\.type IN \('REGULAR','EXTRA','REPLACEMENT'\)/);
  assert.match(callback, /li\.type!='REGULAR' OR c\.calendar_sync_enabled=1/);
  assert.match(callback, /waitUntil\(Promise\.all/);
  assert.match(callback, /syncLessonToGoogle\(String\(row\.id\), \{ operation: "google_reconnect" \}\)/);
});

test("tokens are not returned by status API or rendered in UI", () => {
  assert.doesNotMatch(status, /access_token|refreshToken:/);
  assert.doesNotMatch(page, /accessToken|refreshToken|access_token|refresh_token/);
  assert.match(status, /needsReconnect: expiredWithoutRefresh/);
});

test("Teacher can disconnect only the connection selected by authenticated teacher id", () => {
  assert.match(disconnect, /requireCalendarTeacher\(request\)/);
  assert.match(disconnect, /DELETE FROM teacher_calendar_connections WHERE teacher_id=\?/);
  assert.doesNotMatch(disconnect, /searchParams.*teacher|request\.json/);
  assert.match(disconnect, /oauth2\.googleapis\.com\/revoke/);
});

test("missing configuration fails safely without exposing secrets", () => {
  assert.match(service, /Google Calendar is not configured/);
  assert.match(connect, /status: 503/);
  assert.doesNotMatch(connect, /GOOGLE_CLIENT_SECRET/);
});

test("connected and disconnected settings UI states render", () => {
  assert.match(page, /Google Calendar/);
  assert.match(page, /Not connected/);
  assert.match(page, /Google Account/);
  assert.match(page, /Disconnect/);
});
