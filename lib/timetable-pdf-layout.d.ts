import type { TimetableLesson } from "./timetable";
export const PDF_LAYOUT: Readonly<{ pageWidth:number; pageHeight:number; pageMargin:number; dayWidth:number; contentTop:number; contentBottom:number; hourHeaderHeight:number; emptyRowHeight:number; baseRowHeight:number; laneHeight:number; rowPadding:number }>;
export type PdfBlock = TimetableLesson & { lane:number; left:number; width:number };
export type PdfDay = { index:number; date:string; laneCount:number; blocks:PdfBlock[]; height:number };
export function authoritativeSubject(value: unknown): string;
export function buildPdfDays(lessons: TimetableLesson[], weekStart:string, rangeStart:number, rangeEnd:number, timelineLeft:number, timelineWidth:number): PdfDay[];
export function paginatePdfDays(days: PdfDay[], availableHeight:number): PdfDay[][];
export function pdfVisibleRange(lessons: TimetableLesson[]): { start:number; end:number };
