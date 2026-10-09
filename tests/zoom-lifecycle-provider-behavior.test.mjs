import assert from "node:assert/strict";
import test from "node:test";

import { isZoomResourceAbsent, removeExactZoomOccurrence, removeOwnedZoomMappings, selectOccurrenceMapping } from "../lib/zoom-class-lifecycle.mjs";

const zoomOccurrence = (occurrenceId, startTime = "2026-10-07T19:00:00Z") => ({ occurrence_id: occurrenceId, start_time: startTime });
const absent = Object.assign(new Error("not found"), { status: 404, zoomCode: 3001 });

test("archive deletes only linked owned meetings and retains mappings after provider failures", async () => {
  const mappings = [
    { disposition: "LINKED", provider_account_key: "ZOOM_ACCOUNT_1", zoom_meeting_id: "101", class_slot_id: "slot-a" },
    { disposition: "LINKED", provider_account_key: "ZOOM_ACCOUNT_2", zoom_meeting_id: "202", class_slot_id: "slot-b" },
    { disposition: "IGNORED", provider_account_key: "ZOOM_ACCOUNT_1", zoom_meeting_id: "303", class_slot_id: null },
  ];
  const removed = new Set();
  const missing = new Set();
  let failSecond = true;
  const first = await removeOwnedZoomMappings({
    mappings,
    operation: "archive",
    deleteMeeting: async (row) => {
      if (row.zoom_meeting_id === "202" && failSecond) throw new Error("provider unavailable");
      if (removed.has(row.zoom_meeting_id)) throw absent;
      removed.add(row.zoom_meeting_id);
    },
    markMissing: async (row) => missing.add(row.zoom_meeting_id),
    deleteMapping: async () => assert.fail("archive must retain its identity mapping"),
    isAbsent: isZoomResourceAbsent,
  });
  assert.equal(first.status, "FAILED");
  assert.equal(first.removed, 1);
  assert.deepEqual(first.failures, [{ providerAccountKey: "ZOOM_ACCOUNT_2", classSlotId: "slot-b", zoomMeetingId: "202", errorName: "Error" }]);
  assert.deepEqual([...missing], ["101"]);
  assert.equal(removed.has("303"), false);

  failSecond = false;
  const retry = await removeOwnedZoomMappings({
    mappings: [mappings[0], mappings[1]],
    operation: "archive",
    deleteMeeting: async (row) => {
      if (removed.has(row.zoom_meeting_id)) throw absent;
      removed.add(row.zoom_meeting_id);
    },
    markMissing: async (row) => missing.add(row.zoom_meeting_id),
    deleteMapping: async () => assert.fail("archive must retain its identity mapping"),
    isAbsent: isZoomResourceAbsent,
  });
  assert.equal(retry.status, "REMOVED");
  assert.equal(retry.failed, 0);
  assert.deepEqual([...missing].sort(), ["101", "202"]);
});

test("permanent provider failures are not converted into successful cleanup", async () => {
  const result = await removeOwnedZoomMappings({
    mappings: [{ disposition: "LINKED", provider_account_key: "ZOOM_ACCOUNT_1", zoom_meeting_id: "101" }],
    operation: "archive",
    deleteMeeting: async () => { throw Object.assign(new Error("denied"), { status: 403 }); },
    markMissing: async () => assert.fail("failed provider cleanup must retain mapping state"),
    deleteMapping: async () => assert.fail("failed provider cleanup must retain mapping state"),
    isAbsent: isZoomResourceAbsent,
  });
  assert.equal(result.status, "FAILED");
  assert.equal(result.failed, 1);
});

test("slot-specific cancellation never falls back to another account's series", () => {
  const sibling = { provider_account_key: "ZOOM_ACCOUNT_2", zoom_meeting_id: "202", class_slot_id: "friday" };
  const legacy = { provider_account_key: "ZOOM_ACCOUNT_1", zoom_meeting_id: "101", class_slot_id: null };
  assert.equal(selectOccurrenceMapping("thursday", null, sibling), null);
  assert.equal(selectOccurrenceMapping("friday", sibling, null), sibling);
  assert.equal(selectOccurrenceMapping(undefined, null, sibling), null);
  assert.equal(selectOccurrenceMapping(undefined, null, legacy), legacy);
});

test("exact occurrence uses Malaysia wall time, keeps siblings, and safely retries after ambiguous 404", async () => {
  let occurrences = [zoomOccurrence("thu", "2026-10-07T19:00:00Z"), zoomOccurrence("fri", "2026-10-08T19:00:00Z")];
  const deletedIds = [];
  const getMeeting = async () => ({ occurrences: [...occurrences] });
  const deleteOccurrence = async (occurrenceId) => {
    deletedIds.push(occurrenceId);
    if (deletedIds.length === 1) {
      occurrences = occurrences.filter((item) => item.occurrence_id !== occurrenceId);
      throw absent;
    }
  };
  const result = await removeExactZoomOccurrence({ lessonDate: "2026-10-08", startTime: "03:00:00", getMeeting, deleteOccurrence, isAbsent: isZoomResourceAbsent });
  assert.equal(result, "ALREADY_ABSENT");
  assert.deepEqual(deletedIds, ["thu"]);
  assert.deepEqual(occurrences.map((item) => item.occurrence_id), ["fri"]);
});

test("occurrence delete failure stays failed when the target remains in the recurring series", async () => {
  const target = zoomOccurrence("thu");
  const result = await removeExactZoomOccurrence({
    lessonDate: "2026-10-08",
    startTime: "03:00",
    getMeeting: async () => ({ occurrences: [target] }),
    deleteOccurrence: async () => { throw absent; },
    isAbsent: isZoomResourceAbsent,
  });
  assert.equal(result, "FAILED");
});
