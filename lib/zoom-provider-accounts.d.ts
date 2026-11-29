export type ZoomProviderAccountKey = "ZOOM_ACCOUNT_1" | "ZOOM_ACCOUNT_2" | "ZOOM_ACCOUNT_3";
export type ZoomProviderAccount = { key: ZoomProviderAccountKey; label: string };
export function isZoomProviderAccountKey(key: unknown): key is ZoomProviderAccountKey;
export const ZOOM_PROVIDER_ACCOUNTS: readonly ZoomProviderAccount[];
export function zoomProviderAccountLabel(key: unknown): string;
