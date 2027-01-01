import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { normalizePlatform, platformLabel } from "../lib/platform.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [api, sync, login, page, migration, settings] = await Promise.all([
  appRouteSource(), read("lib/google-calendar-sync.ts"), read("app/api/auth/login/route.ts"),
  homePageSource(), read("drizzle-postgres/0006_teacher_scheduling_preferences.sql"), read("app/api/google-calendar/route.ts"),
]);

test("structured platforms validate, persist normalized labels, and preserve Other", () => {
  assert.deepEqual(normalizePlatform("ZOOM", "ignored"), { platformType: "ZOOM", platformOtherName: null });
  assert.deepEqual(normalizePlatform("OTHER", "Webex"), { platformType: "OTHER", platformOtherName: "Webex" });
  assert.equal(platformLabel({ platform_type: "GOOGLE_MEET" }), "Google Meet");
  assert.equal(platformLabel({ platform_type: "MICROSOFT_TEAMS" }), "Microsoft Teams");
  assert.equal(platformLabel({ platform_type: "OTHER", platform_other_name: "Discord" }), "Discord");
  assert.throws(() => normalizePlatform("OTHER", ""), /required/);
  assert.match(migration, /ELSE NULLIF\(trim\("location"\), ''\) END/);
});

test("class and Extra writes persist sync intent and defer Google I/O", () => {
  assert.match(api, /calendar_sync_enabled/);
  assert.match(api, /if \(calendarSyncEnabled\) deferClassCalendarSync/);
  assert.match(api, /if \(calendarSyncEnabled\) waitUntil\(syncLessonToGoogle/);
  const extraBranch = api.slice(api.indexOf("if (type === \"EXTRA\")"), api.indexOf("const weekday", api.indexOf("if (type === \"EXTRA\")")));
  assert.doesNotMatch(extraBranch, /await syncLessonToGoogle/);
  assert.match(sync, /class_calendar_sync_enabled/);
  assert.match(sync, /return \{ status: "SKIPPED" \}/);
});

test("calendar default is persistent and exposed without credentials", () => {
  assert.match(settings, /calendar_sync_default_enabled/);
  assert.match(settings, /export async function PATCH/);
  assert.doesNotMatch(settings, /accessToken|refreshToken/);
  assert.match(page, /Automatically sync new lessons/);
});

test("only successful real Teacher login updates last login", () => {
  assert.match(login, /last_login_at=CURRENT_TIMESTAMP/);
  assert.doesNotMatch(api, /last_login_at=CURRENT_TIMESTAMP/);
  assert.match(page, /Asia\/Kuala_Lumpur/);
  // Last Login is still recorded but no longer displayed in Teacher Management; Last Access (MYT) is the only access-time column.
  assert.doesNotMatch(page, /Last Login|formatLastLogin/);
  assert.match(page, /<TableHead>Last Access \(MYT\)<\/TableHead>/);
});

test("attendance distinguishes QR count from total Present", () => {
  assert.match(page, /QR checked in/);
  assert.match(page, /of .*present/);
});
