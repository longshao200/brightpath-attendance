import { zoomImportMutationId } from "./zoom-import.mjs";

/** Convert provider preview metadata into the normal Create Class form model. */
export function constructZoomClassPrefill(meeting, createId = () => crypto.randomUUID()) {
  const providerAccountKey = String(meeting.providerAccountKey ?? "");
  const sourceSlotIds = [];
  const weeklySlots = (Array.isArray(meeting.weeklySchedules) ? meeting.weeklySchedules : []).map((schedule) => {
    const id = createId();
    sourceSlotIds.push(id);
    return {
      id,
      weekday: Number(schedule.weekday),
      startDate: String(schedule.startDate ?? ""),
      startTime: String(schedule.startTime ?? ""),
      endTime: String(schedule.endTime ?? ""),
      platformType: "ZOOM",
      platformOtherName: "",
      providerAccountKey,
      status: "ACTIVE",
      teacherIds: [],
    };
  });
  return {
    mutationId: zoomImportMutationId(providerAccountKey, meeting.meetingId),
    name: String(meeting.topic ?? ""),
    subject: "",
    weeklySlots,
    zoomImportSource: {
      providerAccountKey,
      meetingId: String(meeting.meetingId ?? ""),
      hostId: String(meeting.hostId ?? ""),
      topic: String(meeting.topic ?? ""),
      sourceSlotIds,
    },
  };
}

// Compatibility for callers deployed while the review workflow was being
// integrated. New code uses the product-contract name above.
export const zoomMeetingClassPrefill = constructZoomClassPrefill;
