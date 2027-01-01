export type ZoomSlotLine = {
  key: string;
  /** The first Weekly Slot on this line; its meeting is the one every slot here shares. */
  slotId: string;
  weekdays: number[];
  accountKey: unknown;
  healthy: boolean;
  meetingId: string;
};
export function zoomSlotLines(slotInfo: { slot: Record<string, unknown>; mapping?: Record<string, unknown> }[], expectedTopic: string): ZoomSlotLine[];
