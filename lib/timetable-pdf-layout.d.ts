import type { TimetableLesson } from "./timetable";

export type TimetablePdfGrid = Readonly<{
  pageWidth: number;
  pageHeight: number;
  margin: number;
  dayColumnWidth: number;
  gridTop: number;
  gridBottom: number;
  timeHeaderHeight: number;
  emptyRowHeight: number;
  laneHeight: number;
  rowPadding: number;
  cardGap: number;
}>;

export type TimetablePdfVisibleRange = Readonly<{ start: number; end: number }>;

export type TimetablePdfPositionedLesson = TimetableLesson & Readonly<{
  subject: string;
  lane: number;
  x: number;
  width: number;
}>;

export type TimetablePdfLessonBlock = TimetablePdfPositionedLesson & Readonly<{
  y: number;
  height: number;
}>;

export type TimetablePdfDay = Readonly<{
  index: number;
  name: string;
  date: string;
  laneCount: number;
  height: number;
  blocks: readonly TimetablePdfPositionedLesson[];
}>;

export type TimetablePdfDayRow = Omit<TimetablePdfDay, "blocks"> & Readonly<{
  top: number;
  bottom: number;
  blocks: readonly TimetablePdfLessonBlock[];
}>;

export type TimetablePdfComposedPage = Readonly<{
  rows: readonly TimetablePdfDayRow[];
  gridBottom: number;
}>;

export type TimetablePdfPagination = readonly (readonly TimetablePdfDay[])[];

export type TimetablePdfLayout = Readonly<{
  range: TimetablePdfVisibleRange;
  timelineLeft: number;
  timelineWidth: number;
  pages: readonly TimetablePdfComposedPage[];
}>;

export declare const PDF_GRID: TimetablePdfGrid;
export declare const PDF_LAYOUT: TimetablePdfGrid;
export declare function authoritativeSubject(value: unknown): string;
export declare function lessonOperationalStatus(lesson: TimetableLesson): string;
export declare function pdfVisibleRange(lessons: readonly TimetableLesson[]): TimetablePdfVisibleRange;
export declare function buildPdfDays(
  lessons: readonly TimetableLesson[],
  weekStart: string,
  rangeStart: number,
  rangeEnd: number,
  timelineLeft: number,
  timelineWidth: number,
): readonly TimetablePdfDay[];
export declare function paginatePdfDays(
  days: readonly TimetablePdfDay[],
  availableHeight?: number,
): TimetablePdfPagination;
export declare function composePdfGrid(
  lessons: readonly TimetableLesson[],
  weekStart: string,
): TimetablePdfLayout;
export declare function renderTimetablePdf(
  teacher: string,
  weekStart: string,
  weekEnd: string,
  lessons: readonly TimetableLesson[],
): Uint8Array;
