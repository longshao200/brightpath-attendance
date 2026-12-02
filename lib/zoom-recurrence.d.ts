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
export type ZoomDurationFailureReason = "TOP_LEVEL_DURATION_INVALID" | "OCCURRENCE_DURATION_INVALID" | "OCCURRENCE_DURATION_MISSING" | "OCCURRENCE_DURATION_CONFLICT" | "DURATION_MISSING";
export type ZoomDurationResolution = {
  ok: boolean;
  duration: number | null;
  reason: ZoomDurationFailureReason | null;
  expectedDuration: number | null;
  topLevelDuration: number | null;
  occurrenceDurations: Array<number | null>;
  resolvedDuration: number | null;
  source: "OCCURRENCES" | "TOP_LEVEL" | null;
  topLevelMismatch: boolean;
  matchesExpected: boolean | null;
};
export function resolveZoomMeetingDuration(meeting: unknown, options?: { expectedDuration?: unknown }): ZoomDurationResolution;
