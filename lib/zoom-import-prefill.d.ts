export type ZoomClassPrefill = {
  mutationId: string;
  name: string;
  subject: string;
  weeklySlots: Array<Record<string, unknown>>;
  zoomImportSource: Record<string, unknown>;
};
export function zoomMeetingClassPrefill(meeting: Record<string, unknown>, createId?: () => string): ZoomClassPrefill;

