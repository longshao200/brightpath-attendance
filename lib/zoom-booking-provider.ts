import type { ZoomProviderAccountKey } from "@/lib/zoom-api";

export const ZOOM_BOOKING_PROVIDER_STATUSES = [
  "DISABLED",
  "CREATING",
  "BOOKED",
  "PROVIDER_MISSING",
  "FAILED",
  "CANCELLED",
] as const;

export type ZoomBookingProviderStatus = typeof ZOOM_BOOKING_PROVIDER_STATUSES[number];

export type ZoomBookingProviderIdentity = {
  providerAccountKey: ZoomProviderAccountKey;
  providerMeetingId: string;
};

export type NullableZoomBookingProviderIdentity = {
  providerAccountKey: ZoomProviderAccountKey | null;
  providerMeetingId: string | null;
  providerStatus: ZoomBookingProviderStatus;
};
