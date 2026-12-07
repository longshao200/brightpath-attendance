export const ZOOM_SCHEDULE_START_HOUR = 6;
export const ZOOM_SCHEDULE_END_HOUR = 24;
export const ZOOM_SCHEDULE_HOUR_HEIGHT = 44;

export function zoomScheduleGeometry(startMinute, endMinute) {
  if (!Number.isFinite(startMinute) || !Number.isFinite(endMinute)) return null;
  const rangeStart = ZOOM_SCHEDULE_START_HOUR * 60;
  const rangeEnd = ZOOM_SCHEDULE_END_HOUR * 60;
  const normalizedEnd = endMinute === 0 && startMinute > 0 ? rangeEnd : endMinute;
  if (normalizedEnd <= startMinute || normalizedEnd <= rangeStart || startMinute >= rangeEnd) return null;
  const visibleStart = Math.max(startMinute, rangeStart);
  const visibleEnd = Math.min(normalizedEnd, rangeEnd);
  return {
    top: (visibleStart - rangeStart) / 60 * ZOOM_SCHEDULE_HOUR_HEIGHT,
    height: Math.max(1, (visibleEnd - visibleStart) / 60 * ZOOM_SCHEDULE_HOUR_HEIGHT - 2),
  };
}

export function zoomScheduleLaneGeometry(rows) {
  const result = new Map();
  for (const row of rows) {
    const account = String(row.provider_account_key ?? "");
    result.set(String(row.id), account === "ZOOM_ACCOUNT_2"
      ? { left: "calc(50% + 2px)", width: "calc(50% - 6px)", lane: 2 }
      : { left: 4, width: "calc(50% - 6px)", lane: 1 });
  }
  return result;
}

// Booking status wording shared with the Zoom Schedule board.
export { zoomAwaitingProvider, zoomBookingStatusText, zoomMeetingUnavailableText, zoomProviderWaitLabel } from "./zoom-booking-display.mjs";
