export type NormalizedZoomMeeting = Record<string, unknown> & { meetingId: string; supported: boolean; weeklyDay: number | null; startTime: string | null; endTime: string | null };
export function normalizeZoomMeeting(meeting: Record<string, unknown>, hostName?: string): NormalizedZoomMeeting;
export function schedulesMatch(meeting: NormalizedZoomMeeting | Record<string, unknown>, classRow: Record<string, unknown>): boolean;
