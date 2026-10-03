export const ZOOM_SCHEDULE_START_HOUR: number;
export const ZOOM_SCHEDULE_END_HOUR: number;
export const ZOOM_SCHEDULE_HOUR_HEIGHT: number;
export function zoomScheduleGeometry(startMinute: number, endMinute: number): { top: number; height: number } | null;
