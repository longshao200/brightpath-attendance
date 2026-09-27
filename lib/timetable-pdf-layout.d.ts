import type { PositionedTimetableLesson, TimetableLesson } from "./timetable";

export type TimetablePdfGrid = Readonly<Record<string, number>>;
export type TimetablePdfLayoutOptions = Readonly<{ pageWidth: number; pageHeight: number; pageMargin: number; dayWidth: number; gridTop: number; rowHeight: number }>;
export type TimetablePdfVisibleRange = Readonly<{ start: number; end: number }>;
export type TimetablePdfDay = Readonly<{ day: string; date: string; lessons: readonly PositionedTimetableLesson[] }>;
export type TimetablePdfLessonBlock = Readonly<{ lesson: PositionedTimetableLesson; dayIndex: number; x: number; y: number; width: number; height: number }>;
export type TimetablePdfComposedPage = Readonly<{ days: readonly TimetablePdfDay[]; gridBottom: number; lessonBlocks: readonly TimetablePdfLessonBlock[] }>;
export type TimetablePdfPagination = readonly (readonly TimetablePdfDay[])[];
export type TimetablePdfLayout = Readonly<{ firstMinute: number; lastMinute: number; timelineLeft: number; timelineWidth: number; gridBottom: number; lessonBlocks: readonly TimetablePdfLessonBlock[] }>;

export declare const PDF_GRID: TimetablePdfGrid;
export declare const PDF_LAYOUT: TimetablePdfLayoutOptions;
export declare function authoritativeSubject(lesson: TimetableLesson): string;
export declare function pdfVisibleRange(lessons: readonly TimetableLesson[]): TimetablePdfVisibleRange;
export declare function buildPdfDays(weekStart: string, lessons: readonly TimetableLesson[]): readonly TimetablePdfDay[];
export declare function paginatePdfDays(days: readonly TimetablePdfDay[], daysPerPage?: number): TimetablePdfPagination;
export declare function composePdfGrid(days: readonly TimetablePdfDay[], range: TimetablePdfVisibleRange, options?: TimetablePdfLayoutOptions): TimetablePdfComposedPage;
export declare function renderTimetablePdf(teacher: string, weekStart: string, weekEnd: string, lessons: readonly TimetableLesson[]): Uint8Array;
export declare function createTimetablePdfLayout(lessons: readonly TimetableLesson[], weekStart: string, options: TimetablePdfLayoutOptions): TimetablePdfLayout;
