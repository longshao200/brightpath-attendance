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
