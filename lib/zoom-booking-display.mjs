// An approved Extra is a booking, not a lesson, until Zoom has verified the exact occurrence and the
// lesson row is published. These helpers keep the Zoom Schedule from presenting an unconfirmed booking
// as a ready Zoom lesson.
export const ZOOM_PROVIDER_CONFIRMATION = ["PENDING", "PUBLISHING", "PROVIDER_UNCONFIRMED", "EXPIRED"];

/** Receipt phase -> provider confirmation state for a BOOKED Extra that has no lesson yet. */
export function providerConfirmationFor(receiptPhase, targetPassed = false) {
  if (receiptPhase === "MUTATING") return "PROVIDER_UNCONFIRMED";
  if (receiptPhase === "VERIFIED") return "PUBLISHING";
  // Nothing was sent to Zoom and the approved time is already past: it can never publish.
  return targetPassed ? "EXPIRED" : "PENDING";
}

export function zoomAwaitingProvider(row) {
  return row?.awaiting_provider === true || row?.awaiting_provider === 1 || row?.awaiting_provider === "1";
}

export function zoomProviderWaitLabel(row) {
  if (row?.provider_confirmation === "PROVIDER_UNCONFIRMED") return "Zoom confirmation unverified";
  if (row?.provider_confirmation === "PUBLISHING") return "Publishing to Class";
  if (row?.provider_confirmation === "EXPIRED") return "Approved time has passed";
  return "Awaiting Zoom confirmation";
}

/** Text for the booking status line; published lessons and other rows keep their existing wording. */
export function zoomBookingStatusText(row) {
  if (!zoomAwaitingProvider(row)) return null;
  if (row.provider_confirmation === "EXPIRED") return "Approved, but its time has passed without a Zoom lesson. Schedule a new Extra";
  return row.provider_confirmation === "PROVIDER_UNCONFIRMED"
    ? "Approved · Zoom confirmation unverified, reconciliation required"
    : `Approved · ${zoomProviderWaitLabel(row).toLowerCase()}`;
}

export function zoomMeetingUnavailableText(row) {
  return zoomAwaitingProvider(row)
    ? "Zoom meeting not confirmed yet. It is not a scheduled lesson until Zoom is verified."
    : "Meeting link unavailable.";
}
