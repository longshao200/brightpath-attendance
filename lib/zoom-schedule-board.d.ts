export const ZOOM_SCHEDULE_START_HOUR: number;
export const ZOOM_SCHEDULE_END_HOUR: number;
export const ZOOM_SCHEDULE_HOUR_HEIGHT: number;
export function zoomScheduleGeometry(startMinute: number, endMinute: number): { top: number; height: number } | null;
export function zoomScheduleLaneGeometry(rows: Array<Record<string, unknown>>): Map<string, { left: number | string; width: string; lane: number }>;
export { zoomAwaitingProvider, zoomBookingStatusText, zoomMeetingUnavailableText, zoomProviderWaitLabel } from "./zoom-booking-display.mjs";
