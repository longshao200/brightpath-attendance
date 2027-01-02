export const ZOOM_SERIES_PREFIX: "zoom-series:";
export function zoomSeriesReference(meetingId: unknown, slotId: unknown): string;
export function zoomReferenceMeetingId(reference: unknown): string;
export function isZoomMeetingReference(reference: unknown): boolean;
export function slotReferencesMeeting(reference: unknown, meetingId: unknown, slotId: unknown): boolean;
export function zoomSeriesReferenceSql(reference: string, meetingId: string, slotId: string): string;
