export type ZoomProviderAccount = { key: "ZOOM_ACCOUNT_1" | "ZOOM_ACCOUNT_2"; label: string };
export const ZOOM_PROVIDER_ACCOUNTS: ZoomProviderAccount[];
export function zoomProviderAccountLabel(key: unknown): string;
