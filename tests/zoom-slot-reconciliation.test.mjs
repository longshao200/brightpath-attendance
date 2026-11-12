import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { shouldReconcileZoomSlot } from "../lib/zoom-slot-reconciliation.mjs";

const healthy = { provider_account_key: "ZOOM_ACCOUNT_1", reconciliation_state: "MATCHED" };

test("unchanged healthy Zoom slots require zero provider reconciliation calls", () => {
  assert.equal(shouldReconcileZoomSlot({ changedSlotIds: [], classSlotId: "slot-a", current: healthy, providerAccountKey: "ZOOM_ACCOUNT_1", providerMappingStatus: "ACTIVE" }), false);
});

test("reconciliation invokes no API for unchanged slots and verifies changed schedules", async () => {
  const providerCalls = [];
  async function reconcile(input) {
    if (!shouldReconcileZoomSlot(input)) return;
    providerCalls.push("PATCH");
    providerCalls.push("GET verify");
  }

  await reconcile({ changedSlotIds: [], classSlotId: "slot-a", current: healthy, providerAccountKey: "ZOOM_ACCOUNT_1", providerMappingStatus: "ACTIVE" });
  assert.deepEqual(providerCalls, []);
  await reconcile({ changedSlotIds: ["slot-a"], classSlotId: "slot-a", current: healthy, providerAccountKey: "ZOOM_ACCOUNT_1", providerMappingStatus: "ACTIVE" });
  assert.deepEqual(providerCalls, ["PATCH", "GET verify"]);
});

test("changed, missing, unhealthy, or remapped slots still reconcile", () => {
  const base = { changedSlotIds: ["slot-a"], classSlotId: "slot-a", current: healthy, providerAccountKey: "ZOOM_ACCOUNT_1", providerMappingStatus: "ACTIVE" };
  assert.equal(shouldReconcileZoomSlot(base), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: [], current: null }), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: [], current: { ...healthy, reconciliation_state: "SCHEDULE_MISMATCH" } }), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: [], providerMappingStatus: "DISABLED" }), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: [], providerAccountKey: "ZOOM_ACCOUNT_2" }), true);
  assert.equal(shouldReconcileZoomSlot({ ...base, changedSlotIds: undefined }), true);
});

test("Class mutation calls and timings distinguish database, Zoom, Calendar, response, and authoritative refresh", async () => {
  const [route, client] = await Promise.all([
    readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8"),
  ]);
  const edit = route.slice(route.indexOf('case "edit_class"'), route.indexOf('case "sync_saved_class_zoom"'));
  const projection = route.slice(route.indexOf('case "sync_saved_class_zoom"'), route.indexOf('case "retry_zoom_class_setup"'));
  assert.match(edit, /changedZoomSlotIds/);
  assert.doesNotMatch(edit, /await reconcileZoomClassSlots/);
  assert.match(projection, /reconcileZoomClassSlots\(classId, user\.id, changedZoomSlotIds\)/);
  for (const stage of ["db_ms", "materialization_ms", "response_lookup_ms", "provider_ms", "provider_requests"]) assert.ok(edit.includes(stage));
  assert.match(route, /brightpath_deferred_calendar_sync.*elapsed_ms/);
  assert.match(client, /authoritative_refresh_ms/);
  assert.match(client, /Refreshing saved Class and timetable data/);
});