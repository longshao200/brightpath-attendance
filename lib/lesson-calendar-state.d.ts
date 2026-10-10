export function lessonCalendarState(lesson: Record<string, unknown>, classRow: Record<string, unknown>, slot: Record<string, unknown> | undefined, team: Record<string, unknown>[], connections: Record<string, unknown>[], mappings: Record<string, unknown>[], now?: number): { calendar_sync_status: string; calendar_recipients: Array<{ teacherId: string; calendarId: string | null; status: string; errorCode: unknown }> };
export function lessonCalendarStatusLabel(status: unknown): string;
export function classCalendarStatus(enabled: unknown, lessons: Record<string, unknown>[]): string;
