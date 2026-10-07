export type ZoomClassPrefill = {
  mutationId: string;
  name: string;
  subject: string;
  weeklySlots: Array<Record<string, unknown>>;
  zoomImportSource: Record<string, unknown>;
};
export function constructZoomClassPrefill(meeting: Record<string, unknown>, createId?: () => string): ZoomClassPrefill;
export const zoomMeetingClassPrefill: typeof constructZoomClassPrefill;
