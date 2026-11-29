/** @typedef {"ZOOM_ACCOUNT_1" | "ZOOM_ACCOUNT_2" | "ZOOM_ACCOUNT_3"} ZoomProviderAccountKey */

/** @type {ReadonlyArray<{ key: ZoomProviderAccountKey, label: string }>} */
export const ZOOM_PROVIDER_ACCOUNTS = [
  { key: "ZOOM_ACCOUNT_1", label: "Zoom Account 1" },
  { key: "ZOOM_ACCOUNT_2", label: "Zoom Account 2" },
  { key: "ZOOM_ACCOUNT_3", label: "Zoom Account 3" },
];

/** @param {unknown} key @returns {key is ZoomProviderAccountKey} */
export function isZoomProviderAccountKey(key) {
  return ZOOM_PROVIDER_ACCOUNTS.some(account => account.key === key);
}

export function zoomProviderAccountLabel(key) {
  return ZOOM_PROVIDER_ACCOUNTS.find((account) => account.key === key)?.label ?? "Account not assigned";
}
