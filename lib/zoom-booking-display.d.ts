type Row = Record<string, unknown> | null | undefined;
export const ZOOM_PROVIDER_CONFIRMATION: string[];
export function providerConfirmationFor(receiptPhase: unknown, targetPassed?: boolean): "PENDING" | "PUBLISHING" | "PROVIDER_UNCONFIRMED" | "EXPIRED";
export function zoomAwaitingProvider(row: Row): boolean;
export function zoomProviderWaitLabel(row: Row): string;
export function zoomBookingStatusText(row: Row): string | null;
export function zoomMeetingUnavailableText(row: Row): string;
