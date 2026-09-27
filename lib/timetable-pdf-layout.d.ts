import type { PositionedTimetableLesson, TimetableLesson } from "./timetable";

export type TimetablePdfLayoutOptions = Readonly<{ pageWidth: number; pageHeight: number; pageMargin: number; dayWidth: number; gridTop: number; rowHeight: number }>;
export type TimetablePdfLessonBlock = Readonly<{ lesson: PositionedTimetableLesson; dayIndex: number; x: number; y: number; width: number; height: number }>;
export type TimetablePdfLayout = Readonly<{ firstMinute: number; lastMinute: number; timelineLeft: number; timelineWidth: number; gridBottom: number; lessonBlocks: readonly TimetablePdfLessonBlock[] }>;

export declare function createTimetablePdfLayout(lessons: readonly TimetableLesson[], weekStart: string, options: TimetablePdfLayoutOptions): TimetablePdfLayout;
