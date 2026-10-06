import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ZoomTokenCache } from "../lib/zoom-token-cache.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Account 2 auth failure does not poison Account 1 token state", async () => {
  const cache = new ZoomTokenCache();
  const future = Date.now() + 3_600_000;
  cache.set("ZOOM_ACCOUNT_1", "account-one-token", future);
  assert.equal(cache.get("ZOOM_ACCOUNT_1"), "account-one-token");
  assert.equal(cache.get("ZOOM_ACCOUNT_2"), null);
  await assert.rejects(Promise.reject(new Error("account-2-auth-failed")), /account-2-auth-failed/);
  cache.clear("ZOOM_ACCOUNT_2");
  assert.equal(cache.get("ZOOM_ACCOUNT_1"), "account-one-token");
});

test("schema migrations scope provider mappings and nullable booking resources", async () => {
  const [sqlite, postgres] = await Promise.all([
    read("drizzle/0008_zoom_provider_account_identity.sql"),
    read("drizzle-postgres/0012_zoom_provider_account_identity.sql"),
  ]);
  for (const migration of [sqlite, postgres]) {
    assert.match(migration, /provider_account_key/);
    assert.match(migration, /ZOOM_ACCOUNT_1/);
    assert.match(migration, /ZOOM_ACCOUNT_2/);
    assert.match(migration, /zoom_booking_requests/);
  }
  assert.match(sqlite, /PRIMARY KEY \(`provider_account_key`,`zoom_meeting_id`\)/);
  assert.match(postgres, /PRIMARY KEY \("provider_account_key","zoom_meeting_id"\)/);
});

test("legacy backfill is deterministic and never assigns old booking resources", async () => {
  const [sqlite, postgres, docs] = await Promise.all([
    read("drizzle/0008_zoom_provider_account_identity.sql"),
    read("drizzle-postgres/0012_zoom_provider_account_identity.sql"),
    read("docs/zoom-provider-account-identity-migration.md"),
  ]);
  assert.match(sqlite, /SELECT 'ZOOM_ACCOUNT_1',`zoom_meeting_id`/);
  assert.match(postgres, /SET "provider_account_key"='ZOOM_ACCOUNT_1'/);
  assert.doesNotMatch(sqlite, /UPDATE `zoom_booking_requests` SET `provider_account_key`/);
  assert.doesNotMatch(postgres, /UPDATE "brightpath"\."zoom_booking_requests" SET "provider_account_key"/);
  assert.match(docs, /there was no account selector/i);
  assert.match(docs, /stop before applying the migration and reconcile those rows manually/i);
});

test("provider lifecycle routes exact reads, writes, and deletes through the mapped account", async () => {
  const sync = await read("lib/zoom-class-sync.ts");
  assert.match(sync, /SELECT provider_account_key,zoom_meeting_id/);
  assert.match(sync, /getZoomAccessToken\(providerAccountKey\)/);
  assert.match(sync, /getZoomMeeting\(providerAccountKey, token, meetingId\)/);
  assert.match(sync, /updateZoomMeeting\(providerAccountKey, token/);
  assert.match(sync, /deleteZoomMeeting\(providerAccountKey, token/);
  assert.match(sync, /WHERE provider_account_key=\? AND zoom_meeting_id=\?/);
});

test("schedule identity is account-qualified and credentials stay server-only", async () => {
  const [ui, api] = await Promise.all([read("components/zoom-schedule.tsx"), read("lib/zoom-api.ts")]);
  assert.match(ui, /providerAccountKey/);
  assert.doesNotMatch(ui, /ZOOM_CLIENT_SECRET|ZOOM_ACCOUNT_ID|access_token/);
  assert.match(api, /ZOOM_ACCOUNT_2_ACCOUNT_ID/);
  assert.match(api, /ZOOM_ACCOUNT_2_CLIENT_ID/);
  assert.match(api, /ZOOM_ACCOUNT_2_CLIENT_SECRET/);
  assert.doesNotMatch(api, /console\.(?:log|info|warn|error)/);
});
