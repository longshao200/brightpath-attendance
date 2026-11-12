import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { formatMalaysiaDateTime, formatMalaysiaTime } from "../lib/malaysia-date-time.ts";

const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const qrPage = await readFile(new URL("../app/qr/page.tsx", import.meta.url), "utf8");
const appApi = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");

test("Live Attendance waits for and then derives counts from each authoritative roster", () => {
  assert.match(page, /const qrCheckedInCount = roster\.filter/);
  assert.match(page, /row\.method === "QR"/);
  assert.match(page, /rosterLoading \? "Loading current roster…"/);
  assert.match(page, /`Present \$\{presentCount\}\/\$\{roster\.length\}`/);
  assert.match(page, /setRosterLoading\(false\)/);
  assert.doesNotMatch(page, /\{Number\(session\.present_count \?\? 0\)\} \/ \{Number\(session\.roster_count \?\? 0\)\} checked in/);
});

test("legacy SQLite timestamps and ISO QR timestamps display in Malaysia time", () => {
  assert.equal(formatMalaysiaDateTime("2026-09-08 04:57:03"), "08/09/2026, 12:57:03");
  assert.equal(formatMalaysiaTime("2026-09-08T06:05:45.000Z"), "14:05");
  assert.match(page, /formatMalaysiaDateTime\(row\.check_in_time\)/);
  assert.match(qrPage, /formatMalaysiaTime\(success\.checkInTime\)/);
});

test("new manual check-ins use the same timezone-aware UTC format as QR check-ins", () => {
  assert.match(appApi, /strftime\('%Y-%m-%dT%H:%M:%fZ','now'\)/);
  assert.doesNotMatch(
    appApi.match(/case "set_attendance"[\s\S]*?case "close_session"/)?.[0] ?? "",
    /THEN CURRENT_TIMESTAMP ELSE NULL/,
  );
});
