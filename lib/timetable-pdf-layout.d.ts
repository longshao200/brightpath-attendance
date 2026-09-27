import type { TimetableLesson } from "./timetable";

export type PdfGrid = Readonly<{
  pageWidth:number; pageHeight:number; margin:number; dayColumnWidth:number;
  gridTop:number; gridBottom:number; timeHeaderHeight:number; emptyRowHeight:number;
  laneHeight:number; rowPadding:number; cardGap:number;
}>;
export type PdfBlock = TimetableLesson & { lane:number; x:number; width:number };
export type PositionedPdfBlock = PdfBlock & { y:number; height:number };
export type PdfDay = { index:number; name:string; date:string; laneCount:number; height:number; blocks:PdfBlock[] };
export type PositionedPdfDay = Omit<PdfDay,"blocks"> & { top:number; bottom:number; blocks:PositionedPdfBlock[] };
export type PdfPage = { rows:PositionedPdfDay[]; gridBottom:number };
export type PdfLayout = { range:{start:number;end:number}; timelineLeft:number; timelineWidth:number; pages:PdfPage[] };

export const PDF_GRID: PdfGrid;
export const PDF_LAYOUT: PdfGrid;
export function authoritativeSubject(value:unknown):string;
export function pdfVisibleRange(lessons:TimetableLesson[]):{start:number;end:number};
export function buildPdfDays(lessons:TimetableLesson[],weekStart:string,rangeStart:number,rangeEnd:number,timelineLeft:number,timelineWidth:number):PdfDay[];
export function paginatePdfDays(days:PdfDay[],availableHeight?:number):PdfDay[][];
export function composePdfGrid(lessons:TimetableLesson[],weekStart:string):PdfLayout;
export function renderTimetablePdf(teacher:string,weekStart:string,weekEnd:string,lessons:TimetableLesson[]):Uint8Array;
