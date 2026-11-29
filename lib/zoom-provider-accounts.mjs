export const ZOOM_PROVIDER_ACCOUNTS = [
  { key: "ZOOM_ACCOUNT_1", label: "Zoom Account 1" },
  { key: "ZOOM_ACCOUNT_2", label: "Zoom Account 2" },
  { key: "ZOOM_ACCOUNT_3", label: "Zoom Account 3" },
];

export function isZoomProviderAccountKey(key) {
  return ZOOM_PROVIDER_ACCOUNTS.some(account => account.key === key);
}

export function zoomProviderAccountLabel(key) {
  return ZOOM_PROVIDER_ACCOUNTS.find((account) => account.key === key)?.label ?? "Account not assigned";
}
