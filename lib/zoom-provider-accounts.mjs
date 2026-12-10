/** @typedef {"ZOOM_ACCOUNT_1" | "ZOOM_ACCOUNT_2" | "ZOOM_ACCOUNT_3" | "ZOOM_ACCOUNT_4"} ZoomProviderAccountKey */

/**
 * Provider identities are internal keys; labels are presentation only.
 *
 * ZOOM_ACCOUNT_4 is the replacement for the original Zoom Account 2. It is a
 * different Zoom account with its own credentials, so it gets its own key
 * instead of reusing ZOOM_ACCOUNT_2. The old ZOOM_ACCOUNT_2 stays a separate,
 * addressable legacy identity until every Class has been migrated and a
 * separate cleanup decision retires it.
 *
 * `hidden` is UI visibility only. A hidden account is left out of the pickers
 * for new assignments (Edit Class Weekly Schedule, Zoom Schedule, Add Schedule,
 * approval, Import from Zoom), but it stays in this registry, so server
 * validation, labels, Zoom API credentials and existing mappings keep working.
 * A record that already uses a hidden account still shows it as its current
 * value (see zoomProviderAccountOptions).
 *
 * @type {ReadonlyArray<{ key: ZoomProviderAccountKey, label: string, shortLabel: string, legacy?: true, hidden?: true, replaces?: ZoomProviderAccountKey }>}
 */
export const ZOOM_PROVIDER_ACCOUNTS = [
  { key: "ZOOM_ACCOUNT_1", label: "Zoom Account 1", shortLabel: "Zoom 1" },
  { key: "ZOOM_ACCOUNT_2", label: "Zoom Account 2 (Old)", shortLabel: "Zoom 2 (Old)", legacy: true, hidden: true },
  { key: "ZOOM_ACCOUNT_3", label: "Zoom Account 3", shortLabel: "Zoom 3" },
  { key: "ZOOM_ACCOUNT_4", label: "Zoom Account 2 (New)", shortLabel: "Zoom 2 (New)", replaces: "ZOOM_ACCOUNT_2" },
];

/** @param {unknown} key @returns {key is ZoomProviderAccountKey} */
export function isZoomProviderAccountKey(key) {
  return ZOOM_PROVIDER_ACCOUNTS.some(account => account.key === key);
}

/** Accounts offered for a new assignment. */
export const ZOOM_SELECTABLE_PROVIDER_ACCOUNTS = ZOOM_PROVIDER_ACCOUNTS.filter((account) => !account.hidden);

/** @param {unknown} key */
export function isZoomProviderAccountSelectable(key) {
  return ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.some((account) => account.key === key);
}

/**
 * Picker options: the selectable accounts, plus any hidden account named in
 * `keepKeys` (the value a record already uses), in registry order.
 * @param {...unknown} keepKeys
 */
export function zoomProviderAccountOptions(...keepKeys) {
  const keep = new Set(keepKeys.filter(Boolean).map(String));
  return ZOOM_PROVIDER_ACCOUNTS.filter((account) => !account.hidden || keep.has(account.key));
}

export function zoomProviderAccountLabel(key) {
  return ZOOM_PROVIDER_ACCOUNTS.find((account) => account.key === key)?.label ?? "Account not assigned";
}

export function zoomProviderAccountShortLabel(key) {
  return ZOOM_PROVIDER_ACCOUNTS.find((account) => account.key === key)?.shortLabel ?? "Zoom";
}

/**
 * Accounts whose meetings must match the saved host as well as the meeting ID
 * before BrightPath reads, cancels or deletes anything. Account 3 introduced
 * this rule; the new Account 2 (ZOOM_ACCOUNT_4) is a fresh account and gets the
 * same fail-closed check.
 */
const HOST_VERIFIED_ACCOUNTS = new Set(["ZOOM_ACCOUNT_3", "ZOOM_ACCOUNT_4"]);

/** @param {unknown} key */
export function zoomAccountRequiresHostIdentity(key) {
  return HOST_VERIFIED_ACCOUNTS.has(String(key));
}
