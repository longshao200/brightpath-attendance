import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  clearMatchingZoomRescheduleDraft,
  isValidZoomRescheduleSource,
  normalizeZoomRescheduleDraft,
  persistThenCancelZoomReschedule,
  ZoomRescheduleCancelError,
  ZoomRescheduleDraftStorageError,
  zoomRescheduleSubmissionFields,
  zoomRescheduleStorageKey,
} from "../lib/zoom-reschedule-draft.mjs";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

const draft = {
  draftId: "retry-stable-id",
  sourceOccurrenceId: "occurrence-1",
  sourceBookingId: "booking-1",
  classId: "class-1",
  type: "REPLACEMENT",
  originalLessonId: "regular-original-1",
  teacherId: "teacher-1",
  lessonDate: "2026-10-08",
  startTime: "03:00",
  endTime: "04:00",
  providerAccountKey: "ZOOM_ACCOUNT_1",
  cancellationStatus: "CANCELLING",
};

const source = {
  id: "booking-1",
  approved_lesson_id: "occurrence-1",
  class_id: "class-1",
  occurrence_class_id: "class-1",
  lesson_type: "REPLACEMENT",
  occurrence_type: "REPLACEMENT",
  status: "CANCELLED",
  lesson_status: "CANCELLED",
  provider_account_key: "ZOOM_ACCOUNT_1",
  provider_meeting_id: "9001",
  replaces_lesson_id: "regular-original-1",
};

test("draft storage failure prevents cancellation from being invoked", async () => {
  let cancelCalls = 0;
  const storage = {
    setItem() { throw new Error("storage unavailable"); },
  };
  await assert.rejects(
    persistThenCancelZoomReschedule({
      storage,
      userId: "teacher-1",
      draft,
      cancel: async () => { cancelCalls += 1; },
      navigate: async () => assert.fail("navigation must not run"),
    }),
    ZoomRescheduleDraftStorageError,
  );
  assert.equal(cancelCalls, 0);

  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  const handler = page.slice(page.indexOf("const result = await persistThenCancelZoomReschedule"), page.indexOf("if (!result.navigationSucceeded", page.indexOf("const result = await persistThenCancelZoomReschedule")));
  assert.ok(handler.indexOf("persistThenCancelZoomReschedule") < handler.indexOf("cancel: () => post("));
  assert.doesNotMatch(page, /booking remains unchanged/);
});

test("cancellation success remains recoverable when navigation fails", async () => {
  const storage = memoryStorage();
  let cancelCalls = 0;
  const result = await persistThenCancelZoomReschedule({
    storage,
    userId: "teacher-1",
    draft,
    cancel: async () => { cancelCalls += 1; },
    navigate: async () => { throw new Error("navigation failed"); },
  });
  const stored = JSON.parse(storage.getItem(zoomRescheduleStorageKey("teacher-1")));
  assert.equal(cancelCalls, 1);
  assert.equal(result.navigationSucceeded, false);
  assert.equal(result.draft.cancellationStatus, "CANCELLED");
  assert.equal(stored.cancellationStatus, "CANCELLED");
  assert.equal(stored.sourceOccurrenceId, draft.sourceOccurrenceId);
});

test("cancel failure keeps the pre-saved draft pending for verification and retry", async () => {
  const storage = memoryStorage();
  let navigated = false;
  await assert.rejects(
    persistThenCancelZoomReschedule({
      storage,
      userId: "teacher-1",
      draft,
      cancel: async () => { throw new Error("request result uncertain"); },
      navigate: async () => { navigated = true; },
    }),
    ZoomRescheduleCancelError,
  );
  const stored = JSON.parse(storage.getItem(zoomRescheduleStorageKey("teacher-1")));
  assert.equal(stored.cancellationStatus, "CANCELLING");
  assert.equal(navigated, false);
});

test("legacy cancelled draft records normalize to explicit cancellation state", () => {
  const legacyDraft = Object.fromEntries(Object.entries(draft).filter(([key]) => key !== "cancellationStatus"));
  assert.equal(normalizeZoomRescheduleDraft({ ...legacyDraft, cancelled: true }).cancellationStatus, "CANCELLED");
  assert.equal(normalizeZoomRescheduleDraft({ ...legacyDraft, cancelled: false }), null);
});

test("ordinary booking has no reschedule source IDs; reschedule uses its own source", async () => {
  assert.deepEqual(zoomRescheduleSubmissionFields(null), {});
  assert.deepEqual(zoomRescheduleSubmissionFields({ ...draft, cancellationStatus: "CANCELLED" }), {
    rescheduledFromBookingId: "booking-1",
    rescheduledFromOccurrenceId: "occurrence-1",
  });
  const component = await readFile(new URL("../components/zoom-schedule.tsx", import.meta.url), "utf8");
  const openSlot = component.slice(component.indexOf("function openSlot"), component.indexOf("function inspect"));
  const submit = component.slice(component.indexOf("async function submit"), component.indexOf("async function review"));
  assert.match(openSlot, /setActiveRescheduleDraft\(null\)/);
  assert.match(openSlot, /originalLessonId: cameFromRescheduleDraft \? ""/);
  assert.match(submit, /zoomRescheduleSubmissionFields\(submittedReschedule\)/);
  assert.doesNotMatch(submit, /zoomRescheduleSubmissionFields\(rescheduleDraft\)/);
  assert.match(component, /openRescheduleDraft\(rescheduleDraft\)/);
});

test("server validates the exact cancelled Replacement original relationship", async () => {
  const input = { source, classId: "class-1", type: "REPLACEMENT", bookingId: "booking-1", occurrenceId: "occurrence-1" };
  assert.equal(isValidZoomRescheduleSource({ ...input, originalLessonId: "regular-original-1" }), true);
  assert.equal(isValidZoomRescheduleSource({ ...input, originalLessonId: "forged-original" }), false);
  assert.equal(isValidZoomRescheduleSource({ ...input, classId: "other-class", originalLessonId: "regular-original-1" }), false);
  assert.equal(isValidZoomRescheduleSource({ ...input, source: { ...source, occurrence_class_id: "other-class" }, originalLessonId: "regular-original-1" }), false);
  assert.equal(isValidZoomRescheduleSource({ ...input, source: { ...source, status: "BOOKED" }, originalLessonId: "regular-original-1" }), false);

  const route = await readFile(new URL("../app/api/zoom-schedule/route.ts", import.meta.url), "utf8");
  assert.match(route, /li\.class_id AS occurrence_class_id,li\.status AS lesson_status,li\.type AS occurrence_type,li\.replaces_lesson_id/);
  assert.match(route, /isValidZoomRescheduleSource\(\{ source, classId, type, bookingId: rescheduledFromBookingId, occurrenceId: rescheduledFromOccurrenceId, originalLessonId \}\)/);
});

test("successful cleanup removes only the matching user's matching draft", () => {
  const storage = memoryStorage();
  const key = zoomRescheduleStorageKey("teacher-1");
  storage.setItem(key, JSON.stringify(draft));
  assert.equal(clearMatchingZoomRescheduleDraft(storage, "teacher-1", "other-draft"), false);
  assert.ok(storage.getItem(key));
  assert.equal(clearMatchingZoomRescheduleDraft(storage, "teacher-1", draft.draftId), true);
  assert.equal(storage.getItem(key), null);
});