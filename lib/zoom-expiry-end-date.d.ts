export type ZoomSlotExpiryDraft = { status: string; expiryDate: string | null; providerAccountKey?: string | null; futureLessonsAfterExpiry?: number | null };
type SlotLike = { id: string; weekday: number; startDate: string; endDate?: string; platformType: string; providerAccountKey: string; status?: string; endDateFromZoom?: boolean };
export function formatExpiryDate(date: unknown): string;
export function expiryForSlot<T extends SlotLike>(slot: T, expiryBySlotId: Record<string, ZoomSlotExpiryDraft> | undefined): ZoomSlotExpiryDraft | undefined;
export function applyZoomExpiryEndDates<T extends SlotLike>(slots: T[], expiryBySlotId: Record<string, ZoomSlotExpiryDraft>, inspectedSlots?: { id: string; weekday: number }[]): T[];
export function zoomExpiryNotice(input: { expiry?: ZoomSlotExpiryDraft; endDate?: string; startDate?: string; derived?: boolean }): { tone: "info" | "warning" | "error" | "muted"; text: string } | null;
