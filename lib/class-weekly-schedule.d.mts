export const WEEKDAY_NAMES: string[];
export function classWeeklySchedule(classRow: Record<string, unknown>, weeklySlots: Record<string, unknown>[] | undefined): Array<{ id: string; day: string; time: string }>;
export type ClassZoomMeetingMode = { mode: "FIXED_TIME" | "NO_FIXED_TIME"; zoomType: 8 | 3; slotCount: number; accountMismatch: boolean };
export function classZoomMeetingMode(slots: Array<Record<string, unknown>> | undefined): ClassZoomMeetingMode | null;
export function nextWeeklySlotTimes(slots: Array<{ startTime?: string; endTime?: string; status?: string }> | undefined, fallback?: { startTime: string; endTime: string }): { startTime: string; endTime: string };
