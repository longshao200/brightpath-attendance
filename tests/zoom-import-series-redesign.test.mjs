import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { groupZoomImportCandidates, normalizeZoomMeeting, zoomImportMutationId } from "../lib/zoom-import.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const normalized = (id, topic, occurrence) => ({ meetingId: String(id), topic, occurrences: [{ startTime: occurrence, duration: 60 }] });

test("exact recurring parent identity collapses occurrences into one candidate", () => {
  const rows = groupZoomImportCandidates([
    normalized(2152, "Math", "2026-10-03T11:00:00Z"),
    normalized(2152, "Math", "2026-10-10T11:00:00Z"),
    normalized(2152, "Math", "2026-10-17T11:00:00Z"),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].meetingId, "2152");
  assert.equal(rows[0].occurrences.length, 3);
});

test("different IDs and same-title one-offs remain separate", () => {
  const rows = groupZoomImportCandidates([normalized(1, "Same title", "2026-10-03T11:00:00Z"), normalized(2, "Same title", "2026-10-10T11:00:00Z")]);
  assert.deepEqual(rows.map((row) => row.meetingId), ["1", "2"]);
});

test("occurrence-specific identity resolves to exact parent meeting", () => {
  const row = normalizeZoomMeeting({ id: "occurrence-1", parent_meeting_id: 2152, topic: "Math", type: 8, timezone: "Asia/Kuala_Lumpur", start_time: "2026-10-03T19:00:00", duration: 120, recurrence: { type: 2, repeat_interval: 1, weekly_days: "7" } });
  assert.equal(row.meetingId, "2152");
  assert.equal(row.occurrenceMeetingId, "occurrence-1");
});

test("stable meeting-derived mutation identity makes import retries idempotent", () => {
  const first = zoomImportMutationId("2152");
  assert.equal(first, zoomImportMutationId("2152"));
  assert.notEqual(first, zoomImportMutationId("2153"));
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("bulk workspace assigns one Teacher but never infers Teacher from host", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /Assign selected to Teacher/);
  assert.match(ui, /bulkTeacherId/);
  assert.match(ui, /for \(const meeting of candidates\)/);
  assert.match(ui, /teacherIds: assignedTeacherId/);
  assert.doesNotMatch(ui, /teacherId: meeting\.hostId|teacherId: selected\.hostId/);
});

test("import bypasses provider creation, materializes Class lessons, and maps exact identity", async () => {
  const [ui, appRoute, importRoute] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/app/route.ts"), read("app/api/zoom-import/route.ts")]);
  assert.match(ui, /skipZoomProviderSetup: true/);
  assert.doesNotMatch(ui, /createZoomMeeting/);
  assert.match(appRoute, /materializeFutureRegularLessons\(db, classId, malaysia\.date, 8\)/);
  assert.match(importRoute, /INSERT INTO zoom_class_mappings \(provider_account_key,zoom_meeting_id,class_id/);
  assert.match(importRoute, /Already imported/);
  assert.match(importRoute, /This BrightPath Class already has a Zoom meeting/);
});

test("legacy provider creation validates a host while V2 uses schedule-level static accounts", async () => {
  const [sync, page, hosts] = await Promise.all([read("lib/zoom-class-sync.ts"), read("app/page.tsx"), read("app/api/zoom-hosts/route.ts")]);
  assert.doesNotMatch(sync, /\?\? users\[0\]/);
  assert.match(sync, /if \(!requiredHostId\) throw new Error\("zoom_host_required"\)/);
  assert.match(sync, /users\.find\(\(user\) => user\.id === requiredHostId\)/);
  assert.doesNotMatch(page, /name="zoomHostId" required/);
  assert.match(page, /ZOOM_PROVIDER_ACCOUNTS\.map/);
  assert.match(hosts, /Only the Main Admin can select a Zoom host/);
});
