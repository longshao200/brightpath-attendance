import type { ZoomProviderAccountKey } from "./zoom-provider-accounts.mjs";
export type ZoomRecurrenceSupportState = "SUPPORTED_WEEKLY" | "SUPPORTED_ONE_TIME" | "MULTI_DAY_WEEKLY" | "NO_FIXED_TIME" | "MONTHLY_UNSUPPORTED" | "DAILY_UNSUPPORTED" | "NON_WEEKLY_INTERVAL" | "MALFORMED_SCHEDULE" | "INSUFFICIENT_PROVIDER_DATA";
export type ZoomMovedLesson = { date: string; startTime: string; endTime: string };
export type NormalizedZoomMeeting = Record<string, unknown> & { providerAccountKey: ZoomProviderAccountKey; meetingId: string; supported: boolean; oneTime: boolean; weeklyDay: number | null; weeklyDays: number[]; movedLessons: ZoomMovedLesson[]; startDate: string | null; startTime: string | null; endTime: string | null; durationMinutes: number | null; recurrenceSupportState: ZoomRecurrenceSupportState };
export function normalizeZoomMeeting(meeting: Record<string, unknown>, hostName?: string, providerAccountKey?: ZoomProviderAccountKey): NormalizedZoomMeeting;
export function groupZoomImportCandidates(meetings: Array<NormalizedZoomMeeting | Record<string, unknown>>): NormalizedZoomMeeting[];
export function zoomImportIdentity(providerAccountKey: unknown, meetingId: unknown): string;
export function zoomImportMutationId(providerAccountKey: unknown, meetingId: unknown): string;
export function schedulesMatch(meeting: NormalizedZoomMeeting | Record<string, unknown>, classRow: Record<string, unknown>): boolean;

export const zoomImportOwnershipSelect: string;
export function zoomImportDisposition(mapping: Record<string, unknown> | null | undefined): string;
