export type GoogleEventRequest = (url: string, init: RequestInit) => Promise<Record<string, unknown>>;

export function reconcileGoogleEvent(options: {
  request: GoogleEventRequest;
  baseUrl: string;
  headers: Record<string, string>;
  event: Record<string, unknown>;
  existingEventId: string | null;
  eventIdForAttempt: string;
  rotateAttempt: () => Promise<string>;
}): Promise<Record<string, unknown>>;
