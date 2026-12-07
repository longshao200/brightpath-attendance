export const ZOOM_BOOKING_STATUSES: string[];
export const ZOOM_LESSON_TYPES: string[];
export function intervalsOverlap(existingStart: string, existingEnd: string, newStart: string, newEnd: string): boolean;
export function normalizeZoomWallClock(value: unknown): string;
export function validateZoomBookingInput(input: { type: string; lessonDate: string; startTime: string; endTime: string }): void;
export function capacityConflict(items: Array<{ bookingId?: unknown; date: string; start: string; end: string; active?: boolean }>, candidate: { date: string; start: string; end: string }, capacity?: number, excludedBookingId?: string): unknown[];
