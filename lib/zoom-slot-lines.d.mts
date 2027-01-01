export type ZoomSlotLine = {
  key: string;
  /** Every Weekly Slot on this line; they all share the one meeting. */
  slotIds: string[];
  weekdays: number[];
  accountKey: unknown;
  healthy: boolean;
  meetingId: string;
};
export function zoomSlotLines(slotInfo: { slot: Record<string, unknown>; mapping?: Record<string, unknown> }[], expectedTopic: string): ZoomSlotLine[];
export function firstAvailableMeeting<T extends { meetingUrl?: unknown }>(slotIds: string[], read: (slotId?: string) => Promise<T>): Promise<(T & { meetingUrl: string }) | null>;
