type Row = Record<string, unknown> | null | undefined;
export const ZOOM_PROVIDER_CONFIRMATION: string[];
export function providerConfirmationFor(receiptPhase: unknown): "PENDING" | "PUBLISHING" | "PROVIDER_UNCONFIRMED";
export function zoomAwaitingProvider(row: Row): boolean;
export function zoomProviderWaitLabel(row: Row): string;
export function zoomBookingStatusText(row: Row): string | null;
export function zoomMeetingUnavailableText(row: Row): string;
