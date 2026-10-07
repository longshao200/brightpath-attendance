export function zoomRescheduleStorageKey(userId) {
  return `brightpath:zoom-reschedule:${userId}`;
}

export function normalizeZoomRescheduleDraft(draft) {
  if (draft?.cancellationStatus === "CANCELLING" || draft?.cancellationStatus === "CANCELLED") return draft;
  return draft?.cancelled === true ? { ...draft, cancellationStatus: "CANCELLED" } : null;
}

export class ZoomRescheduleDraftStorageError extends Error {
  constructor() {
    super("zoom_reschedule_draft_storage_failed");
    this.name = "ZoomRescheduleDraftStorageError";
  }
}

export class ZoomRescheduleCancelError extends Error {
  constructor(cause) {
    super("zoom_reschedule_cancel_unconfirmed", { cause });
    this.name = "ZoomRescheduleCancelError";
  }
}

export async function persistThenCancelZoomReschedule({ storage, userId, draft, cancel, navigate }) {
  const key = zoomRescheduleStorageKey(userId);
  const pending = { ...draft, cancellationStatus: "CANCELLING" };

  try {
    storage.setItem(key, JSON.stringify(pending));
  } catch {
    throw new ZoomRescheduleDraftStorageError();
  }
  try {
    await cancel();
  } catch (error) {
    throw new ZoomRescheduleCancelError(error);
  }

  const cancelled = { ...pending, cancellationStatus: "CANCELLED" };
  let statusPersisted = true;
  try {
    storage.setItem(key, JSON.stringify(cancelled));
  } catch {
    statusPersisted = false;
  }

  let navigationSucceeded = true;
  try {
    await navigate(cancelled);
  } catch {
    navigationSucceeded = false;
  }
  return { draft: cancelled, statusPersisted, navigationSucceeded };
}

export function clearMatchingZoomRescheduleDraft(storage, userId, draftId) {
  const key = zoomRescheduleStorageKey(userId);
  const stored = storage.getItem(key);
  if (!stored) return false;
  try {
    const draft = JSON.parse(stored);
    if (draft.draftId !== draftId) return false;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function zoomRescheduleSubmissionFields(activeDraft) {
  if (!activeDraft?.draftId || !activeDraft?.sourceBookingId || !activeDraft?.sourceOccurrenceId) return {};
  return {
    rescheduledFromBookingId: activeDraft.sourceBookingId,
    rescheduledFromOccurrenceId: activeDraft.sourceOccurrenceId,
  };
}

export function isValidZoomRescheduleSource({ source, classId, type, bookingId, occurrenceId, originalLessonId }) {
  if (!source || !bookingId || !occurrenceId) return false;
  if (String(source.id) !== bookingId || String(source.approved_lesson_id) !== occurrenceId) return false;
  if (String(source.class_id) !== classId || String(source.occurrence_class_id) !== classId
    || String(source.lesson_type) !== type || String(source.occurrence_type) !== type) return false;
  if (source.status !== "CANCELLED" || source.lesson_status !== "CANCELLED") return false;
  if (!source.provider_account_key || !source.provider_meeting_id) return false;

  const linkedOriginalId = source.replaces_lesson_id == null ? "" : String(source.replaces_lesson_id);
  return type === "REPLACEMENT"
    ? Boolean(linkedOriginalId) && linkedOriginalId === originalLessonId
    : type === "EXTRA" && !linkedOriginalId && !originalLessonId;
}