import { zoomImportMutationId } from "./zoom-import.mjs";

/** Convert provider preview metadata into the normal Create Class form model. */
export function constructZoomClassPrefill(meeting, createId = () => crypto.randomUUID()) {
  const providerAccountKey = String(meeting.providerAccountKey ?? "");
  const weeklySlots = (Array.isArray(meeting.weeklySchedules) ? meeting.weeklySchedules : []).map((schedule) => {
    const id = createId();
    // A one-time meeting is bounded to its own date. It has no recurrence end,
    // so no Zoom expiry is recorded for it.
    const oneTime = schedule.oneTime === true && Boolean(schedule.startDate);
    const zoomExpiry = !oneTime && schedule.endDateReliable === true && schedule.endDate ? String(schedule.endDate) : "";
    return {
      id,
      weekday: Number(schedule.weekday),
      startDate: String(schedule.startDate ?? ""),
      // A row that ends before the series does has its own last date, not a Zoom expiry.
      endDate: oneTime ? String(schedule.startDate) : schedule.endDateBounded === true ? String(schedule.endDate ?? "") : zoomExpiry,
      zoomExpiryDate: zoomExpiry,
      startTime: String(schedule.startTime ?? ""),
      endTime: String(schedule.endTime ?? ""),
      platformType: "ZOOM",
      platformOtherName: "",
      providerAccountKey,
      status: "ACTIVE",
      assignmentMode: "FIXED",
      teacherIds: [],
    };
  });
  return {
    mutationId: /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(meeting.importMutationId ?? ""))
      ? String(meeting.importMutationId) : zoomImportMutationId(providerAccountKey, meeting.meetingId),
    name: String(meeting.topic ?? ""),
    subject: String(meeting.detectedSubject ?? ""),
    teacherIds: [],
    weeklySlots,
    movedLessons: Array.isArray(meeting.movedLessons) ? meeting.movedLessons : [],
    importSource: {
      providerAccountKey,
      meetingId: String(meeting.meetingId ?? ""),
      hostId: String(meeting.hostId ?? ""),
      topic: String(meeting.topic ?? ""),
    },
  };
}

export function forwardZoomImportReview(meetings, { closePanel, clearSelection, openCreateClass }, createId) {
  const drafts = (Array.isArray(meetings) ? meetings : [])
    .filter((meeting) => meeting.disposition === "UNLINKED" && meeting.supported)
    .map((meeting) => constructZoomClassPrefill(meeting, createId));
  if (!drafts.length) return false;
  closePanel();
  clearSelection();
  openCreateClass(drafts);
  return true;
}

export function queueZoomClassReview(drafts, { setQueue, resetIndex, openClassDialog }) {
  if (!Array.isArray(drafts) || !drafts.length) return false;
  setQueue(drafts);
  resetIndex();
  openClassDialog();
  return true;
}

// Compatibility for callers deployed while the review workflow was being
// integrated. New code uses the product-contract name above.
export const zoomMeetingClassPrefill = constructZoomClassPrefill;

/** Only the prefix before the cancelled draft was committed. */
export function importReviewReturn(drafts, savedCount, checked, candidateKey) {
  const saved = new Set(drafts.slice(0, savedCount).map(draft => candidateKey(draft.importSource)));
  return { saved, selection: checked.filter(key => !saved.has(key)) };
}
