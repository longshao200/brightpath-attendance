/**
 * How a Weekly Slot names its Zoom meeting, in
 * class_slot_provider_mappings.external_resource_id. One meeting has two forms:
 *
 *   "81100001111"                      the slot names the meeting directly
 *   "zoom-series:81100001111:slot:B"   slot B shares a meeting with other slots
 *
 * The second form exists because one Zoom account cannot save the same text
 * twice. Write, read and compare both forms only through this file.
 * Account, LINKED status and permission checks stay with each caller.
 */
export const ZOOM_SERIES_PREFIX = "zoom-series:";

/** Write: the text saved for a slot that shares a meeting with other slots. */
export function zoomSeriesReference(meetingId, slotId) {
  return `${ZOOM_SERIES_PREFIX}${String(meetingId)}:slot:${String(slotId)}`;
}

/** Read: the Meeting ID of either form. Any other text comes back unchanged. */
export function zoomReferenceMeetingId(reference) {
  return String(reference).replace(/^zoom-series:(\d+):.*$/, "$1");
}

/** True when the saved text has one of the two forms, whichever meeting it names. */
export function isZoomMeetingReference(reference) {
  return /^(?:\d+$|zoom-series:)/.test(String(reference));
}

/** Compare: does this slot's saved text name this meeting? */
export function slotReferencesMeeting(reference, meetingId, slotId) {
  return String(reference) === String(meetingId) || reference === zoomSeriesReference(meetingId, slotId);
}

/**
 * Compare inside a database query: the saved text is the shared form of this
 * meeting and slot. Pass column names or "?" only, never a value from a request.
 */
export function zoomSeriesReferenceSql(reference, meetingId, slotId) {
  return `${reference}='${ZOOM_SERIES_PREFIX}'||${meetingId}||':slot:'||${slotId}`;
}
