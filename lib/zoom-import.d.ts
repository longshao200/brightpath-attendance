export type ZoomRecurrenceSupportState = "SUPPORTED_WEEKLY" | "MULTI_DAY_WEEKLY" | "NO_FIXED_TIME" | "MONTHLY_UNSUPPORTED" | "DAILY_UNSUPPORTED" | "NON_WEEKLY_INTERVAL" | "MALFORMED_SCHEDULE" | "INSUFFICIENT_PROVIDER_DATA";
export type NormalizedZoomMeeting = Record<string, unknown> & { meetingId: string; supported: boolean; weeklyDay: number | null; weeklyDays: number[]; startDate: string | null; startTime: string | null; endTime: string | null; durationMinutes: number | null; recurrenceSupportState: ZoomRecurrenceSupportState };
export function normalizeZoomMeeting(meeting: Record<string, unknown>, hostName?: string): NormalizedZoomMeeting;
export function groupZoomImportCandidates(meetings: Array<NormalizedZoomMeeting | Record<string, unknown>>): NormalizedZoomMeeting[];
export function zoomImportMutationId(meetingId: unknown): string;
export function schedulesMatch(meeting: NormalizedZoomMeeting | Record<string, unknown>, classRow: Record<string, unknown>): boolean;
