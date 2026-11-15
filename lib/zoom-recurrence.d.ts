export const ZOOM_WEEKLY_OCCURRENCES: number;
export type ZoomWeeklyRecurrence = { type: 2; repeatInterval: number; weeklyDays: string; endTimes: number };
export function zoomWeeklyRecurrence(weeklyDay: unknown): ZoomWeeklyRecurrence;
export function validateZoomWeeklyMeeting(
  meeting: Record<string, unknown>,
  expected: { startDate: string; weeklyDays: string; currentDate?: string },
  minimumOccurrences?: number,
): { valid: boolean; errors: string[]; occurrenceCount: number; expectedDates: string[]; occurrenceDates: string[] };
export type ZoomSlotSeriesExpiry = {
  status: "RELIABLE" | "UNKNOWN" | "NOT_RECURRING";
  expiryDate: string | null;
  source: "END_DATE_TIME" | "COMPLETE_OCCURRENCES" | null;
  reason: string | null;
};
export function zoomSlotSeriesExpiry(meeting: unknown, options?: { weekday?: unknown }): ZoomSlotSeriesExpiry;
