import { ZOOM_PROVIDER_ACCOUNTS, zoomProviderAccountLabel } from "./zoom-provider-accounts.mjs";

// PENDING requests reserve their selected account in authoritative submission
// validation, so the client must surface the same conflict before enabling Submit.
const operational = (row) => !["CANCELLED", "REJECTED", "REPLACED", "COMPLETED", "CLOSED"].includes(String(row.status));
const minute = (value) => { const match = String(value ?? "").match(/^(\d{1,2}):(\d{2})/); return match ? Number(match[1]) * 60 + Number(match[2]) : null; };

export function strictZoomOverlap(startA, endA, startB, endB) {
  const values = [startA, endA, startB, endB].map(minute);
  return values.every((value) => value !== null) && values[0] < values[3] && values[1] > values[2];
}

// `accounts` defaults to the full registry. Pickers pass the selectable subset
// (ZOOM_SELECTABLE_PROVIDER_ACCOUNTS) so hidden accounts are not offered.
export function zoomAccountAvailability(items, interval, accounts = ZOOM_PROVIDER_ACCOUNTS) {
  const states = accounts.map((account) => {
    const conflicts = items.filter((row) => row.provider_account_key === account.key && operational(row) && String(row.lesson_date) === String(interval.date) && strictZoomOverlap(row.start_time, row.end_time, interval.start, interval.end));
    return { key: account.key, label: account.label, busy: conflicts.length > 0, conflicts };
  });
  const occupied = states.filter((account) => account.busy).length;
  return { states, occupied, available: states.length - occupied, full: occupied === states.length, capacity: states.length };
}

export function withZoomAccountLabel(row) {
  return { ...row, provider_account_label: zoomProviderAccountLabel(row.provider_account_key) };
}
