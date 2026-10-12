export type ZoomReplacementContext = {
  type: "REPLACEMENT"; classId: string; originalLessonId: string; classSlotId: string;
  originalProviderAccountKey: string; originalMeetingId: string; providerAccountKey: string;
  originalLessonDate: string; originalStartTime: string; originalEndTime: string; notes: string;
};
export function zoomReplacementContext(lesson: Record<string, unknown>, mappings?: Record<string, unknown>[], notes?: string): ZoomReplacementContext;
export function clearZoomReplacementSource<T extends Record<string, unknown>>(form: T): T & {
  originalLessonId: string; classSlotId: string; originalProviderAccountKey: string; originalMeetingId: string;
  originalLessonDate: string; originalStartTime: string; originalEndTime: string;
};
