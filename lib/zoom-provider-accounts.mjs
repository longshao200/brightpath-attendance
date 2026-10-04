export const ZOOM_PROVIDER_ACCOUNTS = [
  { key: "ZOOM_ACCOUNT_1", label: "Zoom Account 1" },
  { key: "ZOOM_ACCOUNT_2", label: "Zoom Account 2" },
];

export function zoomProviderAccountLabel(key) {
  return ZOOM_PROVIDER_ACCOUNTS.find((account) => account.key === key)?.label ?? "Account not assigned";
}
