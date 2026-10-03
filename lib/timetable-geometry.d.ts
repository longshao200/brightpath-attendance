export type TimetableInterval = Readonly<{
  key: string;
  startTime: string;
  endTime: string;
}>;

export type TimetableVisibleRange = Readonly<{ start: number; end: number }>;
export type TimetableIntervalGeometry = Readonly<{ offset: number; span: number }>;
export type PositionedTimetableInterval<T extends TimetableInterval> = T & Readonly<{
  lane: number;
  laneCount: number;
}>;

export declare const DEFAULT_TIMETABLE_START: number;
export declare const DEFAULT_TIMETABLE_END: number;
export declare function timetableMinutes(value: string): number;
export declare function timetableVisibleRange(lessons: readonly TimetableInterval[]): TimetableVisibleRange;
export declare function timetableIntervalGeometry(
  startTime: string,
  endTime: string,
  rangeStart: number,
  rangeEnd: number,
): TimetableIntervalGeometry;
export declare function timetableGridTemplate(timeColumnWidth: number, dayColumnWidth: number, dayCount?: number): string;
export declare function timetableIntervalPixels(
  startTime: string,
  endTime: string,
  rangeStart: number,
  rangeEnd: number,
  gridHeight: number,
): Readonly<{ offset: number; span: number }>;
export declare function timetableDateHeaderOffset(toolbarHeight: number): number;
export declare function positionTimetableIntervals<T extends TimetableInterval>(
  lessons: readonly T[],
): readonly PositionedTimetableInterval<T>[];
